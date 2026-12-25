#!/usr/bin/env bash
# Run from the repository root. Uses Linux x86_64 CPU only, no API calls.
set -euo pipefail
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Expected Linux x86_64" >&2; exit 2; }
export STICKLER_PYTHON=${STICKLER_PYTHON:-"$PWD/.artifacts/stickler-venv/bin/python"}
"$STICKLER_PYTHON" -c 'from stickler.comparators.exact import ExactComparator'
root=$PWD/.artifacts/lfm
mkdir -p "$root" walkthrough
out=$(mktemp -d "$root/run.XXXXXX")
echo "Results: $out"
tarball=$root/llama-b13710-bin-ubuntu-x64.tar.gz
if [[ ! -f $tarball ]]; then
  curl -fsSL --retry 2 "https://github.com/ggml-org/llama.cpp/releases/download/b13710/${tarball##*/}" -o "$out/llama.tar.gz"
  mv "$out/llama.tar.gz" "$tarball"
fi
echo "6ba5cdcfdaba4168a839c376a87619314eaa0fa2722d8e2653572556d8387c1c  $tarball" | sha256sum -c -
mkdir "$out/bin"
tar -xzf "$tarball" -C "$out/bin" --strip-components=1
for q in Q4_K_M Q8_0; do
  bash tools/lfm/package.sh "$q" --weights-only
  dir=$out/$q
  mkdir "$dir"
  for mode in base reverse order-only letters-only; do
    if [[ $q == Q8_0 && $mode == *-only ]]; then break; fi
    flag=()
    if [[ $mode != base ]]; then flag=("--$mode"); fi
    echo "$q $mode"
    node tools/lfm/bench.mjs local "$q" "$out/bin/llama-server" "$root/$q.gguf" "${flag[@]}" > "$dir/$mode.jsonl"
    if [[ $mode != base ]]; then
      node tools/lfm/bench.mjs score "$dir/base.jsonl" "$dir/$mode.jsonl" "${flag[@]}" > "$dir/score-$mode.json"
    fi
  done
done
node tools/lfm/report.mjs "$out" "walkthrough/kanburi-lfm-${out##*/}.html"
