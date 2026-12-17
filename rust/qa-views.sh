#!/bin/bash
# Run from repository root with Cargo and prebuilt frontend.
set -euo pipefail
work=$(mktemp -d)
cleanup() {
    for child in "${pid:-}" "${native_pid:-}"; do
        if [[ -n "$child" ]]; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
    done
    rm -rf "$work"
}
trap cleanup EXIT
xcrun swiftc -O rust/qa-views.swift -o "$work/views"
xcrun clang -O2 -Wall -Werror rust/qa-adapter.c -o "$work/adapter"
mkdir "$work/native"
HOME="$work/native" CFFIXED_USER_HOME="$work/native" "$work/views" "$work/native" --native &
native_pid=$!
HOME="$work" CFFIXED_USER_HOME="$work" "$work/views" "$work" &
pid=$!
for _ in {1..100}; do
  [[ -f "$work/ready" && -f "$work/native/ready" ]] && break
  sleep 0.1
done
test -f "$work/ready"
test -f "$work/native/ready"
ZOOP_VIEWS="$work" cargo test --manifest-path rust/Cargo.toml --release --locked engine::fixture::views -- --ignored --nocapture
mkdir -p release/zoop-lab
cp "$work/views.json" release/zoop-lab/views.json
