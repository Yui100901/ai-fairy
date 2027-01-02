"""One Tk window, one public control from the existing diagnostic suite."""
import ctypes as c
from ctypes import wintypes as w
import json
from pathlib import Path
import sys
from guard import Session, function, need


def main():
    session = Session()
    u = session.user
    need(function(u, 'SetThreadDpiAwarenessContext', c.c_void_p, c.c_void_p)(-4),
         'receiver-dpi')
    import tkinter as tk
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'drag-trace'))
    from lower import Trace, install

    folder = Path.cwd()
    run = (folder / 'owner').read_text()
    mode = sys.argv[1]
    need(mode in ('button', 'release'), 'unknown-control')
    width, height = session.metric(0), session.metric(1)
    window = tk.Tk()
    window.geometry(f'{min(820, width - 100)}x{min(620, height - 110)}'
                    f'+{max(50, (width - 820) // 2)}+{max(45, (height - 620) // 2)}')
    trace = Trace(run, mode)
    target = install(window, trace)
    points = []
    def observed(event):
        if len(points) < 4:
            points.append((event.x_root, event.y_root))
    for name in ('<ButtonPress-1>', '<ButtonRelease-1>'):
        target.bind(name, observed, add='+')
    target.configure(anchor='se', background='#eeeeee', activebackground='#eeeeee')
    window.update()
    parent = function(u, 'GetAncestor', w.HWND, w.HWND, c.c_int)(window.winfo_id(), 2)
    with (folder / 'lower-ready.json').open('x') as f:
        json.dump(dict(run=run, hwnd=parent), f)

    def stop():
        if (folder / 'stop').exists():
            window.destroy()
        else:
            window.after(60, stop)

    window.after(60, stop)
    window.after(75000, window.destroy)
    window.mainloop()
    trace.save(folder / 'lower.json')
    with (folder / 'points.json').open('x') as f:
        json.dump(points, f)


if __name__ == '__main__':
    main()
