import json
from pathlib import Path
import tempfile
import unittest

from analyze import compare, read


def trace(source, *kinds, **extra):
    events = [dict(seq=i+1, kind=kind, ms=i*5) for i, kind in enumerate(kinds)]
    return dict(schema=1, source=source, run="trial_1", startedAt=123, dropped=0, events=events, **extra)


class CompareTests(unittest.TestCase):
    def load(self, log):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "data.json"
            path.write_text(json.dumps(log), encoding="utf-8-sig")
            return read(path, log["source"])

    def test_separate_clocks_and_mouse_streams(self):
        pet = trace("pet", "pointerdown", "down", "capture", "drag", "move", "pointerup", "up", "lost")
        lower = trace("lower", "up", "release-action", mode="release")
        lower["startedAt"] = 10
        native = trace("native", "lock", "pass-off", "drag", "move", "unlock", "pass-on")
        result = compare(self.load(pet), self.load(lower), self.load(native))
        self.assertEqual(result["pet"]["mouse"], dict(
            pairs=[dict(down=2, up=7, ms=25)], unpairedUp=[], unpairedDown=[]))
        self.assertIs(result["pet"]["dragAfterPointerUp"], False)
        self.assertIs(result["pet"]["firstMoveAfterPointerUp"], False)
        self.assertEqual(result["lower"]["mouse"]["unpairedUp"], [1])
        self.assertEqual(result["lower"]["counts"], {"up": 1, "release-action": 1})
        self.assertEqual(result["native"]["counts"]["pass-on"], 1)

    def test_missing_duplicate_and_complete_pairs(self):
        lower = trace("lower", "down", "down", "up", "click", "up", "down", mode="button")
        for marks, expected in [(("pointerdown", "pointerup", "drag"), True),
                                (("pointerdown", "drag", "pointercancel"), None),
                                (("grip", "pointerup"), None), ((), None)]:
            report = compare(self.load(trace("pet", *marks)), self.load(lower))
            self.assertIs(report["pet"]["dragAfterPointerUp"], expected)
            self.assertNotIn("native", report)
            self.assertEqual(report["lower"]["mouse"], dict(
                pairs=[dict(down=2, up=3, ms=5)], unpairedDown=[1, 6], unpairedUp=[5]))

    def test_first_move_in_the_gesture_not_previous_window_motion(self):
        lower = self.load(trace("lower", mode="button"))
        for marks, expected in [(("move", "pointerdown", "pointerup", "move"), True),
                                (("pointerdown", "move", "pointerup", "move"), False),
                                (("move", "pointerdown", "pointerup"), None),
                                (("pointerdown", "pointerup", "move", "pointerdown"), None),
                                (("pointerdown", "move-unavailable", "move", "pointerup"), None)]:
            report = compare(self.load(trace("pet", *marks)), lower)
            self.assertIs(report["pet"]["firstMoveAfterPointerUp"], expected)

    def test_legacy_lock_order_does_not_require_synchronized_clocks(self):
        pet = trace("pet", "pointerdown", "capture", "drag", "pointerup", "lost", "move")
        lower = trace("lower", "up", "release-action", mode="release")
        native = trace("native", "pass-off", "pass-on", "lock", "pass-off", "move", "unlock")
        native["events"][1]["ms"] = native["events"][2]["ms"]
        result = compare(*map(self.load, (pet, lower, native)))
        lock, = result["native"]["locks"]
        self.assertEqual(lock["before"], native["events"][1])
        self.assertEqual(lock["after"], native["events"][3])
        self.assertTrue(result["lower"]["onlyUp"])
        self.assertEqual(result["pet"]["captureLoss"], "after-up")
        self.assertIsNone(result["pet"]["confirmation"])
        self.assertIsNone(result["native"]["firstSolid"])

    def test_route_metadata_and_multiple_interactions(self):
        native = trace("native", "lock", "unlock", "route-sample", "route-held", "pass-off",
                       "lock", "pass-error", "route-stale")
        for index in [2, 3, 4, 6, 7]:
            native["events"][index].update(origin="poll", hit="solid", revision=7)
        result = compare(trace("pet"), trace("lower", "down", "up", "click", mode="button"), self.load(native))
        self.assertFalse(result["lower"]["onlyUp"])
        self.assertEqual(result["native"]["firstSolid"], native["events"][2])
        one, two = result["native"]["locks"]
        self.assertIsNone(one["before"])
        self.assertEqual(two["before"]["revision"], 7)
        self.assertEqual(two["after"]["kind"], "pass-error")
        self.assertEqual(result["native"]["counts"]["route-held"], 1)
        for patch in (dict(origin="other"), dict(hit="yes"), dict(revision=-1), dict(revision=True),
                      dict(revision=2**64), dict(pixel=1), dict(kind="move")):
            with self.assertRaises(ValueError):
                self.load(dict(native, events=[dict(native["events"][2], seq=1, **patch)]))
        with self.assertRaises(ValueError):
            self.load(trace("native", "route-held"))

    def test_loss_without_up_does_not_imply_no_displacement(self):
        lower = trace("lower", "up", mode="button")
        start = ("pointerdown", "capture", "lock", "drag", "lost", "lock-ok", "drag-ok", "confirm")
        for reply in ["confirm-no", "confirm-yes", "confirm-unknown"]:
            result = compare(self.load(trace("pet", *start, reply, "unlock")), lower)
            self.assertEqual(result["pet"]["captureLoss"], "without-up")
            self.assertEqual(result["pet"]["confirmation"], reply)
            self.assertIsNone(result["pet"]["firstMoveAfterPointerUp"])
            self.assertTrue(result["lower"]["onlyUp"])
        for extra in [(), ("unlock", "confirm-yes"), ("unlock", "confirm-yes", "unlock"),
                      ("confirm-no", "confirm-yes"), ("drag", "confirm-yes")]:
            self.assertIsNone(compare(self.load(trace("pet", *start, *extra)), lower)["pet"]["confirmation"])
        for extra, expected in [(("pointerup",), "before-up"), (("pointercancel",), None),
                                (("pointerdown", "pointerup"), None)]:
            self.assertEqual(compare(self.load(trace("pet", *start, *extra)), lower)["pet"]["captureLoss"], expected)

    def test_capture_transfer_and_cancellation_are_not_a_single_capture_loss(self):
        lower = self.load(trace("lower", mode="button"))
        for tail in [("lost", "capture", "pointerup", "up", "lost"),
                     ("lost", "pointercancel"), ("pointercancel", "lost")]:
            with self.subTest(tail=tail):
                pet = self.load(trace("pet", "pointerdown", "down", "capture", *tail))
                self.assertIsNone(compare(pet, lower)["pet"]["captureLoss"])

    def test_mismatch_truncation_and_bad_data_are_not_clean_trials(self):
        lower = trace("lower", "up", mode="button")
        with self.assertRaises(ValueError):
            compare(trace("pet"), dict(lower, run="other"))
        for patch in (dict(dropped=1), dict(run="../id"), dict(schema=True), dict(unexpected=1),
                      dict(events=[dict(kind="up", seq=2, ms=3)]),
                      dict(events=[dict(kind="up", seq=1, ms=4), dict(kind="up", seq=2, ms=3)]),
                      dict(events=[dict(kind="click", seq=1, ms=0)], mode="release"),
                      dict(events=[dict(kind="pointerup", seq=1, ms=0)]),
                      dict(events=trace("lower", *["up"]*2049)["events"])):
            with self.assertRaises(ValueError):
                self.load(dict(lower, **patch))


if __name__ == "__main__":
    unittest.main()
