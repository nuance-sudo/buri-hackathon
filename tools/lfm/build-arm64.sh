#!/usr/bin/env bash
# Build on Debian 13 (amd64 or arm64) with cmake, ninja-build, curl,
# ca-certificates, tar, gzip, and g++-aarch64-linux-gnu (g++ on arm64).
set -euo pipefail
export LC_ALL=C
dest=${1:?Usage: build-arm64.sh OUTPUT_DIRECTORY}
mkdir -p "$dest"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cc=aarch64-linux-gnu-gcc
cxx=aarch64-linux-gnu-g++
strip=aarch64-linux-gnu-strip
if [[ $(uname -m) == aarch64 ]]; then
    cc=gcc
    cxx=g++
    strip=strip
fi

curl -fsSL --retry 3 https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/b13710 \
    -o "$work/llama.tar.gz"
echo "e2d99214ae8c58cb5ff5f10325a5787d4bb314bc7a29ffa0eaba278af838388e  $work/llama.tar.gz" | sha256sum --check
tar -xzf "$work/llama.tar.gz" -C "$work"
src=$work/llama.cpp-b13710
# Cross build for Graviton2 and newer. Avoid host CPU autodetection,
# external shared libraries, prebuilt UI downloads and TLS dependencies.
cmake -S "$src" -B "$work/build" -G Ninja \
    -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 \
    -DCMAKE_C_COMPILER="$cc" -DCMAKE_CXX_COMPILER="$cxx" \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_EXE_LINKER_FLAGS="-static -Wl,--gc-sections" \
    -DCMAKE_CXX_FLAGS_RELEASE="-O1 -pipe -DNDEBUG" \
    -DLLAMA_OPENSSL=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF \
    -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF \
    -DLLAMA_BUILD_NUMBER=13710 -DLLAMA_BUILD_COMMIT=b13710 \
    -DGGML_STATIC=ON -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF \
    -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16
cmake --build "$work/build" --parallel "${JOBS:-4}" --target llama-server
bin=$work/build/bin/llama-server
"$strip" "$bin"
readelf -h "$bin" | grep 'Machine:.*AArch64'
if readelf -l "$bin" | grep 'INTERP'; then
    echo "Unexpected dynamic interpreter in llama-server" >&2
    exit 1
fi
install -m 755 "$bin" "$dest/llama-server"
(
    cd "$src"
    for notice in LICENSE licenses/LICENSE-jsonhpp vendor/{cpp-httplib,wuffs}/LICENSE vendor/hash/*/LICENSE*; do
        printf '\n--- %s ---\n\n' "$notice"
        cat "$notice"
    done
) > "$dest/llama.cpp-LICENSE"
