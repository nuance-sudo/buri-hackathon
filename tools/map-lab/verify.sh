#!/usr/bin/env bash
set -euo pipefail

map_lab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
npm --prefix "$map_lab_root/apps/map-lab" run check
git -C "$map_lab_root" diff --check
git -C "$map_lab_root" diff --cached --check
