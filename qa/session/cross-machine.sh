#!/usr/bin/env bash
# Run from the source root, with this same revision on GitHub main.
set -euo pipefail
umask 077
repo=shubham909090/Pairkite
[[ $(uname) == Darwin && -f dist/main.js && -d qa/session/node_modules ]] || {
  echo 'Build the app and install qa/session dependencies on a Mac first.' >&2; exit 2
}
[[ $(git rev-parse HEAD) == "$(gh api "repos/$repo/commits/main" --jq .sha)" ]] || {
  echo 'Check out the same revision as main first.' >&2; exit 2
}
dir=$(mktemp -d /tmp/pairkite-pair.XXXXXXXX)
helper=
cleanup() {
  if [[ -n "$helper" ]]; then kill "$helper" 2>/dev/null || true; fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
openssl genrsa -out "$dir/private.pem" 3072 2>/dev/null
pub=$(openssl rsa -in "$dir/private.pem" -pubout -outform DER 2>/dev/null | openssl base64 -A)
[[ -n "$pub" ]]
url=$(gh workflow run cross-machine.yml -R "$repo" --ref main -f public_key="$pub")
id=${url##*/}
[[ "$id" =~ ^[0-9]+$ ]] || { echo 'Use a gh version that prints the dispatched run URL.' >&2; exit 2; }
echo "$url"
fetch_artifact() {
  local artifact end=$((SECONDS + $3))
  while (( SECONDS < end )); do
    if [[ -n "$helper" ]] && ! kill -0 "$helper" 2>/dev/null; then return 1; fi
    artifact=$(gh api "repos/$repo/actions/runs/$id/artifacts" --jq ".artifacts[]|select(.name==\"$1\")|.id" 2>/dev/null) || artifact=
    if [[ "$artifact" =~ ^[0-9]+$ ]]; then
      # The list can expose an artifact before the ZIP endpoint serves it.
      # Retry within the same deadline. Never restart pairing or log its bytes.
      if gh api "repos/$repo/actions/artifacts/$artifact/zip" > "$dir/$1.zip" 2>/dev/null &&
         unzip -p "$dir/$1.zip" "$2" > "$dir/partial" 2>/dev/null &&
         test -s "$dir/partial"; then
        mv "$dir/partial" "$dir/$2"
        return 0
      fi
    fi
    sleep 3
  done
  echo "Timed out waiting for $1. Check the workflow log." >&2
  return 1
}
fetch_artifact encrypted-invitation invitation.bin 240
node qa/session/cross-machine.mjs helper "$dir" &
helper=$!
fetch_artifact code-authenticator comparison.txt 100
wait "$helper"
helper=
gh run watch "$id" -R "$repo" --exit-status --compact
