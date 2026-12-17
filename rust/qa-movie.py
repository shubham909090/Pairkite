"""Check WebKit fixture duration, frame order, privacy marker and indexed seek."""
import json
import subprocess
import sys
from pathlib import Path

if not __debug__:
    raise SystemExit("Run with assertions enabled")
video, log, clip = sys.argv[1:]
event = next(line for line in Path(log).read_text().splitlines() if line.startswith("done:"))
metrics = json.loads(event[5:])
probe = json.loads(subprocess.check_output([
    "ffprobe", "-v", "error", "-show_packets", "-show_streams", "-of", "json", video
]))
stream, = probe["streams"]
assert stream["codec_name"] == "h264" and stream["codec_type"] == "video"
duration = float(stream["duration"])
assert abs(1000 * duration - metrics["duration"]) < 100
assert metrics["wall"] - 1000 * duration > 1000
assert metrics["secondStart"] and metrics["revokedDuringHold"]
prior = -1
for packet in probe["packets"]:
    assert packet["pts"] == packet["dts"] and packet["pts"] > prior
    assert packet["duration"] > 0
    prior = packet["pts"]
assert sum("K" in p["flags"] for p in probe["packets"]) >= 2

def decode(*args):
    return subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", *args, "-i", video,
        "-vf", "scale=1:1", "-fps_mode", "passthrough", "-enc_time_base", "1:1000", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"
    ])

pixels = decode()
assert len(pixels) == 3 * len(probe["packets"])
frames = [pixels[i:i+3] for i in range(0, len(pixels), 3)]
assert frames[0][2] > 200 and frames[-1][1] > 200
assert all(rgb[0] < 35 for rgb in frames), "Red private marker escaped"
seek = [p["pts_time"] for p in probe["packets"] if "K" in p["flags"]][-1]
assert decode("-ss",seek)[1] > 200
short = json.loads(subprocess.check_output([
    "ffprobe", "-v", "error", "-show_streams", "-of", "json", clip
]))["streams"]
track, = short
assert track["codec_name"]=="h264"
clip_seconds = float(track["duration"])
assert abs(clip_seconds - 2) <= 0.01
subprocess.run(["ffmpeg","-nostdin","-v","error","-xerror","-i",clip,"-f","null","-"],check=True)
print(json.dumps(dict(**metrics, clipSeconds=clip_seconds,fps=round(len(frames)/duration,2),bytes=Path(video).stat().st_size, seconds=duration, decoded=len(frames), privateFrames=0, seek=True)))
