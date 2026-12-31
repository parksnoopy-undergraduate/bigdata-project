"""Reviewed interventions for controlled paper comparisons; no executable input fields."""

import math

import torch
from torch.nn import functional as F

ACTIVATIONS = frozenset(
    {
        "relu",
        "prelu",
        "elu",
        "mish",
        "lisht",
        "tanhexp",
        "serf",
        "eis2",
        "erfact",
        "selu",
        "swish",
        "hard_swish",
        "squared_relu",
        "starrelu",
        "iglu",
        "acon_c",
        "smu",
        "talu",
        "tangma",
        "dsilu",
        "srs",
        "smelu",
        "gelu",
        "isrlu",
        "hypersinh",
        "polu",
        "xatlu",
        "sqish",
        "apl",
        "pau",
        "scaled_relu",
        "leaky_relu",
        "srelu",
        "sau",
        "gcu",
        "maxout",
        "glu",
        "gtu",
        "reglu",
        "swiglu",
        "rrelu",
        "aglu",
        "opau",
    }
)
OPTIMIZERS = frozenset(
    {"adamw", "lion", "sgd", "adadelta", "adabelief", "sgdr", "onecycle", "clr"}
)
SCHEDULES = frozenset({"sgdr", "onecycle", "clr"})
TWO_PROJECTIONS = frozenset({"maxout", "glu", "gtu", "reglu", "swiglu"})
TRAINABLE = {
    "prelu": {"initial_slope": ("slope", True)},
    "erfact": {"alpha": ("alpha", False), "beta": ("beta", False)},
    "swish": {"beta": ("beta", True)},
    "starrelu": {"scale": ("scale", False), "bias": ("offset", False)},
    "acon_c": {"beta": ("beta", True), "p1": ("p1", True), "p2": ("p2", True)},
    "smu": {"mu": ("mu", False)},
    "talu": {"alpha": ("alpha", False)},
    "tangma": {"alpha": ("alpha", False), "gamma": ("gamma", False)},
    "xatlu": {"alpha": ("alpha", False)},
    "apl": {"a": ("hinge_scale", True), "b": ("hinge_shift", True)},
    "pau": {
        key: (f"pau_{key}", False)
        for key in [*(f"a{i}" for i in range(6)), *(f"b{i}" for i in range(1, 5))]
    },
    "opau": {
        key: (f"opau_{key}", False)
        for key in [*(f"c{i}" for i in range(6)), *(f"d{i}" for i in range(1, 5))]
    },
    "aglu": {"kappa": ("kappa", False), "lambda": ("log_lambda", False)},
    "scaled_relu": {"scale": ("scale", False)},
    "sau": {"alpha": ("alpha", False)},
    "srs": {"alpha": ("log_alpha", False), "beta": ("logit_beta_ratio", False)},
    "srelu": {
        "right": ("t_right", True),
        "right_slope": ("a_right", True),
        "left": ("t_left", True),
        "left_slope": ("a_left", True),
    },
}
CONSTANTS = {
    "elu": {"alpha"},
    "iglu": {"sigma"},
    "smu": {"alpha"},
    "smelu": {"beta"},
    "isrlu": {"alpha"},
    "polu": {"power"},
    "sqish": {"a", "beta", "gamma"},
    "leaky_relu": {"negative_slope"},
    "srelu": {"freeze_epochs", "k_largest"},
    "rrelu": {"lower", "upper", "rng_seed"},
    "sau": {"n"},
}


def validate(method, values):
    needed = set(TRAINABLE.get(method, {})) | CONSTANTS.get(method, set())
    if method in OPTIMIZERS:
        needed = {"lr"}
        if method in ("adamw", "lion"):
            needed |= {"beta1", "beta2", "weight_decay"}
        if method == "adadelta":
            needed |= {"rho", "eps"}
        if method == "adabelief":
            needed |= {"beta1", "beta2", "eps"}
        if method == "sgdr":
            needed |= {"min_lr", "cycle_steps"}
        if method == "onecycle":
            needed |= {"max_lr", "end_lr", "ramp_steps"}
        if method == "clr":
            needed |= {"max_lr", "half_steps"}
    if method not in ACTIVATIONS | OPTIMIZERS or set(values) != needed:
        raise ValueError(f"Unknown method or parameters: {method}")
    if any(
        type(v) not in (float, int) or not math.isfinite(v) for v in values.values()
    ):
        raise ValueError(f"Invalid method parameter: {method}")
    if method in OPTIMIZERS and not 0 < values["lr"] <= 1:
        raise ValueError("Invalid learning rate")
    if method == "adabelief" and not (
        0 <= values["beta1"] < 1 and 0 <= values["beta2"] < 1 and values["eps"] > 0
    ):
        raise ValueError("Invalid AdaBelief parameters")
    if method == "aglu" and values["lambda"] <= 0:
        raise ValueError("AGLU requires positive lambda")
    if method == "srs" and not 0 < values["beta"] < math.e * values["alpha"]:
        raise ValueError("SRS denominator may have a root")
    if method == "smelu" and values["beta"] <= 0:
        raise ValueError("SmeLU requires positive beta")
    if method == "rrelu" and not (
        0 <= values["lower"] < values["upper"] < 1
        and type(values["rng_seed"]) is int
        and 0 < values["rng_seed"] < 2**32
    ):
        raise ValueError("Invalid randomized rectifier bounds")
    if method == "sau" and values["n"] <= 0:
        raise ValueError("SAU requires positive n")
    if method == "clr" and not (
        type(values["half_steps"]) is int
        and 1 <= values["half_steps"] <= 469
        and values["lr"] < values["max_lr"] <= 1
    ):
        raise ValueError("Invalid half-cycle")
    if method == "sqish" and (values["beta"] <= 0 or values["gamma"] <= 0):
        raise ValueError("Sqish requires positive beta and gamma")
    if method == "srelu" and not (
        values["freeze_epochs"] == 1
        and type(values["k_largest"]) is int
        and 1 <= values["k_largest"] <= 30000
    ):
        raise ValueError("Invalid bounded SReLU schedule")
    if method == "sgdr" and not (
        type(values["cycle_steps"]) is int
        and 2 <= values["cycle_steps"] <= 469
        and 0 <= values["min_lr"] < values["lr"]
    ):
        raise ValueError("Invalid cosine cycle")
    if method == "onecycle" and not (
        type(values["ramp_steps"]) is int
        and 1 <= values["ramp_steps"] < 469
        and 0 < values["end_lr"] < values["lr"] < values["max_lr"] <= 1
    ):
        raise ValueError("Invalid one-cycle settings")


def extra_parameters(initial, method, settings):
    values = settings
    if method == "aglu":
        values = {**settings, "lambda": math.log(settings["lambda"])}
    if method == "srs":
        a = settings["alpha"]
        ratio = settings["beta"] / (math.e * a)
        values = {"alpha": math.log(a), "beta": math.log(ratio / (1 - ratio))}
    return {
        name: torch.full_like(
            initial["b1"] if channelwise else initial["b1"][..., :1],
            values[key],
            requires_grad=method != "srelu",
        )
        for key, (name, channelwise) in TRAINABLE.get(method, {}).items()
    }


def activate(x, method, p, c):
    if method == "relu" or method in OPTIMIZERS:
        return x.relu()
    if method == "prelu":
        return torch.where(x > 0, x, p["slope"] * x)
    if method == "elu":
        return F.elu(x, alpha=c["alpha"])
    if method == "mish":
        return F.mish(x)
    if method == "gelu":
        return F.gelu(x, approximate="none")
    if method == "lisht":
        return x * x.tanh()
    if method == "tanhexp":
        return x * x.clamp_max(16).exp().tanh()
    if method == "serf":
        return x * torch.erf(F.softplus(x))
    if method == "eis2":
        return x * F.softplus(x) * (1 + x.square()).rsqrt()
    if method == "erfact":
        return x * torch.erf(p["alpha"] * (p["beta"] * x).clamp_max(30).exp())
    if method == "selu":
        return F.selu(x)
    if method == "swish":
        return x * (p["beta"] * x).sigmoid()
    if method == "hard_swish":
        return x * (x + 3).clamp(0, 6) / 6
    if method == "squared_relu":
        return x.relu().square()
    if method == "starrelu":
        return p["scale"] * x.relu().square() + p["offset"]
    if method == "iglu":
        return x * (0.5 + (c["sigma"] * x).atan() / math.pi)
    if method == "acon_c":
        diff = (p["p1"] - p["p2"]) * x
        return diff * (p["beta"] * diff).sigmoid() + p["p2"] * x
    if method == "smu":
        alpha = c["alpha"]
        return (
            x * ((1 + alpha) + (1 - alpha) * torch.erf(p["mu"] * (1 - alpha) * x)) / 2
        )
    if method == "talu":
        return torch.where(x > 0, x, p["alpha"] * x.tanh())
    if method == "tangma":
        return x * ((x + p["alpha"]).tanh() + p["gamma"])
    if method == "dsilu":
        gate = x.sigmoid()
        return gate * (1 + x * (1 - gate))
    if method == "srs":
        alpha = p["log_alpha"].exp()
        beta = math.e * alpha * p["logit_beta_ratio"].sigmoid()
        z = (x / beta).clamp_max(0).exp()
        # Use separate denominator scalings to avoid exp overflow in the negative tail.
        num = torch.where(x < 0, x * z, x)
        den = torch.where(
            x < 0,
            1 + x * z / alpha,
            x / alpha + (-x / beta).clamp_max(0).exp(),
        )
        return num / den
    if method == "smelu":
        b = c["beta"]
        return torch.where(x >= b, x, (x + b).clamp_min(0).square() / (4 * b))
    if method == "isrlu":
        return torch.where(x < 0, x * (1 + c["alpha"] * x.square()).rsqrt(), x)
    if method == "hypersinh":
        return torch.where(x > 0, x.clamp_min(0).sinh() / 3, x.clamp_max(0).pow(3) / 4)
    if method == "polu":
        return x.relu() + torch.expm1(-c["power"] * torch.log1p(-x.clamp_max(0)))
    if method == "xatlu":
        return x * (0.5 + (1 + 2 * p["alpha"]) * x.atan() / math.pi)
    if method == "sqish":
        d = (1 - c["a"]) * x
        ratio = -(2 * c["gamma"] * d - math.log(c["beta"]))
        return c["a"] * x + d * (-0.5 * F.softplus(ratio)).exp()
    if method == "apl":
        return x.relu() + p["hinge_scale"] * (p["hinge_shift"] - x).relu()
    if method == "pau":
        num = p["pau_a5"]
        den = p["pau_b4"]
        for i in range(4, -1, -1):
            num = num * x + p[f"pau_a{i}"]
        for i in range(3, 0, -1):
            den = den * x + p[f"pau_b{i}"]
        return num / (1 + (den * x).abs())
    if method == "scaled_relu":
        return p["scale"] * x.relu()
    if method == "leaky_relu":
        return F.leaky_relu(x, negative_slope=c["negative_slope"])
    if method == "srelu":
        left, right = p["t_left"], p["t_right"]
        return torch.where(
            x >= right,
            right + p["a_right"] * (x - right),
            torch.where(x <= left, left + p["a_left"] * (x - left), x),
        )
    if method == "sau":
        n, alpha = c["n"], p["alpha"]
        z = n * x
        return (-0.5 * z.square()).exp() / (n * math.sqrt(2 * math.pi)) + 0.5 * x * (
            1 + alpha + (1 - alpha) * torch.erf(z / math.sqrt(2))
        )
    if method == "gcu":
        return x * x.cos()
    if method == "aglu":
        log_lambda = p["log_lambda"]
        return (
            x * (-F.softplus(log_lambda - p["kappa"] * x) * (-log_lambda).exp()).exp()
        )
    if method == "opau":
        basis = [torch.ones_like(x), x]
        for _ in range(4):
            basis.append(2 * x * basis[-1] - basis[-2])
        numerator = sum(p[f"opau_c{i}"] * v for i, v in enumerate(basis))
        denominator = 1 + sum((p[f"opau_d{i}"] * basis[i]).abs() for i in range(1, 5))
        return numerator / denominator
    raise ValueError(f"Unsupported method: {method}")


class Lion(torch.optim.Optimizer):
    def __init__(self, params, lr, beta1, beta2, weight_decay):
        super().__init__(
            params,
            {"lr": lr, "beta1": beta1, "beta2": beta2, "weight_decay": weight_decay},
        )

    @torch.no_grad()
    def step(self, closure=None):
        if closure is not None:
            raise ValueError("Lion does not accept a closure in this runner")
        for group in self.param_groups:
            for p in group["params"]:
                g = p.grad
                if g is None:
                    raise RuntimeError("Missing gradient")
                state = self.state[p]
                if "momentum" not in state:
                    state["momentum"] = torch.zeros_like(p)
                m = state["momentum"]
                p.mul_(1 - group["lr"] * group["weight_decay"])
                p.add_(torch.lerp(g, m, group["beta1"]).sign(), alpha=-group["lr"])
                m.lerp_(g, 1 - group["beta2"])


class AdaBelief(torch.optim.Optimizer):
    def __init__(self, params, lr, beta1, beta2, eps):
        super().__init__(params, {"lr": lr, "beta1": beta1, "beta2": beta2, "eps": eps})

    @torch.no_grad()
    def step(self, closure=None):
        if closure is not None:
            raise ValueError("AdaBelief does not accept a closure in this runner")
        for group in self.param_groups:
            b1, b2, eps = (group[k] for k in ("beta1", "beta2", "eps"))
            for p in group["params"]:
                if p.grad is None:
                    raise RuntimeError("Missing gradient")
                state = self.state[p]
                if not state:
                    state.update(t=0, m=torch.zeros_like(p), s=torch.zeros_like(p))
                state["t"] += 1
                t, m, s = (state[k] for k in ("t", "m", "s"))
                m.lerp_(p.grad, 1 - b1)
                s.lerp_((p.grad - m).square(), 1 - b2)
                den = ((s + eps) / (1 - b2**t)).sqrt().add_(eps)
                p.addcdiv_(m, den, value=-group["lr"] / (1 - b1**t))


def optimizer(params, method, s, rate):
    if method == "adabelief":
        return AdaBelief(params, **s)
    if method == "adadelta":
        return torch.optim.Adadelta(
            params,
            lr=s["lr"],
            rho=s["rho"],
            eps=s["eps"],
            weight_decay=0,
            foreach=False,
        )
    if method == "adamw":
        return torch.optim.AdamW(
            params,
            lr=s["lr"],
            betas=(s["beta1"], s["beta2"]),
            eps=1e-8,
            weight_decay=s["weight_decay"],
            foreach=False,
            fused=False,
        )
    if method == "lion":
        return Lion(params, **s)
    return torch.optim.SGD(
        params,
        lr=s["lr"] if method in OPTIMIZERS else rate,
        momentum=0.9,
        weight_decay=0,
        foreach=False,
    )


def rate_at(step, total, method, s):
    if method == "clr":
        half = s["half_steps"]
        phase = step % (2 * half)
        return s["lr"] + (s["max_lr"] - s["lr"]) * min(phase, 2 * half - phase) / half
    if method == "sgdr":
        phase = step % s["cycle_steps"] / s["cycle_steps"]
        return (
            s["min_lr"] + (s["lr"] - s["min_lr"]) * (1 + math.cos(math.pi * phase)) / 2
        )
    if method == "onecycle":
        ramp = s["ramp_steps"]
        if step <= ramp:
            return s["lr"] + (s["max_lr"] - s["lr"]) * step / ramp
        if step <= 2 * ramp:
            return s["max_lr"] + (s["lr"] - s["max_lr"]) * (step - ramp) / ramp
        return s["lr"] + (s["end_lr"] - s["lr"]) * (step - 2 * ramp) / (
            total - 1 - 2 * ramp
        )
    raise ValueError(f"No schedule: {method}")
