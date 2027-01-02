"""Disposable QA only. Measure two independent offline recipients at actual DPI."""
import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import tempfile
import time

import guard
from guard import need
import windows as qa

MOVE, DOWN, UP = 0xE001, 2, 4  # absolute, virtual desktop, no coalescing
LANDING = "安全着陆！"


def trajectory(dpi, kind):
    """Scale the original 144 dpi issue coordinates, never the user's system."""
    need(dpi in (96, 120, 144), "unsupported-dpi")
    need(kind in ("click", "quick", "slow"), "unknown-gesture")
    a = tuple(round(i * dpi / 144) for i in (96, 92))
    count = {"click": 0, "quick": 4, "slow": 12}[kind]
    end = tuple(round(i * dpi / 144) for i in (171, 167))
    return [a] + [tuple(round(x + (y - x) * n / count) for x, y in zip(a, end))
                  for n in range(1, count + 1)]


def difference(a, b):
    return [b[i] - a[i] for i in range(2)]


def outcome(kind, requested, delta, duration, landing, persisted):
    if not persisted:
        return "position-not-persisted"
    if not any(delta) and landing:
        return "stationary-with-landing"
    if kind == "click":
        return "stationary" if not any(delta) else "click-moved"
    if not any(delta):
        return "no-displacement"
    # The OS can enter its modal loop after the first move. A smaller final
    # displacement is legitimate, but wrong direction or a second move is not.
    if any(d < 1 or d > n + 2 for d, n in zip(delta, requested)) or abs(delta[0] - delta[1]) > 3:
        return "outside-trajectory"
    if kind == "quick" and duration > 70:
        return "late-release"
    return "moved"


def encoded(point, size):
    need(0 <= point < size <= 32768, "point-outside-physical-screen")
    return (point * 65536 + 32768) // size


class Pointer(guard.Session):
    def __init__(self):
        super().__init__()
        native = qa.desktop
        f = guard.function
        u = self.user
        need(f(u, "SetThreadDpiAwarenessContext", c.c_void_p, c.c_void_p)(-4), "thread-dpi")
        self.screen = self.metric(0), self.metric(1)
        need(self.metric(80) == 1 and self.screen[0] >= 800 and self.screen[1] >= 600,
             "requires-one-monitor")
        need(not self.metric(23) and c.sizeof(native.Input) == 40, "unsupported-mouse")
        self.dpi = f(u, "GetDpiForWindow", w.DWORD, w.HWND)
        self.rect = f(u, "GetWindowRect", w.BOOL, w.HWND, c.POINTER(w.RECT))
        self.root = f(u, "GetAncestor", w.HWND, w.HWND, c.c_int)
        self.at = f(u, "WindowFromPoint", w.HWND, w.POINT)
        self.iconic = f(u, "IsIconic", w.BOOL, w.HWND)
        self.cursor = f(u, "GetCursorPos", w.BOOL, c.POINTER(w.POINT))
        self.key = f(u, "GetAsyncKeyState", c.c_short, c.c_int)
        self.held = False

    def bounds(self, app, handle):
        native = qa.desktop
        rect = w.RECT()
        need(native.visible(handle) and not self.iconic(handle) and self.root(handle, 2) == handle
             and native.owner(handle) == app.initial and app.owns(app.initial)
             and self.rect(handle, c.byref(rect)), "window-not-verified")
        return [rect.left, rect.top, rect.right, rect.bottom]

    def point(self):
        pt = w.POINT()
        need(self.cursor(c.byref(pt)), "cursor-read")
        return pt.x, pt.y

    def target(self, pt):
        return self.root(self.at(w.POINT(*pt)), 2)

    def eligible(self, app, hwnd, pt, dpi):
        self.active()
        left, top, right, bottom = self.bounds(app, hwnd)
        need(self.metric(80) == 1 and self.screen == (self.metric(0), self.metric(1))
             and self.dpi(hwnd) == dpi, "display-changed")
        need(left + 4 <= pt[0] < right - 4 and top + 4 <= pt[1] < bottom - 4,
             "outside-test-window")
        need(qa.desktop.foreground() == hwnd and self.target(pt) == hwnd, "target-occluded")
        need(not any(self.key(k) < 0 for k in (2, 4, 5, 6, 16, 17, 18, 91, 92))
             and (self.key(1) < 0) == self.held, "unexpected-input-state")

    def deliver(self, flags, point=None):
        native = qa.desktop
        x, y = (encoded(n, size) for n, size in zip(point, self.screen)) if point else (0, 0)
        packet = native.Input()
        packet.packet.mouse = native.Mouse(x, y, 0, flags, 0, 0)
        need(native.send(1, c.byref(packet), c.sizeof(packet)) == 1, "input-rejected")
        if flags != MOVE:
            self.held = flags == DOWN

    def drag(self, app, hwnd, kind, start):
        native = qa.desktop
        dpi = self.dpi(hwnd)
        points = [(start[0] + x, start[1] + y) for x, y in trajectory(dpi, kind)]
        first = points[0]
        native.activate(hwnd)
        native.wait_for(lambda: native.foreground() == hwnd, "foreground owned pet", 3)
        self.eligible(app, hwnd, first, dpi)
        self.deliver(MOVE, first)
        time.sleep(.38)
        need(self.point() == first, "cursor-not-at-anchor")
        self.eligible(app, hwnd, first, dpi)
        interval = .033 if kind == "slow" else .009
        during = []
        begin = time.perf_counter()
        self.deliver(DOWN)
        try:
            for index, pt in enumerate(points[1:], 1):
                time.sleep(max(0, begin + index * interval - time.perf_counter()))
                self.eligible(app, hwnd, pt, dpi)
                self.deliver(MOVE, pt)
                during.append(difference(start, self.bounds(app, hwnd)))
            time.sleep(max(0, begin + (.044 if kind != "slow" else .433) - time.perf_counter()))
            need(self.point() == points[-1], "cursor-not-at-release")
            self.eligible(app, hwnd, points[-1], dpi)
        finally:
            if self.held:
                self.deliver(UP)
        duration = round(1000 * (time.perf_counter() - begin), 2)
        native.wait_for(lambda: self.key(1) >= 0, "release readback", 2)
        return difference(first, points[-1]), duration, during


def centered(pointer):
    user = pointer.user
    dpi = guard.function(user, "GetDpiForSystem", w.UINT)()
    trajectory(dpi, "click")
    rect = w.RECT()
    read = guard.function(user, "SystemParametersInfoW", w.BOOL, w.UINT, w.UINT, w.LPVOID, w.UINT)
    need(read(0x0030, 0, c.byref(rect), 0), "cannot-read-work-area")  # SPI_GETWORKAREA
    width, height = [round(dim * dpi / 96) for dim in (176, 200)]
    x = (rect.left + rect.right - width) // 2
    y = (rect.top + rect.bottom - height) // 2
    need(x >= 20 and y >= 20 and x + width + 110 < rect.right and y + height + 110 < rect.bottom,
         "insufficient-drag-room")
    return dpi, [x, y, x + width, y + height]


def close_pet(ui, app, tag, role, pending):
    # The gesture has finished and coordinates and preferences have already
    # been sampled. A missed menu must not discard the independent restart
    # check, nor can a test-job exit count as an orderly product shutdown.
    try:
        panel = ui.settings(app, menu_timeout=5)
    except guard.Blocked:
        raise
    except RuntimeError as error:
        if str(error) not in ("timeout control menu", "timeout focused test pet"):
            raise
        ui.session.active()
        app.close_fixture()
        pending.append([tag, role])
        qa.announce("drag-exit-pending", trial=tag, role=role, reason=str(error),
                    orderly=False, syntheticJobOnly=True)
        return
    ui.press(app, panel, "退出本只")
    app.wait_exit()
    qa.announce("drag-exit", trial=tag, role=role, orderly=True)


def observe(pointer, ui, process, hwnd):
    started = time.perf_counter()
    geometry = []
    samples = 0
    landing = False
    while time.perf_counter() - started < 1.7:
        geometry.append(pointer.bounds(process, hwnd))
        if not landing:
            landing = ui.ask(process, hwnd, LANDING, "contains") == "yes"
            samples += 1
        time.sleep(.09)
    final = pointer.bounds(process, hwnd)
    need(len(geometry) >= 2 and geometry[-2:] == [final, final], "window-not-settled")
    return final, landing, samples


def trial(base, pointer, ui, tag, kind, audit, pending):
    import json
    root = base / tag
    root.mkdir()
    dpi, frame = centered(pointer)
    # A known saved position makes a missing update distinguishable from a
    # fresh program that just happens to center itself again at next launch.
    prefs = dict(version=1, scale=1, position=frame[:2], muted=True, topmost=True, through=False)
    payload = json.dumps(prefs, separators=(",", ":")).encode("ascii")
    with qa.fresh(root, "A", audit) as a, qa.fresh(root, "B", audit) as b:
        need(a.key != b.key and a.exe.name == b.exe.name, "identity-collision")
        for owner in (a, b):
            with (owner.home / "preferences.json").open("xb") as f:
                f.write(payload)
        with a.run(None) as first:
            lower = ui.find(first, qa.PET)
            with b.run(None) as second:
                upper = ui.find(second, qa.PET)
                time.sleep(.8)
                start = pointer.bounds(second, upper)
                need(pointer.dpi(upper) == dpi and pointer.dpi(lower) == dpi, "unexpected-dpi")
                need(pointer.bounds(first, lower) == start == frame, "initial-placement")
                need(a.preferences() == b.preferences() == prefs, "seed-refused")
                qa.announce("drag-ready", trial=tag, dpi=dpi, monitor=pointer.screen, position=frame[:2])
                requested, duration, during = pointer.drag(second, upper, kind, start)
                end, landing, samples = observe(pointer, ui, second, upper)
                delta = difference(start, end)
                need(pointer.bounds(first, lower) == start and a.preferences() == prefs, "neighbor-moved")
                need(not pointer.held and pointer.key(1) >= 0, "button-stuck")
                saved = b.preferences()
                matching = saved == dict(prefs, position=end[:2])
                result = outcome(kind, requested, delta, duration, landing, matching)
                qa.announce("drag-result", trial=tag, elapsedMs=duration, requested=requested, actual=delta,
                            saved=matching, sampledHeld=during, statusSamples=samples,
                            observedLanding=landing, result=result)
                close_pet(ui, second, tag, "B", pending)
            close_pet(ui, first, tag, "A", pending)
        with a.run(None) as first:
            lower = ui.find(first, qa.PET)
            with b.run(None) as second:
                upper = ui.find(second, qa.PET)
                time.sleep(.7)
                same = pointer.bounds(first, lower) == frame and a.preferences() == prefs
                restored = pointer.bounds(second, upper) == end and b.preferences() == saved
                qa.announce("drag-reopened", trial=tag, neighbor=same, restored=restored)
                close_pet(ui, second, tag, "B-reopened", pending)
            close_pet(ui, first, tag, "A-reopened", pending)
        if not same or not restored:
            return "restore-failed"
        return result


def main():
    guard.check_runner()
    import desktop
    qa.desktop = desktop
    pointer = Pointer()
    qa.exporter = qa.verify_build()
    base = Path(os.environ["RUNNER_TEMP"])
    need(base.is_absolute(), "runner-temp")
    with tempfile.TemporaryDirectory(prefix="solo-drag-qa-", dir=base) as temp:
        root = Path(temp)
        qa.preflight(root)
        with desktop.Controls(pointer) as ui:
            results, audit, pending = {}, [], []
            for tag, kind in [("quick1", "quick"), ("quick2", "quick"), ("slow", "slow"),
                              ("click", "click")]:
                results[tag] = trial(root, pointer, ui, tag, kind, audit, pending)
            if all(results[i] == "late-release" for i in ("quick1", "quick2")):
                results["quick3"] = trial(root, pointer, ui, "quick3", "quick", audit, pending)
    qa.announce("drag-summary", results=results, pureOffline=True, orderlyPending=pending)
    qa.finish_audit(audit)
    qa.check(all(status in ("moved", "stationary", "late-release") for status in results.values()),
             "unexpected displacement or persistence")
    need(any(status == "moved" for tag, status in results.items() if tag.startswith("quick")),
         "no-qualified-quick-release")
    need(not pending, "orderly-shutdown-pending")


if __name__ == "__main__":
    try:
        main()
    except guard.Blocked as error:
        qa.announce("drag-pending", reason=str(error))
        raise SystemExit(2)
    except Exception as error:
        qa.failure("drag-failed", error)
        raise SystemExit(1)
