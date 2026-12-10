#!/usr/bin/env bash
# Length-normalized direct DPO on natural and appended wrong-ending contrasts, merged and requantized
# to IQ4_NL with Unsloth's published importance matrix (the same quantization as the live model).
# Also exports the untrained native base the same way, as the pipeline control.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
report=${1:?report directory}
native=${2:?pinned native Qwen checkpoint}
distill=${3:?previous pinned converter and Python environment}
runtime=${4:?pinned llama.cpp runtime directory}
name=${YAP_TRAIN_NAME:-length-dpo}
threads=${YAP_TRAIN_THREADS:-8}
python="$distill/venv/bin/python"
out="$report/trained/$name"
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1 HF_HUB_DISABLE_PROGRESS_BARS=1 TOKENIZERS_PARALLELISM=false PYTHONDONTWRITEBYTECODE=1
export HF_HOME="$report/hf-cache" OMP_NUM_THREADS="$threads" MKL_NUM_THREADS="$threads" OMP_WAIT_POLICY=PASSIVE CUDA_VISIBLE_DEVICES=""
test ! -e "$out"
mkdir -p "$out"
imatrix="$report/quant/imatrix_unsloth.dat"
printf '%s  %s\n' 8eeffbe08370c5cc1a27adb534ff7940094691b18d406f7bb624f3fc0e08f39e "$imatrix" | sha256sum -c --status
export_iq4() {  # HF directory -> BF16 GGUF -> IQ4_NL with the imatrix
  PYTHONPATH="$distill/llama-b13044/gguf-py" "$python" "$distill/llama-b13044/convert_hf_to_gguf.py" "$1" --outtype bf16 --outfile "$2-bf16.gguf"
  LD_LIBRARY_PATH="$runtime" "$runtime/llama-quantize" --imatrix "$imatrix" "$2-bf16.gguf" "$2-IQ4_NL.gguf" IQ4_NL "$threads"
  rm -f "$2-bf16.gguf"
}
if [[ ! -e "$report/trained/native-IQ4_NL.gguf" ]]; then export_iq4 "$native" "$report/trained/native"; fi
"$python" -u scripts/training/train-qwen.py preference "$report/training-v2/pairs.jsonl" "$out/adapter" \
    --base "$native" --threads "$threads" --rank 8 --alpha 16 --lr "${YAP_TRAIN_LR:-2e-5}" --beta "${YAP_TRAIN_BETA:-2.0}" \
    --length-norm --length-alpha "${YAP_TRAIN_LENGTH_ALPHA:-0}" --chosen-weight "${YAP_TRAIN_CHOSEN_WEIGHT:-.30}" --batch 8 --microbatch 2
"$python" -u "$distill/export-adapter.py" "$native" "$out/adapter" "$out/merged"
export_iq4 "$out/merged" "$out/model"
rm -rf "$out/merged"
sha256sum "$out/model-IQ4_NL.gguf" "$report/trained/native-IQ4_NL.gguf" "$out/adapter/adapter_model.safetensors" "$out/adapter/adapter_config.json" > "$out/sha256.txt"
