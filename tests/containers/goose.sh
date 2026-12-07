#!/usr/bin/env bash
# The Goose stage on a stand-in API: the newest Goose release that carries the CLI for this machine,
# fetched here into a cache the runs reuse, the plugin installed with `goose plugin install` from a Git
# clone of a commit of this checkout, a recording plugin beside it that keeps each hook's payload, and
# two headless sessions on a model on OpenRouter. It shows what Goose's hooks receive, the start's
# banner, AGENT_SESSION_ID, the edit gate refusing an edit while another holder has the lease, and the
# requests the plugin's hooks make. The OpenRouter key comes from OPENROUTER_API_KEY in ~/.env and goes
# into the container's environment alone; the service's name points at the container itself, so
# nothing reaches the real one. Needs the image pc-test-base (tests/containers/build.sh).
#
#   tests/containers/goose.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=skills runs skills.sh's measurement in place of the gate's sessions.
#   MODEL=<provider>/<model> picks another OpenRouter model; deepseek-v4.1-flash by default.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
key=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" | head -n 1 | tr -d "\"'")
if [[ -z $key ]]; then
  echo "no OPENROUTER_API_KEY in ~/.env" >&2
  exit 1
fi

cache=${XDG_CACHE_HOME:-$HOME/.cache}/program-clerk/goose
case $(uname -m) in
  aarch64 | arm64) arch=aarch64 ;;
  *) arch=x86_64 ;;
esac
asset=goose-$arch-unknown-linux-gnu.tar.gz
# A stall ends after 30 seconds under 1 KB/s, and curl tries again thrice, waiting longer each time.
stall_cap=(--connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3)
releases=$(curl -fsSL "${stall_cap[@]}" 'https://api.github.com/repos/aaif-goose/goose/releases?per_page=30')
# A release can come out before its CLI does (1.62.0 carried the ACP server alone), so the newest
# release with the asset.
tag=$(ASSET=$asset node -e '
  const releases = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const found = releases.find(r => !r.prerelease && r.assets.some(a => a.name === process.env.ASSET));
  if (found) console.log(found.tag_name);
' <<< "$releases")
if [[ -z $tag ]]; then
  echo "no Goose release among the latest thirty carries $asset" >&2
  exit 1
fi
dir=$cache/$tag
if [[ ! -x $dir/goose ]]; then
  mkdir -p "$dir"
  # Goose's asset has come down at 27 KB/s where OpenCode's took a second, so a stopped run's part is
  # kept and the next run goes on from it.
  curl -fsSL "${stall_cap[@]}" -C - -o "$dir/goose.tar.gz" \
    "https://github.com/aaif-goose/goose/releases/download/$tag/$asset"
  tar xzf "$dir/goose.tar.gz" -C "$dir"
  rm -f "$dir/goose.tar.gz"
fi
for old in "$cache"/v*; do
  if [[ $old != "$dir" ]]; then rm -rf "${old:?}"; fi
done

OPENROUTER_API_KEY=$key docker run --rm --label program-clerk.test=1 --name "pc-test-goose-$$" \
  --add-host api.programclerk.dev:127.0.0.1 \
  -e OPENROUTER_API_KEY -e MODEL="${MODEL:-deepseek/deepseek-v4.1-flash-1017}" -e STAGE="${STAGE:-gate}" \
  -v "$dir:/goose:ro" -e GOOSE_BIN=/goose/goose \
  -v "$repo:/src:ro" -e REF="$ref" \
  pc-test-base node /src/tests/containers/in-goose.mjs
