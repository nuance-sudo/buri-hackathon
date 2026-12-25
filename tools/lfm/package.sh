#!/usr/bin/env bash
# Run from the repository root. ZIPs and original weights stay under .artifacts.
set -euo pipefail
export LC_ALL=C
quant=${1:?Usage: package.sh Q4_K_M|Q8_0 [ARM64_DIRECTORY|--weights-only]}
case "$quant" in Q4_K_M|Q8_0) ;; *) exit 2 ;; esac
root=$PWD/.artifacts/lfm
arm=${2:-"$root/arm64"}
src=tools/lfm
ref=657e078c94084481950a2d555a941481f715536b
base=https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/resolve/$ref
mkdir -p "$root"
work=$(mktemp -d "$root/package.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
download() {
  local url=$1 file=$2 hash=$3
  if [[ ! -f $file ]]; then
    curl -fsSL --retry 2 "$url" -o "$work/download"
    echo "$hash  $work/download" | sha256sum -c -
    mv "$work/download" "$file"
  fi
  echo "$hash  $file" | sha256sum -c -
}
digest=$(node --input-type=module -e "import {weights} from './tools/lfm/engine.mjs';console.log(weights['$quant'])")
download "$base/LFM2.5-350M-$quant.gguf" "$root/$quant.gguf" "$digest"
download "$base/LICENSE" "$root/LFM-LICENSE" 5188f2b355da20647257a3156db5834c794e5fb5e6d8dc4d4cdbb3180e75b85b
if [[ $arm == --weights-only ]]; then exit 0; fi
readelf -h "$arm/llama-server" | grep 'Machine:.*AArch64'
if readelf -l "$arm/llama-server" | grep 'INTERP'; then exit 1; fi
install -m 755 "$arm/llama-server" "$work/llama-server"
install -m 644 "$arm/llama.cpp-LICENSE" "$root/LFM-LICENSE" "$src"/{index.js,choices.mjs,engine.mjs,web.mjs} "$work/"
ln "$root/$quant.gguf" "$work/model.gguf"
echo "$quant" > "$work/quant.txt"
(
  cd "$work"
  total=$(stat -c %s ./* | awk '{s+=$1} END {print s}')
  echo "$total bytes uncompressed"
  ((total <= 512*1024*1024))
  zip -q -X -0 payload.zip ./*
  unzip -tq payload.zip
  mv payload.zip "$root/$quant.zip"
)
sha256sum "$root/$quant.zip"
