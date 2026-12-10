#!/bin/zsh
# usage: pr-contains.sh <small-pr> <big-pr>
# Prints "yes" when every non-merge commit of <small-pr> (that isn't already on main) is in <big-pr>'s branch,
# so merging <big-pr> lands <small-pr> too. Otherwise prints "no" and the missing commits.
source ${0:A:h}/_env.sh
a=${1:?usage: pr-contains.sh <small-pr> <big-pr>}; b=${2:?big PR required}
git fetch -q origin main "pull/$a/head:refs/review/$a" "pull/$b/head:refs/review/$b" --force || exit 3
missing=$(git log --no-merges --oneline "refs/review/$a" --not origin/main "refs/review/$b")
[ -z "$missing" ] && echo yes || { echo "no"; print -r -- "$missing"; }
