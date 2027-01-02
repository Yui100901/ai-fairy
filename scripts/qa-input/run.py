"""Temporary #780/#783 measurements on a dedicated, manual windows-2022 runner."""
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
import sys
import tempfile
import time

from build import test_binary
from desktop import Desktop
from guard import Blocked, check_runner, need
from measure import perform
from report import plan, result, summary

HERE = Path(__file__).resolve().parent
LIMIT = 630


def emit(**values):
    print('QA_INPUT', json.dumps(values, ensure_ascii=True, separators=(',', ':')), flush=True)


def wait_for_window(folder, child, role, run):
    end = time.monotonic() + (26 if role == 'pet' else 8)
    while time.monotonic() < end:
        need(child.poll() is None, role + '-process-exited')
        try:
            state = json.loads((folder / (role + '-ready.json')).read_text(encoding='utf-8'))
        except (OSError, ValueError):
            time.sleep(.075)
            continue
        need(state['run'] == run, 'unexpected-owner')
        return state
    raise Blocked(role + '-ready-timeout')


def launch(folder, args, extra):
    env = {**os.environ, 'TEMP': str(folder), 'TMP': str(folder), **extra}
    env.pop('FAIRY_DRAG_DEVTOOLS', None)
    # No debug port, pre-existing browser profile or other WebView2 overrides.
    for key in list(env):
        if key.upper().startswith('WEBVIEW2_'):
            del env[key]
    return sp.Popen(args, env=env, cwd=folder, stdin=sp.DEVNULL, stdout=sp.DEVNULL,
                    stderr=sp.DEVNULL, creationflags=sp.CREATE_NO_WINDOW)


def child_status(folder, children, row):
    # No browser stdout, stderr or absolute paths in CI. A test process
    # exit is not a substitute for the source traces.
    row['lowerExit'] = children[0].returncode
    if len(children) == 2:
        row['petExit'] = children[1].returncode
        path = folder / 'pet-status.json'
        if path.is_file():
            state = json.loads(path.read_text(encoding='utf-8'))
            need(state['run'] == row['run'], 'wrong-child-owner')
            stage = state['observation']
            labels = ('recorded', 'missing observation', 'recorder changed', 'recorder stopped',
                      'missing receipt', 'invalid trace', 'wrong trace', 'unexpected URL',
                      'script dispatch failed', 'page did not respond', 'oversized page record',
                      'invalid page result', 'record failed', 'controller timeout')
            row['receipt'] = stage if stage in labels else 'other-error'
        else:
            row['receipt'] = 'missing-status'
    if any(p.returncode != 0 for p in children) or row.get('receipt', 'recorded') != 'recorded':
        row.setdefault('reason', 'test-child-failed')


def detail(problem):
    # The strict analyzer retains full ownership of the format. Only map
    # known errors; never print untrusted file contents or OS exceptions.
    if isinstance(problem, ValueError):
        for prefix in ('invalid pet trace', 'invalid native trace', 'invalid lower trace',
                       'invalid pet event', 'invalid native event', 'invalid lower event',
                       'incomplete pet trace', 'incomplete native trace', 'different trial IDs',
                       'expected a click trial', 'expected one uncancelled drag',
                       'invalid drag order', 'invalid metadata', 'duplicate JSON field'):
            if str(problem).startswith(prefix):
                return prefix
    return type(problem).__name__


def sample(folder, host, trial, row):
    began = time.monotonic()
    d = Desktop()
    d.audit = row
    run = row['run']
    (folder / 'owner').write_text(run, encoding='ascii')
    children = []
    complete = False
    try:
        lower = launch(folder, [sys.executable, '-B', str(HERE / 'receiver.py'), trial['mode']], {})
        children.append(lower)
        ready = wait_for_window(folder, lower, 'lower', run)
        d.attach('lower', lower, ready['hwnd'])
        row['scale'] = d.scale
        x, y = d.width // 2, d.height // 2
        center = (x - 40, y)
        time.sleep(.17)
        need(d.owner(center) == 'lower', 'cannot-calibrate-lower')
        color = d.color(center)
        need(color == d.color((x+40, y)) == d.color((x, y-40)), 'nonuniform-control')
        if trial['path'] != 'calibration':
            pet = launch(folder, [str(host), '--ignored', '--exact', 'smoke::windows_input::trial',
                                  '--test-threads', '1'], {
                'FAIRY_DRAG_TRACE': run, 'FAIRY_DRAG_WINDOW': 'solo-view',
                'FAIRY_QA_CONTROL': trial['model'],
            })
            children.append(pet)
            ready = wait_for_window(folder, pet, 'pet', run)
            d.attach('pet', pet, ready['hwnd'])
            need(ready['dpr'] == d.scale / 100, 'webview-dpi-mismatch')
            time.sleep(.42)
        row['readyMs'] = round((time.monotonic()-began)*1000)
        complete = True
        try:
            perform(d, trial, row, color, center)
        except Blocked as problem:
            row['reason'] = str(problem)
    finally:
        try:
            d.release()
        finally:
            (folder / 'stop').touch()
            for child in children:
                try:
                    child.wait(timeout=8)
                except sp.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)
                    row['shutdown'] = 'test-child-timeout'
    if complete:
        child_status(folder, children, row)
        try:
            result(folder, trial, row)
        except (ValueError, OSError) as problem:
            # Keep trace failures separate from a precondition failure.
            row['traceError'] = detail(problem)
            row.setdefault('reason', 'incomplete-or-unclassifiable-trace')
        if trial['path'] == 'calibration':
            need('reason' not in row, 'failed-lower-calibration')


def run():
    check_runner()
    import tkinter  # noqa: F401 - fail early if Tk is unavailable
    desktop = Desktop()
    emit(status='preflight', host='windows-2022', width=desktop.width, height=desktop.height,
         image2022=os.environ.get('ImageOS', '').lower() in ('win22', 'windows-2022'))
    host = test_binary()
    rows = []
    missing = set()
    start = time.monotonic()
    try:
        for trial in plan():
            if trial.get('model') in missing:
                continue
            need(time.monotonic() - start < LIMIT, 'group-timeout')
            row = dict(run=secrets.token_hex(12), delivery='refused', **trial)
            rows.append(row)
            try:
                with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP'],
                                                 prefix='qa-input-', ignore_cleanup_errors=True) as path:
                    sample(Path(path), host, trial, row)
            except Blocked as e:
                row.setdefault('reason', str(e))
                raise
            finally:
                row.pop('_point', None)
                emit(status='trial', **row)
            issue = row.get('reason')
            if issue == 'missing-red-blue-controls':
                missing.add(trial['model'])
            elif issue in ('foreground-transition', 'foreign-foreground', 'test-child-failed'):
                # No failed child may still be running when we move on.
                need(row.get('petExit') is not None and row.get('lowerExit') is not None,
                     'unknown-child-exit')
                # A new process pair gets a new eligibility check. Never
                # resume the old action or proceed with an unbalanced down.
                need(row['delivery'] == 'refused' or row.get('balance') == 'sent',
                     'unbalanced-gesture')
            elif issue and issue not in ('unverified-before-press', 'wrong-start-pixel',
                                         'unstable-color', 'initial-route-unsettled', 'no-clear-gap',
                                         'incomplete-or-unclassifiable-trace'):
                raise Blocked(issue)
    finally:
        emit(status='summary', **summary(rows), unsupportedModels=sorted(missing))
    need(any(r.get('evidence') in ('upper', 'lower') for r in rows), 'no-eligible-click-traces')
    need(any('drag' in r for r in rows), 'no-drag-traces')
    emit(status='measured', complete=len(rows)==30 and all('reason' not in r for r in rows))


if __name__ == '__main__':
    try:
        run()
    except Blocked as exc:
        emit(status='blocked', reason=str(exc))
        raise SystemExit(2)
    except (ImportError, OSError, sp.SubprocessError, ValueError) as exc:
        emit(status='failed', reason=type(exc).__name__)
        raise SystemExit(1)
