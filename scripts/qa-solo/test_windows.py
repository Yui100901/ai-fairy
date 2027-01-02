"""Runner-independent checks. No win32 calls and no installed program."""
from contextlib import contextmanager
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

import guard
import windows as qa


class Preflight(unittest.TestCase):
    def test_hosted_dispatch_only(self):
        env = dict(CI="true", GITHUB_ACTIONS="true", GITHUB_EVENT_NAME="workflow_dispatch",
                   GITHUB_REPOSITORY="Yui100901/ai-fairy", RUNNER_ENVIRONMENT="github-hosted",
                   RUNNER_ARCH="X64", RUNNER_OS="Windows", GITHUB_RUN_ID="1", RUNNER_TEMP="X")
        guard.allowed(env, "win32", 20348, True)
        for key in env:
            with self.subTest(key=key), self.assertRaises(guard.Blocked):
                guard.allowed(dict(env, **{key: ""}), "win32", 20348, True)
        for args in [("linux", 20348, True), ("win32", 19045, False), ("win32", 20348, False)]:
            with self.assertRaises(guard.Blocked):
                guard.allowed(env, *args)

    def test_paths_and_cleanup_require_exact_identity(self):
        self.assertEqual(qa.identity("a" * 64), qa.OWNER + "a" * 64)
        for key in [None, "a" * 63, "A" * 64, "../" + "a" * 61, "x" * 64]:
            with self.assertRaises(RuntimeError):
                qa.identity(key)
        with TemporaryDirectory() as root:
            test = Path(root) / "recipient"
            test.mkdir()
            inode = test.stat().st_ino
            with self.assertRaises(RuntimeError):
                qa.remove_owned(test, inode + 1)
            self.assertTrue(test.is_dir())
            qa.remove_owned(test, inode)
            self.assertFalse(test.exists())

    def test_sidecars_retain_failure_without_reading_data_or_stopping_other_cases(self):
        with TemporaryDirectory() as top, patch.object(qa, "announce") as log:
            exe = Path(top) / qa.PROGRAM
            exe.write_bytes(b"fixture")
            item = NS(exe=exe, original=qa.digest(exe))
            audit = []
            qa.receiver_check(item, "B", audit)
            qa.finish_audit(audit)
            (exe.parent / "debug.log").write_bytes(b"do not print")
            (exe.parent / "unknown-other-name").mkdir()
            qa.receiver_check(item, "A", audit)
            self.assertEqual(log.call_args.kwargs["known"], {"debug": 12})
            self.assertNotIn("do not print", str(log.mock_calls))
            self.assertNotIn("unknown-other-name", str(log.mock_calls))
            self.assertNotIn(top, str(log.mock_calls))
            with self.assertRaisesRegex(RuntimeError, "side effects"):
                qa.finish_audit(audit)
            with self.assertRaisesRegex(RuntimeError, "side effects"):
                qa.receiver_check(item, "preflight")
            exe.write_bytes(b"tampered")
            with self.assertRaisesRegex(RuntimeError, "executable changed"):
                qa.receiver_check(item, "B", audit)

    def test_all_scripts_parse(self):
        here = Path(__file__).parent
        for path in here.glob("*.py"):
            compile(path.read_bytes(), str(path), "exec")


class Matrix(unittest.TestCase):
    """A fake recipient tests the verifier, never the product."""
    @contextmanager
    def fresh(self, root, name, audit=None):
        home = root / name
        home.mkdir()
        tmp = home / "temp"
        tmp.mkdir()
        item = qa.Receiver(home / qa.PROGRAM, name.lower() * 64, home, tmp, "-")
        self.items[name] = item
        yield item

    @contextmanager
    def launch(self, item, override):
        self.overrides.append(override)
        item.view().mkdir(exist_ok=True)
        if item.request().exists():
            self.scratch(item)
        else:
            (item.view() / "EBWebView").mkdir(exist_ok=True)
        yield NS(item=item, initial=101, wait_exit=lambda: None, close_fixture=lambda: None)

    def scratch(self, item):
        path = item.temp / str(len(item.scratch())) / "EBWebView"
        path.mkdir(parents=True)

    def press(self, app, hwnd, label, *args):
        item = app.item
        self.events.append(label)
        if label == "静音":
            (item.home / "preferences.json").write_text('{"muted":true}')
        elif label == qa.START:
            item.request().write_text(item.key)
            self.scratch(item)
        elif label == "取消并退出":
            item.request().unlink()
            if self.error == "damaged during cancel":
                (item.view() / qa.SAMPLE).unlink()
        elif label == qa.CONFIRM:
            self.assertEqual(self.locked, item.view() / qa.SAMPLE)
            if self.error == "ignored lock":
                self.locked.unlink()
        elif label == qa.RETRY:
            self.assertIsNone(self.locked)
            item.request().unlink()
            for sub in qa.TARGETS:
                shutil.rmtree(item.home / sub)
            if self.error == "remaining data":
                item.view().mkdir()
            if self.error == "neighbor altered":
                (self.items["B"].view() / qa.SAMPLE).unlink()
            if self.error == "caller altered":
                (item.home.parent / "caller" / "extra").touch()

    def exercise(self, mode, active, error=None):
        self.events, self.items, self.error, self.overrides = [], {}, error, []
        fake = NS(owner=lambda hwnd: 202, wait_for=lambda fn, reason: self.assertTrue(fn(), reason),
                  exclusive=lambda path: setattr(self, "locked", path),
                  close=lambda handle: setattr(self, "locked", None))
        ui = NS(settings=lambda app: 1, ask=lambda *args: "yes", press=self.press,
                find=lambda *args, **kwargs: 1, session=active or None)
        with TemporaryDirectory() as top, patch.object(qa, "desktop", fake, create=True), \
             patch.object(qa, "announce"), patch.object(qa, "fresh", self.fresh), \
             patch.object(qa.Receiver, "run", lambda item, override: self.launch(item, override)):
            qa.cleanup(Path(top), mode, ui)
            expected = dict(default=None, caller=Path(top) / mode / "caller",
                            own=self.items["A"].view())[mode]
            self.assertEqual(set(self.overrides), {expected})
            self.assertEqual(self.events.count(qa.START), 2 if active else 0)
            self.assertEqual(self.events.count(qa.CONFIRM), 2)
            self.assertEqual(self.events.count(qa.RETRY), 1)

    def test_three_overrides_and_separate_noninteractive_group(self):
        for mode in ("own", "default", "caller"):
            for active in (True, False):
                with self.subTest(mode=mode, active=active):
                    self.exercise(mode, active)

    def test_negative_controls(self):
        for error, reason in [("damaged during cancel", "cancel changed"),
                              ("ignored lock", "ignored exclusive"),
                              ("remaining data", "incomplete purge"),
                              ("neighbor altered", "neighbor changed"),
                              ("caller altered", "caller directory")]:
            with self.subTest(error=error), self.assertRaisesRegex(RuntimeError, reason):
                self.exercise("caller", True, error)


if __name__ == "__main__":
    unittest.main()
