#!/usr/bin/env bash
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root="$HOME/buri-hackathon"
case "$PWD/" in
  "$root/"*|"$root-worktrees/"*) ;;
  *) exit 0 ;;
esac
[[ $(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) == "$root/.git" ]] || exit 0
cd "$root"
expected=https://github.com/nuance-sudo/buri-hackathon.git
[[ $(git remote get-url origin) == "$expected" && $(git remote get-url --push --all origin) == "$expected" ]] || exit 0
[[ ! -e "$root/.git/openwiki-auto/disabled" ]] || exit 0
# Do not race a manual run that shares the same OpenWiki login.
if pgrep -u "$UID" -f '^node [^ ]*/openwiki (code )?--(init|update)( |$)' >/dev/null; then exit 0; fi
for key in ${!AWS_@} ${!OPENAI_@} ${!OPENWIKI_@}; do unset "$key"; done
exec timeout -k 15s 65m bash "$here/update.sh"
