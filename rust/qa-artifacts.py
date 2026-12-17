"""Inspect both packages on macOS. Requires 7zz and a local 0.6.2 directory."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if not __debug__:
    raise SystemExit("Run with assertions enabled")
base = Path(sys.argv[1]).resolve()
out = Path("release/zoop-lab").resolve()
seven = os.getenv("SEVENZIP", "7zz")
installer = out / "Zoop-Lab-Setup-x64.exe"
dmg = out / "Zoop-Lab-arm64.dmg"


def run(*args):
    return subprocess.check_output(args, timeout=90, stderr=subprocess.STDOUT).decode()


def info(file):
    with file.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    return dict(bytes=file.stat().st_size, sha256=digest)


def total(directory):
    return sum(p.stat().st_size for p in directory.rglob("*") if p.is_file() and not p.is_symlink())


with tempfile.TemporaryDirectory(prefix="zoop-check-") as name:
    root = Path(name)
    mount = root / "image"
    mount.mkdir()
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, dmg)
    try:
        app = mount / "Zoop Lab.app"
        run("codesign", "--verify", "--deep", "--strict", app)
        run("ditto", app, root / app.name)
        assert total(app) == total(root / app.name)
    finally:
        run("hdiutil", "detach", mount)

    exe = root / app.name / "Contents/MacOS/zoop"
    assert run(exe, "--version").strip() == "0.7.0-dev.1"
    old = root / "copy"
    migrated = root / "imported"
    sid = "11111111-1111-4111-8111-111111111111"
    history = Path("History-v1") / sid
    (old / history).mkdir(parents=True)
    (old / history / "session.json").write_text(json.dumps(dict(id=sid, name="Fixture", started=1, ended=2)))
    (old / history / "activity.jsonl").write_text('{"at":1,"text":"snapshot"}\n')
    (old / "network.json").write_text("{}")
    (old / "devices.bin").write_text("opaque")
    run(exe, "import-backup", old, migrated)
    for file in ["network.json", history / "session.json", history / "activity.jsonl"]:
        assert info(old / file) == info(migrated / file)
    assert (old / "devices.bin").is_file() and not (migrated / "devices.bin").exists()
    assert subprocess.run([exe, "import-backup", old, migrated], capture_output=True).returncode != 0

    run(seven, "t", installer)
    extracted = root / "windows"
    run(seven, "x", "-o" + str(extracted), installer)
    for tree, target in [(extracted, "win32-x64"), (root / "mac-release", "darwin-arm64")]:
        if target == "darwin-arm64":
            tree.mkdir()
            run("ditto", "-x", "-k", out / "Zoop-Lab-arm64.zip", tree)
        def inventory():
            return subprocess.check_output(["node", "rust/release-inventory.mjs", tree, target, "1.0.0"])
        payload = inventory()
        assert inventory() == payload
        for name, entry in json.loads(payload)["files"].items():
            assert entry["sha256"] == info(tree / name)["sha256"]
            assert entry["size"] == (tree / name).stat().st_size
    files = {}
    for file in ["zoop.exe", "PairkitePoint.exe", "agent-desktop-win32-x64.exe", "WebView2Loader.dll",
                 "LICENSE", "THIRD_PARTY_NOTICES.md", "SKILL.md"]:
        files[file] = info(extracted / file)
    for file in ["zoop.exe", "agent-desktop-win32-x64.exe", "WebView2Loader.dll"]:
        assert "x86-64" in run("file", extracted / file)
    assert files["PairkitePoint.exe"] == info(Path("rust/bin/PairkitePoint.exe"))
    assert files["agent-desktop-win32-x64.exe"] == info(Path("rust/bin/agent-desktop-win32-x64.exe"))
    electron = base / "Pairkite-Setup-0.6.2-x64.exe"
    assert info(electron)["sha256"] == "b8ef7ea5142715214a692546f65319c3c4d40e378b10f80fed114de24d337749"
    run(seven, "e", "-o" + str(root), electron, "$PLUGINSDIR/app-64.7z")
    run(seven, "x", "-o" + str(root / "old"), root / "app-64.7z")
    report = {
        "electron": {"dmg": info(base / "Pairkite-0.6.2-arm64.dmg"), "nsis": info(electron),
                     "windowsArchiveFilesBytes": total(root / "old")},
        "rust": {"dmg": info(dmg), "nsis": info(installer),
                 "windowsArchiveFilesBytes": sum(v["bytes"] for v in files.values()),
                 "windowsFiles": files},
        "scope": "Archive file sizes exclude generated uninstallers and system runtimes. Windows binaries were not run.",
    }
    (out / "artifacts.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Mac image copy, signature, import, Windows package contents passed")
