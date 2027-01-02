"""One temporary offline test WebView at a time. No desktop input or screenshots."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess as sp
import sys
import tempfile

from fixture import CASES, webm
from review import review

ROOT = Path(__file__).resolve().parents[2]


def emit(**record):
    print('QA_POSTER', json.dumps(record, separators=(',', ':')), flush=True)


def environment():
    if sys.platform == 'win32':
        version = sys.getwindowsversion()
        expected = dict(CI='true', GITHUB_ACTIONS='true', RUNNER_ENVIRONMENT='github-hosted',
                        GITHUB_EVENT_NAME='workflow_dispatch', RUNNER_ARCH='X64', RUNNER_OS='Windows')
        if (version.build != 20348 or version.product_type != 3 or
                any(os.environ.get(k) != v for k, v in expected.items()) or
                os.environ.get('GITHUB_REPOSITORY', '').lower() != 'yui100901/ai-fairy' or
                Path(os.environ['GITHUB_WORKSPACE']).resolve() != ROOT or
                sp.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
                != os.environ.get('GITHUB_SHA')):
            raise RuntimeError('requires-manual-hosted-windows-2022')
        return os.environ['RUNNER_TEMP']
    if sys.platform == 'linux' and os.environ.get('FAIRY_SOLO_WEBKIT_TEST') == 'xvfb':
        return None
    raise RuntimeError('requires-private-test-runner')


def test_binary():
    public = ROOT / 'src-tauri' / 'gen' / 'solo-web'
    backup = public.with_name('poster-' + secrets.token_hex(10))
    if public.is_symlink() or (public.exists() and not public.is_dir()):
        raise RuntimeError('unexpected-web-assets')
    saved = public.exists()
    if saved:
        public.rename(backup)
    try:
        sp.run(['node', 'node_modules/vite/bin/vite.js', 'build', '--config',
                'scripts/qa-poster/vite.config.ts'], cwd=ROOT, check=True, timeout=105)
        if not any(b'qaPoster733' in p.read_bytes() for p in public.rglob('*.js')):
            raise RuntimeError('missing-test-probe')
        compiled = sp.run(['cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml',
                           '--locked', '--features', 'solo-example', '--bin', 'fairy-solo',
                           '--no-run', '--message-format=json-render-diagnostics'],
                          cwd=ROOT, stdout=sp.PIPE, check=True, timeout=420)
        hosts = []
        for line in compiled.stdout.splitlines():
            report = json.loads(line)
            if (report.get('reason') == 'compiler-artifact' and report.get('executable')
                    and report['target']['name'] == 'fairy-solo' and report['profile']['test']):
                hosts.append(Path(report['executable']))
        if len(hosts) != 1 or not hosts[0].is_absolute() or not hosts[0].is_file():
            raise RuntimeError('missing-test-binary')
        return hosts[0]
    finally:
        if public.exists():
            shutil.rmtree(public)
        if saved:
            backup.rename(public)


def invocation(binary, folder, case):
    run = secrets.token_hex(12)
    (folder / 'owner').write_text(run, encoding='ascii')
    (folder / 'movie.webm').write_bytes(webm(case))
    args = [str(binary), '--exact', 'smoke::poster::trial',
            '--ignored', '--nocapture', '--test-threads', '1']
    common = dict(TMP=str(folder), TMPDIR=str(folder), TEMP=str(folder),
                  FAIRY_QA_POSTER_RUN=run, FAIRY_QA_POSTER_CASE=case)
    if sys.platform == 'win32':
        keys = ('GITHUB_ACTIONS', 'GITHUB_EVENT_NAME', 'RUNNER_ENVIRONMENT', 'SystemRoot',
                'SystemDrive', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
                'Path', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH')
        env = {k: os.environ[k] for k in keys if k in os.environ}
        return args, {**env, **common}
    env = dict(PATH='/usr/bin:/bin', LANG='C.UTF-8', GDK_BACKEND='x11',
               LIBGL_ALWAYS_SOFTWARE='1', WEBKIT_DISABLE_DMABUF_RENDERER='1', LP_NUM_THREADS='2',
               FAIRY_SOLO_WEBKIT_TEST='xvfb')
    for key in ('HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME',
                'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'):
        (folder / key).mkdir(mode=0o700)
        env[key] = str(folder / key)
    # Separate framebuffer, X11 compositor and bus for the one synthetic window.
    shell = ('xfwm4 --compositor=on >/dev/null 2>&1 & wm=$!; '
             'trap \'kill "$wm" 2>/dev/null || :\' EXIT; '
             'python3 -B "$1" && shift && kill -0 "$wm" && "$@"')
    waiter = str(Path(__file__).resolve().with_name('wait_x11.py'))
    return ['dbus-run-session', '--', 'xvfb-run', '-a', '-s',
            '-screen 0 1200x800x24 -nolisten tcp', 'sh', '-c', shell, 'sh', waiter, *args], {**env, **common}


def trial(binary, location, case):
    with tempfile.TemporaryDirectory(dir=location, prefix='qa-poster-',
                                     ignore_cleanup_errors=True) as path:
        folder = Path(path)
        args, env = invocation(binary, folder, case)
        result = sp.run(args, cwd=folder, stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE,
                        env=env, timeout=38, creationflags=getattr(sp, 'CREATE_NO_WINDOW', 0))
        rows = [json.loads(line.split(b'QA_POSTER_RAW ', 1)[1]) for line in result.stdout.splitlines()
                if b'QA_POSTER_RAW ' in line]
        data = review(case, rows)
        for line in result.stdout.splitlines():
            for mark, key in ((b'QA_POSTER_ENGINE ', 'webview'), (b'QA_POSTER_STOP ', 'stop')):
                if mark in line:
                    data[key] = line.partition(mark)[2][:80].decode('utf-8', errors='replace')
        if result.returncode or b'test result: ok. 1 passed;' not in result.stdout:
            data['errors']['host-failed'] = 1
        return data


def run():
    location = environment()
    host = test_binary()
    stable, strict = 0, 0
    for case in CASES:
        try:
            report = trial(host, location, case)
            stable += not report['errors']
            strict += not report['errors'] and not report['handoff']
            emit(case=case, **report)
        except (ValueError, OSError, sp.SubprocessError, KeyError) as error:
            emit(case=case, failed=type(error).__name__)
    emit(total=len(CASES), stable=stable, strict=strict, input='none', source='canvas-memberHit-nativeMask')
    return 0 if stable == len(CASES) else 1


if __name__ == '__main__':
    raise SystemExit(run())
