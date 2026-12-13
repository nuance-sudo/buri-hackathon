"""Fetch only the public model artifacts used by this smoke test at image build time."""

import hashlib
import json
import os
from pathlib import Path

from huggingface_hub import snapshot_download

CHRONOS = "82143e8cca0640097599f53020829e66423e1f20"
DECIDER = "4d27d8d7edcfd6616806c8684e20e2673684e283"
QWEN = "b1485b2fa6dfa1287294f269f5fb618e03d52d7c"


def fetch(repo, revision, patterns):
    return Path(snapshot_download(
        repo, revision=revision, allow_patterns=patterns, token=False, max_workers=2,
    ))


def verify(path, expected):
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise RuntimeError(f"Model checksum mismatch: {path.name}")


def main():
    chronos = fetch("amazon/chronos-3-base", CHRONOS, ["config.json", "model.safetensors"])
    verify(chronos / "model.safetensors", "ff8ec0605f8fa6114fa8b9a379a016babb547c7dada91c007ac9bea7643a8ccc")
    decider = fetch("StrandsAgents/strands-decider-2B-qwen3.5-v1-2610", DECIDER, [
        "LICENSE.md", "provenance.json", "strands_decider_config.json", "head.safetensors",
        "lora/adapter_config.json", "lora/adapter_model.safetensors", "tokenizer*.json",
        "chat_template.jinja",
    ])
    info = json.loads((decider / "provenance.json").read_text())
    if info["base_model"] != "Qwen/Qwen3.5-2B-Base" or info["base_model_revision"] != QWEN:
        raise RuntimeError("Unexpected Decider base model")
    verify(decider / "head.safetensors", info["head_sha256"])
    verify(decider / "lora/adapter_model.safetensors", info["adapter_sha256"])
    qwen = fetch(info["base_model"], QWEN, [
        "LICENSE", "config.json", "tokenizer*.json", "vocab.json", "merges.txt",
        "model.safetensors.index.json", "model.safetensors-00001-of-00001.safetensors",
    ])
    verify(qwen / "model.safetensors-00001-of-00001.safetensors",
           "928acbf11878c32185bbd863514d191769285065ab9ea14fbfe431303f5fdf2d")
    for key, path in (("CHRONOS_MODEL_DIR", chronos), ("DECIDER_MODEL_DIR", decider)):
        link = Path(os.environ[key])
        link.parent.mkdir(parents=True, exist_ok=True)
        link.symlink_to(path, target_is_directory=True)


if __name__ == "__main__":
    main()
