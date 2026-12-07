#!/usr/bin/env bash
# How well an open-weight model follows the plugin's skills, in OpenCode 1 and 2 and in Goose: the
# opencode.sh and goose.sh stages with STAGE=skills, each running three sessions on the stand-in that
# keeps the wrap's writes (load the pickup skill; a small piece of work, then the wrap skill; the
# pickup skill again) and printing each step's judgment, its cost from the OpenRouter key's usage, and
# its time. DeepSeek's pro model by default (Q118); MODEL=<provider>/<model> picks another OpenRouter
# model. It spends the OpenRouter account's credit: about $0.20 a step on the pro model (a guess).
#
#   tests/containers/skills.sh [<commit> | --tree]   (HEAD by default; --tree installs the working tree)

set -uo pipefail

here=$(dirname "$0")
model=${MODEL:-deepseek/deepseek-v4-pro-0813}
STAGE=skills MODEL="openrouter/$model" "$here/opencode.sh" "$@"
opencode=$?
STAGE=skills MODEL="$model" "$here/goose.sh" "$@"
goose=$?
echo "== the measurement: opencode.sh exit $opencode, goose.sh exit $goose"
((opencode == 0 && goose == 0))
