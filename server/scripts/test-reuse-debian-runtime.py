#!/usr/bin/env python3
"""Exercise recipe, provenance and extraction decisions with a disposable Debian package.

The GitHub transport double checks the attestation arguments; signature verification
itself remains the responsibility of the unmodified gh attestation verifier in CI.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

SCRIPT = Path(__file__).with_name('reuse-debian-runtime.sh').resolve()
ARCH = subprocess.check_output(['dpkg', '--print-architecture'], text=True).strip()


def run(*cmd, cwd=None, env=None):
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()


def fixture(path, name, data, mode=0o644):
    f = path / name
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(data)
    f.chmod(mode)


def package(tmp, version='1.0-1', missing='', binary='#!/bin/sh\nexit 0\n'):
    tree = tmp / 'contents'
    if tree.exists():
        shutil.rmtree(tree)
    fixture(tree, 'DEBIAN/control', f'Package: faro-server\nVersion: {version}\nArchitecture: {ARCH}\nMaintainer: QA <qa@example.invalid>\nDescription: Synthetic build\n')
    fixture(tree, 'opt/faro/bin/node', binary, 0o755)
    fixture(tree, 'opt/faro/Node-LICENSE', 'synthetic notice\n')
    fixture(tree, 'opt/faro/OPENSSL-NOTICE', 'synthetic notice\n')
    fixture(tree, 'opt/faro/server/app.mjs', 'old application must never ship\n')
    if missing:
        (tree / 'opt/faro' / missing).unlink()
    run('dpkg-deb', '--root-owner-group', '--build', str(tree), str(tmp / 'server.deb'))


# The double has no network, keys or signing capability. It can supply only the
# selected synthetic asset and responds to the same GitHub CLI interface as CI.
FAKE_GH = """#!/usr/bin/env python3
import os, sys, json, hashlib
from pathlib import Path
a=sys.argv[1:]; d=Path(os.environ['FIXTURE']); mode=os.environ['CASE']; repo='example/faro'
blob=(d/'server.deb').read_bytes(); sha='sha256:'+hashlib.sha256(blob).hexdigest()
source=os.environ['BASE_SHA']; tag='v1.0'
if a==['api','repos/'+repo+'/releases/tags/'+tag]:
 asset={'name':'faro-server_1.0-1_'+os.environ['FIXTURE_ARCH']+'.deb','state':'uploaded','id':123,'digest':sha if mode!='checksum' else 'sha256:'+'0'*64}
 print(json.dumps({'tag_name':tag,'draft':mode=='draft','published_at':'today','assets':[asset]*(2 if mode=='multiple' else 1)}))
elif a==['api','repos/'+repo+'/commits/'+tag,'--jq','.sha']:print(source)
elif a==['api','repos/'+repo+'/compare/'+source+'...'+os.environ['GITHUB_SHA'],'--jq','.status']:print('diverged' if mode=='diverged' else 'ahead')
elif a==['api','-H','Accept: application/octet-stream','repos/'+repo+'/releases/assets/123']:sys.stdout.buffer.write(blob)
elif a[:2]==['attestation','verify']:
 assert a[3:]==['--repo',repo,'--source-digest',source,'--source-ref','refs/heads/main','--signer-workflow',repo+'/.github/workflows/ci.yml','--signer-digest',source,'--predicate-type','https://slsa.dev/provenance/v1','--deny-self-hosted-runners']
 assert Path(a[2]).read_bytes()==blob
 print('Synthetic verifier called',file=sys.stderr)
 sys.exit(mode=='unattested')
else:sys.exit('Unexpected GitHub request')
"""


def exercise(tmp):
    repo = tmp / 'repo'
    run('git', 'init', '-q', str(repo))
    run('git', 'config', 'user.name', 'QA', cwd=repo)
    run('git', 'config', 'user.email', 'qa@example.invalid', cwd=repo)
    fixture(repo, 'server/deploy/node-runtime/verify.mjs', '// fixture\n')
    run('git', 'add', '.', cwd=repo)
    run('git', 'commit', '-qm', 'Synthetic source', cwd=repo)
    base = run('git', 'rev-parse', 'HEAD', cwd=repo)
    run('git', 'tag', 'v1.0', cwd=repo)
    # Redirect just this disposable checkout's synthetic origin into its own Git objects.
    run('git', 'config', 'url.' + repo.as_uri() + '.insteadOf', 'https://github.com/example/faro.git', cwd=repo)
    fixture(repo, 'new-app.txt', 'current application\n')
    run('git', 'add', '.', cwd=repo)
    run('git', 'commit', '-qm', 'New application', cwd=repo)
    fixture(tmp, 'bin/gh', FAKE_GH, 0o755)
    package(tmp)
    env = {**os.environ, 'PATH': str(tmp/'bin')+':'+os.environ['PATH'], 'GITHUB_REPOSITORY':'example/faro',
           'FIXTURE':str(tmp), 'FIXTURE_ARCH':ARCH, 'BASE_SHA':base}

    for case in ['ok','draft','multiple','diverged','checksum','unattested','development','missing','wrong-binary','recipe']:
        if case == 'development':
            package(tmp,version='1.0~dev1')
        elif case == 'missing':
            package(tmp, missing='OPENSSL-NOTICE')
        elif case == 'wrong-binary':
            package(tmp, binary='#!/bin/sh\nexit 1\n')
        elif case == 'recipe':
            package(tmp)
            fixture(repo,'server/deploy/node-runtime/verify.mjs','// recipe changed\n')
            run('git','commit','-qam','New runtime recipe',cwd=repo)
        dest = tmp / ('result-' + case)
        cmd = subprocess.run(['bash',str(SCRIPT),'v1.0',str(dest)],cwd=repo,env={**env,'CASE':case,'GITHUB_SHA':run('git','rev-parse','HEAD',cwd=repo)},capture_output=True,text=True)
        if case=='ok':
            assert cmd.returncode==0, cmd.stderr
            assert sorted(f.name for f in dest.iterdir())==['Node-LICENSE','OPENSSL-NOTICE','node']
        else:
            assert cmd.returncode!=0 and not dest.exists(), (case,cmd.stdout,cmd.stderr)
        if case in ['ok','unattested','development','missing','wrong-binary']:
            assert 'Synthetic verifier called' in cmd.stderr, (case,cmd.stderr)
        if case in ['draft','multiple','diverged','checksum','recipe']:
            assert 'Synthetic verifier called' not in cmd.stderr, (case,cmd.stderr)
        print(case, 'ok')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp))
