#!/usr/bin/env bash
# Train one modest direct-DPO adapter; no evaluation-bank answers are used.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
report=${1:?report directory}
native=${2:?pinned native Qwen checkpoint}
distill=${3:?previous pinned converter and Python environment}
threads=${YAP_TRAIN_THREADS:-8}
python="$distill/venv/bin/python"
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HUB_DISABLE_PROGRESS_BARS=1 TOKENIZERS_PARALLELISM=false PYTHONDONTWRITEBYTECODE=1
export HF_HOME="$report/hf-cache" OMP_NUM_THREADS="$threads" MKL_NUM_THREADS="$threads" OMP_WAIT_POLICY=PASSIVE CUDA_VISIBLE_DEVICES=""
mkdir -p "$report/trained"
test ! -e "$report/trained/hard-dpo-adapter"
"$python" -u scripts/training/train-qwen.py preference "$report/training/pairs.jsonl" "$report/trained/hard-dpo-adapter" \
    --base "$native" --threads "$threads" --rank 8 --alpha 16 --lr 2e-5 --beta .10 --chosen-weight .30 --batch 8 --microbatch 2
PYTHONPATH="$distill/llama-b13044/gguf-py" "$python" "$distill/llama-b13044/convert_lora_to_gguf.py" \
    --base "$native" --outtype f16 --outfile "$report/trained/hard-dpo-f16.gguf.part" "$report/trained/hard-dpo-adapter"
mv "$report/trained/hard-dpo-f16.gguf.part" "$report/trained/hard-dpo-f16.gguf"
sha256sum "$report/trained/hard-dpo-f16.gguf" "$report/trained/hard-dpo-adapter/adapter_model.safetensors" "$report/trained/hard-dpo-adapter/adapter_config.json" > "$report/trained/adapter-sha256.txt"
