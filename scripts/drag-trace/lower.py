"""Local Tk control for comparing complete clicks with button releases (#754)."""
import argparse
import json
from pathlib import Path
import re
import time
import tkinter as tk


LIMIT = 2048


class Trace:
    def __init__(self, run, mode):
        self.started = time.monotonic_ns()
        self.data = dict(schema=1, source="lower", run=run, mode=mode,
                         startedAt=time.time_ns() // 1_000_000, dropped=0, events=[])

    def record(self, kind):
        events = self.data["events"]
        if len(events) >= LIMIT:
            self.data["dropped"] += 1
            return
        elapsed = (time.monotonic_ns() - self.started) // 1_000_000
        events.append(dict(seq=len(events) + 1, ms=elapsed, kind=kind))

    def save(self, output):
        # A second run might have created the file while this window was open.
        with output.open("x", encoding="utf-8") as stream:
            json.dump(self.data, stream, ensure_ascii=False)
            stream.write("\n")


def install(window, trace):
    button = trace.data["mode"] == "button"
    title = "普通按钮" if button else "仅抬起触发"
    window.title(f"下层对照 · {title} · {trace.data['run']}")
    count = 0
    caption = tk.StringVar(window, value=f"{title}\n触发 0 次")

    def action():
        nonlocal count
        trace.record("click" if button else "release-action")
        count += 1
        caption.set(f"{title}\n触发 {count} 次")

    if button:
        # Keep Tk's own Button class bindings and command semantics intact.
        target = tk.Button(window, textvariable=caption, command=action)
    else:
        target = tk.Label(window, textvariable=caption, relief="raised")
    target.pack(fill="both", expand=True)
    for event, kind in [("<ButtonPress-1>", "down"), ("<ButtonRelease-1>", "up"),
                        ("<Enter>", "enter"), ("<Leave>", "leave")]:
        target.bind(event, lambda _, k=kind: trace.record(k), add="+")
    if not button:
        target.bind("<ButtonRelease-1>", lambda _: action(), add="+")

    # The toplevel bind tag also gets child events. Ignore those and resizes.
    previous = None

    def configured(event):
        nonlocal previous
        if event.widget is window:
            position = (event.x, event.y)
            if previous is not None and previous != position:
                trace.record("move")
            previous = position

    window.bind("<Configure>", configured, add="+")
    for event, kind in [("<FocusIn>", "focus"), ("<FocusOut>", "blur")]:
        def focus(e, k=kind):
            if e.widget is window:
                trace.record(k)
        window.bind(event, focus, add="+")
    return target


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--mode", required=True, choices=("button", "release"))
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--geometry", default="640x480", help="Tk geometry, e.g. 640x480+20+20")
    args = parser.parse_args(argv)
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", args.run):
        parser.error("run must contain 1–48 ASCII letters, digits, hyphens or underscores")
    if args.output.exists() or args.output.is_symlink() or not args.output.parent.is_dir():
        parser.error("choose a new output file in an existing directory")
    try:
        window = tk.Tk()
        window.geometry(args.geometry)
    except tk.TclError:
        parser.error("could not create the Tk window, check the display and geometry")
    trace = Trace(args.run, args.mode)
    install(window, trace)
    window.mainloop()
    try:
        trace.save(args.output)
    except OSError:
        parser.error("could not create the output file exclusively")


if __name__ == "__main__":
    main()
