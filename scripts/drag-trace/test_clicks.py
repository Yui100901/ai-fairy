import json
from pathlib import Path
import tempfile
import unittest

from clicks import summarize


CLICK = ("down", "up", "click")
PET = ("pointerdown", "down", "capture", "pointerup", "up", "lost", "click")


class ClickTrials(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.manifest = Path(folder.name) / "trials.json"

    def trial(self, run, pet=(), lower=(), mode="button", native=False, **options):
        row = dict(run=run, input="automation", path="direct", delivery="sent",
                   target="visible", model="3d", side="left", scale=150)
        row.update(options)
        logs = dict(pet=pet, lower=lower)
        if native:
            logs["native"] = ("pass-on", "pass-off")
        for source, kinds in logs.items():
            events = [dict(seq=i, kind=kind, ms=2) for i, kind in enumerate(kinds, 1)]
            log = dict(schema=1, source=source, run=run, startedAt=20, events=events, dropped=0)
            if source == "lower":
                log.update(mode=mode, startedAt=1)
            row[source] = f"{source}-{run}.json"
            (self.manifest.parent / row[source]).write_text(json.dumps(log), encoding="utf8")
        return row

    def report(self, rows):
        self.manifest.write_text(json.dumps(rows), encoding="utf-8-sig")
        return summarize(self.manifest)

    def test_delivery_observation_and_incomplete_streams(self):
        cases = [
            ("refused", ("blur",), ("enter",), "refused"),
            ("refused", (), CLICK, "conflict"),
            ("unknown", (), (), "empty"),
            ("sent", (), (), "empty"),
            ("sent", PET, (), "pet-click"),
            ("sent", (), CLICK, "lower-click"),
            ("sent", PET, ("up",), "both"),
            ("sent", (), ("up",), "lower-up-only"),
            ("sent", ("pointerdown",), CLICK, "both"),
            ("sent", ("pointerdown", "pointercancel"), (), "incomplete"),
            ("sent", (), CLICK * 2, "incomplete"),
            ("sent", (), ("click", "down", "up"), "incomplete"),
        ]
        result = self.report([self.trial(f"W{i}", p, l, delivery=d)
                              for i, (d, p, l, _) in enumerate(cases)])
        self.assertEqual([t["outcome"] for t in result["trials"]], [c[-1] for c in cases])
        self.assertEqual(result["trials"][6]["lower"], "up-only")
        self.assertEqual(result["groups"][0]["outcomes"], {"refused": 1, "conflict": 1})
        self.assertEqual(result["groups"][2]["outcomes"]["both"], 2)

    def test_calibration_releases_and_different_conditions_are_not_combined(self):
        rows = [self.trial("baseline", lower=CLICK), self.trial("same", lower=CLICK)]
        for i, change in enumerate([dict(path="calibration"), dict(path="hover"), dict(side="right"),
                                    dict(scale=100), dict(target="transparent"), dict(model="2d"),
                                    dict(input="physical"), dict(native=True)]):
            rows.append(self.trial(f"t{i}", lower=CLICK, **change))
        rows.append(self.trial("u", lower=("up", "release-action"), mode="release"))
        rows.append(self.trial("r", lower=("down", "up", "release-action"), mode="release"))
        result = self.report(rows)
        self.assertEqual(len(result["groups"]), 10)
        self.assertEqual(result["groups"][0]["outcomes"], {"lower-click": 2})
        self.assertEqual(result["groups"][-1]["outcomes"], {"lower-release": 1, "lower-up-only": 1})
        self.assertEqual(sum(group["total"] for group in result["groups"]), len(rows))

    def test_invalid_metadata_and_mismatched_traces(self):
        row = self.trial("case", PET)
        other = self.trial("other", native=True)
        for patch in [dict(run="other"), dict(lower=other["lower"]), dict(native=other["native"]),
                      dict(input="physical", delivery="refused"), dict(scale=150.0), dict(side="x"),
                      dict(pet="../pet-case.json"), dict(lower="C:\\lower.json"), dict(coordinates=[])]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                self.report([dict(row, **patch)])
        for invalid in [[], [row, row], [row] * 129, [self.trial("drag", ("down", "drag", "lost"))]]:
            with self.assertRaises(ValueError):
                self.report(invalid)
        self.manifest.write_bytes(b" " * 65536 + b"[]")
        with self.assertRaisesRegex(ValueError, "64 KiB"):
            summarize(self.manifest)

    def test_trace_links_cannot_alias_files_outside_the_trial_directory(self):
        row = self.trial("sample", PET)
        link = self.manifest.parent / "link.json"
        try:
            link.symlink_to(self.manifest.parent / row["pet"])
        except OSError:
            self.skipTest("symbolic links unavailable")
        with self.assertRaises(ValueError):
            self.report([dict(row, pet=link.name)])


if __name__ == "__main__":
    unittest.main()
