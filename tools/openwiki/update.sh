#!/usr/bin/env bash
# Run from the repository. Never check out or stage files in the caller's tree.
set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1
unset GH_REPO GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
here=$(cd "$(dirname "$0")" && pwd)
common=$(git rev-parse --path-format=absolute --git-common-dir)
state=$common/openwiki-auto
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0
exec >>"$state/update.log" 2>&1
echo "$(date -Is) start"
trap 'echo "$(date -Is) exit $?"' EXIT
branch=codex/openwiki-auto
marker='docs: refresh OpenWiki for '
git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main"
main=$(git rev-parse origin/main)
wiki_base() {
  git show "$1:openwiki/.last-update.json" |
    jq -er 'select(.status=="complete") | .gitHead | select(test("^[0-9a-f]{40}$"))'
}
changed() {
  git merge-base --is-ancestor "$1" "$main" || exit 1
  git diff --quiet "$1" "$main" -- . ':(exclude)openwiki' || {
    [[ $? == 1 ]] || exit 1
    return 0
  }
  return 1
}
cd "$(git rev-parse --show-toplevel)"
# Export only the published Wiki snapshot. A failed export can be retried
# without generating pages again, even after the worktree has been removed.
refresh_html() (
  local revision=$1 wiki output snapshot
  wiki=$(git rev-parse "$revision:openwiki")
  output="$(dirname "$common")/walkthrough"
  if [[ -s "$output/OpenWiki.html" && -f "$state/html-tree" && $(<"$state/html-tree") == "$wiki" ]]; then
    exit 0
  fi
  echo "Exporting OpenWiki.html from $revision"
  snapshot=$(mktemp -d)
  trap 'rm -rf -- "$snapshot"' EXIT
  git archive "$revision" openwiki | tar -x -C "$snapshot"
  timeout -k 5s 120s python3 "$here/offline.py" "$snapshot/openwiki" \
    "$output/openwiki-view/vendor" "$output/OpenWiki.html"
  echo "$wiki" > "$state/html-tree"
)
base=$(wiki_base "$main")
if ! changed "$base"; then
  refresh_html "$main"
  exit 0
fi
pr=$(gh pr list --state open --base main --head "$branch" --json number --jq '.[0].number // empty')
remote=$(git ls-remote --heads origin "refs/heads/$branch")
parents=(-p "$main")
publish() {
  if [[ -z $pr ]]; then
    gh pr create --base main --head "$branch" --title 'OpenWiki を main に同期' --body '関連 Issue なし。OpenWiki の差分更新を実行し、完了状態、対象コミット、Wiki のみの差分と空白を確認しました。本文の正確性は未確認です。対象は最新コミットの件名を参照してください。'
  fi
  gh pr view "$branch" --json url --jq .url
}
if [[ -n $remote ]]; then
  git fetch --no-tags origin "refs/heads/$branch"
  old=$(git rev-parse FETCH_HEAD)
  if ! git merge-base --is-ancestor "$old" "$main"; then
    prior=$(wiki_base "$old")
    # Preserve the previous PR tip as a parent, never overwrite manual edits.
    [[ $(git log -1 --format=%s "$old") == "$marker$prior" ]]
    [[ $(git rev-parse "$old^1") == "$prior" ]]
    git diff --quiet "$prior" "$old" -- . ':(exclude)openwiki'
    if ! changed "$prior"; then
      if [[ -z $pr ]]; then
        closed=$(gh pr list --state closed --base main --head "$branch" --json headRefOid --jq '.[].headRefOid')
        if grep -Fxq "$old" <<<"$closed"; then exit 0; fi
        publish
      fi
      refresh_html "$old"
      exit 0
    fi
    parents+=(-p "$old")
  fi
elif [[ -n $pr ]]; then
  exit 1
fi

# Keep failed attempts bounded across session starts, even after a timeout.
if [[ -e "$state/$main.attempt" && ! -e "$state/$main.resume" ]]; then
  echo "Already attempted $main. Inspect the log before retrying."
  exit 0
fi
trees="$(dirname "$(dirname "$common")")/$(basename "$(dirname "$common")")-worktrees"
mkdir -p "$trees"
tree=$(mktemp -d "$trees/openwiki-auto.XXXXXXXX")
git worktree add --detach "$tree" "$main"
echo "worktree=$tree"
# The directory is disposable and created solely for this run.
(
  cd "$tree"
  if [[ -e "$state/$main.resume" ]]; then
    mv "$state/$main.resume" "$state/$main.resumed"
  fi
  touch "$state/$main.attempt"
  export WIKI_ATTEMPTS="$state/$main.attempt" NODE_OPTIONS="--require=\"$here/limit.cjs\""
  export OPENWIKI_PROVIDER=openai-chatgpt OPENWIKI_MODEL_ID=gpt-6.2-sol
  export OPENWIKI_PAGE_CONCURRENCY=1 OPENWIKI_PROVIDER_RETRY_ATTEMPTS=1
  timeout -k 10s 60m openwiki code --update --print
  jq -e --arg sha "$main" '.status=="complete" and .gitHead==$sha' openwiki/.last-update.json
  [[ ! -e openwiki/.run.json ]]
  git add -A -- openwiki/
  git diff --cached --check
  git diff --cached --stat
  [[ $(git rev-parse HEAD) == "$main" ]]
  result=$(git commit-tree "$(git write-tree)" "${parents[@]}" -m "$marker$main")
  git update-ref --no-deref HEAD "$result" "$main"
)
result=$(git -C "$tree" rev-parse HEAD)
git diff --quiet "$main" "$result" -- . ':(exclude)openwiki'
[[ $(git ls-remote origin refs/heads/main | cut -f1) == "$main" ]]
git push origin "$result:refs/heads/$branch"
publish
git worktree remove "$tree" || echo "Inspect remaining files in $tree"
refresh_html "$result"
