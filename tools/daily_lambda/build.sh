#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHRONOS_MODEL_DIR:?Set CHRONOS_MODEL_DIR to the verified Chronos-3 Mini directory}"
npm run build
# Explicit allowlist. The ledger, credentials and unrelated research files stay outside Docker.
tar -cf - package.json package-lock.json data/reference/toyama_ai_camera_locations.json \
  tools/forecast/{chronos,intraday,rain_model,rain_blend,rain_daily}.py tools/daily_lambda/{Dockerfile,app.py} dist \
  --transform='s|^\(config.json\|model.safetensors\)$|models/\1|' \
  -C "$CHRONOS_MODEL_DIR" config.json model.safetensors |
  docker build --network "${BUILD_NETWORK:-default}" --platform linux/amd64 -f tools/daily_lambda/Dockerfile -t toyama-daily:cpu -
