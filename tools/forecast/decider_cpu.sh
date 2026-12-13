#!/usr/bin/env bash
# Standalone research environment. Keep ML packages out of the Stage 1 venv.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD/.artifacts/decider"
python="$root/env/bin/python"
export HF_HOME="$root/hf" HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=90
export OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 TOKENIZERS_PARALLELISM=false

case "${1:-smoke}" in
  setup)
    if [[ ! -x "$python" ]]; then
      uv venv --python 3.13 "$root/env"
    fi
    uv pip install --python "$python" --torch-backend cpu -r tools/forecast/requirements-decider-cpu.txt
    uv pip check --python "$python"
    "$python" -m tools.forecast.decider_smoke --download
    ;;
  smoke)
    if [[ ! -x "$python" ]]; then
      echo "Run tools/forecast/decider_cpu.sh setup first." >&2
      exit 1
    fi
    export HF_HUB_OFFLINE=1
    "$python" -m tools.forecast.decider_smoke
    ;;
  *)
    echo "Usage: $0 [setup|smoke]" >&2
    exit 2
    ;;
esac
