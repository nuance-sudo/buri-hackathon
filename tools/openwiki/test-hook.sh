#!/usr/bin/env bash
# update.sh のオフライン統合テスト（gh / openwiki はスタブ）
set -euo pipefail

absolute_tools="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export GIT_CONFIG_GLOBAL="$tmp/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name test
git config --global user.email test@example.com
git config --global init.defaultBranch main

fail() { cat "$clone/.git/openwiki-auto/update.log" >&2; echo "FAIL: $*" >&2; exit 1; }
eq() { [ "$1" = "$2" ] || fail "$3 (期待=$2 実際=$1)"; }

origin="$tmp/origin.git"
clone="$tmp/clone"
bin="$tmp/bin"
export STUB_DIR="$tmp/stub"
mkdir -p "$bin" "$STUB_DIR"
: >"$STUB_DIR/openwiki.calls"
: >"$STUB_DIR/gh.creates"

cat >"$bin/gh" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
  "pr list") if [[ "$4" == closed ]]; then cat "$STUB_DIR/closed"; exit 0; fi
    [ -s "$STUB_DIR/pr" ] && cat "$STUB_DIR/pr"; exit 0 ;;
  "pr create") echo 1 >"$STUB_DIR/pr"; echo "$*" >>"$STUB_DIR/gh.creates"
    echo "https://example.test/pull/1"; exit 0 ;;
  "pr view") echo "https://example.test/pull/1"; exit 0 ;;
esac
exit 0
EOF
cat >"$bin/openwiki" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_DIR/openwiki.calls"
if [ -f "$STUB_DIR/openwiki.fail" ]; then exit 1; fi
mkdir -p openwiki
n=$(wc -l <"$STUB_DIR/openwiki.calls")
echo "generated $n" >openwiki/page.md
jq -n --arg h "$(git rev-parse HEAD)" '{status:"complete",gitHead:$h}' >openwiki/.last-update.json
EOF
chmod +x "$bin/gh" "$bin/openwiki"
export PATH="$bin:$PATH"

git init -q --bare "$origin"
git clone -q "$origin" "$clone" 2>/dev/null
cd "$clone"
git checkout -q -b main
mkdir -p src openwiki
echo v0 >src/a.txt
git add -A && git commit -qm init
init_sha="$(git rev-parse HEAD)"
jq -n --arg h "$init_sha" '{status:"complete",gitHead:$h}' >openwiki/.last-update.json
echo base >openwiki/page.md
git add -A && git commit -qm "wiki baseline"
git push -q -u origin main

# Isolate the hook from external dependencies and track which Wiki it reads.
cp "$absolute_tools/openwiki/update.sh" "$tmp/"
cat > "$tmp/offline.py" <<'PYTHON'
import os, sys
from pathlib import Path
wiki, vendor, output = map(Path, sys.argv[1:])
stub = Path(os.environ["STUB_DIR"])
assert vendor == output.parent / "openwiki-view/vendor"
with (stub / "exports").open("a") as f:
    print(wiki, file=f)
if (stub / "export.fail").exists():
    sys.exit(1)
output.parent.mkdir(exist_ok=True)
output.write_text((wiki / "page.md").read_text())
PYTHON
html=$clone/walkthrough/OpenWiki.html
echo /walkthrough/ >> .git/info/exclude
run() { bash "$tmp/update.sh"; }
calls() { wc -l <"$STUB_DIR/openwiki.calls" | tr -d ' '; }
creates() { wc -l <"$STUB_DIR/gh.creates" | tr -d ' '; }
branch_sha() { git ls-remote "$origin" refs/heads/codex/openwiki-auto | cut -f1; }
main_sha() { git ls-remote "$origin" refs/heads/main | cut -f1; }
src_change() { echo "$1" >src/a.txt; git add -A; git commit -qm "src $1"; git push -q origin main; }
only_wiki() {
  git fetch -q origin
  local files
  files="$(git diff --name-only origin/main origin/codex/openwiki-auto)"
  [ -n "$files" ] || fail "$1: 差分なし"
  ! grep -qv '^openwiki/' <<<"$files" || fail "$1: wiki以外を含む: $files"
}

# 1) wikiのみ変更 → 呼び出しなし
echo more >>openwiki/page.md; git commit -qam "wiki only"; git push -q origin main

run
eq "$(calls)" 0 "wikiのみでopenwiki呼び出し"
eq "$(branch_sha)" "" "wikiのみでpush"
cmp "$html" openwiki/page.md
run
eq "$(wc -l <"$STUB_DIR/exports")" 1 "同一Wikiの再出力"

# 2) ソース変更 → wikiのみpush + PR作成
src_change v1
flock .git/openwiki-auto/lock bash "$absolute_tools/openwiki/update.sh"
eq "$(calls)" 0 "ロック中に実行"
main1="$(main_sha)"
run
eq "$(calls)" 1 "openwiki呼び出し回数"
b1="$(branch_sha)"; [ -n "$b1" ] || fail "ブランチ未push"
only_wiki "初回"
eq "$(cat "$html")" "generated 1" "自動PRのHTML"
mv "$html" "$tmp/first.html"
eq "$(creates)" 1 "PR作成数"
eq "$(main_sha)" "$main1" "main変更(初回)"

# 3) 同一再実行 → スキップ
run
cmp "$html" "$tmp/first.html"
eq "$(calls)" 1 "再実行でopenwiki呼び出し"
eq "$(branch_sha)" "$b1" "再実行でブランチ更新"
eq "$(creates)" 1 "再実行でPR作成"

# 4) 次のソース変更 → 同一PRにfast-forward
src_change v2
main2="$(main_sha)"
touch "$STUB_DIR/export.fail"
if run; then fail "HTML出力エラーを検知できない"; fi
cmp "$html" "$tmp/first.html"
eq "$(git worktree list | wc -l)" 1 "HTMLエラー時のworktree"
rm "$STUB_DIR/export.fail"
run
eq "$(cat "$html")" "generated 2" "HTMLのみ再試行"
eq "$(calls)" 2 "2回目生成"
b2="$(branch_sha)"
[ "$b2" != "$b1" ] || fail "ブランチ未更新"
git fetch -q origin
git merge-base --is-ancestor "$b1" "$b2" || fail "fast-forwardでない"
only_wiki "2回目"
eq "$(git worktree list | wc -l)" 1 "worktreeが残っている"
eq "$(creates)" 1 "PR重複作成"
eq "$(main_sha)" "$main2" "main変更(2回目)"

mv "$STUB_DIR/pr" "$STUB_DIR/previous"
echo "$b2" >"$STUB_DIR/closed"
run
eq "$(creates)" 1 "手動で閉じたPRを再作成"
mv "$STUB_DIR/previous" "$STUB_DIR/pr"

# 5) 生成失敗 → pushなし
src_change v3
main3="$(main_sha)"
touch "$STUB_DIR/openwiki.fail"
if run; then fail "失敗を検知できない"; fi
run
eq "$(cat "$html")" "generated 2" "失敗時のHTML維持"
eq "$(calls)" 3 "失敗時も呼び出しはされる"
eq "$(branch_sha)" "$b2" "失敗時にpush"
eq "$(main_sha)" "$main3" "main変更(失敗)"
rm -f "$STUB_DIR/openwiki.fail"


touch ".git/openwiki-auto/$main3.resume"
run
eq "$(calls)" 4 "明示的な再開"
only_wiki "再開後"

# 6) Verify the transport guard without connecting to ChatGPT.
export WIKI_ATTEMPTS="$tmp/attempts"
: > "$WIKI_ATTEMPTS"
export LIMIT_FILE="$absolute_tools/openwiki/limit.cjs"
node -e 'global.fetch = async () => ({status: 200}); require(process.env.LIMIT_FILE); fetch("https://chatgpt.com/backend-api/codex/responses")'
eq "$(wc -l <"$WIKI_ATTEMPTS")" 1 "通信前の記録"
seq 100 > "$WIKI_ATTEMPTS"
if node -e 'global.fetch = async () => ({status: 200}); require(process.env.LIMIT_FILE); fetch("https://chatgpt.com")' 2>"$tmp/error"; then fail "上限を超過"; fi
grep -q 'request limit' "$tmp/error"
echo OK
