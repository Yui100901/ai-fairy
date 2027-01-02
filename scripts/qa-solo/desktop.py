"""Windows-only native test driver. Scope process, window and input to a fresh job."""
import _winapi
import ctypes as c
from ctypes import wintypes as w
import json
import os
from pathlib import Path
import queue
import subprocess
import threading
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


def local_data():
    # Same Windows known folder used by dirs::data_local_dir. Do not
    # enumerate this folder or rely on a LOCALAPPDATA override.
    folder = c.create_unicode_buffer(32768)
    fn = bind(c.WinDLL("shell32"), "SHGetFolderPathW", c.c_long,
              w.HWND, c.c_int, w.HANDLE, w.DWORD, w.LPWSTR)
    ensure(fn(None, 28, None, 0, folder) == 0 and Path(folder.value).is_absolute(), "known folder")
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
foreground = bind(U, "GetForegroundWindow", w.HWND)
activate = bind(U, "SetForegroundWindow", w.BOOL, w.HWND)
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

    def close_fixture(self):
        # Non-interactive control group only. Do not count this as a clean exit.
        terminate = bind(K, "TerminateJobObject", w.BOOL, w.HANDLE, w.UINT)
        checked(terminate(self.job, 0x5A))
        self.wait_exit()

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


def exclusive(path):
    create = bind(K, "CreateFileW", w.HANDLE, w.LPCWSTR, w.DWORD, w.DWORD,
                  w.LPVOID, w.DWORD, w.DWORD, w.HANDLE)
    result = create(str(path), 0x80000000, 0, None, 3, 0x80, None)
    ensure(result not in (None, c.c_void_p(-1).value), "exclusive test marker")
    return result


class Keyboard(c.Structure):
    _fields_ = [("key", w.WORD), ("scan", w.WORD), ("flags", w.DWORD),
                ("time", w.DWORD), ("extra", P)]


class Mouse(c.Structure):
    _fields_ = [("x", w.LONG), ("y", w.LONG), ("data", w.DWORD),
                ("flags", w.DWORD), ("time", w.DWORD), ("extra", P)]


class Packet(c.Union):
    _fields_ = [("keyboard", Keyboard), ("mouse", Mouse)]


class Input(c.Structure):
    _fields_ = [("type", w.DWORD), ("packet", Packet)]


send = bind(U, "SendInput", w.UINT, w.UINT, c.POINTER(Input), c.c_int)


def keys(session, hwnd, values):
    ensure(session is not None, "keyboard disabled without active desktop")
    session.active()
    sequence = [(key, 0) for key in values] + [(key, 2) for key in reversed(values)]
    entries = (Input * len(sequence))()
    for idx, (key, flags) in enumerate(sequence):
        entries[idx].type = 1
        entries[idx].packet.keyboard = Keyboard(key, 0, flags, 0, 0)
    ensure(foreground() == hwnd, "test control lost foreground")
    ensure(send(len(entries), entries, c.sizeof(Input)) == len(entries), "keyboard delivery")


class Controls:
    def __init__(self, root, session):
        self.session = session
        ps = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
        helper = isolated_env(root)
        helper.update(PSModulePath=str(ps.parent / "Modules"), USERPROFILE=str(root),
                      LOCALAPPDATA=str(root), APPDATA=str(root))
        self.reader = subprocess.Popen(
            [str(ps), "-NoProfile", "-NonInteractive", "-Mta", "-File",
             str(Path(__file__).with_name("selection.ps1"))],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="ascii",
            cwd=root, env=helper, creationflags=subprocess.CREATE_NO_WINDOW)
        self.lines = queue.Queue()
        threading.Thread(target=self._drain, daemon=True).start()

    def _drain(self):
        for line in self.reader.stdout:
            self.lines.put(line.strip())
        self.lines.put("closed")

    def __enter__(self):
        try:
            ensure(self.lines.get(timeout=18) == "ready", "UI Automation not ready")
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *args):
        try:
            self.reader.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.reader.wait(5)
        except subprocess.TimeoutExpired:
            self.reader.kill()
            self.reader.wait()

    def ask(self, product, hwnd, label, action="find"):
        pid = owner(hwnd)
        if not product.owns(pid):
            return "missing"
        query = dict(hwnd=hwnd, owner=pid, action=action, label=label)
        self.reader.stdin.write(json.dumps(query) + "\n")
        self.reader.stdin.flush()
        response = self.lines.get(timeout=12)
        ensure(response in {"missing", "yes", "focused"}, "UI Automation response")
        return response

    def find(self, product, label, seconds=22, contains=False):
        def inspect():
            for hwnd, _ in product.windows():
                if self.ask(product, hwnd, label, "contains" if contains else "find") == "yes":
                    return hwnd
        return wait_for(inspect, "review text" if contains else "control " + label, seconds)

    def press(self, product, hwnd, label, action="invoke"):
        result = self.ask(product, hwnd, label, action)
        if result == "focused":
            ensure(product.owns(owner(hwnd)), "stale product control")
            keys(self.session, hwnd, [0x20])
        else:
            ensure(result == "yes", "activate " + label)

    def settings(self, product):
        ensure(self.session is not None, "shortcut needs active desktop")
        self.session.active()
        pet = self.find(product, "摸摸小白的头")
        activate(pet)
        wait_for(lambda: self.ask(product, pet, "摸摸小白的头", "focus") == "focused"
                 and foreground() == pet, "focused test pet", 6)
        ensure(product.owns(owner(pet)), "foreground test identity")
        keys(self.session, pet, [0x10, 0x79])  # Shift+F10
        menu = self.find(product, "本只设置")
        self.press(product, menu, "本只设置")
        return self.find(product, "退出本只")
