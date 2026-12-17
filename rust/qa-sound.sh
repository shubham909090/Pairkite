#!/bin/bash
# Exercise the production encoder in WKWebView with a synthetic source only.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node_modules/.bin/esbuild rust/qa-sound.ts --bundle --outfile="$work/sound.js"
xcrun swiftc -O rust/qa-webview.swift -o "$work/wk"
HOME="$work" CFFIXED_USER_HOME="$work" "$work/wk" "$work/sound.js" "$work/movie.mp4" "$work/unused"
python3 - "$work/movie.mp4" <<'PY'
import json, subprocess, sys
from array import array

if not __debug__:
    raise SystemExit("Run with assertions enabled")
path = sys.argv[1]
probe = json.loads(subprocess.check_output([
    "ffprobe", "-v", "error", "-show_streams", "-show_packets", "-of", "json", path
]))
tracks = {s["codec_name"]: s for s in probe["streams"]}
assert set(tracks) == {"aac", "h264"}
for track in tracks.values():
    assert abs(float(track["duration"]) - 3.5) < 0.16
    times = [p["dts"] for p in probe["packets"] if p["stream_index"] == track["index"]]
    assert times and all(x < y for x, y in zip(times, times[1:]))
def decode(*args):
    return subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", path, *args, "-"])
audio = array("h", decode("-vn", "-f", "s16le"))
assert max(audio) > 10000 and min(audio) < -10000
pixels = decode("-an", "-vf", "scale=1:1", "-fps_mode", "passthrough", "-enc_time_base",
                "1:1000", "-pix_fmt", "rgb24", "-f", "rawvideo")
assert pixels and max(pixels[::3]) < 35, "Private marker escaped"
print("Decoded H.264 and AAC, tone present, handoff interval excluded.")
PY
