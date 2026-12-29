# What the container scripts share, sourced by each.

# Ends the script unless STAGE is one of the arguments, an empty one for none: a stage the script doesn't have
# would run its default one, which can spend an account's usage.
stage_among() {
  local stage
  for stage in "$@"; do
    if [[ ${STAGE:-} == "$stage" ]]; then return; fi
  done
  # shellcheck disable=SC2048,SC2086 # drops the empty one
  echo "no stage '${STAGE:-}' here: STAGE is one of" $* "(the top of $0 says what each runs)" >&2
  exit 2
}

# For a run on a real model: sets OPENROUTER_KEY from ~/.env, and SPEND_UNTIL to the usage in dollars at which
# the run ends itself, the caller's own or SPEND_MAX past today's. Ends the script when it has no key or no such
# number. The key goes to curl on its input, since any process can read a command line.
use_openrouter() {
  OPENROUTER_KEY=$(sed -n -E 's/^(export[[:space:]]+)?OPENROUTER_API_KEY=//p' "$HOME/.env" 2> /dev/null | head -n 1 | tr -d "\"'") || OPENROUTER_KEY=
  if [[ -z $OPENROUTER_KEY ]]; then
    echo "no OPENROUTER_API_KEY in ~/.env" >&2
    exit 1
  fi
  if [[ -z ${SPEND_UNTIL:-} ]]; then
    SPEND_UNTIL=$(curl -fsS --connect-timeout 20 --max-time 60 --retry 3 \
      -H @- https://openrouter.ai/api/v1/key <<< "authorization: Bearer $OPENROUTER_KEY" |
      MAX=${SPEND_MAX:-1} node -e '
        const {usage} = JSON.parse(require("node:fs").readFileSync(0, "utf8") || "{}").data ?? {};
        if (typeof usage === "number") console.log((usage + Number(process.env.MAX)).toFixed(4));
      ') || SPEND_UNTIL=
  fi
  if [[ ! $SPEND_UNTIL =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    echo "no ceiling for the run, so it does not start: the OpenRouter key's usage could not be read, or SPEND_MAX or SPEND_UNTIL is not a number" >&2
    exit 1
  fi
}

# The commit to install: the argument, HEAD by default, or `tree` for the working tree with --tree.
ref_of() {
  local repo=$1 arg=${2:-HEAD}
  if [[ $arg == --tree ]]; then
    echo tree
    return
  fi
  git -C "$repo" rev-parse --verify "$arg^{commit}"
}
