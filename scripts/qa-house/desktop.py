"""Windows-only native test driver. Scope process, window and input to a fresh job."""
import _winapi
import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
import time

K = c.WinDLL("kernel32", use_last_error=True)
U = c.WinDLL("user32", use_last_error=True)
P = c.c_size_t


def bind(lib, name, result, *params):
    proc = getattr(lib, name)
    proc.restype, proc.argtypes = result, params
    return proc


def ensure(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def checked(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def wait_for(fn, label, seconds=22):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(.18)
    raise RuntimeError("timeout " + label)


def local_data(index=28):
    # Same Windows known folder used by dirs::data_local_dir. Do not
    # enumerate this folder or rely on a LOCALAPPDATA override.
    folder = c.create_unicode_buffer(32768)
    fn = bind(c.WinDLL("shell32"), "SHGetFolderPathW", c.c_long,
              w.HWND, c.c_int, w.HANDLE, w.DWORD, w.LPWSTR)
    ensure(fn(None, index, None, 0, folder) == 0 and Path(folder.value).is_absolute(), "known folder")
    return Path(folder.value)


def isolated_env(tmp, override=None):
    root = os.environ["SystemRoot"]
    env = dict(SystemRoot=root, WINDIR=root, Path=str(Path(root) / "System32"),
               TEMP=str(tmp), TMP=str(tmp), LOCALAPPDATA=str(local_data()))
    if override is not None:
        env["WEBVIEW2_USER_DATA_FOLDER"] = str(override)
    return env


class Basic(c.Structure):
    _fields_ = [("time", c.c_int64 * 2), ("flags", w.DWORD),
                ("minimum", P), ("maximum", P), ("count", w.DWORD),
                ("affinity", P), ("priority", w.DWORD), ("scheduling", w.DWORD)]


class Limits(c.Structure):
    _fields_ = [("basic", Basic), ("io", c.c_uint64 * 6), ("memory", P * 4)]


class Pids(c.Structure):
    _fields_ = [("assigned", w.DWORD), ("size", w.DWORD), ("ids", P * 256)]


create_job = bind(K, "CreateJobObjectW", w.HANDLE, w.LPVOID, w.LPCWSTR)
set_limits = bind(K, "SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, w.LPVOID, w.DWORD)
members = bind(K, "QueryInformationJobObject", w.BOOL, w.HANDLE, c.c_int, w.LPVOID, w.DWORD, w.LPVOID)
assign = bind(K, "AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
resume = bind(K, "ResumeThread", w.DWORD, w.HANDLE)
open_process = bind(K, "OpenProcess", w.HANDLE, w.DWORD, w.BOOL, w.DWORD)
image_name = bind(K, "QueryFullProcessImageNameW", w.BOOL, w.HANDLE, w.DWORD, w.LPWSTR, w.LPDWORD)
in_job = bind(K, "IsProcessInJob", w.BOOL, w.HANDLE, w.HANDLE, c.POINTER(w.BOOL))
close = bind(K, "CloseHandle", w.BOOL, w.HANDLE)
owner_of = bind(U, "GetWindowThreadProcessId", w.DWORD, w.HWND, w.LPDWORD)
visible = bind(U, "IsWindowVisible", w.BOOL, w.HWND)
window_proc = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
enum_windows = bind(U, "EnumWindows", w.BOOL, window_proc, w.LPARAM)


def owner(hwnd):
    pid = w.DWORD()
    owner_of(hwnd, c.byref(pid))
    return pid.value


class Product:
    """A job tracks the same executable across restart and its WebView2 descendants."""
    def __init__(self, exe, env):
        self.exe = exe
        self.job = checked(create_job(None, None))
        info = Limits()
        info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        try:
            checked(set_limits(self.job, 9, c.byref(info), c.sizeof(info)))
            # Attach before first instruction, including on a very fast launch.
            hp, ht, self.initial, _ = _winapi.CreateProcess(
                str(exe), subprocess.list2cmdline([str(exe)]), None, None, False,
                0x4, env, str(exe.parent), subprocess.STARTUPINFO())
            try:
                checked(assign(self.job, hp))
                ensure(resume(ht) != 0xFFFFFFFF, "resume synthetic product")
            except BaseException:
                _winapi.TerminateProcess(hp, 1)
                raise
            finally:
                close(ht)
                close(hp)
        except BaseException:
            close(self.job)
            raise

    def __enter__(self):
        return self

    def __exit__(self, *args):
        close(self.job)

    def pids(self):
        data = Pids()
        checked(members(self.job, 3, c.byref(data), c.sizeof(data), None))
        return set(data.ids[:data.size])

    def owns(self, pid):
        if not pid or pid not in self.pids():
            return False
        process = open_process(0x1000, False, pid)
        if not process:
            return False
        try:
            inside, count = w.BOOL(), w.DWORD(32768)
            path = c.create_unicode_buffer(count.value)
            return bool(in_job(process, self.job, c.byref(inside)) and inside.value and
                        image_name(process, 0, path, c.byref(count)) and Path(path.value) == self.exe)
        finally:
            close(process)

    def windows(self):
        # Enumerate opaque HWND/PID pairs. Never get another process's UI or text.
        selected = []
        ids = self.pids()

        @window_proc
        def collect(handle, _):
            pid = owner(handle)
            if pid in ids and visible(handle):
                selected.append((handle, pid))
            return True

        checked(enum_windows(collect, 0))
        return [(hwnd, pid) for hwnd, pid in selected if self.owns(pid) and owner(hwnd) == pid]

    def wait_exit(self):
        wait_for(lambda: not self.pids(), "product and browser exit", 25)
