"""Run manually on this measurement branch only. No customer data or network services."""
import ctypes as c
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess as sp
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ENCODER = ROOT / 'src-tauri/src/packs/normalize/encode.rs'
MODERN = 'ae4ac30ceb2aba24b9c80d4b06624f0f9793f3cc802b42eba0a5f0d5481e987c'
OLD = '4eec03ae4eb647fc5ca8bf8e8fbf5097f843ae075c0cce181b7fa72f2872e893'
EXPECTED = {
    'A': [130, 40, 82251669, 'ff70b897929f7da1a246feadd8fe374604f03460af0f121aa695d5a31a4ed5f6'],
    'B': [136, 41, 85619645, '96122c01c98159853f43bada5ac532a23c3d6d31e1ad046fd61023491fb3b464'],
}
# Each treatment appears equally in every position and follows every other equally.
ORDER = ['ABDC', 'BCAD', 'CDBA', 'DACB']
CONFIG = {'A': ('row', '3'), 'B': ('legacy', '3'), 'C': ('legacy', 's'), 'D': ('row', 's')}


def show(label, body):
    print(label, json.dumps(body, ensure_ascii=True, separators=(',', ':')), flush=True)


def fingerprint(path):
    return hashlib.sha256(path.read_bytes().replace(b'\r\n', b'\n')).hexdigest()


def build(dest, label):
    copy, level = CONFIG[label]
    assert fingerprint(ENCODER) == (OLD if copy == 'legacy' else MODERN)
    cmd = ['cargo', 'test', '--locked', '--release', '--manifest-path', 'src-tauri/Cargo.toml',
           '--bin', 'ai-fairy', '--no-run', '--message-format=json']
    if level == 's':
        cmd.extend(['--config', 'profile.release.package.png.opt-level="s"'])
    result = sp.run(cmd, stdout=sp.PIPE, encoding='utf8')
    executables = []
    for line in result.stdout.splitlines():
        msg = json.loads(line)
        if msg.get('executable') and msg['target']['name'] == 'ai-fairy':
            executables.append(msg['executable'])
        if msg.get('message', {}).get('level') == 'error':
            print(msg['message']['rendered'])
    result.check_returncode()
    assert len(executables) == 1
    path = dest / (label + '.exe')
    shutil.copy2(executables[0], path)
    show('BENCH-BUILD', [label, copy, level, path.stat().st_size, hashlib.sha256(path.read_bytes()).hexdigest()])


def compile_all(dest):
    original = ENCODER.read_bytes()
    assert fingerprint(ENCODER) == MODERN
    try:
        build(dest, 'A')
        sp.run(['git', 'apply', '--unidiff-zero', str(HERE / 'previous.patch')], check=True)
        build(dest, 'B')
        build(dest, 'C')
    finally:
        ENCODER.write_bytes(original)
    assert fingerprint(ENCODER) == MODERN
    build(dest, 'D')


def usage(process):
    # Windows records the cumulative CPU times and high water marks on the process handle.
    from ctypes import wintypes as wt
    class Memory(c.Structure):
        _fields_ = [('cb', wt.DWORD), ('faults', wt.DWORD),
                    ('peak_ws', c.c_size_t), ('ws', c.c_size_t), ('pools', c.c_size_t * 4),
                    ('pagefile', c.c_size_t), ('peak_pagefile', c.c_size_t)]
    mem = Memory()
    mem.cb = c.sizeof(mem)
    kernel = c.WinDLL('kernel32', use_last_error=True)
    handle = wt.HANDLE(int(process._handle))
    ok = kernel.K32GetProcessMemoryInfo(handle, c.byref(mem), mem.cb)
    started, ended, system, user = [c.c_uint64() for _ in range(4)]
    if not kernel.GetProcessTimes(handle, c.byref(started), c.byref(ended), c.byref(system), c.byref(user)):
        raise c.WinError(c.get_last_error())
    return dict(userMs=user.value/10000, systemMs=system.value/10000,
                peakWS=mem.peak_ws if ok else None, peakCommit=mem.peak_pagefile if ok else None)


def trial(dest, label, sample, iteration):
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        p = sp.Popen([str(dest / (label+'.exe')), 'qa_large_pack', '--ignored', '--nocapture', '--test-threads=1'],
                     env={**os.environ, 'TEMP': tmp, 'TMP': tmp, 'TMPDIR': tmp, 'QA_ROOT': str(dest / sample)},
                     stdout=sp.PIPE, stderr=sp.STDOUT, encoding='utf8', errors='replace')
        output = p.communicate(timeout=180)[0]
        if p.returncode:
            raise RuntimeError(output[:3000])
        detail = usage(p) if os.name == 'nt' else {}
    match = re.search(r'QA (\w) (\d+) (\d+) (\d+) (\d+) (\d+) ([a-f0-9]{64})', output)
    if not match:
        raise RuntimeError(output[:3000])
    assert match[1] == sample
    info = [int(match[4]), int(match[5]), int(match[6]), match[7]]
    assert info == EXPECTED[sample], info
    return dict(iteration=iteration, label=label, sample=sample, stageUs=int(match[2]), finishUs=int(match[3]), **detail)


def run(dest):
    inputs = {f: hashlib.sha256(f.read_bytes()).digest() for a in EXPECTED for f in sorted((dest / a).iterdir())}
    assert len(inputs) == 26
    for a in EXPECTED:
        content = b''.join(v for f, v in inputs.items() if f.parent.name == a)
        show('BENCH-INPUT', [a, sum(f.stat().st_size for f in inputs if f.parent.name == a), hashlib.sha256(content).hexdigest()])
    show('BENCH-CONFIG', CONFIG)
    show('BENCH-FILES', EXPECTED)
    for sample in EXPECTED:
        for label in CONFIG:
            show('BENCH-PREHEAT', trial(dest, label, sample, 0))
    records = []
    for i, order in enumerate(ORDER * 2):
        for sample in ('BA' if i % 2 else 'AB'):
            for label in order:
                row = trial(dest, label, sample, i + 1)
                show('BENCH-TRIAL', row)
                records.append(row)
    assert all(hashlib.sha256(f.read_bytes()).digest() == digest for f, digest in inputs.items())
    for sample in EXPECTED:
        for label in CONFIG:
            matches = [r for r in records if r['label']==label and r['sample']==sample]
            assert len(matches) == 8
            show('BENCH-MEDIAN', [sample, label, {
                key: statistics.median(r[key] for r in matches) for key in ['stageUs', 'finishUs']
            }])
    show('BENCH-PASS', len(records))


if __name__ == '__main__':
    os.chdir(ROOT)
    print(sp.check_output(['rustc', '-vV'], text=True))
    if os.name == 'nt':
        assert 'x86_64-pc-windows-msvc' in sp.check_output(['rustc', '-vV'], text=True)
    with tempfile.TemporaryDirectory() as t:
        dest = Path(t)
        sp.run([sys.executable, '-B', str(HERE / 'samples.py'), t], check=True)
        compile_all(dest)
        run(dest)
