#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHRONOS_MODEL_DIR:?Set CHRONOS_MODEL_DIR to the verified Chronos-3 Small directory}"
npm run build
# Explicit allowlist. The ledger, credentials and unrelated research files stay outside Docker.
tar -cf - package.json package-lock.json data/reference/toyama_ai_camera_locations.json \
  tools/forecast/{chronos,intraday,rain_model,rain_blend,rain_daily,snow_live,snow_adjust,pm_live,afternoon,afternoon_run,amedas_now,morning_weather,noon_trial,weather_obs,site_weights,route_pairs,route_share,event_labels,event_decisions}.py \
  fabric/toyama_pulse_fabric/{__init__,transform,weather,ingest,contracts}.py tools/daily_lambda/{Dockerfile,app.py} dist \
  --transform='s|^\(config.json\|model.safetensors\)$|models/\1|' \
  -C "$CHRONOS_MODEL_DIR" config.json model.safetensors |
  docker build --network "${BUILD_NETWORK:-default}" --platform linux/amd64 -f tools/daily_lambda/Dockerfile -t toyama-daily:cpu -
