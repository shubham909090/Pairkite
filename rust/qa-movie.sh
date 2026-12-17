#!/bin/bash
# Use a temporary, nonpersistent WKWebView. No live display or profile.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node_modules/.bin/esbuild rust/qa-encoder.ts --bundle --outfile="$work/encoder.js"
xcrun swiftc -O -parse-as-library -target arm64-apple-macos13 rust/qa-playback.swift -o "$work/play"
xcrun swiftc -O rust/qa-webview.swift -o "$work/wk"
HOME="$work" CFFIXED_USER_HOME="$work" "$work/wk" "$work/encoder.js" "$work/clip.avc" "$work/short.avc" >"$work/log" || { cat "$work/log"; exit 1; }
ZOOP_AVC="$work/clip.avc" ZOOP_MP4="$work/clip.mp4" cargo test --manifest-path rust/Cargo.toml --release --locked native_fixture -- --ignored --nocapture
HOME="$work" CFFIXED_USER_HOME="$work" "$work/play" "$work/clip.mp4"
ZOOP_AVC="$work/short.avc" ZOOP_MP4="$work/short.mp4" cargo test --manifest-path rust/Cargo.toml --release --locked native_fixture -- --ignored --nocapture
mkdir -p release/zoop-lab
python3 rust/qa-movie.py "$work/clip.mp4" "$work/log" "$work/short.mp4" | tee release/zoop-lab/movie.json
