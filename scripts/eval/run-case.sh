#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case_name=${1:?case}; seed=${2:-0}; shift "$(( $# >= 2 ? 2 : 1 ))"
case "$seed" in 0|1000003|2000006) ;; *) echo 'Invalid seed offset' >&2; exit 2;; esac
export YAP_EVAL_SEED_OFFSET="$seed"
export YAP_MODEL_PATH="$YAP_RUNTIME_DIR/qwen3-Q4_0.gguf"
export YAP_EVAL_EXACT_LAUNCHER=1
# All options not explicitly changed match edb8086's launcher and inference request.
case "$case_name" in
  base) ;;
  q4km) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/quant/Qwen3-0.6B-Q4_K_M.gguf";;
  iq4nl) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/quant/Qwen3-0.6B-IQ4_NL.gguf";;
  q3km) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/quant/Qwen3-0.6B-Q3_K_M.gguf";;
  threads1) export YAP_EVAL_EXACT_LAUNCHER=0 YAP_EVAL_THREADS=1;;
  batch128) export YAP_EVAL_EXACT_LAUNCHER=0 YAP_EVAL_BATCH=128 YAP_EVAL_UBATCH=64;;
  context2048) export YAP_CONTEXT_PER_SLOT=2048;;
  cacheoff) export YAP_MODEL_CACHE_RAM_MIB=0 YAP_EVAL_SERVER_CACHE=off;;
  cachereuse32) export YAP_EVAL_EXACT_LAUNCHER=0 YAP_EVAL_CACHE_REUSE=32;;
  shortsystem) export YAP_EVAL_SERVER_SYSTEM='日本語で直接回答。質問を復唱せず、指定された文末で終える。';;
  cap256) export YAP_EVAL_SERVER_CAP=256;;
  native-iq4nl) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/trained/native-IQ4_NL.gguf";;
  length-dpo) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/trained/length-dpo/model-IQ4_NL.gguf";;
  iq4nl-hard) export YAP_MODEL_PATH="$YAP_EVAL_REPORT/quant/Qwen3-0.6B-IQ4_NL.gguf" YAP_EVAL_LORA="$YAP_EVAL_REPORT/trained/hard-dpo-f16.gguf";;
  *) echo "Unknown case: $case_name" >&2; exit 2;;
esac
if [[ $# == 0 ]]; then set -- http-full:8 http:1 http:4 http:8 profile:1; fi
case "$seed" in 0) label=s0;; 1000003) label=s1;; 2000006) label=s2;; esac
variant=${YAP_EVAL_VARIANT:-}
[[ -z $variant || $variant =~ ^[a-zA-Z0-9_-]+$ ]]
exec scripts/eval/run-fast.sh "$case_name-$label${variant:+-$variant}" "$@"
