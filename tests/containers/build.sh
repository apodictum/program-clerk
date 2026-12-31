#!/usr/bin/env bash
# The test images, or the ones named. One that installs its harness when built is built without the cache, so
# it takes the latest release; the others install theirs at each run. An image that a new one replaces goes.
#
#   tests/containers/build.sh [<name>…]   (such as `claude agy`; all of them by default)

set -euo pipefail

here=$(dirname "$0")
names=("$@")
if ((${#names[@]} == 0)); then
  names=(base claude agy grok kiro copilot copilot-app vscode codex devin)
fi
for name in "${names[@]}"; do
  case $name in
    base) flags=(--pull --build-arg "UID=$(id -u)") ;;
    claude | agy | copilot-app | vscode) flags=(--no-cache) ;;
    *) flags=() ;;
  esac
  docker build "${flags[@]}" -t "pc-test-$name" -f "$here/$name.Dockerfile" "$here"
done
docker image prune --force --filter label=program-clerk.test=1
