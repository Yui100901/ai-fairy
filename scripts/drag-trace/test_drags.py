import json
from pathlib import Path
import tempfile
import unittest

from drags import summarize
from test_analyze import trace


SYSTEM = ("pointerdown", "down", "capture", "lock", "drag", "lost", "confirm", "confirm-no", "unlock")


class DragTrials(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "drags.json"

    def trial(self, run, pet=SYSTEM, lower=(), mode="button", native=None, **options):
        row = dict(run=run, input="automation", case="fast", side="left", scale=150, movement="moved")
        row.update(options)
        for source, events in [("pet", pet), ("lower", lower), ("native", native)]:
            if events is None:
                continue
            log = trace(source, *events)
            log["run"] = run
            if source == "lower":
                log.update(mode=mode, startedAt=987654)
            row[source] = f"{source}-{run}.json"
            self.save(row, source, log)
        return row

    def save(self, row, source, log):
        (self.path.parent / row[source]).write_text(json.dumps(log), encoding="utf-8")

    def batch(self, *rows):
        self.path.write_text(json.dumps(rows), encoding="utf-8-sig")
        return summarize(self.path)

    def test_historical_timing_pattern_is_local_and_does_not_infer_displacement(self):
        # Synthetic event order from the public #780 description, not the original log.
        kinds = ("move", "pointerdown", "drag", "pointerup", "move")
        row = self.trial("short", kinds, ("up", "release-action"), "release",
                         ("lock", "pass-off", "pass-on", "lock", "pass-off"))
        log = trace("pet", *kinds)
        log["run"] = row["run"]
        for event, ms in zip(log["events"], (3, 60, 71, 84, 105)):
            event["ms"] = ms
        self.save(row, "pet", log)
        result = self.batch(row)
        trial = result["trials"][0]
        self.assertEqual(trial["fromDownMs"], dict(request=11, pointerUp=24, firstMove=45, lost=None))
        self.assertTrue(trial["firstMoveAfterPointerUp"])
        self.assertIsNone(trial["confirmation"])
        self.assertEqual(trial["nativeLocks"], 2)
        self.assertEqual(trial["beforeLastLock"]["kind"], "pass-on")
        self.assertEqual(trial["lower"], "up-only")
        self.assertEqual(result["groups"][0]["upOnlyActions"], 1)

    def test_movement_is_independent_of_confirmation_and_missing_pointerup(self):
        rows = [self.trial("base"), self.trial("other", lower=("up",))]
        for i, changes in enumerate([dict(movement="unknown"), dict(movement="stationary"),
                                     dict(input="physical"), dict(side="right"), dict(case="held"), dict(side="free"),
                                     dict(case="free", side="free"), dict(scale=100), dict(mode="release"),
                                     dict(native=("lock",)), dict(pet=("pointerdown", "grip", "move"))]):
            rows.append(self.trial(f"D{i}", **changes))
        result = self.batch(*rows)
        self.assertEqual(len(result["groups"]), 12)
        self.assertEqual(result["groups"][0]["lower"], {"empty": 1, "up-only": 1})
        self.assertEqual(result["groups"][0]["releaseActions"], 0)
        trial = result["trials"][0]
        self.assertEqual(trial["captureLoss"], "without-up")
        self.assertEqual(trial["fromDownMs"]["lost"], 25)
        self.assertEqual(trial["confirmation"], "confirm-no")
        self.assertEqual(trial["movement"], "moved")
        self.assertIsNone(trial["fromDownMs"]["pointerUp"])
        self.assertIsNone(trial["fromDownMs"]["firstMove"])
        self.assertIsNone(trial["nativeLocks"])
        self.assertEqual(result["trials"][-1]["route"], "grip")

    def test_only_up_and_actions_are_distinct_from_complete_clicks(self):
        reports = self.batch(self.trial("full", lower=("down", "up", "click")),
                             self.trial("up", lower=("up",), mode="release"),
                             self.trial("release", lower=("down", "up", "release-action"), mode="release"),
                             self.trial("alone", lower=("up", "release-action"), mode="release"),
                             self.trial("extra", lower=("up", "up", "release-action"), mode="release"))
        button, release = reports["groups"]
        self.assertEqual(button["lower"], {"click": 1})
        self.assertEqual(release["lower"], {"up-only": 2, "release": 1, "incomplete": 1})
        self.assertEqual((release["releaseActions"], release["upOnlyActions"]), (3, 1))

    def test_duplicate_fields_cannot_hide_dropped_events_or_change_a_group(self):
        row = self.trial("duplicate")
        self.path.write_text(json.dumps([row]).replace('"side":', '"side":"right", "side":'))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            summarize(self.path)
        path = self.path.parent / row["pet"]
        path.write_text(path.read_text().replace('"dropped":', '"dropped":1, "dropped":'))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.batch(row)

    def test_attempts_without_a_verified_pet_press_are_listed_separately(self):
        result = self.batch(self.trial("refused", (), delivery="refused"),
                            self.trial("missing", (), delivery="sent"),
                            self.trial("wrong", (), ("down", "up", "click")),
                            self.trial("conflict", delivery="refused"), self.trial("ok"))
        self.assertEqual([r["reason"] for r in result["excluded"]],
                         ["refused", "no-down", "unmatched-down", "conflict"])
        self.assertEqual([t["run"] for t in result["trials"]], ["ok"])
        self.assertEqual(result["groups"][0]["total"], 1)
        with self.assertRaises(ValueError):
            self.batch(self.trial("bad", (), input="physical", delivery="refused"))

    def test_rejects_unrelated_or_ambiguous_actions_and_wrong_logs(self):
        row = self.trial("a")
        other = self.trial("b", native=("lock",))
        for invalid in [dict(row, movement=False), dict(row, case="free"), dict(row, case="held", extra={}),
                        dict(row, native=other["native"]), dict(row, lower="../lower-a.json")]:
            with self.assertRaises(ValueError):
                self.batch(invalid)
        for kinds in [("pointerdown", "pointerup"), ("drag", "pointerdown"),
                      ("pointerup", "pointerdown", "drag"), SYSTEM * 2, SYSTEM + ("pointercancel",),
                      SYSTEM + ("grip",), SYSTEM + ("contextmenu",), SYSTEM + ("edge-restore",)]:
            with self.subTest(kinds=kinds), self.assertRaises(ValueError):
                self.batch(self.trial("bad", kinds))

    def test_x11_capture_is_neither_a_system_drag_nor_a_grip(self):
        request = ("pointerdown", "capture", "x11", "lock", "lock-ok", "pointerup", "lost",
                   "confirm", "confirm-no", "unlock")
        result = self.batch(self.trial("x", request, movement="stationary", scale=100))
        trial = result["trials"][0]
        self.assertEqual(trial["confirmation"], "confirm-no")
        self.assertEqual(trial["route"], "x11")
        self.assertEqual(trial["fromDownMs"]["request"], 10)
        for duplicate in ("grip", "drag", "x11"):
            with self.assertRaises(ValueError):
                self.batch(self.trial("bad", request + (duplicate,)))
