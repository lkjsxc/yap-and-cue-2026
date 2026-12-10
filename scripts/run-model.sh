#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=${YAP_RUNTIME_DIR:-.runtime}
slots=${YAP_MODEL_SLOTS:-8}
context=${YAP_CONTEXT_PER_SLOT:-3072}
set --
if [ -n "${YAP_THINKING_BUDGET+x}" ]; then
    budget=$YAP_THINKING_BUDGET
    case "$budget" in ''|*[!0-9]*) echo 'Invalid YAP_THINKING_BUDGET' >&2; exit 1;; esac
    if [ "$budget" -gt 1024 ]; then echo 'Invalid YAP_THINKING_BUDGET' >&2; exit 1; fi
    mode=on
    if [ "$budget" -eq 0 ]; then mode=off; fi
    set -- --reasoning "$mode" --reasoning-format deepseek --reasoning-budget "$budget"
fi
case "${YAP_MODEL_KV_CACHE_TYPE:-f16}" in
    f16) ;;
    q8_0) set -- "$@" --cache-type-k q8_0 --cache-type-v q8_0 ;;
    *) echo 'Invalid YAP_MODEL_KV_CACHE_TYPE' >&2; exit 1 ;;
esac
if [ -n "${YAP_MODEL_CACHE_RAM_MIB+x}" ]; then
    cache_ram=$YAP_MODEL_CACHE_RAM_MIB
    case "$cache_ram" in ''|*[!0-9]*) echo 'Invalid YAP_MODEL_CACHE_RAM_MIB' >&2; exit 1;; esac
    set -- "$@" --cache-ram "$cache_ram"
fi
exec "$root/llama-b13044/llama-server" --model "${YAP_MODEL_PATH:-$root/model.gguf}" \
    --host 127.0.0.1 --port "${YAP_MODEL_PORT:-8427}" \
    --threads 2 --threads-batch 2 --parallel "$slots" --ctx-size "$((slots * context))" \
    --batch-size 512 --ubatch-size 256 --no-context-shift --no-webui --log-verbosity 2 "$@"
