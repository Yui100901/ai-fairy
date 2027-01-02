import unittest
from types import SimpleNamespace
from unittest.mock import patch

import drag
import guard


class DragEvidence(unittest.TestCase):
    def test_original_coordinates_and_scaled_controls(self):
        self.assertEqual(drag.trajectory(144, "quick"),
                         [(96, 92), (115, 111), (134, 130), (152, 148), (171, 167)])
        self.assertEqual(drag.trajectory(144, "click"), [(96, 92)])
        for dpi in (96, 120, 144):
            quick = drag.trajectory(dpi, "quick")
            slow = drag.trajectory(dpi, "slow")
            self.assertEqual(quick[0], slow[0])
            self.assertEqual(quick[-1], slow[-1])
            self.assertLess(len(quick), len(slow))
            for a, b in zip(slow, slow[1:]):
                self.assertTrue(all(i > 0 for i in drag.difference(a, b)))

    def test_screen_points_encode_exactly(self):
        for width in (800, 1024, 1440, 2160, 3840):
            for point in (0, 96, 171, width // 2, width - 1):
                self.assertEqual(drag.encoded(point, width) * width // 65536, point)
            for point in (-1, width):
                with self.assertRaises(guard.Blocked):
                    drag.encoded(point, width)

    def test_landing_alone_never_proves_movement(self):
        def outcome(delta, ms=44, landing=False, saved=True):
            return drag.outcome("quick", [75, 75], delta, ms, landing, saved)
        self.assertEqual(outcome([0, 0]), "no-displacement")
        self.assertEqual(outcome([0, 0], landing=True), "stationary-with-landing")
        self.assertEqual(outcome([75, 75], saved=False), "position-not-persisted")
        self.assertEqual(outcome([150, 150]), "outside-trajectory")
        self.assertEqual(outcome([-75, -75]), "outside-trajectory")
        self.assertEqual(outcome([70, 0]), "outside-trajectory")
        self.assertEqual(outcome([75, 75], 71), "late-release")
        self.assertEqual(outcome([75, 75], 70), "moved")
        self.assertEqual(outcome([48, 47]), "moved")
        self.assertEqual(drag.outcome("click", [0, 0], [1, 0], 33, False, True), "click-moved")
        self.assertEqual(drag.outcome("click", [0, 0], [0, 0], 33, False, True), "stationary")


    def test_only_missing_menu_or_focus_can_defer_orderly_exit(self):
        def exercise(err=None):
            calls = []
            def menu(app, menu_timeout):
                self.assertEqual(menu_timeout, 5)
                if err:
                    raise err
                return 1
            ui = SimpleNamespace(settings=menu, press=lambda *args: calls.append("exit"),
                                 session=SimpleNamespace(active=lambda: calls.append("active")))
            app = SimpleNamespace(close_fixture=lambda: calls.append("job"),
                                  wait_exit=lambda: calls.append("orderly"))
            pending = []
            with patch.object(drag.qa, "announce"):
                drag.close_pet(ui, app, "quick", "B", pending)
            return calls, pending
        self.assertEqual(exercise(), (["exit", "orderly"], []))
        for reason in ("timeout control menu", "timeout focused test pet"):
            self.assertEqual(exercise(RuntimeError(reason)), (["active", "job"], [["quick", "B"]]))
        with self.assertRaises(RuntimeError):
            exercise(RuntimeError("test control lost foreground"))
        with self.assertRaises(guard.Blocked):
            exercise(guard.Blocked("timeout control menu"))

    def test_no_input_to_new_owner_and_no_unbalanced_press(self):
        pointer = drag.Pointer.__new__(drag.Pointer)
        pointer.held = False
        pointer.dpi = lambda hwnd: 144
        pointer.point = lambda: (96, 92)
        sent = []
        def deliver(flags, point=None):
            sent.append(flags)
            pointer.held = flags == drag.DOWN
        pointer.deliver = deliver
        fake = SimpleNamespace(activate=lambda hwnd: None, foreground=lambda: 123,
                               wait_for=lambda fn, name, seconds: self.assertTrue(fn()))
        with patch.object(drag.qa, "desktop", fake, create=True), patch.object(drag.time, "sleep"):
            for blocked_at, expected in [(1, []), (2, [drag.MOVE]), (3, [drag.MOVE, drag.DOWN, drag.UP])]:
                sent.clear()
                def stop_at_untrusted_point(*args):
                    if len(sent) + 1 >= blocked_at:
                        raise guard.Blocked("different-owner")
                pointer.eligible = stop_at_untrusted_point
                with self.assertRaises(guard.Blocked):
                    pointer.drag(None, 123, "quick", [0, 0, 264, 300])
                self.assertEqual(sent, expected)
                self.assertFalse(pointer.held)


if __name__ == "__main__":
    unittest.main()
