"""Run with python -m unittest discover -s scripts/drag-trace -p test_lower.py."""
from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import tempfile
import unittest

import lower


class TraceTests(unittest.TestCase):
    def test_limit_and_exclusive_utf8_output(self):
        trace = lower.Trace("A_1-2", "release")
        for _ in range(2051):
            trace.record("enter")
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "trace.json"
            trace.save(output)
            with self.assertRaises(FileExistsError):
                lower.Trace("other", "button").save(output)
            data = json.loads(output.read_text(encoding="utf-8"))
        events = data.pop("events")
        self.assertIsInstance(data.pop("startedAt"), int)
        self.assertEqual(data, dict(schema=1, source="lower", run="A_1-2",
                                    mode="release", dropped=3))
        self.assertEqual(len(events), 2048)
        last = 0
        for seq, event in enumerate(events, 1):
            self.assertIsInstance(event["ms"], int)
            self.assertGreaterEqual(event["ms"], last)
            last = event["ms"]
            self.assertEqual(event, dict(seq=seq, ms=last, kind="enter"))

    def test_rejects_invalid_run_and_existing_file_before_opening_window(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "trace.json"
            for run in ("", "../run", "a" * 49, "x\n", "现场", "ok"):
                if run == "ok":
                    output.write_bytes(b"keep")
                with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                    lower.main(["--run", run, "--mode", "button", "--output", str(output)])
                self.assertEqual(error.exception.code, 2)
            self.assertEqual(output.read_bytes(), b"keep")


class ControlTests(unittest.TestCase):
    def observe(self, mode):
        try:
            window = lower.tk.Tk()
        except lower.tk.TclError as error:
            self.skipTest(f"Tk display required: {error}")
        self.addCleanup(window.destroy)
        window.geometry("240x160+10+10")
        trace = lower.Trace("controls", mode)
        target = lower.install(window, trace)
        window.update()
        target.event_generate("<Enter>", x=40, y=40)
        # A release alone, then an ordinary press and release on this widget.
        for event in ("<ButtonRelease-1>", "<ButtonPress-1>", "<ButtonRelease-1>"):
            target.event_generate(event, x=40, y=40)
            window.update()
        return [e["kind"] for e in trace.data["events"]
                if e["kind"] in {"down", "up", "click", "release-action"}]

    def test_normal_button_needs_a_press(self):
        self.assertEqual(self.observe("button"), ["up", "down", "up", "click"])

    def test_release_only_action_has_no_press_requirement(self):
        self.assertEqual(self.observe("release"),
                         ["up", "release-action", "down", "up", "release-action"])


if __name__ == "__main__":
    unittest.main()
