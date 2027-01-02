"""Manual Windows Server 2022 runner, disposable QA builds on the same checkout."""
from pathlib import Path
import os
import json
import shutil
import subprocess as sp
import tempfile

assert os.name=='nt' and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch'
assert os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted'
assert os.environ['GITHUB_SHA']==sp.check_output(['git','rev-parse','HEAD'],text=True).strip()
root=Path('src-tauri')
toml=root/'Cargo.toml'
installer=root/'target/release/bundle/nsis'
assert not installer.exists()
old=toml.read_bytes()
change=b'[profile.release.package.png]\nopt-level = 3'
assert old.replace(b'\r\n',b'\n').count(change)==1
pnpm=shutil.which('pnpm.cmd')
assert pnpm
with tempfile.TemporaryDirectory(dir=os.environ['RUNNER_TEMP']) as tempdir:
    try:
        edit=change.replace(b'\n',b'\r\n') if b'\r\n' in old else change
        assert old.count(edit)==1
        toml.write_bytes(old.replace(edit,edit[:-1]+b'"s"'))
        print('PAIR-BUILD png s',flush=True)
        sp.run([pnpm,'run','qa:compare-nsis-size'],check=True)
        env=os.environ.copy()
        env.pop('GITHUB_STEP_SUMMARY',None)
        output=sp.check_output(['node','scripts/check-installer.mjs','nsis','--solo'],text=True,env=env)
        record=json.loads(output.strip().splitlines()[-1])
        assert record['commit']==os.environ['GITHUB_SHA'] and record['format']=='nsis' and record['solo']['sample']
        print('PAIR-SIZE',json.dumps(record),flush=True)
        shutil.move(str(installer),tempdir)
    finally:
        toml.write_bytes(old)
    assert toml.read_bytes()==old and not installer.exists()
    sp.run(['git','diff','--exit-code','--','src-tauri/Cargo.toml'],check=True)
    print('PAIR-BUILD png 3',flush=True)
