"""Read-only preflight for an isolated GitHub-hosted Windows 2022 desktop."""
import ctypes as c
from ctypes import wintypes as w
import os
import sys


class Blocked(RuntimeError):
    """A named precondition failed. No fallback desktop or substitute input."""


def need(value, reason):
    if not value:
        raise Blocked(reason)
    return value


def allowed(env, platform, build, server):
    need(platform == 'win32' and build == 20348 and server, 'requires-windows-server-2022')
    need(env.get('GITHUB_ACTIONS') == 'true' and env.get('CI') == 'true', 'not-actions')
    need(env.get('GITHUB_EVENT_NAME') == 'workflow_dispatch', 'manual-only')
    need(env.get('GITHUB_REPOSITORY', '').lower() == 'yui100901/ai-fairy', 'wrong-project')
    need(env.get('RUNNER_ENVIRONMENT') == 'github-hosted', 'missing-or-nonhosted-runner')
    need(env.get('RUNNER_ARCH') == 'X64' and env.get('RUNNER_OS') == 'Windows', 'wrong-runner')
    need(env.get('GITHUB_RUN_ID', '').isdigit() and env.get('RUNNER_TEMP'), 'missing-run-context')


def check_runner():
    need(sys.platform == 'win32', 'requires-windows-server-2022')
    version = sys.getwindowsversion()
    allowed(os.environ, sys.platform, version.build, version.product_type == 3)
    need(c.sizeof(c.c_void_p) == 8, 'requires-x64-python')


def function(dll, name, result, *args):
    method = getattr(dll, name)
    method.restype, method.argtypes = result, list(args)
    return method


class Session:
    def __init__(self):
        check_runner()
        self.user = u = c.WinDLL('user32', use_last_error=True)
        k = c.WinDLL('kernel32', use_last_error=True)
        h, b, d, p, i = w.HANDLE, w.BOOL, w.DWORD, c.c_void_p, c.c_int
        self.metric = function(u, 'GetSystemMetrics', i, i)
        self.current = function(k, 'GetCurrentThreadId', d)
        self.station = function(u, 'GetProcessWindowStation', h)
        self.thread = function(u, 'GetThreadDesktop', h, d)
        self.input = function(u, 'OpenInputDesktop', h, d, b, d)
        self.close = function(u, 'CloseDesktop', b, h)
        self.info = function(u, 'GetUserObjectInformationW', b, h, i, p, d, p)
        self.console = function(k, 'WTSGetActiveConsoleSessionId', d)
        self.sid = d()
        query = function(k, 'ProcessIdToSessionId', b, d, p)
        need(query(os.getpid(), c.byref(self.sid)), 'no-process-session')
        self.active()

    def name(self, obj):
        name = c.create_unicode_buffer(128)
        need(obj and self.info(obj, 2, name, c.sizeof(name), c.byref(w.DWORD())), 'cannot-name-desktop')
        return name.value.casefold()

    def active(self):
        need(0 < self.sid.value < 0xffffffff and self.sid.value == self.console(),
             'not-active-console')
        need(not self.metric(0x1000), 'remote-desktop')
        need(self.name(self.station()) == 'winsta0', 'noninteractive-window-station')
        own = self.thread(self.current())
        desktop = need(self.input(0, False, 1), 'cannot-read-input-desktop')
        try:
            need(self.name(own) == self.name(desktop) == 'default', 'different-desktop')
            receiving = w.BOOL()
            need(self.info(own, 6, c.byref(receiving), c.sizeof(receiving), c.byref(w.DWORD()))
                 and receiving.value, 'desktop-not-receiving-input')
        finally:
            self.close(desktop)
