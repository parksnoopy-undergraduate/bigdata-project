"""Fixed MNIST activation screen. No generated modules, URLs or executable plan fields."""

import argparse
import gzip
import hashlib
import itertools
import json
import math
import os
import struct
import sys
import time
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file, save_file

FILES = {
    "train-images-idx3-ubyte.gz": "440fcabf73cc546fa21475e81ea370265605f56be210a4024d2ca8f203523609",
    "train-labels-idx1-ubyte.gz": "3552534a0a558bbed6aed32b30c495cca23d567ec52cac8be1a0730e8010255c",
    "t10k-images-idx3-ubyte.gz": "8d422c7b0a1c1c79245a5bcf07fe86e33eeafee792b84584aec276f5a2dbc4e6",
    "t10k-labels-idx1-ubyte.gz": "f7ae60f92e00ec6debd23a6088c31dbd2371eca3ffa0defaefb259924204aec6",
}
PAPERS = {
    "2407.01012v3": ("swish", "swish-t-c"),
    "1606.08415v5": ("relu", "gelu"),
}
WIDTHS = (32, 64, 96, 128, 160)
RATES = (0.005, 0.01, 0.02, 0.04, 0.08)
LANES = 20
BATCH = 128
EVAL_BATCH = 512
MOMENTUM = 0.9
DEVICE = "mps"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path, value):
    with path.open("x") as output:
        json.dump(value, output, indent=2, allow_nan=False)
        output.write("\n")


def data(split):
    count = 60000 if split == "train" else 10000
    arrays = []
    for kind, header in (
        ("images-idx3", (2051, count, 28, 28)),
        ("labels-idx1", (2049, count)),
    ):
        path = Path("data", f"{split}-{kind}-ubyte.gz")
        if digest(path) != FILES[path.name]:
            raise ValueError(f"Asset identity mismatch: {path.name}")
        raw = gzip.decompress(path.read_bytes())
        prefix = struct.pack(f">{len(header)}I", *header)
        if not raw.startswith(prefix):
            raise ValueError("Invalid IDX header")
        arrays.append(np.frombuffer(raw, np.uint8, offset=len(prefix)).copy())
    pixels = torch.from_numpy(arrays[0].reshape(count, 784)).to(DEVICE)
    labels = torch.from_numpy(arrays[1].reshape(count)).to(DEVICE)
    return pixels.float().div_(255), labels.long()


def initialise(width, seeds):
    # Each seed owns an independent network and shuffle. Both arms clone it.
    layers = {"w1": [], "w2": []}
    orders = []
    for seed in seeds:
        torch.mps.manual_seed(seed)
        for key, fan_in, fan_out in (("w1", 784, width), ("w2", width, 10)):
            bound = math.sqrt(6 / (fan_in + fan_out))
            weight = torch.empty((fan_in, fan_out), device=DEVICE)
            layers[key].append(weight.uniform_(-bound, bound))
        orders.append(np.random.default_rng(seed).permutation(60000))
    initial = {key: torch.stack(values) for key, values in layers.items()}
    initial["b1"] = torch.zeros((len(seeds), 1, width), device=DEVICE)
    initial["b2"] = torch.zeros((len(seeds), 1, 10), device=DEVICE)
    return initial, torch.from_numpy(np.stack(orders)).to(DEVICE)


def forward(params, x, method, settings):
    h = torch.bmm(x, params["w1"]) + params["b1"]
    if method == "gelu":
        h = torch.nn.functional.gelu(h, approximate="none")
    elif method == "relu":
        h = h.relu()
    elif method in ("swish", "swish-t-c"):
        beta = params["beta"]
        gate = torch.sigmoid(beta * h)
        if method == "swish":
            h = h * gate
        else:
            alpha = settings["alpha"]
            h = gate * (h + 2 * alpha / beta) - alpha / beta
    else:
        raise ValueError("Unknown activation")
    return torch.bmm(h, params["w2"]) + params["b2"]


def train(initial, order, train_data, method, rate, settings):
    images, labels = train_data
    params = {key: value.clone().requires_grad_() for key, value in initial.items()}
    if method in ("swish", "swish-t-c"):
        params["beta"] = torch.full(
            (len(order), 1, 1),
            float(settings["beta"]),
            device=DEVICE,
            requires_grad=True,
        )
    velocity = {key: torch.zeros_like(value) for key, value in params.items()}
    losses = []
    beta_steps = []
    for indices in order.split(BATCH, 1):
        if "beta" in params:
            beta_steps.append(params["beta"].detach().clone())
        logits = forward(params, images[indices], method, settings)
        loss = (
            torch.nn.functional.cross_entropy(
                logits.flatten(0, 1), labels[indices].flatten(), reduction="none"
            )
            .view(len(order), -1)
            .mean(1)
        )
        losses.append(loss.detach())
        # Sum per-network means: no gradient averaging between separate trials.
        loss.sum().backward()
        with torch.no_grad():
            for key, weight in params.items():
                velocity[key].mul_(MOMENTUM).add_(weight.grad)
                weight.add_(velocity[key], alpha=-rate)
                weight.grad = None
    trace = torch.stack(losses)
    if not torch.isfinite(trace).all().item():
        raise ValueError("Non-finite training loss")
    if not ((params["w1"] != initial["w1"]).flatten(1).any(1)).all().item():
        raise ValueError("Missing GPU update")
    history = {"loss": trace.cpu()}
    if beta_steps:
        beta_steps.append(params["beta"].detach())
        beta = torch.stack(beta_steps).flatten(1).cpu()
        if not torch.isfinite(beta).all() or (
            method == "swish-t-c" and (beta == 0).any()
        ):
            raise ValueError("Invalid beta trajectory")
        history["beta"] = beta
    return {key: value.detach().cpu() for key, value in params.items()}, history


@torch.inference_mode()
def evaluate(checkpoint, method, test_data, settings):
    images, labels = test_data
    params = load_file(checkpoint, device=DEVICE)
    outputs = []
    for batch in images.split(EVAL_BATCH):
        outputs.append(
            forward(params, batch.expand(len(params["w1"]), -1, -1), method, settings)
        )
    logits = torch.cat(outputs, dim=1)
    if not torch.isfinite(logits).all().item():
        raise ValueError("Non-finite evaluation logits")
    predictions = logits.argmax(2)
    correct = (predictions == labels).sum(1).tolist()
    return predictions.byte().cpu(), correct


def cell(root, binding, width, rate, train_data, test_data, manifest, seeds, replay):
    dst = root / f"w{width}-lr{rate}"
    if replay or dst.exists():
        saved = json.loads((dst / "result.json").read_text())
        files = {
            f"{name}.safetensors" for name in ["initial", "raw", *binding["methods"]]
        }
        if (
            saved["manifest"] != manifest
            or saved["seeds"] != seeds
            or (saved["width"], saved["lr"], saved["test_cases"])
            != (width, rate, 10000)
            or set(saved["files"]) != files
            or any(digest(dst / name) != saved["files"][name] for name in files)
        ):
            raise ValueError("Refusing to reuse an inconsistent cell")
        if replay:
            raw = load_file(dst / "raw.safetensors")
            for method in binding["methods"]:
                pred, scores = evaluate(
                    dst / f"{method}.safetensors",
                    method,
                    test_data,
                    binding["settings"],
                )
                if (
                    not torch.equal(pred, raw[f"{method}.predictions"])
                    or scores != saved["correct"][method]
                ):
                    raise ValueError(f"Checkpoint replay mismatch: {dst}/{method}")
                print(
                    json.dumps(
                        {
                            "cell": str(dst),
                            "method": method,
                            "predictions": pred.numel(),
                            "result_sha256": digest(dst / "result.json"),
                        }
                    ),
                    flush=True,
                )
        return
    start = time.monotonic()
    tmp = root / f".{dst.name}-{time.time_ns()}"
    tmp.mkdir()
    initial, order = initialise(width, seeds)
    save_file({k: v.cpu() for k, v in initial.items()}, tmp / "initial.safetensors")
    raw = {"order": order.cpu()}
    scores = {}
    for method in binding["methods"]:
        params, history = train(
            initial, order, train_data, method, rate, binding["settings"]
        )
        if history["loss"].shape != (469, LANES):
            raise ValueError("Wrong number of training updates")
        checkpoint = tmp / f"{method}.safetensors"
        save_file(params, checkpoint)
        raw.update({f"{method}.{key}": value for key, value in history.items()})
        raw[f"{method}.predictions"], scores[method] = evaluate(
            checkpoint, method, test_data, binding["settings"]
        )
    torch.mps.synchronize()
    save_file(raw, tmp / "raw.safetensors")
    result = {
        "manifest": manifest,
        "width": width,
        "lr": rate,
        "seeds": seeds,
        "correct": scores,
        "test_cases": len(test_data[1]),
        "seconds": time.monotonic() - start,
        "files": {path.name: digest(path) for path in sorted(tmp.iterdir())},
    }
    write_json(tmp / "result.json", result)
    tmp.rename(dst)
    print(dst, len(seeds), round(result["seconds"], 2), "seconds", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paper", choices=[*PAPERS, "both"])
    parser.add_argument(
        "--seed-start",
        type=int,
        nargs="+",
        choices=range(100, 300, LANES),
        default=[100],
    )
    parser.add_argument(
        "--replay", action="store_true", help="Evaluate existing checkpoints only"
    )
    parser.add_argument(
        "--pilot", action="store_true", help="Stop after the first cell"
    )
    args = parser.parse_args()
    if len(set(args.seed_start)) != len(args.seed_start):
        parser.error("Duplicate seed block")
    if (
        os.environ.get("PYTORCH_ENABLE_MPS_FALLBACK") != "0"
        or not torch.backends.mps.is_available()
        or torch.get_default_dtype() != torch.float32
    ):
        raise RuntimeError("Float32 Metal GPU required; no CPU fallback")
    torch.mps.set_per_process_memory_fraction(0.5)
    train_data = None if args.replay else data("train")
    test_data = data("t10k")
    papers = PAPERS if args.paper == "both" else [args.paper]
    for start, paper in itertools.product(args.seed_start, papers):
        run_block(paper, start, train_data, test_data, args.pilot, args.replay)


def run_block(paper, start, train_data, test_data, pilot, replay):
    binding = json.loads(Path(f"{paper}.json").read_text())
    if binding["paper"] != paper or binding["methods"] != list(PAPERS[paper]):
        raise ValueError("Source comparison mismatch")
    expected = (
        {"beta": 1, "alpha": 0.1} if paper == "2407.01012v3" else {"mu": 0, "sigma": 1}
    )
    if binding["settings"] != expected:
        raise ValueError("Unsupported activation parameters")
    if not binding["evidence"] or not binding["session"] or not binding["paper_sha256"]:
        raise ValueError("Missing DSH extraction")
    seeds = list(range(start, start + LANES))
    root = Path("results")
    if start != 100:
        root = root / f"seeds-{start}"
    root = root / paper
    if not replay:
        root.mkdir(parents=True, exist_ok=True)
    metadata = {
        "source": binding,
        "code": digest(Path(__file__)),
        "assets": FILES,
        "torch": torch.__version__,
        "python": sys.version.split()[0],
        "numpy": np.__version__,
        "device": DEVICE,
        "cpu_fallback": False,
        "fidelity": "adapted_experiment",
        "widths": list(WIDTHS),
        "rates": list(RATES),
        "seeds": seeds,
        "epochs": 1,
        "batch": BATCH,
        "momentum": MOMENTUM,
        "train": {
            "split": "train",
            "cases": 60000,
            "optimizer": "SGD",
            "weight_decay": 0,
            "loss": "cross_entropy",
            "schedule": "constant",
            "updates": 469,
        },
        "evaluation": {
            "split": "t10k",
            "cases": 10000,
            "batch": EVAL_BATCH,
            "metric": "top1",
            "checkpoint": "final",
        },
        "pixels": "float32/255",
    }
    path = root / "manifest.json"
    if not replay and not path.exists():
        write_json(path, metadata)
    if json.loads(path.read_text()) != metadata:
        raise ValueError("Protocol changed: start a separate results directory")
    for width, rate in itertools.product(WIDTHS, RATES):
        cell(
            root,
            binding,
            width,
            rate,
            train_data,
            test_data,
            digest(path),
            seeds,
            replay,
        )
        if pilot:
            break


if __name__ == "__main__":
    main()
