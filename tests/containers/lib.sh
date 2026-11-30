# What the container scripts share, sourced by each.

# The commit to install: the argument, HEAD by default, or `tree` for the working tree with --tree.
ref_of() {
  local repo=$1 arg=${2:-HEAD}
  if [[ $arg == --tree ]]; then
    echo tree
    return
  fi
  git -C "$repo" rev-parse --verify "$arg^{commit}"
}
