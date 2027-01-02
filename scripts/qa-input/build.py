"""Build a debug-only test binary without replacing the packaged UI."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess as sp
from guard import need

ROOT = Path(__file__).resolve().parents[2]


def test_binary():
    commit = sp.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    need(commit == os.environ.get('GITHUB_SHA'), 'checkout-not-dispatched-sha')
    need(Path(os.environ['GITHUB_WORKSPACE']).resolve() == ROOT, 'not-dispatched-checkout')
    gen = ROOT / 'src-tauri' / 'gen'
    public = gen / 'solo-web'
    backup = gen / ('qa-backup-' + secrets.token_hex(10))
    need(not public.is_symlink() and (not public.exists() or public.is_dir()),
         'unexpected-solo-ui')
    saved = public.exists()
    if saved:
        public.rename(backup)
    try:
        pnpm = need(shutil.which('pnpm.cmd'), 'missing-pnpm')
        sp.run([pnpm, 'run', 'build:solo'], cwd=ROOT, check=True, timeout=105, env={
            **os.environ, 'NODE_ENV': 'development', 'VITE_FAIRY_DRAG_TRACE': '1',
        })
        need(any(b'fairyDragTrace' in p.read_bytes() for p in public.rglob('*.js')),
             'trace-not-embedded')
        build = sp.run(['cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml',
                        '--locked', '--features', 'solo-example', '--bin', 'fairy-solo',
                        '--no-run', '--message-format=json-render-diagnostics'],
                       cwd=ROOT, check=True, timeout=420, stdout=sp.PIPE)
        hosts = []
        for line in build.stdout.splitlines():
            row = json.loads(line)
            if (row.get('reason') == 'compiler-artifact' and row.get('executable')
                    and row['target']['name'] == 'fairy-solo' and row['profile']['test']):
                hosts.append(Path(row['executable']))
        need(len(hosts) == 1 and hosts[0].is_absolute() and hosts[0].is_file()
             and hosts[0].suffix == '.exe', 'missing-debug-host')
        return hosts[0]
    finally:
        if public.exists():
            shutil.rmtree(public)
        if saved:
            backup.rename(public)
