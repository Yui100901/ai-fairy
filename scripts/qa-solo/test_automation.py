"""Exercise SDK calling signatures against an in-memory fake, with no desktop."""
import ctypes as c
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import automation as a


class LocalClient(unittest.TestCase):
    def setUp(self):
        self.refs, self.events, self.buffers = [], [], []
        api = patch.object(c, "WINFUNCTYPE", c.CFUNCTYPE, create=True)
        api.start()
        self.addCleanup(api.stop)
        self.client = a.Automation.__new__(a.Automation)
        self.client.condition = a.PTR(10)
        self.client.ole = NS(SysFreeString=lambda value: self.events.append("free"))
        self.nodes = []

        def fill(value):
            def call(*args):
                args[-1][0] = value
                return 0
            return call
        self.fill = fill

        def get(_, index, out):
            out[0] = self.nodes[index]
            return 0
        self.array = self.interface({3: ((c.POINTER(a.I32),), fill(1)),
                                     4: ((a.I32, a.REF), get)})
        self.window = self.interface({20: ((c.POINTER(a.I32),), fill(42)),
                                      6: ((a.I32, a.PTR, a.REF), fill(self.array))})
        self.client.client = self.interface({6: ((a.PTR, a.REF), fill(self.window))})

    def interface(self, entries):
        slots = (a.PTR * 32)()
        interface = c.pointer(c.cast(slots, a.PTR))
        self.refs.extend([slots, interface])
        callbacks = {2: ((), lambda _: self.events.append("release") or 0), **entries}
        for i, (types, impl) in callbacks.items():
            method = c.CFUNCTYPE(a.I32, a.PTR, *types)(impl)
            self.refs.append(method)
            slots[i] = c.cast(method, a.PTR)
        return c.cast(interface, a.PTR)

    def node(self, label, category, enabled=True):
        title = c.create_unicode_buffer(label)
        self.buffers.append(title)
        invoke = self.interface({3: ((), lambda _: self.events.append("invoke") or 0)})
        def pattern(_, seq, guid, out):
            if seq == 10000 and c.string_at(guid, 16) == bytes(a.guid(a.INVOKE[1])):
                out[0] = invoke
                return 0
            return -1
        self.nodes[:] = [self.interface({21: ((c.POINTER(a.I32),), self.fill(category)),
                                         23: ((a.REF,), self.fill(c.cast(title, a.PTR))),
                                         28: ((c.POINTER(a.I32),), self.fill(int(enabled))),
                                         14: ((a.I32, a.PTR, a.REF), pattern)})]

    def test_invokes_only_an_enabled_named_owned_button(self):
        self.node("按钮", a.BUTTON)
        self.assertEqual(self.client.query(32, 42, "按钮", "invoke", lambda: True), "yes")
        self.assertEqual(self.events.count("invoke"), 1)
        self.assertEqual(self.events.count("free"), 1)
        self.assertEqual(self.events.count("release"), 4)

    def test_wrong_owner_stale_handle_disabled_and_nonbutton(self):
        self.node("按钮", a.BUTTON)
        for pid, answers in [(13, [True]), (42, [False]), (42, [True, True, False])]:
            self.assertEqual(self.client.query(32, pid, "按钮", "invoke", iter(answers).__next__), "missing")
        for label, category, enabled in [("按钮", a.TEXT, True), ("其他", a.BUTTON, True),
                                         ("按钮", a.BUTTON, False)]:
            self.node(label, category, enabled)
            self.assertEqual(self.client.query(32, 42, "按钮", "invoke", lambda: True), "missing")
        self.assertNotIn("invoke", self.events)

    def test_static_text_matches_for_read_only_identity(self):
        self.node("测试条目abcdef", a.TEXT)
        self.assertEqual(self.client.query(32, 42, "abcdef", "contains", lambda: True), "yes")
        self.assertNotIn("invoke", self.events)


if __name__ == "__main__":
    unittest.main()
