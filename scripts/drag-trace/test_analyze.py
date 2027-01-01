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
