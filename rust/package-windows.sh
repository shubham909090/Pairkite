#!/bin/bash
# Cross-build from macOS with llvm-mingw. Use the previously signed preview
# for the identical x64 native point helper, never run the installer here.
set -euo pipefail
: "${ZOOP_BASELINE:?directory of signed Electron 0.6.2 artifacts}"
: "${MAKENSIS:=makensis}" "${SEVENZIP:=7zz}"
node rust/frontend.mjs
mkdir -p release/zoop-lab
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
check(){ echo "$1  $2" | shasum -a 256 -c -; }
installer="$ZOOP_BASELINE/Pairkite-Setup-0.6.2-x64.exe"
check b8ef7ea5142715214a692546f65319c3c4d40e378b10f80fed114de24d337749 "$installer"
check 7ec1b0a10e1af4d5306fcbcb5fb32d0d2fe2d38a160b9c06a0ef2973dd20209c native/Point.cs
"$SEVENZIP" e -so "$installer" '$PLUGINSDIR/app-64.7z' >"$work/base.7z"
"$SEVENZIP" e -so "$work/base.7z" resources/app.asar.unpacked/dist/PairkitePoint.exe >rust/bin/PairkitePoint.exe
check fb2b431be26a4ddab789b103d10247b35a978acafc2a1b4cf22bb69b7b33c6c4 rust/bin/PairkitePoint.exe
cargo build --locked --release --manifest-path rust/Cargo.toml --target x86_64-pc-windows-gnullvm
if [[ -n "${ZOOP_WEBVIEW2:-}" ]]; then
  [[ "$ZOOP_WEBVIEW2" = /* && -f "$ZOOP_WEBVIEW2" && ! -L "$ZOOP_WEBVIEW2" ]]
  [[ "${ZOOP_WEBVIEW2_SHA256:-}" =~ ^[a-f0-9]{64}$ ]]
  check "$ZOOP_WEBVIEW2_SHA256" "$ZOOP_WEBVIEW2"
  "$MAKENSIS" -V2 "-DZOOP_WEBVIEW2=$ZOOP_WEBVIEW2" rust/installer.nsi
else
  "$MAKENSIS" -V2 rust/installer.nsi
fi
cd release/zoop-lab
"$SEVENZIP" t Zoop-Lab-Setup-x64.exe
"$SEVENZIP" l Zoop-Lab-Setup-x64.exe
shasum -a 256 Zoop-Lab-Setup-x64.exe > windows.sha256
