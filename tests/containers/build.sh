#!/usr/bin/env bash
# Builds the test images: the base machine, then one image a harness, each Dockerfile saying what it
# adds. An image that installs its harness when built is built without the cache, so it takes the
# latest release; the others install theirs at each run.
#
#   tests/containers/build.sh

set -euo pipefail

here=$(dirname "$0")
docker build --pull --build-arg UID="$(id -u)" -t pc-test-base -f "$here/base.Dockerfile" "$here"
docker build --no-cache -t pc-test-claude -f "$here/claude.Dockerfile" "$here"
docker build --no-cache -t pc-test-agy -f "$here/agy.Dockerfile" "$here"
docker build -t pc-test-grok -f "$here/grok.Dockerfile" "$here"
docker build -t pc-test-kiro -f "$here/kiro.Dockerfile" "$here"
docker build -t pc-test-copilot -f "$here/copilot.Dockerfile" "$here"
docker build -t pc-test-codex -f "$here/codex.Dockerfile" "$here"
docker build -t pc-test-devin -f "$here/devin.Dockerfile" "$here"
