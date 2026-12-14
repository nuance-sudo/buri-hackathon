#!/usr/bin/env bash
set -euo pipefail

map_lab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
if [[ ! -d "$map_lab_root/apps/map-lab/node_modules/vite" ]]; then
  printf '%s\n' 'Run bash tools/map-lab/setup.sh first.' >&2
  exit 1
fi
exec npm --prefix "$map_lab_root/apps/map-lab" run dev -- "$@"
