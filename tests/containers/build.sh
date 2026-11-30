#!/usr/bin/env bash
# Builds the test images: the base machine, then Claude Code's, which always takes its latest release.
#
#   tests/containers/build.sh

set -euo pipefail

here=$(dirname "$0")
docker build --pull --build-arg UID="$(id -u)" -t pc-test-base -f "$here/base.Dockerfile" "$here"
docker build --no-cache -t pc-test-claude -f "$here/claude.Dockerfile" "$here"
