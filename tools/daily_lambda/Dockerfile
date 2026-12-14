FROM public.ecr.aws/lambda/nodejs:22 AS node
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM public.ecr.aws/lambda/python:3.13
ENV HF_HOME=/tmp/hf HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    CHRONOS_MODEL_DIR=/opt/chronos CHRONOS_PYTHON=/var/lang/bin/python3
RUN python3 -m pip install --no-cache-dir torch==2.12.0 --index-url https://download.pytorch.org/whl/cpu && \
    python3 -m pip install --no-cache-dir chronos-forecasting==3.0.0 transformers==5.14.1 && \
    python3 -c 'import torch; from chronos import Chronos3Pipeline; assert torch.version.cuda is None'
COPY --from=node /var/lang/bin/node /usr/local/bin/node
COPY --from=node /build/node_modules ./node_modules
COPY models/ /opt/chronos/
COPY tools/forecast/chronos.py tools/forecast/intraday.py ./tools/forecast/
RUN python3 -c 'from tools.forecast.chronos import load_chronos_medians, SMALL_REVISION; load_chronos_medians(SMALL_REVISION)' && node --version
RUN dnf install -y libgomp && dnf clean all && python3 -m pip install --no-cache-dir lightgbm==4.7.0 pandas==2.3.3 numpy==2.2.6 && python3 -c "import lightgbm,pandas,numpy"
COPY tools/forecast/rain_model.py tools/forecast/rain_blend.py tools/forecast/rain_daily.py ./tools/forecast/
COPY tools/forecast/ ./tools/forecast/
COPY fabric/toyama_pulse_fabric/ ./fabric/toyama_pulse_fabric/
RUN python3 -c "from tools.forecast import pm_live,snow_live,event_labels,event_decisions"
COPY data/reference/toyama_ai_camera_locations.json ./data/reference/
COPY dist/ ./dist/
# Lambda can use a numeric UID with no passwd entry. Torch needs a user name for its cache.
ENV USER=lambda HOME=/tmp
COPY tools/daily_lambda/app.py ./
CMD ["app.handler"]
