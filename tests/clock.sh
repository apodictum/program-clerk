#!/usr/bin/env bash
# The test suite with the clock moved ahead, once for each number of days, so a test that passes this month
# alone fails now. It moves the date in Node alone (shift-clock.mjs), and not the time of day.
#
#   npm run test:clock [-- <days>...]   (5, 37, 400, and 3000 by default)

set -euo pipefail

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$repo"
if (($# == 0)); then set -- 5 37 400 3000; fi

failed=
for days in "$@"; do
  echo "== the clock $days days ahead"
  CLOCK_DAYS=$days NODE_OPTIONS="--import=file://$repo/tests/shift-clock.mjs" \
    node_modules/.bin/tape6 --flags F || failed+=" $days"
done
if [[ -n $failed ]]; then
  echo "The suite fails with the clock ahead by these days:$failed" >&2
  exit 1
fi
