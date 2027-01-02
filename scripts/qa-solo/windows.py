"""Opt-in QA for fresh MSVC standalone recipients. No NSIS installation."""
from contextlib import contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PROGRAM = "测试小白.exe"
OWNER = "com.yui100901.ai-fairy.solo.s"
TARGETS = ("webview", "cache", "private", "logs")
PET = "摸摸小白的头"
SAMPLE = "qa-receiver-canary.bin"
START = "退出并前往清除确认"
CONFIRM = "确认清除本只私人资料"
RETRY = "重试清除"
LOCKED = "本只资料未全部清除"


def check(condition, stage):
    if not condition:
        raise RuntimeError(stage)


def announce(step, **data):
    print("solo-qa", step, json.dumps(data, ensure_ascii=True, separators=(",", ":")), flush=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_build():
    import guard
    guard.check_runner()
    check(re.fullmatch("[a-f0-9]{40}", os.environ.get("GITHUB_SHA", "")), "QA revision")
    commit = os.environ["GITHUB_SHA"]
    config = json.loads((REPO / "src-tauri/gen/windows-qa.json").read_bytes())
    check(config == {"identifier": "com.yui100901.ai-fairy.qa-" + commit[:12],
                     "productName": "AI Fairy QA " + commit[:12]}, "unexpected QA build identity")
    target = REPO / os.environ.get("CARGO_TARGET_DIR", "src-tauri/target")
    template = REPO / "src-tauri/gen/solo-template/windows-x64.exe"
    runtime = target / "x86_64-pc-windows-msvc/release/fairy-solo.exe"
    check(digest(template) == digest(runtime), "template differs from MSVC runtime")
    announce("verified-build", revision=commit[:12], template=digest(template))
    # This example is also used by the normal check-installer --solo step.
    # Build it once for this test and run that exact executable for all six recipients.
    subprocess.run(["cargo", "build", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
                    "--example", "solo_windows", "--features", "embed-solo"],
                   cwd=REPO, check=True, timeout=900)
    example = target / os.environ.get("CARGO_BUILD_TARGET", "") / "debug/examples/solo_windows.exe"
    check(example.is_file(), "missing exporter")
    return example


def identity(value):
    check(isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value), "invalid QA receipt")
    return OWNER + value


def plain(path):
    metadata = path.lstat()
    return (stat.S_ISDIR(metadata.st_mode)
            and not getattr(metadata, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def remove_owned(path, inode):
    # Delete only the exact new directory successfully reserved in this run.
    check(plain(path) and path.stat().st_ino == inode, "owned directory replaced")
    for attempt in range(12):
        try:
            shutil.rmtree(path)
            return
        except OSError:
            if not path.exists():
                return
            if attempt == 11:
                raise
            time.sleep(.25)
            check(plain(path) and path.stat().st_ino == inode, "changed directory during cleanup")


@dataclass(frozen=True)
class Receiver:
    exe: Path
    key: str
    home: Path
    temp: Path
    original: str

    def env(self, override):
        return desktop.isolated_env(self.temp, override)

    def run(self, override):
        check(digest(self.exe) == self.original, "fixture changed")
        return desktop.Product(self.exe, self.env(override))

    def preferences(self):
        try:
            return json.loads((self.home / "preferences.json").read_bytes())
        except (FileNotFoundError, PermissionError, ValueError):
            return {}

    def request(self):
        return self.home / "cleanup-request"

    def view(self):
        return self.home / "webview"

    def scratch(self):
        # Only the receiver's new TEMP is examined. Rust creates its own
        # random child for each confirmation WebView2 environment.
        return {d.name for d in self.temp.iterdir() if d.is_dir() and plain(d)
                and (d / "EBWebView").is_dir()}


def receiver_check(item, label, audit=None):
    # Never open a sibling or enumerate someone else's directory. Read the
    # fixture and check the original single-file invariant in its new folder.
    exe = item.exe
    same = digest(exe) == item.original
    only = list(exe.parent.iterdir()) == [exe]
    # Only lstat exact, known potential sidecars. No filename, path or content
    # from an unexpected entry is ever inspected further or sent to the log.
    observed = {}
    if not only:
        for name, code in (("debug.log", "debug"), ("chrome_debug.log", "chrome"),
                           ("WebView2Loader.dll", "loader"), (PROGRAM + ".WebView2", "profile"),
                           ("EBWebView", "browser"), ("webview", "view"), ("logs", "logs"),
                           ("Crashpad", "crash"), (PROGRAM + ".log", "exeLog")):
            try:
                info = (exe.parent / name).lstat()
            except FileNotFoundError:
                continue
            observed[code] = info.st_size if stat.S_ISREG(info.st_mode) else None
    announce("receiver", label=label, unchanged=same, singleFile=only, known=observed)
    check(same, "receiver executable changed")
    if not only:
        check(audit is not None, "receiver side effects")
        audit.append(label)


def finish_audit(audit):
    announce("receiver-summary", withSideEffects=len(audit))
    check(not audit, "receiver side effects")


@contextmanager
def fresh(root, label, audit=None):
    work = root / label
    work.mkdir()
    out = work / "author"
    cmd = [exporter, str(out), "--fresh-offline"]
    announce("export", label=label)
    result = subprocess.run(cmd, cwd=work, stdout=subprocess.PIPE,
                            env=desktop.isolated_env(work), timeout=45, check=True)
    value = json.loads(result.stdout)
    check(value["name"] == PROGRAM and not value["signed"], "unexpected sample name")
    key = value["receipt"]["manifestDigest"]
    home = desktop.local_data() / identity(key)
    # An existing path is never opened, reused, followed, or removed.
    home.mkdir(exist_ok=False)
    inode = home.stat().st_ino
    try:
        check(plain(home), "non-directory recipient")
        tmp = work / "runtime"
        tmp.mkdir()
        dest = work / "接收 单宠"
        dest.mkdir()
        exe = dest / PROGRAM
        shutil.copyfile(out / PROGRAM, exe)
        check(exe.stat().st_size == value["bytes"], "copy length")
        check(digest(out / PROGRAM) == digest(exe), "copy content")
        r = Receiver(exe, key, home, tmp, digest(exe))
        announce("self-check", label=label, emptyIdentity=True)
        subprocess.run([exe, "--solo-self-check"], env=r.env(None),
                       cwd=dest, timeout=30, check=True)
        check(not any(home.iterdir()), "self-check started a recipient")
        announce("fresh", label=label, image=r.original)
        yield r
        receiver_check(r, label, audit)
    finally:
        remove_owned(home, inode)


def marker_set(owner):
    markers = {}
    for folder in TARGETS:
        parent = owner.home / folder
        parent.mkdir(exist_ok=True)
        check(plain(parent), "test directory type")
        path = parent / SAMPLE
        with path.open("xb") as stream:
            stream.write(os.urandom(32))
        markers[path] = digest(path)
    return markers


def intact(markers):
    return all(path.is_file() and digest(path) == sha for path, sha in markers.items())


def ordinary(app, who, ui):
    panel = ui.settings(app) if ui.session else ui.find(app, PET)
    desktop.wait_for(lambda: (who.view() / "EBWebView").is_dir(), "WebView2 ordinary profile")
    return panel


def request(app, panel, r, ui):
    if ui.ask(app, panel, START) != "yes":
        ui.press(app, panel, "关于与本机数据", "expand")
    check(ui.find(app, START) == panel, "wrong settings window")
    old = r.scratch()
    ui.press(app, panel, START)
    confirm = confirmation(app, r, ui, old)
    check(desktop.owner(confirm) != app.initial, "missing restart")
    return confirm


def confirmation(app, r, ui, old):
    review = ui.find(app, CONFIRM, 32)
    check(r.request().read_text(encoding="ascii") == r.key, "request identity")
    check(ui.find(app, r.key[:12], contains=True) == review, "review identity")
    desktop.wait_for(lambda: r.scratch() - old, "confirmation scratch")
    return review


def busy(app, review, r, ui):
    marker = r.view() / SAMPLE
    lock = desktop.exclusive(marker)
    try:
        ui.press(app, review, CONFIRM)
        check(ui.find(app, RETRY, 30) == review, "missing retry")
        check(ui.find(app, LOCKED, contains=True) == review, "missing busy notice")
        check(r.request().read_text(encoding="ascii") == r.key, "busy lost request")
    finally:
        desktop.close(lock)
    check(marker.is_file(), "ignored exclusive lock")


@contextmanager
def reviewed(owner, override, ui, markers):
    if ui.session:
        with owner.run(override) as app:
            panel = ordinary(app, owner, ui)
            if not markers:
                ui.press(app, panel, "静音", "toggle")
                desktop.wait_for(lambda: owner.preferences().get("muted"), "preference persisted")
                markers.update(marker_set(owner))
            else:
                check(owner.preferences().get("muted"), "lost settings after cancel")
            yield app, request(app, panel, owner, ui)
        return
    # A non-interactive runner cannot deliver Shift+F10. Exercise a real
    # pending-request startup separately. No global input or fabricated UI
    # events. The settings request and orderly ordinary shutdown stay pending.
    if not markers:
        prefs = dict(version=1, muted=True, topmost=True, through=False, scale=1, position=None)
        with (owner.home / "preferences.json").open("xb") as f:
            f.write(json.dumps(prefs).encode("ascii"))
        with owner.run(override) as app:
            ordinary(app, owner, ui)
            markers.update(marker_set(owner))
            app.close_fixture()
        check(owner.preferences().get("muted"), "missing seeded preference")
    with owner.request().open("xb") as f:
        f.write(owner.key.encode("ascii"))
    old = owner.scratch()
    with owner.run(override) as app:
        yield app, confirmation(app, owner, ui, old)


def cleanup(root, case, ui, audit=None):
    private = root / case
    private.mkdir()
    caller = private / "caller"
    caller.mkdir()
    sentinel = caller / SAMPLE
    sentinel.write_bytes(os.urandom(32))
    caller_sha = digest(sentinel)
    override_key = "WEBVIEW2_USER_DATA_FOLDER"
    caller_value = os.environ.get(override_key)
    with fresh(private, "A", audit) as a, fresh(private, "B", audit) as b:
        check(a.key != b.key and a.exe.name == b.exe.name, "identities")
        override = {"default": None, "own": a.view(), "caller": caller}[case]
        # The two processes intentionally receive the same override value.
        # No service, credential, tray option or system setting is configured.
        with b.run(override) as other:
            b_panel = ordinary(other, b, ui)
            b_canary = marker_set(b)
            a_canary = {}
            announce("neighbor-ready", mode=case, interactive=ui.session is not None)
            with reviewed(a, override, ui, a_canary) as (app, review):
                check(not a.view().samefile(b.view()), "shared profile")
                check(intact(a_canary), "cleanup before consent")
                ui.press(app, review, "取消并退出")
                app.wait_exit()
            check(not a.request().exists() and intact(a_canary), "cancel changed files")
            announce("cancelled", mode=case, normalProfiles=2, scratch=True, ownership=True)
            with reviewed(a, override, ui, a_canary) as (app, review):
                prefs = digest(a.home / "preferences.json")
                busy(app, review, a, ui)
                # Preserve a pending request across another explicit launch.
                # The original process removes the override before it restarts.
                ui.press(app, review, "稍后重试")
                app.wait_exit()
            check(a.request().read_text(encoding="ascii") == a.key, "deferred request missing")
            announce("deferred", mode=case, exclusiveLock=True)
            old = a.scratch()
            with a.run(override) as app:
                review = confirmation(app, a, ui, old)
                busy(app, review, a, ui)
                ui.press(app, review, RETRY)
                app.wait_exit()
            check(not any((a.home / name).exists() for name in (*TARGETS, "cleanup-request",
                                                                ".retired-private")), "incomplete purge")
            check(a.preferences().get("muted") and digest(a.home / "preferences.json") == prefs,
                  "desktop preferences changed")
            check(intact(b_canary) and not b.request().exists(), "neighbor changed")
            check(digest(sentinel) == caller_sha and list(caller.iterdir()) == [sentinel],
                  "caller directory changed")
            check(os.environ.get(override_key) == caller_value, "parent environment changed")
            control = "退出本只" if ui.session else PET
            check(ui.ask(other, b_panel, control) == "yes", "neighbor not responsive")
            if ui.session:
                ui.press(other, b_panel, control)
                other.wait_exit()
            else:
                other.close_fixture()
            check(intact(b_canary), "neighbor shutdown changed canaries")
            announce("cleanup", mode=case, locked=2, deferred=True, retry=True, keptPrefs=True,
                     keptCaller=True, keptOther=True, reviewExited=True,
                     ordinaryGraceful=ui.session is not None)


def preflight(folder):
    # Independent receipt, profile ownership, Unicode copy and self-check.
    # Finish this stage even if UI Automation is unavailable on the runner.
    with fresh(folder, "preflight") as sample:
        check(not any(sample.home.iterdir()), "preflight residual data")
    announce("non-ui-complete", receipt=True, independentCopy=True, ownerRemoved=True)


def failure(step, error):
    frame = error.__traceback__
    locations = []
    while frame:
        code = frame.tb_frame.f_code
        if Path(code.co_filename).parent == HERE:
            locations.append([Path(code.co_filename).name, frame.tb_lineno])
        frame = frame.tb_next
    reason = str(error) if isinstance(error, RuntimeError) else type(error).__name__
    announce(step, reason=reason, winerror=getattr(error, "winerror", None),
             hresult=getattr(error, "hresult", None), frames=locations[-5:])


def main():
    global desktop, exporter
    exporter = verify_build()
    import desktop
    import guard
    try:
        session = guard.Session()
    except guard.Blocked as error:
        session = None
        announce("pending", scope="settings shortcut and automatic restart", reason=str(error))
    base = Path(os.environ["RUNNER_TEMP"])
    check(base.is_absolute(), "runner temp")
    with tempfile.TemporaryDirectory(prefix="solo-ui-qa-", dir=base) as name:
        folder = Path(name)
        preflight(folder)
        audit = []
        with desktop.Controls(session) as ui:
            for mode in ("own", "default", "caller"):
                announce("start", mode=mode)
                cleanup(folder, mode, ui, audit)
        finish_audit(audit)
    announce("complete", cleanup=3, interactive=session is not None)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        failure("failed", error)
        raise SystemExit(1)
