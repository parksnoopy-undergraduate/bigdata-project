"""Fail-closed Linux candidate isolation; only raw JSON outputs cross the boundary."""

from __future__ import annotations

import ctypes
import errno
import json
import math
import os
import selectors
import shutil
import signal
import subprocess
import sys
import sysconfig
import time
from pathlib import Path

from .contracts import require_json
from .strict_json import loads


class CandidateExecutionError(RuntimeError):
    """Isolation, resource, candidate, or output-contract failure."""


_BOOTSTRAP = r'''
import json, random, sys
request = json.load(sys.stdin)
random.seed(request["seed"])
namespace = {"__name__": "__candidate__"}
exec(compile(request["source"], "<candidate>", "exec"), namespace)
result = namespace["run"](request["inputs"])
sys.stdout.write(json.dumps(result, allow_nan=False, ensure_ascii=False, separators=(",", ":")))
'''


def _seccomp_fd():
    # The filter is installed by bwrap after namespace setup, before exec.
    try:
        lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
        lib.seccomp_init.argtypes = [ctypes.c_uint32]
        lib.seccomp_init.restype = ctypes.c_void_p
        lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
        lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
        lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
        lib.seccomp_export_bpf.argtypes = [ctypes.c_void_p, ctypes.c_int]
        lib.seccomp_release.argtypes = [ctypes.c_void_p]
        context = lib.seccomp_init(0x7FFF0000)  # SCMP_ACT_ALLOW
        if not context:
            raise OSError("seccomp_init failed")
        fd = os.memfd_create("candidate-seccomp", os.MFD_CLOEXEC)
        try:
            for name in ("clone", "clone3", "fork", "vfork", "unshare", "setns", "mount", "umount2", "pivot_root", "ptrace", "socket", "socketpair", "bpf", "io_uring_setup", "keyctl", "add_key", "request_key", "open_by_handle_at", "process_vm_readv", "process_vm_writev", "memfd_create", "memfd_secret", "shmget", "shmat", "shmctl", "semget", "msgget"):
                number = lib.seccomp_syscall_resolve_name(name.encode())
                if number >= 0 and lib.seccomp_rule_add(context, 0x00050000 | errno.EPERM, number, 0) != 0:
                    raise OSError("seccomp rule failed")
            if lib.seccomp_export_bpf(context, fd) != 0:
                raise OSError("seccomp export failed")
            os.lseek(fd, 0, os.SEEK_SET)
            return fd
        except BaseException:
            os.close(fd)
            raise
        finally:
            lib.seccomp_release(context)
    except (OSError, AttributeError) as exc:
        raise CandidateExecutionError("seccomp isolation unavailable") from exc


def execute_candidate(source, inputs, *, timeout_seconds=10, memory_mb=256, seed=0):
    if type(source) is not str or not source or len(source.encode()) > 65536:
        raise ValueError("Invalid candidate source")
    if type(inputs) is not list or not inputs or any(type(x) is not dict or set(x) != {"case_id", "payload"} or type(x["case_id"]) is not str or not x["case_id"] for x in inputs):
        raise ValueError("Invalid candidate inputs")
    ids = [x["case_id"] for x in inputs]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate candidate input IDs")
    require_json(inputs)
    if type(timeout_seconds) not in (int, float) or not math.isfinite(timeout_seconds) or not 0 < timeout_seconds <= 120:
        raise ValueError("Invalid timeout")
    if type(memory_mb) is not int or not 64 <= memory_mb <= 4096:
        raise ValueError("Invalid memory limit")
    if type(seed) is not int or abs(seed) > 9_007_199_254_740_991:
        raise ValueError("Invalid random seed")
    request = json.dumps({"source": source, "inputs": inputs, "seed": seed}, allow_nan=False, ensure_ascii=False).encode()
    if len(request) > 3_000_000:
        raise ValueError("Candidate input exceeds size limit")
    bwrap, prlimit = shutil.which("bwrap"), shutil.which("prlimit")
    if sys.platform != "linux" or not bwrap or not prlimit:
        raise CandidateExecutionError("Linux bubblewrap and prlimit are required")
    interpreter = str(Path(sys.executable).resolve())
    stdlib = sysconfig.get_path("stdlib")
    libdir = sysconfig.get_config_var("LIBDIR")
    libpython = sysconfig.get_config_var("LDLIBRARY")
    if not all((stdlib, libdir, libpython)) or not Path(libdir, libpython).is_file():
        raise CandidateExecutionError("Interpreter runtime cannot be isolated")
    # Do not mount site-packages or the interpreter installation's parent tree.
    if not Path("/usr/lib/x86_64-linux-gnu").is_dir() or not Path("/usr/lib64").is_dir():
        raise CandidateExecutionError("Unsupported system library layout")
    fd = _seccomp_fd()
    process = None
    try:
        cmd = [prlimit, f"--as={memory_mb * 1024 * 1024}", f"--cpu={math.ceil(timeout_seconds)}", "--nproc=1024", "--nofile=64", "--fsize=4194304", "--core=0", "--", bwrap,
               "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--clearenv", "--setenv", "LANG", "C.UTF-8", "--setenv", "PYTHONHASHSEED", "0",
               "--ro-bind", "/usr/lib/x86_64-linux-gnu", "/usr/lib/x86_64-linux-gnu", "--ro-bind", "/usr/lib64", "/usr/lib64", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
               "--ro-bind", interpreter, "/runtime/bin/python", "--ro-bind", stdlib, "/runtime/lib/python" + str(sys.version_info.major) + "." + str(sys.version_info.minor),
               "--ro-bind", str(Path(libdir, libpython)), "/runtime/lib/" + libpython,
               "--size", "4096", "--tmpfs", "/runtime/lib/python" + str(sys.version_info.major) + "." + str(sys.version_info.minor) + "/site-packages",
               "--size", "4194304", "--tmpfs", "/tmp", "--dev", "/dev",
               "--remount-ro", "/dev/pts", "--remount-ro", "/dev", "--remount-ro", "/runtime/lib/python" + str(sys.version_info.major) + "." + str(sys.version_info.minor) + "/site-packages",
               "--remount-ro", "/", "--chdir", "/tmp", "--seccomp", str(fd),
               "--", "/runtime/bin/python", "-I", "-S", "-c", _BOOTSTRAP]
        process = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(fd,), start_new_session=True, env={})
        selector = selectors.DefaultSelector()
        buffers = {"out": bytearray(), "err": bytearray()}
        selector.register(process.stdin, selectors.EVENT_WRITE, "in")
        selector.register(process.stdout, selectors.EVENT_READ, "out")
        selector.register(process.stderr, selectors.EVENT_READ, "err")
        sent = 0
        deadline = time.monotonic() + timeout_seconds
        try:
            while selector.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise CandidateExecutionError("Candidate deadline exceeded")
                for key, _ in selector.select(remaining):
                    if key.data == "in":
                        try:
                            sent += os.write(key.fd, request[sent:sent + 65536])
                        except BrokenPipeError:
                            sent = len(request)
                        if sent == len(request):
                            selector.unregister(key.fileobj)
                            key.fileobj.close()
                    else:
                        chunk = os.read(key.fd, 65536)
                        if not chunk:
                            selector.unregister(key.fileobj)
                            key.fileobj.close()
                        else:
                            buffers[key.data].extend(chunk)
                            if len(buffers[key.data]) > 1_000_000:
                                raise CandidateExecutionError("Candidate output limit exceeded")
            status = process.wait(timeout=max(0.01, deadline - time.monotonic()))
        finally:
            selector.close()
        if status:
            raise CandidateExecutionError("Candidate or isolation failed (exit %s)" % status)
        try:
            result = loads(buffers["out"].decode("utf-8"))
        except (ValueError, TypeError, UnicodeError) as exc:
            raise CandidateExecutionError("Invalid candidate JSON output") from exc
        if type(result) is not list or any(type(x) is not dict or set(x) != {"case_id", "value"} or type(x["case_id"]) is not str for x in result):
            raise CandidateExecutionError("Invalid raw output records")
        output_ids = [x["case_id"] for x in result]
        if len(output_ids) != len(set(output_ids)) or set(output_ids) != set(ids):
            raise CandidateExecutionError("Candidate output population mismatch")
        return result
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CandidateExecutionError("Candidate execution failed") from exc
    finally:
        os.close(fd)
        if process is not None:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            process.wait()
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream and not stream.closed:
                    stream.close()
