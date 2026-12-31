"""Paper-bound spatial interventions on a common small CNN, with isolated seed lanes."""

import torch
from torch.nn import functional as F

from .paper_methods import activate

CHANNELS = 8
GRID = 14
SETTINGS = {
    "relu": {},
    "frelu": {"kernel": 3},
    "se": {"reduction": 4},
    "eca": {"kernel": 3},
    "cbam": {"reduction": 4, "spatial_kernel": 7},
    "coordinate": {"reduction": 4},
    "triplet": {"kernel": 7},
    "lska": {"short_kernel": 3, "long_kernel": 3, "dilation": 2},
    "pfca": {"variance_floor": 1e-4},
    "gcu": {},
    "gelu": {},
    "tanhexp": {},
    "norm_relu": {},
    "hand": {"initial_sigma": 1.0, "initial_weight": 1 / CHANNELS},
}
METHODS = frozenset(SETTINGS)


def bank(shape, seeds, device, salt):
    out = []
    for seed in seeds:
        torch.mps.manual_seed(seed + salt)
        matrix = torch.empty(shape, device=device)
        torch.nn.init.xavier_uniform_(matrix)
        out.append(matrix)
    return torch.stack(out)


def zeros(seeds, *size, device):
    return torch.zeros((len(seeds), *size), device=device)


def initialise(seeds, device):
    dim = CHANNELS * (GRID // 2) ** 2
    return {
        "w1": bank((CHANNELS, 1, 3, 3), seeds, device, 0),
        "b1": zeros(seeds, CHANNELS, device=device),
        "w2": bank((dim, 10), seeds, device, 10_000),
        "b2": zeros(seeds, 1, 10, device=device),
    }


def extra(seeds, device, method, settings):
    p = {}

    def weight(name, *shape):
        p[name] = bank(shape, seeds, device, 20_000 + 10_000 * len(p)).requires_grad_()

    def bn(name, channels, *, affine=True):
        template = zeros(seeds, channels, device=device)
        p[f"mean_{name}"] = template.clone()
        p[f"var_{name}"] = torch.ones_like(template)
        if affine:
            p[f"gamma_{name}"] = torch.ones_like(template, requires_grad=True)
            p[f"offset_{name}"] = template.clone().requires_grad_()

    c = CHANNELS
    if method in ("norm_relu", "hand"):
        bn("input", c, affine=False)
    if method == "hand":
        for key in ("sigma", "weight"):
            p[f"sqrt_{key}"] = torch.full(
                (len(seeds), 1, 1, 1),
                settings[f"initial_{key}"] ** 0.5,
                device=device,
                requires_grad=True,
            )
    if method == "frelu":
        k = settings["kernel"]
        weight("funnel", c, 1, k, k)
        bn("funnel", c)
    if method in ("se", "cbam", "coordinate"):
        mid = c // settings["reduction"]
        weight("squeeze", mid, c, 1, 1)
        weight("excite", c, mid, 1, 1)
        if method == "coordinate":
            weight("excite_w", c, mid, 1, 1)
            bn("coordinate", mid)
    if method == "eca":
        weight("eca", 1, 1, settings["kernel"])
    if method == "cbam":
        k = settings["spatial_kernel"]
        weight("spatial", 1, 2, k, k)
    if method == "triplet":
        k = settings["kernel"]
        for i in range(3):
            name = f"triplet{i}"
            weight(name, 1, 2, k, k)
            bn(name, 1)
    if method == "lska":
        for prefix, k in (
            ("local", settings["short_kernel"]),
            ("dilated", settings["long_kernel"]),
        ):
            weight(f"{prefix}_h", c, 1, k, 1)
            weight(f"{prefix}_w", c, 1, 1, k)
        weight("point", c, c, 1, 1)
    return p


def conv(x, w, *, bias=None, padding=0, dilation=1, depth=False):
    lanes, outputs = w.shape[:2]
    return F.conv2d(
        x,
        w.flatten(0, 1),
        None if bias is None else bias.flatten(),
        padding=padding,
        dilation=dilation,
        groups=lanes * outputs if depth else lanes,
    )


def norm(x, p, key, training):
    mean, var = (p[f"{prefix}_{key}"].flatten() for prefix in ("mean", "var"))
    gamma, offset = (p.get(f"{prefix}_{key}") for prefix in ("gamma", "offset"))
    return F.batch_norm(
        x,
        mean,
        var,
        gamma.flatten() if gamma is not None else None,
        offset.flatten() if offset is not None else None,
        training=training,
        momentum=0.1,
        eps=1e-5,
    )


def pool_stats(x):
    return torch.stack((x.mean(2), x.amax(2)), dim=2).flatten(1, 2)


def gate_features(x, p, method, cfg, training):
    b, n, c, h, w = x.shape
    if method == "relu":
        return x
    if method == "pfca":
        descriptor = x.mean((3, 4), keepdim=True)
        residual = (descriptor - descriptor.mean(2, keepdim=True)).square()
        denom = residual.mean(2, keepdim=True) + cfg["variance_floor"]
        return x * (0.5 + residual / (4 * denom)).sigmoid()
    if method in ("se", "cbam"):
        mean = x.mean((3, 4)).reshape(b, n * c, 1, 1)

        def mlp(z):
            return conv(conv(z, p["squeeze"]).relu(), p["excite"])

        g = mlp(mean)
        if method == "cbam":
            g = g + mlp(x.amax((3, 4)).reshape(b, n * c, 1, 1))
        x = x * g.sigmoid().reshape(b, n, c, 1, 1)
        if method == "cbam":
            spatial = conv(
                pool_stats(x), p["spatial"], padding=cfg["spatial_kernel"] // 2
            )
            x = x * spatial.sigmoid().unsqueeze(2)
        return x
    if method == "eca":
        z = F.conv1d(
            x.mean((3, 4)), p["eca"].flatten(0, 1), padding=cfg["kernel"] // 2, groups=n
        )
        return x * z.sigmoid().unsqueeze(-1).unsqueeze(-1)
    if method == "coordinate":
        along_h = x.mean(4).reshape(b, n * c, h, 1)
        along_w = x.mean(3).reshape(b, n * c, w, 1)
        shared = conv(torch.cat((along_h, along_w), dim=2), p["squeeze"])
        shared = F.hardswish(norm(shared, p, "coordinate", training))
        proj_h, proj_w = shared.split((h, w), dim=2)
        gh = conv(proj_h, p["excite"]).sigmoid().reshape(b, n, c, h, 1)
        gw = conv(proj_w, p["excite_w"]).sigmoid().reshape(b, n, c, 1, w)
        return x * gh * gw
    if method == "triplet":
        arms = []
        for i, axis in enumerate((2, 3, 4)):
            rotated = x.transpose(2, axis)
            name = f"triplet{i}"
            mask = conv(pool_stats(rotated), p[name], padding=cfg["kernel"] // 2)
            mask = norm(mask, p, name, training).sigmoid().unsqueeze(2)
            arms.append((rotated * mask).transpose(2, axis))
        return sum(arms) / 3
    if method == "lska":
        z = x.flatten(1, 2)
        for prefix, k, d in (
            ("local", cfg["short_kernel"], 1),
            ("dilated", cfg["long_kernel"], cfg["dilation"]),
        ):
            half = k // 2 * d
            z = conv(z, p[f"{prefix}_h"], padding=(half, 0), dilation=d, depth=True)
            z = conv(z, p[f"{prefix}_w"], padding=(0, half), dilation=d, depth=True)
        return x * conv(z, p["point"]).reshape(b, n, c, h, w)
    raise ValueError(method)


def forward(p, images, method, cfg, training):
    lanes, batch = images.shape[:2]
    image = images.view(lanes, batch, 28, 28).transpose(0, 1).contiguous()
    image = F.avg_pool2d(image, 2)
    features = conv(image, p["w1"], bias=p["b1"], padding=1)
    shape = (batch, lanes, CHANNELS, GRID, GRID)
    if method == "frelu":
        condition = conv(features, p["funnel"], padding=cfg["kernel"] // 2, depth=True)
        features = torch.maximum(features, norm(condition, p, "funnel", training))
    elif method in ("gcu", "gelu", "tanhexp"):
        features = activate(features, method, p, cfg)
    elif method in ("norm_relu", "hand"):
        features = norm(features, p, "input", training).relu()
        if method == "hand":
            y = features.reshape(shape).square()
            sigma = p["sqrt_sigma"].square()
            weight = p["sqrt_weight"].square()
            features = (y / (sigma + weight * y.sum(2, keepdim=True))).flatten(1, 2)
    else:
        features = gate_features(
            features.relu().reshape(shape), p, method, cfg, training
        ).flatten(1, 2)
    pooled = F.avg_pool2d(features, 2).reshape(batch, lanes, -1).transpose(0, 1)
    return torch.bmm(pooled, p["w2"]) + p["b2"]
