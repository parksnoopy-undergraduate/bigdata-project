"""Fixed isolated worker. Methods never receive references or evaluator authority."""
from __future__ import annotations

import ast
import contextlib
import ctypes
import errno
import hashlib
import importlib.util
import json
import random
import sys
from pathlib import Path


def load_module(name: str, path: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ValueError("Module is unavailable")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def emit(value):
    print(json.dumps(value, allow_nan=False, separators=(",", ":")))


def prohibit_external_execution():
    """Apply a kernel filter before importing any generated Python module."""
    library = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    library.seccomp_init.argtypes = [ctypes.c_uint32]
    library.seccomp_init.restype = ctypes.c_void_p
    library.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    library.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    library.seccomp_load.argtypes = [ctypes.c_void_p]
    library.seccomp_release.argtypes = [ctypes.c_void_p]
    policy = library.seccomp_init(0x7FFF0000)
    if not policy:
        raise RuntimeError("Cannot establish the execution filter")
    try:
        for name in (b"execve", b"execveat"):
            syscall = library.seccomp_syscall_resolve_name(name)
            if syscall < 0 or library.seccomp_rule_add(policy, 0x00050000 | errno.EPERM, syscall, 0):
                raise RuntimeError("Cannot prohibit external executable launch")
        if library.seccomp_load(policy):
            raise RuntimeError("Cannot install the execution filter")
    finally:
        library.seccomp_release(policy)


def syntax():
    for name, required in {"protocol": {"prepare", "build_model", "initialise", "predict"}, "methods": {"run"}}.items():
        tree = ast.parse(Path(f"/bundle/{name}.py").read_text())
        names = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
        if not required <= names:
            raise ValueError(f"{name} must define {sorted(required)}")
    emit({"syntax": "passed", "execution": "not_started"})


def main():
    phase = sys.argv[1]
    if phase == "syntax":
        syntax()
        return
    import numpy as np
    import torch
    from safetensors.torch import load_file, save_file
    from torch.utils._python_dispatch import TorchDispatchMode
    from torch.utils._pytree import tree_flatten

    class GPUOnly(TorchDispatchMode):
        def __torch_dispatch__(self, func, types, args=(), kwargs=None):
            kwargs = kwargs or {}
            # Transfers/serialization and integral indexing are not CPU training.
            transfer = str(func).startswith(("aten._to_copy", "aten.copy_", "aten.detach", "aten.lift", "aten.view", "aten._local_scalar_dense"))
            values, _ = tree_flatten((args, kwargs))
            if not transfer and any(isinstance(x, torch.Tensor) and x.is_floating_point() and x.device.type == "cpu" for x in values):
                raise RuntimeError(f"CPU floating-point kernel prohibited: {func}")
            result = func(*args, **kwargs)
            values, _ = tree_flatten(result)
            if not transfer and any(isinstance(x, torch.Tensor) and x.is_floating_point() and x.device.type == "cpu" for x in values):
                raise RuntimeError(f"CPU floating-point allocation prohibited: {func}")
            return result

    device = "cuda" if torch.cuda.is_available() else "xpu" if torch.xpu.is_available() else None
    if phase == "hardware":
        if device is None:
            raise RuntimeError("No supported physical PyTorch GPU; CPU fallback is forbidden")
        backend = getattr(torch, device)
        probe = torch.ones((8, 8), device=device, requires_grad=True)
        (probe @ probe).sum().backward()
        backend.synchronize()
        emit({"device": device, "name": backend.get_device_name(0), "cpu_fallback": False, "backward": True, "torch": torch.__version__})
        return
    prohibit_external_execution()
    request = json.loads(sys.stdin.read())
    with contextlib.redirect_stdout(sys.stderr):
        protocol = load_module("protocol", "/bundle/protocol.py")
    if phase == "prepare":
        with contextlib.redirect_stdout(sys.stderr):
            prepared = protocol.prepare(request["config"], request["assets"], "/data")
        if set(prepared) != {"inputs", "references"}:
            raise ValueError("prepare must return inputs and references separately")
        Path("/data/inputs.json").write_text(json.dumps(prepared["inputs"], allow_nan=False))
        emit({"references": prepared["references"]})
        return
    if device is None:
        raise RuntimeError("No supported physical PyTorch GPU; CPU fallback is forbidden")
    backend = getattr(torch, device)
    seed = request["seed"]
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    backend.manual_seed_all(seed)
    torch.set_default_device(device)
    strict = request["variant"]["kind"] == "stricter_controls"
    torch.use_deterministic_algorithms(strict)
    inputs = json.loads(Path("/data/inputs.json").read_text())
    config = {**request["config"], "variant": request["variant"], "seed": seed}
    with contextlib.redirect_stdout(sys.stderr), GPUOnly():
        if phase == "initial":
            model = protocol.initialise(config, inputs, device)
        else:
            model = protocol.build_model(config, inputs, device)
    if not isinstance(model, torch.nn.Module):
        raise TypeError("Protocol must return a torch.nn.Module")

    def check_device():
        tensors = list(model.parameters()) + list(model.buffers())
        if not tensors or any(t.device.type != device for t in tensors):
            raise RuntimeError("All model state must remain on the selected GPU")

    def state():
        return {key: value.detach().cpu().contiguous().clone() for key, value in model.state_dict().items()}

    check_device()
    initial_sha = None
    if phase != "initial":
        checkpoint = "/checkpoint/model.safetensors"
        initial_sha = hashlib.sha256(Path(checkpoint).read_bytes()).hexdigest()
        model.load_state_dict(load_file(checkpoint, device=device), strict=True)
    if phase == "method":
        with contextlib.redirect_stdout(sys.stderr):
            methods = load_module("methods", "/bundle/methods.py")
        with contextlib.redirect_stdout(sys.stderr), GPUOnly():
            updated = methods.run(model, {**config, "method": request["method"], "inputs": inputs}, device)
        if updated is not None and updated is not model:
            raise ValueError("Methods must mutate and return the supplied model, or return None")
        check_device()
    if phase in {"initial", "method"}:
        backend.synchronize()
        save_file(state(), "/output/model.safetensors")
        emit({"device": device, "cpu_fallback": False, "initial_sha256": initial_sha,
              "checkpoint_sha256": hashlib.sha256(Path("/output/model.safetensors").read_bytes()).hexdigest()})
    elif phase == "evaluate":
        model.eval()
        # Only the approved protocol is mounted here; method code is absent.
        with contextlib.redirect_stdout(sys.stderr), GPUOnly():
            raw = protocol.predict(model, inputs, config, device)
        backend.synchronize()
        Path("/output/raw.json").write_text(json.dumps(raw, allow_nan=False))
        emit({"device": device, "cpu_fallback": False, "checkpoint_reloaded": True,
              "checkpoint_sha256": initial_sha})
    else:
        raise ValueError("Unknown worker phase")


if __name__ == "__main__":
    main()
