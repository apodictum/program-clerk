#!/usr/bin/env bash
# The test suite on the working tree as a Windows checkout has it, with CRLF line ends, untracked
# files included. It shows line ends alone, not Windows' paths, file modes, or shells.
#
#   npm run test:crlf

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT

# Git for Windows sets it for every repository, the ones the tests make included.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true

git init -q "$work"
git -C "$work" remote add origin "$(git -C "$repo" remote get-url origin)"
git --git-dir="$work/.git" --work-tree="$repo" -c core.safecrlf=false add -A
git -C "$work" checkout-index -a
ln -sfn "$repo/node_modules" "$work/node_modules"

cd "$work"
node_modules/.bin/tape6 --flags F
