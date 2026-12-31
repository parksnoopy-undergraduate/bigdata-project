"""Source-bound MNIST comparisons using paired Metal training."""

import argparse
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file, save_file
from torch.nn import functional as F

from . import activation_grid as grid
from . import paper_methods as methods_lib
from . import paper_spatial as spatial

PAPERS = {
    "1502.01852v1": ("prelu", {"initial_slope": 0.25}),
    "1511.07289v5": ("elu", {"alpha": 1.0}),
    "1908.08681v3": ("mish", {}),
}
SEEDS = (700, 701, 702, 703, 704)
WIDTH = 128
EPOCHS = 2
RATE = 0.01


def forward(params, images, method, settings, training):
    if params["w1"].ndim == 5:
        return spatial.forward(params, images, method, settings, training)
    h = torch.bmm(images, params["w1"]) + params["b1"]
    if method in methods_lib.TWO_PROJECTIONS:
        second = torch.bmm(images, params["parallel_w"]) + params["parallel_b"]
        if method == "maxout":
            h = torch.maximum(h, second)
        elif method == "glu":
            h = h * second.sigmoid()
        elif method == "gtu":
            h = h.tanh() * second.sigmoid()
        elif method == "reglu":
            h = h.relu() * second
        else:
            h = F.silu(h) * second
    elif method == "rrelu":
        lower, upper = settings["lower"], settings["upper"]
        slope = (
            torch.rand_like(h) * (upper - lower) + lower
            if training
            else (lower + upper) / 2
        )
        h = torch.where(h >= 0, h, h * slope)
    else:
        h = methods_lib.activate(h, method, params, settings)
    return torch.bmm(h, params["w2"]) + params["b2"]


def parameters(initial, method, settings):
    params = {k: v.clone().requires_grad_() for k, v in initial.items()}
    extra = (
        spatial.extra(SEEDS, grid.DEVICE, method, settings)
        if initial["w1"].ndim == 5
        else methods_lib.extra_parameters(initial, method, settings)
    )
    if params.keys() & extra.keys():
        raise ValueError(f"Method parameters would replace shared weights: {method}")
    params.update(extra)
    return params


@torch.no_grad()
def unfreeze_srelu(params, x, k):
    hidden = torch.cat(
        [
            torch.bmm(batch.expand(len(SEEDS), -1, -1), params["w1"]) + params["b1"]
            for batch in x.split(2048)
        ],
        dim=1,
    )
    values = hidden.sort(dim=1, descending=True).values[:, k - 1 : k]
    if not (values > params["t_left"]).all():
        raise ValueError("SReLU calibration found an unordered threshold")
    params["t_right"].copy_(values)
    for key in ("t_left", "t_right", "a_left", "a_right"):
        params[key].requires_grad_(True)
    return values


def fit(initial, orders, training, method, settings):
    params = parameters(initial, method, settings)
    if method in methods_lib.TWO_PROJECTIONS and "parallel_w" not in params:
        params["parallel_w"] = spatial.bank(
            (784, WIDTH), SEEDS, grid.DEVICE, 500_000
        ).requires_grad_()
        params["parallel_b"] = torch.zeros_like(params["b1"], requires_grad=True)
    if method == "rrelu":
        torch.mps.manual_seed(settings["rng_seed"])
    start = {k: v.detach().clone() for k, v in params.items()}
    optimizer = methods_lib.optimizer(
        [v for k, v in params.items() if not k.startswith(("mean_", "var_"))],
        method,
        settings,
        RATE,
    )
    x, y = training
    trace, rates, extra = [], [], {}
    for epoch, permutation in enumerate(orders):
        if method == "srelu" and epoch == settings["freeze_epochs"]:
            extra["calibrated_threshold"] = unfreeze_srelu(
                params, x, settings["k_largest"]
            ).cpu()
        for idx in permutation.split(grid.BATCH, dim=1):
            if method in methods_lib.SCHEDULES:
                rate = methods_lib.rate_at(len(trace), EPOCHS * 469, method, settings)
                for group in optimizer.param_groups:
                    group["lr"] = rate
                rates.append(rate)
            optimizer.zero_grad(set_to_none=True)
            logits = forward(params, x[idx], method, settings, training=True)
            losses = (
                F.cross_entropy(
                    logits.flatten(0, 1), y[idx].flatten(), reduction="none"
                )
                .reshape(len(SEEDS), -1)
                .mean(1)
            )
            losses.sum().backward()
            optimizer.step()
            trace.append(losses.detach())
    state = {k: v.detach().cpu() for k, v in params.items()}
    loss = torch.stack(trace).cpu()
    if rates:
        extra["rates"] = torch.tensor(rates, dtype=torch.float64)
    if method == "srelu" and not (state["t_left"] < state["t_right"]).all():
        raise ValueError("SReLU learned unordered thresholds")
    if loss.shape != (EPOCHS * 469, len(SEEDS)) or not torch.isfinite(loss).all():
        raise ValueError("Invalid training trace")
    for key, value in state.items():
        if not torch.isfinite(value).all() or (
            not key.startswith(("mean_", "var_"))
            and not (value != start[key].cpu()).flatten(1).any(1).all()
        ):
            raise ValueError(f"Invalid update in {method}/{key}")
    return state, {"loss": loss, **extra}


@torch.inference_mode()
def evaluate(checkpoint, test, method, settings, probabilities):
    params = load_file(checkpoint, device=grid.DEVICE)
    images, labels = test
    logits = torch.cat(
        [
            forward(
                params, x.expand(len(SEEDS), -1, -1), method, settings, training=False
            )
            for x in images.split(grid.EVAL_BATCH)
        ],
        dim=1,
    )
    if (
        logits.shape != (len(SEEDS), 10000, 10)
        or not torch.isfinite(logits).all().item()
    ):
        raise ValueError("Invalid evaluation logits")
    pred = logits.argmax(2)
    return (
        pred.byte().cpu(),
        (pred == labels).sum(1).tolist(),
        logits.softmax(2).cpu() if probabilities else None,
    )


def manifest(root, paper):
    value = json.loads((root / f"{paper}.binding.json").read_text())
    arms = value["methods"]
    if value["paper"] != paper or len(arms) != 2 or arms[0] == arms[1]:
        raise ValueError("Paper or contrast mismatch")
    spatial_run = value.get("architecture") == "small_cnn"
    if value.get("architecture", "one_hidden_mlp") not in (
        "one_hidden_mlp",
        "small_cnn",
    ):
        raise ValueError("Unsupported architecture")
    if "arm_parameters" in value:
        settings = value["arm_parameters"]
        if set(settings) != set(arms) or not (
            set(arms) <= spatial.METHODS
            if spatial_run
            else (
                set(arms) <= methods_lib.ACTIVATIONS
                or set(arms) <= methods_lib.OPTIMIZERS
            )
        ):
            raise ValueError("Invalid arm family")
    else:
        method, params = PAPERS[paper]
        if arms != ["relu", method] or params != value["parameters"]:
            raise ValueError("Pilot contrast mismatch")
        settings = {"relu": {}, method: params}
    for method in arms:
        if spatial_run:
            if settings[method] != spatial.SETTINGS[method]:
                raise ValueError(f"Unsupported spatial parameters: {method}")
        else:
            methods_lib.validate(method, settings[method])
    source = root / f"{paper}.source.json"
    if grid.digest(source) != value["capture_sha256"]:
        raise ValueError("Source capture identity mismatch")
    captured = json.loads(source.read_text())
    blocks = {b["id"]: b["text"] for b in captured["blocks"]}
    if (
        captured["sha256"] != value["source_sha256"]
        or captured["url"]
        not in (
            f"https://arxiv.org/html/{paper}",
            f"https://arxiv.org/html/{paper.split('v')[0]}",
        )
        or hashlib.sha256(captured["body"].encode()).hexdigest() != captured["sha256"]
        or len(value["evidence"]) < 2
        or not all(e["quote"] == blocks[e["source_id"]] for e in value["evidence"])
    ):
        raise ValueError("Source evidence mismatch")
    return {
        "source": value,
        "code": {
            Path(p).name: grid.digest(Path(p))
            for p in (__file__, grid.__file__, methods_lib.__file__, spatial.__file__)
        },
        "assets": grid.FILES,
        "python": sys.version.split()[0],
        "torch": torch.__version__,
        "numpy": np.__version__,
        "device": grid.DEVICE,
        "cpu_fallback": False,
        "fidelity": "adapted_experiment",
        "width": spatial.CHANNELS if spatial_run else WIDTH,
        "architecture": "small_cnn" if spatial_run else "one_hidden_mlp",
        "seeds": list(SEEDS),
        "train": {
            "split": "train",
            "cases": 60000,
            "epochs": EPOCHS,
            "batch": grid.BATCH,
            "augmentation": False,
            "loss": "cross_entropy",
            "updates_per_arm": EPOCHS * 469,
        },
        "eval": {
            "split": "t10k",
            "cases": 10000,
            "batch": grid.EVAL_BATCH,
            "metric": "top1_and_l1_prediction_difference"
            if "smelu" in arms
            else "top1",
            "checkpoint": "final",
        },
        "preprocessing": "float32/255",
        "initialization": "xavier_uniform_zero_bias",
        "arms": {
            m: {
                "parameters": settings[m],
                "lr": settings[m].get("lr", RATE),
                "optimizer": m if m in methods_lib.OPTIMIZERS else "sgd",
                "momentum": grid.MOMENTUM
                if m not in methods_lib.OPTIMIZERS
                or m == "sgd"
                or m in methods_lib.SCHEDULES
                else None,
                "weight_decay": settings[m].get("weight_decay", 0),
            }
            for m in arms
        },
    }


def comparison(root, paper, data, test, replay):
    frozen = manifest(root, paper)
    source = frozen["source"]
    methods = source["methods"]
    settings = {m: arm["parameters"] for m, arm in frozen["arms"].items()}
    probabilities = "smelu" in methods
    dest = root / paper
    if replay:
        record = json.loads((dest / "result.json").read_text())
        if record["manifest"] != frozen or any(
            grid.digest(dest / name) != sha for name, sha in record["files"].items()
        ):
            raise ValueError("Replay artifacts do not match the run")
        raw = load_file(dest / "raw.safetensors")
        for method in methods:
            pred, counts, probs = evaluate(
                dest / f"{method}.safetensors",
                test,
                method,
                settings[method],
                probabilities,
            )
            if (
                not torch.equal(pred, raw[f"{method}.predictions"])
                or counts != record["correct"][method]
                or (
                    probabilities
                    and not torch.equal(probs, raw[f"{method}.probabilities"])
                )
            ):
                raise ValueError(f"Replay discrepancy: {paper}/{method}")
        return {
            "paper": paper,
            "predictions_matched": len(methods) * len(SEEDS) * 10000,
            "result_sha256": grid.digest(dest / "result.json"),
        }

    begin = time.monotonic()
    pending = root / f".{paper}-{time.time_ns()}"
    if dest.exists():
        raise FileExistsError(dest)
    pending.mkdir()
    if frozen["architecture"] == "small_cnn":
        initial = spatial.initialise(SEEDS, grid.DEVICE)
        order = torch.from_numpy(
            np.stack([np.random.default_rng(seed).permutation(60000) for seed in SEEDS])
        ).to(grid.DEVICE)
    else:
        initial, order = grid.initialise(WIDTH, SEEDS)
        if set(methods) <= methods_lib.TWO_PROJECTIONS:
            initial["parallel_w"] = spatial.bank(
                (784, WIDTH), SEEDS, grid.DEVICE, 500_000
            )
            initial["parallel_b"] = torch.zeros_like(initial["b1"])
    next_epoch = torch.from_numpy(
        np.stack(
            [np.random.default_rng([seed, 1]).permutation(60000) for seed in SEEDS]
        )
    ).to(grid.DEVICE)
    orders = torch.stack((order, next_epoch))
    save_file({k: v.cpu() for k, v in initial.items()}, pending / "initial.safetensors")
    raw, correct, timing = {"orders": orders.cpu()}, {}, {}
    for method in methods:
        started = time.monotonic()
        state, history = fit(initial, orders, data, method, settings[method])
        raw.update({f"{method}.{key}": value for key, value in history.items()})
        path = pending / f"{method}.safetensors"
        save_file(state, path)
        raw[f"{method}.predictions"], correct[method], probs = evaluate(
            path, test, method, settings[method], probabilities
        )
        if probabilities:
            raw[f"{method}.probabilities"] = probs
        timing[method] = time.monotonic() - started
    save_file(raw, pending / "raw.safetensors")
    record = {
        "manifest": frozen,
        "correct": correct,
        "arm_seconds": timing,
        "seconds": time.monotonic() - begin,
        "files": {p.name: grid.digest(p) for p in sorted(pending.iterdir())},
    }
    grid.write_json(pending / "result.json", record)
    pending.rename(dest)
    return {"paper": paper, "correct": correct, "seconds": record["seconds"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--replay", action="store_true")
    parser.add_argument("--papers", nargs="+")
    args = parser.parse_args()
    if (
        os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK") != "0"
        or not torch.backends.mps.is_available()
        or torch.get_default_dtype() != torch.float32
    ):
        raise RuntimeError(
            "Physical Metal device and float32 required; no CPU fallback"
        )
    torch.mps.set_per_process_memory_fraction(0.5)
    training = None if args.replay else grid.data("train")
    test = grid.data("t10k")
    papers = args.papers or list(PAPERS)
    if any(re.fullmatch(r"\d{4}\.\d{4,5}v\d+", p) is None for p in papers) or len(
        {p.split("v")[0] for p in papers}
    ) != len(papers):
        parser.error("Require unique, versioned arXiv paper IDs")
    for paper in papers:
        manifest(args.root, paper)
    failures = 0
    for paper in papers:
        try:
            result = comparison(args.root, paper, training, test, args.replay)
        except (ValueError, RuntimeError, OSError) as error:
            failures += 1
            result = {"paper": paper, "failure": str(error)}
        print(json.dumps(result, allow_nan=False), flush=True)
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
