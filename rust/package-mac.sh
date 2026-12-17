#!/bin/bash
# From the repository root. Builds only the separate internal application.
set -euo pipefail
[[ "$(uname -m)" = arm64 && "$(uname)" = Darwin ]]
node rust/frontend.mjs
cargo build --manifest-path rust/Cargo.toml --release --locked
out="$PWD/release/zoop-lab"
mkdir -p "$out"
work=$(mktemp -d "$out/.build.XXXXXX")
trap 'rm -rf "$work"' EXIT
app="$work/image/Zoop Lab.app"
bin="$app/Contents/MacOS"
res="$app/Contents/Resources"
mkdir -p "$bin" "$res"
cp rust/target/release/zoop "$bin/"
cp rust/bin/*darwin-arm64 "$bin/"
xcrun swiftc -O native/Point.swift -o "$bin/PairkitePoint"
cp build/icon.icns skills/pairkite/SKILL.md LICENSE THIRD_PARTY_NOTICES.md "$res/"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>zoop</string>
<key>CFBundleIdentifier</key><string>com.pairkite.zoop.lab</string>
<key>CFBundleName</key><string>Zoop Lab</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundleShortVersionString</key><string>0.7.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAccessibilityUsageDescription</key><string>Read and interact with windows during an approved session.</string>
<key>NSScreenCaptureUsageDescription</key><string>Share displays only after you approve screen sharing.</string>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
for f in "$bin"/*; do
 lipo -verify_arch arm64 "$f"
 codesign --force --sign - --options runtime --timestamp=none "$f"
done
codesign --force --sign - --options runtime --timestamp=none "$app"
codesign --verify --deep --strict "$app"
"$bin/zoop" --version
archive="$out/Zoop-Lab-arm64.zip"
ditto -c -k --keepParent "$app" "$work/app.zip"
mv "$work/app.zip" "$archive"
hdiutil create -quiet -srcfolder "$work/image" -volname "Zoop Lab" -format UDZO "$work/lab.dmg"
hdiutil verify "$work/lab.dmg" >/dev/null
mv "$work/lab.dmg" "$out/Zoop-Lab-arm64.dmg"
(cd "$out"; shasum -a 256 Zoop-Lab-arm64.* > mac.sha256)
