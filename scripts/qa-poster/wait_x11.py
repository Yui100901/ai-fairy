"""Only the isolated, newly-created framebuffer. No event subscriptions."""
import ctypes as c
import os
import time


def ready():
    if os.environ.get('FAIRY_SOLO_WEBKIT_TEST') != 'xvfb':
        return False
    x11 = c.CDLL('libX11.so.6')
    display, atom = c.c_void_p, c.c_ulong
    x11.XOpenDisplay.argtypes, x11.XOpenDisplay.restype = [c.c_char_p], display
    x11.XInternAtom.argtypes, x11.XInternAtom.restype = [display, c.c_char_p, c.c_int], atom
    x11.XGetSelectionOwner.argtypes, x11.XGetSelectionOwner.restype = [display, atom], atom
    x11.XCloseDisplay.argtypes = [display]
    screen = x11.XOpenDisplay(None)
    if not screen:
        return False
    try:
        end = time.monotonic() + 8
        while time.monotonic() < end:
            names = (b'WM_S0', b'_NET_WM_CM_S0')
            atoms = [x11.XInternAtom(screen, name, 1) for name in names]
            if all(item and x11.XGetSelectionOwner(screen, item) for item in atoms):
                return True
            time.sleep(.08)
        return False
    finally:
        x11.XCloseDisplay(screen)


if __name__ == '__main__':
    raise SystemExit(0 if ready() else 2)
