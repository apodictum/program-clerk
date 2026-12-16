# What the container scripts share, sourced by each.

# The usage, in dollars, at which a run on the OpenRouter key $1 ends itself: SPEND_MAX past today's.
spend_until() {
  local used
  used=$(curl -fsS --connect-timeout 20 --max-time 60 --retry 3 \
    -H "authorization: Bearer $1" https://openrouter.ai/api/v1/key)
  MAX=${SPEND_MAX:-1} node -e '
    const {data} = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log((data.usage + Number(process.env.MAX)).toFixed(4));
  ' <<< "$used"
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
