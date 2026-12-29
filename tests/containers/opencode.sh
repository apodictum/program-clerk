#!/usr/bin/env bash
# OpenCode 1 and OpenCode 2 on a stand-in API: the plugin loads from a Git spec, its start lines and
# skills reach the model, and the edit gate refuses an edit under another holder's lease. OpenCode is
# fetched on the host into a cache, since a container's downloads from GitHub have crawled. The model is
# on OpenRouter, its key OPENROUTER_API_KEY in ~/.env, which goes into each container's environment
# alone. Needs the image pc-test-base.
#
#   tests/containers/opencode.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)
#   STAGE=skills runs skills.sh's measurement in place of the gate's sessions.
#   STAGE=reflect runs what /pc reflect does over sessions typed in each version's terminal interface,
#   with a stand-in model: no key, at no cost. STAGE=sweep runs what a whole /sweep does, the same way,
#   STAGE=screen what a person sees whose session lacks a key or the checkout, the plugin from a Git spec,
#   and STAGE=sessions what becomes of the checkout's lease when a person types /new, or quits and opens
#   OpenCode again. Version 1 gets a network in each, since it fetches a package of its own from npm
#   before it loads a plugin.
#   SIGNED=1 with STAGE=reflect, sweep, or wrap runs that command whole on a real model, on the credit of
#   the OpenRouter key; NOTES=<n> has the sweep summarize that many notes, 3 by default. DeepSeek's pro model
#   by default.
#   It ends itself at SPEND_MAX dollars, 1 by default, or at SPEND_UNTIL, the key's usage that several
#   calls share as one ceiling.
#   MODEL=openrouter/<provider>/<model> picks another model; deepseek-v4.1-flash by default elsewhere.
#   VERSIONS=1 or 2 runs one version alone.

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
. "$(dirname "$0")/lib.sh"
if [[ ${SIGNED:-} == 1 ]]; then
  stage_among reflect sweep wrap
else
  stage_among '' skills reflect screen sessions sweep
fi
ref=$(ref_of "$repo" "${1:-}")
key=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" 2> /dev/null | head -n 1 | tr -d "\"'") || key=
if [[ -z $key && ( ${SIGNED:-} == 1 || ! ${STAGE:-} =~ ^(reflect|screen|sessions|sweep)$ ) ]]; then
  echo "no OPENROUTER_API_KEY in ~/.env" >&2
  exit 1
fi
if [[ ${SIGNED:-} == 1 ]]; then set_ceiling "$key"; fi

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
  mkdir -p "$cache"
  # Stages that run side by side would write one download at once.
  exec 9> "$cache/.lock"
  flock 9
  tag=$(MAJOR=$major node -e '
    const releases = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const name = new RegExp(`^v${process.env.MAJOR}\\.\\d+\\.\\d+$`);
    const found = releases.find(r => name.test(r.tag_name));
    if (found) console.log(found.tag_name);
  ' <<< "$releases")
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
read -r -a versions <<< "${VERSIONS:-1 2}"
for major in "${versions[@]}"; do
  dir=$(opencode_of "$major")
  if [[ ${SIGNED:-} == 1 ]]; then
    if OPENROUTER_API_KEY=$key docker run --rm --init --label program-clerk.test=1 \
      --name "pc-test-opencode-$major-$$" --add-host api.programclerk.dev:127.0.0.1 \
      -e OPENROUTER_API_KEY -e SPEND_UNTIL="$SPEND_UNTIL" -e OPENCODE_MAJOR="$major" -e STAGE -e PROMPT -e NOTES="${NOTES:-3}" -e LONG -e REF="$ref" \
      -e MODEL="${MODEL:-openrouter/deepseek/deepseek-v4-pro-0813}" \
      -v "$dir:/opencode:ro" -v "$repo:/src:ro" \
      pc-test-base node /src/tests/containers/in-opencode-skills.mjs; then
      runs=$((runs + 1))
    fi
    continue
  fi
  if [[ ${STAGE:-} =~ ^(reflect|screen|sessions|sweep)$ ]]; then
    network=(--network none)
    if [[ $major == 1 ]]; then network=(--add-host api.programclerk.dev:127.0.0.1); fi
    if docker run --rm --init --label program-clerk.test=1 --name "pc-test-opencode-$major-$$" \
      "${network[@]}" -e OPENCODE_MAJOR="$major" -e STAGE -e REF="$ref" \
      -v "$dir:/opencode:ro" -v "$repo:/src:ro" \
      pc-test-base node "/src/tests/containers/in-opencode-$STAGE.mjs"; then
      runs=$((runs + 1))
    fi
    continue
  fi
  if OPENROUTER_API_KEY=$key docker run --rm --init --label program-clerk.test=1 \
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
echo "== $runs of ${#versions[@]} versions ran to their end"
((runs == ${#versions[@]}))
