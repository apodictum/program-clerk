#!/usr/bin/env bash
# The OpenCode stage on a stand-in API, once for OpenCode 1 and once for OpenCode 2: each container
# runs the latest release of its version, fetched here into a cache the runs reuse (a container's
# downloads from GitHub have crawled where the host's take a second), adds the plugin from a Git spec
# of a commit of this checkout as a person adds it from GitHub, and runs two headless sessions on a
# model on OpenRouter. It shows the plugin loading, its start lines and skills reaching the model, the
# edit gate refusing an edit while another holder has the lease, and the requests the plugin's hooks
# make. The OpenRouter key comes from OPENROUTER_API_KEY in ~/.env and goes into each container's
# environment alone; the service's name points at the container itself, so nothing reaches the real
# one. Needs the image pc-test-base (tests/containers/build.sh).
#
#   tests/containers/opencode.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=skills runs skills.sh's measurement in place of the gate's sessions.
#   MODEL=openrouter/<provider>/<model> picks another model; deepseek-v4.1-flash by default.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
ref=$(ref_of "$repo" "${1:-}")
key=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" | head -n 1 | tr -d "\"'")
if [[ -z $key ]]; then
  echo "no OPENROUTER_API_KEY in ~/.env" >&2
  exit 1
fi

cache=${XDG_CACHE_HOME:-$HOME/.cache}/program-clerk/opencode
case $(uname -m) in
  aarch64 | arm64) arch=arm64 ;;
  *) arch=x64 ;;
esac
# A stall ends after 30 seconds under 1 KB/s, and curl tries again thrice, waiting longer each time.
stall_cap=(--connect-timeout 20 --speed-limit 1024 --speed-time 30 --retry 3)
releases=$(curl -fsSL "${stall_cap[@]}" 'https://api.github.com/repos/anomalyco/opencode/releases?per_page=100')

# The folder of OpenCode $1's newest release among the latest hundred, fetched once; each version keeps
# its newest release alone.
opencode_of() {
  local major=$1 tag dir old
  tag=$(grep -o -m 1 "\"tag_name\": *\"v$major\.[0-9]*\.[0-9]*\"" <<< "$releases" | sed 's/.*"\(v[^"]*\)"$/\1/')
  if [[ -z $tag ]]; then
    echo "no OpenCode $major release among the latest hundred" >&2
    return 1
  fi
  dir=$cache/$tag
  if [[ ! -x $dir/opencode ]]; then
    mkdir -p "$dir"
    curl -fsSL "${stall_cap[@]}" -o "$dir/opencode.tar.gz" \
      "https://github.com/anomalyco/opencode/releases/download/$tag/opencode-linux-$arch.tar.gz"
    tar xzf "$dir/opencode.tar.gz" -C "$dir"
    rm -f "$dir/opencode.tar.gz"
  fi
  for old in "$cache"/v"$major".*; do
    if [[ $old != "$dir" ]]; then rm -rf "${old:?}"; fi
  done
  echo "$dir"
}

runs=0
for major in 1 2; do
  dir=$(opencode_of "$major")
  if OPENROUTER_API_KEY=$key docker run --rm --label program-clerk.test=1 \
    --name "pc-test-opencode-$major-$$" --add-host api.programclerk.dev:127.0.0.1 \
    -e OPENROUTER_API_KEY -e OPENCODE_MAJOR="$major" -e STAGE="${STAGE:-gate}" \
    -e MODEL="${MODEL:-openrouter/deepseek/deepseek-v4.1-flash-1017}" \
    -v "$dir:/opencode:ro" -e OPENCODE_BIN=/opencode/opencode \
    -v "$repo:/src:ro" -e REF="$ref" \
    pc-test-base node /src/tests/containers/in-opencode.mjs; then
    runs=$((runs + 1))
  else
    echo "== OpenCode $major: the container ended with an error"
  fi
done
echo "== $runs of 2 versions ran to their end"
((runs == 2))
