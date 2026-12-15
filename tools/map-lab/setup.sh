#!/usr/bin/env bash
set -euo pipefail

map_lab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("TOYAMA 3D Lab requires Node.js 24 or later."); process.exit(1); }'
npm --prefix "$map_lab_root/apps/map-lab" ci
npm --prefix "$map_lab_root/apps/map-lab" run check
printf '%s\n' 'TOYAMA 3D Lab setup completed. Start with: bash tools/map-lab/start.sh'
