FROM public.ecr.aws/lambda/deep-learning-containers/pytorch@sha256:f47023f6486f55aaf9e4096b622a44cc6360d9d00c87bca1d0046ae437da3770

ENV HF_HOME=/opt/hf HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=120 \
    CHRONOS_MODEL_DIR=/opt/models/chronos DECIDER_MODEL_DIR=/opt/models/decider \
    TOKENIZERS_PARALLELISM=false
COPY requirements.txt /tmp/gpu-requirements.txt
RUN python3 -m pip install --no-cache-dir -r /tmp/gpu-requirements.txt && \
    python3 -c "import torch; assert torch.version.cuda; from chronos import Chronos3Pipeline; from strands_decider.infer import load_engine"
COPY models.py /tmp/get-models.py
RUN python3 /tmp/get-models.py && chmod -R a+rX /opt/hf
# The image's unused diffusion stack requires huggingface-hub <2.
RUN python3 -m pip uninstall -y diffusers && python3 -m pip check
ENV HF_HUB_OFFLINE=1
COPY app.py /var/task/app.py
CMD ["app.handler"]
