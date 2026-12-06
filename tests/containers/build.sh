#!/usr/bin/env bash
# Builds the test images: the base machine, then Claude Code's and Antigravity's, which always take
# their latest releases, and grok's, Claude Code's with a home for the grok each run installs.
#
#   tests/containers/build.sh

set -euo pipefail

here=$(dirname "$0")
docker build --pull --build-arg UID="$(id -u)" -t pc-test-base -f "$here/base.Dockerfile" "$here"
docker build --no-cache -t pc-test-claude -f "$here/claude.Dockerfile" "$here"
docker build --no-cache -t pc-test-agy -f "$here/agy.Dockerfile" "$here"
docker build -t pc-test-grok -f "$here/grok.Dockerfile" "$here"
