#!/bin/bash
# Require the owner-provided identity and a signed, stapled input tree.
set -euo pipefail
: "${ZOOP_TEAM_ID:?Expected publisher team ID required}"
[[ "$ZOOP_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]
app="$PWD/release/signed/darwin-arm64/Pairkite.app"
plist="$app/Contents/Info.plist"
version=$(plutil -extract CFBundleShortVersionString raw -o - "$plist")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$(plutil -extract CFBundleIdentifier raw -o - "$plist")" = app.windowharbor.desktop ]]
[[ "$(plutil -extract CFBundleExecutable raw -o - "$plist")" = Pairkite ]]
for binary in "$app/Contents/MacOS/"* "$app"; do
  [[ ! -L "$binary" ]]
  codesign --verify --strict --deep -R="anchor apple generic and certificate leaf[subject.OU] = \"$ZOOP_TEAM_ID\"" "$binary"
done
spctl --assess --type execute "$app"
xcrun stapler validate "$app"
[[ "$("$app/Contents/MacOS/Pairkite" --version)" = "$version" ]]
[[ "$("$app/Contents/MacOS/zoop-cli" --version)" = "$version" ]]
out="$PWD/release/unsigned/mac-containers-$version"
mkdir "$out"
ditto -c -k --keepParent "$app" "$out/Pairkite-$version-arm64-mac.zip"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto "$app" "$work/Pairkite.app"
hdiutil create -quiet -srcfolder "$work" -volname Zoop -format UDZO "$out/Pairkite-$version-arm64.dmg"
hdiutil verify "$out/Pairkite-$version-arm64.dmg" >/dev/null
