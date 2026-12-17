"""Collect declared licenses and bundled notices of target runtime crates."""
import os, re, subprocess, tomllib
from pathlib import Path
home=Path(os.environ.get('CARGO_HOME',Path.home()/'.cargo'))/'registry/src'
deps=set()
for target in ['aarch64-apple-darwin','x86_64-pc-windows-gnullvm']:
    names=subprocess.check_output(['cargo','tree','--locked','--manifest-path','rust/Cargo.toml','--target',target,'--edges','normal','--prefix','none','--format','{p}'],text=True)
    for line in names.splitlines():
        name,version=line.split()[:2]
        if name not in ('zoop','zoop-client'):
            deps.add((name,version[1:]))
blocks={}
lines=['Rust runtime dependencies for macOS arm64 and Windows x64','']
for name,version in sorted(deps):
    package=next(home.glob('*/'+name+'-'+version))
    meta=tomllib.loads((package/'Cargo.toml').read_text())['package']
    license=meta.get('license') or meta['license-file']
    refs=[]
    for path in sorted(package.iterdir()):
        if path.is_file() and re.match(r'^(licen[cs]e|notice|copying|copyright)',path.name,re.I):
            value=path.read_text(errors='replace').strip()
            if value: refs.append(str(blocks.setdefault(value,len(blocks)+1)))
    lines.append(f"{name} {version}   {license}   {', '.join(refs) or 'https://crates.io/crates/'+name+'/'+version}")
for body,n in blocks.items():
    lines.extend(['',f'---- {n} ----',body])
Path('rust/bin/RUST-NOTICES.txt').write_text('\n'.join(lines)+'\n')
print(len(deps),'runtime crates,',len(blocks),'distinct license and notice texts')
