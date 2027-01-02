"""Touch only the two live child windows and their known points. No hooks."""
import ctypes as c
import time
from ctypes import wintypes as w
from guard import Blocked, Session, function, need

MOVE = 0x0001 | 0x2000 | 0x4000 | 0x8000  # absolute, virtual screen, no coalescing
DOWN, UP = 0x0002, 0x0004


class Mouse(c.Structure):
    _fields_ = [('x', w.LONG), ('y', w.LONG), ('data', w.DWORD), ('flags', w.DWORD),
                ('time', w.DWORD), ('extra', c.c_size_t)]


class Input(c.Structure):
    _fields_ = [('kind', w.DWORD), ('mouse', Mouse)]


def normalize(point, span):
    need(0 <= point < span <= 32768, 'outside-monitor')
    return (point * 65536 + 32768) // span


def belongs(point, rect, pad=4):
    x, y = point
    l, t, r, b = rect
    return l + pad <= x < r - pad and t + pad <= y < b - pad


class Desktop(Session):
    def __init__(self):
        super().__init__()
        u = self.user
        p, d, h, i, b = c.c_void_p, w.DWORD, w.HWND, c.c_int, w.BOOL
        # This controller thread only. Leave all Windows settings untouched.
        need(function(u, 'SetThreadDpiAwarenessContext', p, p)(-4), 'no-physical-dpi')
        self.dpi = function(u, 'GetDpiForWindow', d, h)
        self.foreground = function(u, 'GetForegroundWindow', h)
        self.cloaked = function(c.WinDLL('dwmapi'), 'DwmGetWindowAttribute',
                                c.c_long, h, d, p, d)
        self.point = function(u, 'WindowFromPoint', h, w.POINT)
        self.root = function(u, 'GetAncestor', h, h, i)
        self.identify = function(u, 'GetWindowThreadProcessId', d, h, p)
        self.visible = function(u, 'IsWindowVisible', b, h)
        self.iconic = function(u, 'IsIconic', b, h)
        self.style = function(u, 'GetWindowLongPtrW', c.c_ssize_t, h, i)
        self.bounds = function(u, 'GetWindowRect', b, h, p)
        self.cursor = function(u, 'GetCursorPos', b, p)
        self.key = function(u, 'GetAsyncKeyState', c.c_short, i)
        self._send = function(u, 'SendInput', d, d, p, i)
        self.getdc = function(u, 'GetDC', w.HDC, h)
        self.releasedc = function(u, 'ReleaseDC', i, h, w.HDC)
        self.pixel = function(c.WinDLL('gdi32'), 'GetPixel', d, w.HDC, i, i)
        self.width, self.height = self.metric(0), self.metric(1)
        need(self.metric(80) == 1 and self.width >= 800 and self.height >= 600,
             'needs-single-usable-monitor')
        need(not self.metric(23), 'buttons-swapped')
        need(c.sizeof(Input) == 40, 'unexpected-input-layout')
        self.children = {}
        self.audit = {}
        self.scale = None
        self.held = False

    def attach(self, role, process, hwnd):
        need(role in ('lower', 'pet') and role not in self.children, 'duplicate-window')
        self.children[role] = (process, hwnd)
        self._validate(role)
        dpi = self.dpi(hwnd)
        need(dpi in (96, 144), 'unsupported-desktop-dpi')
        need(self.scale in (None, dpi * 100 // 96), 'dpi-mismatch')
        self.scale = dpi * 100 // 96

    def _validate(self, role, full=False):
        process, hwnd = self.children[role]
        pid = w.DWORD()
        need(process.poll() is None and self.identify(hwnd, c.byref(pid))
             and pid.value == process.pid and self.root(hwnd, 2) == hwnd, 'foreign-or-gone')
        need(self.visible(hwnd) and not self.iconic(hwnd), 'window-hidden')
        if full:
            hidden = w.DWORD()
            need(self.cloaked(hwnd, 14, c.byref(hidden), c.sizeof(hidden)) == 0
                 and not hidden.value, 'window-cloaked')
        need(bool(self.style(hwnd, -20) & 8) == (role == 'pet'), 'unexpected-z-band')
        if self.scale is not None:
            need(self.dpi(hwnd) * 100 == 96 * self.scale, 'dpi-changed')
        return hwnd

    def rect(self, role):
        r = w.RECT()
        need(self.bounds(self._validate(role), c.byref(r)), 'no-geometry')
        return r.left, r.top, r.right, r.bottom

    def owner(self, pt):
        need(belongs(pt, self.rect('lower'), 18), 'outside-test-button')
        hwnd = self.root(self.point(w.POINT(*pt)), 2)
        for role in self.children:
            if self._validate(role) == hwnd:
                return role
        raise Blocked("foreign-or-occluded-target")

    def eligible(self):
        self.active()
        need((self.width, self.height) == (self.metric(0), self.metric(1))
             and self.metric(80) == 1, 'desktop-changed')
        roots = {self._validate(k, full=True): k for k in self.children}
        hwnd = self.foreground()
        role = roots.get(hwnd, 'other' if hwnd else 'none')
        self.audit.setdefault('initialForeground', role)
        self.audit['lastForeground'] = role
        # Windows can report NULL while activation changes hands. It is not
        # permission to continue. Neither case counts as a tested recipient.
        if hwnd not in roots:
            self.audit.setdefault('loss', dict(held=self.held, foreground=role))
            raise Blocked('foreign-foreground' if hwnd else 'foreground-transition')
        need(not any(self.key(k) < 0 for k in (2, 4, 5, 6, 16, 17, 18, 91, 92)),
             'other-buttons-down')
        need((self.key(1) < 0) == self.held, 'unexpected-button-state')

    def position(self):
        p = w.POINT()
        need(self.cursor(c.byref(p)), 'cursor-unavailable')
        return p.x, p.y

    def color(self, pt):
        # Read one controlled test pixel. Never capture a screen or another window.
        self.owner(pt)
        dc = need(self.getdc(None), 'no-display')
        try:
            v = self.pixel(dc, *pt)
            need(v != 0xffffffff, 'no-color')
        finally:
            self.releasedc(None, dc)
        self.owner(pt)
        return v & 255, v >> 8 & 255, v >> 16 & 255

    def move(self, pt, press=False, record=None):
        self.eligible()
        role = self.owner(pt)
        need(not press or not self.held, 'already-pressed')
        x = normalize(pt[0], self.width)
        y = normalize(pt[1], self.height)
        events = [Input(0, Mouse(x, y, 0, MOVE, 0, 0))]
        if press:
            events.append(Input(0, Mouse(0, 0, 0, DOWN, 0, 0)))
        array = (Input * len(events))(*events)
        if press:
            record['pressForeground'] = self.audit['lastForeground']
            record['delivery'] = 'unknown'
        need(self._send(len(events), array, c.sizeof(Input)) == len(events),
             'input-not-complete')
        self.held = self.held or press
        return role

    def release(self):
        if not self.held:
            return
        # No replay or further movement after lost focus. A brief read-only
        # cleanup window can ONLY balance our previous down, and only when
        # the foreground, cursor target and held state are safe again.
        deadline = time.perf_counter() + .25
        aborted = None
        try:
            while True:
                try:
                    self.eligible()
                    owner = self.owner(self.position())
                    break
                except Blocked as error:
                    reason = str(error)
                    aborted = aborted or reason
                    if (reason not in ('foreground-transition', 'foreign-foreground')
                            or time.perf_counter() >= deadline):
                        self.audit.update(balance='refused', balanceReason=reason)
                        raise Blocked('release-not-authorized') from error
                    time.sleep(.01)
            self.audit.update(releaseTarget=owner, releaseForeground=self.audit['lastForeground'])
            event = Input(0, Mouse(0, 0, 0, UP, 0, 0))
            need(self._send(1, c.byref(event), c.sizeof(Input)) == 1, 'release-failed')
            self.audit['balance'] = 'sent'
            if aborted:
                raise Blocked(aborted)
        finally:
            # Never try a second release, even if the call failed.
            self.held = False
