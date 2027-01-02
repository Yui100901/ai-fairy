"""In-process Win32 UI Automation, restricted to a verified application HWND.

Interface IDs and vtable slots follow the Windows SDK UIAutomationClient.h
interfaces. No desktop root, shell process, message hook, or debug port.
"""
from contextlib import contextmanager
import ctypes as c
import time
import uuid

PTR = c.c_void_p
I32 = c.c_int32
REF = c.POINTER(PTR)
CLSID = "ff48dba4-60ef-4201-aa87-54103eef594e"  # CUIAutomation
CLIENT = "30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"  # IUIAutomation
INVOKE = (10000, "fb377fbe-8ea6-46d5-9c73-6499642d3059")
EXPAND = (10005, "619be086-1f4e-4ee4-bafa-210128738730")
TOGGLE = (10015, "94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70")
SCROLL = (10017, "b488300f-d015-4f19-9c29-bb595e3645ef")
BUTTON, CHECKBOX, DOCUMENT, TEXT = 50000, 50002, 50030, 50020
SELECT = (10010, "a8efa66a-0fda-421a-9194-38021f3578ea")
DESCENDANTS = 4


def guid(value):
    return (c.c_ubyte * 16).from_buffer_copy(uuid.UUID(value).bytes_le)


def method(interface, index, *args):
    # Keep each Windows COM pointer alive for exactly its owning context.
    address = c.cast(interface, c.POINTER(c.POINTER(PTR)))[0][index]
    return c.WINFUNCTYPE(I32, PTR, *args)(address)


class Unavailable(Exception):
    def __init__(self, result):
        self.hresult = "%08x" % (result & 0xFFFFFFFF)


def ok(result):
    if result < 0:
        raise Unavailable(result)


@contextmanager
def pointer():
    value = PTR()
    try:
        yield value
    finally:
        if value.value:
            method(value, 2)(value)  # IUnknown::Release


def number(item, slot):
    field = I32()
    ok(method(item, slot, c.POINTER(I32))(item, c.byref(field)))
    return field.value


def matches(action, kind, name, label):
    if action == "contains":
        return bool(label) and label in name
    if name.strip() != label:
        return False
    if action=="press":
        return kind in (CHECKBOX,BUTTON)
    if action in ("tab", "radio"):
        return kind == (50019 if action == "tab" else 50013)
    if action == "expand":
        return kind != TEXT
    return kind == (CHECKBOX if action == "toggle" else BUTTON)


def activate(node, action):
    """Invoke just the selected accessibility pattern, once."""
    if action in ("find", "contains"):
        return "yes"
    get_pattern = method(node, 14, I32, PTR, REF)  # GetCurrentPatternAs
    if action != "focus":
        with pointer() as scroll:
            if get_pattern(node, SCROLL[0], guid(SCROLL[1]), c.byref(scroll)) >= 0 and scroll.value:
                method(scroll, 3)(scroll)
        candidates = {"press": (INVOKE,TOGGLE), "tab": (SELECT, INVOKE), "radio": (SELECT, INVOKE), "expand": (EXPAND, INVOKE), "toggle": (TOGGLE,), "invoke": (INVOKE,)}
        for pattern, iid in candidates[action]:
            with pointer() as interface:
                result = get_pattern(node, pattern, guid(iid), c.byref(interface))
                if result < 0 or not interface.value:
                    continue
                if pattern != EXPAND[0] or number(interface, 5) != 1:
                    ok(method(interface, 3)(interface))
                return "yes"
    return "unavailable"


class Automation:
    def __init__(self):
        self.com = c.WinDLL("ole32")
        self.com.CoInitializeEx.argtypes = (PTR, c.c_uint32)
        self.com.CoInitializeEx.restype = I32
        self.com.CoUninitialize.argtypes = ()
        self.com.CoUninitialize.restype = None
        self.com.CoCreateInstance.argtypes = (PTR, PTR, c.c_uint32, PTR, REF)
        self.com.CoCreateInstance.restype = I32
        self.ole = c.WinDLL("oleaut32")
        self.ole.SysFreeString.argtypes = (PTR,)
        self.ole.SysFreeString.restype = None
        self.client = PTR()
        self.condition = PTR()
        self.diagnostic = {}

    def __enter__(self):
        ok(self.com.CoInitializeEx(None, 0))  # COINIT_MULTITHREADED
        try:
            ok(self.com.CoCreateInstance(guid(CLSID), None, 1, guid(CLIENT), c.byref(self.client)))
            ok(method(self.client, 21, REF)(self.client, c.byref(self.condition)))  # CreateTrueCondition
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *args):
        for interface in (self.condition, self.client):
            if interface.value:
                method(interface, 2)(interface)
                interface.value = None
        self.com.CoUninitialize()

    def name(self, node):
        allocated = PTR()
        try:
            ok(method(node, 23, REF)(node, c.byref(allocated)))  # CurrentName, owned BSTR
            return c.wstring_at(allocated.value) if allocated.value else ""
        finally:
            self.ole.SysFreeString(allocated)

    def query(self, hwnd, pid, label, action, owned):
        stats = self.diagnostic = dict(count=0, buttons=0, documents=0, named=0, disabled=0)
        try:
            if not owned():
                stats["staleOwner"]=True
                return "missing"
            with pointer() as window, pointer() as nodes:
                ok(method(self.client, 6, PTR, REF)(self.client, hwnd, c.byref(window)))
                stats["window"]=bool(window.value)
                if not window.value or number(window, 20) != pid or not owned():
                    stats["notOwned"]=True
                    return "missing"
                ok(method(window, 6, I32, PTR, REF)(window, DESCENDANTS, self.condition, c.byref(nodes)))
                stats["hasTree"]=bool(nodes.value)
                if not nodes.value:
                    return "missing"
                count = stats["count"] = number(nodes, 3)
                for index in range(min(count, 1024)):
                    with pointer() as node:
                        try:
                            ok(method(nodes, 4, I32, REF)(nodes, index, c.byref(node)))
                            if not node.value:
                                continue
                            kind = number(node, 21)
                            stats["buttons"] += int(kind == BUTTON)
                            stats["documents"] += int(kind == DOCUMENT)
                            name = self.name(node)
                            stats["named"] += int(bool(name))
                            if not matches(action, kind, name, label):
                                continue
                            if not number(node, 28):
                                stats["disabled"] += 1
                                continue
                        except Unavailable as error:
                            stats["stale"] = error.hresult
                            continue
                        if not owned():
                            return "missing"
                        return activate(node, action)
        except Unavailable as error:
            stats["unavailable"] = error.hresult
        return "missing"
