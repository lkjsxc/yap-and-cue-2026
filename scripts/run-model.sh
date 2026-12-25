#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=${YAP_RUNTIME_DIR:-.runtime}
slots=${YAP_MODEL_SLOTS:-8}
context=${YAP_CONTEXT_PER_SLOT:-3072}
# Defaults are the public game's measured setup: Qwen3-0.6B with thinking off, q8_0 K/V and a 128 MiB prompt cache
# (measured: report yap-cue-qwen-1210, 2.25 GB peak for model and app under a 4 GiB cgroup).
budget=${YAP_THINKING_BUDGET:-0}
case "$budget" in ''|*[!0-9]*) echo 'Invalid YAP_THINKING_BUDGET' >&2; exit 1;; esac
if [ "$budget" -gt 1024 ]; then echo 'Invalid YAP_THINKING_BUDGET' >&2; exit 1; fi
mode=on
if [ "$budget" -eq 0 ]; then mode=off; fi
set -- --reasoning "$mode" --reasoning-format deepseek --reasoning-budget "$budget"
case "${YAP_MODEL_KV_CACHE_TYPE:-q8_0}" in
    f16) ;;
    q8_0) set -- "$@" --cache-type-k q8_0 --cache-type-v q8_0 ;;
    *) echo 'Invalid YAP_MODEL_KV_CACHE_TYPE' >&2; exit 1 ;;
esac
cache_ram=${YAP_MODEL_CACHE_RAM_MIB:-128}
case "$cache_ram" in ''|*[!0-9]*) echo 'Invalid YAP_MODEL_CACHE_RAM_MIB' >&2; exit 1;; esac
set -- "$@" --cache-ram "$cache_ram"
# The two workers wait for each other after every step. On a busy host Linux can leave both on one CPU, and an answer
# then takes ten times as long. With exactly two CPUs to run on, give each worker its own.
cpus=$(sed -n 's/^Cpus_allowed_list:[[:space:]]*//p' /proc/self/status 2>/dev/null || true)
case "$cpus" in
    *[!0-9,-]*|*,*,*|*-*,*|*,*-*|*-*-*) ;;
    *,*|*-*)
        first=${cpus%%[,-]*} last=${cpus##*[,-]}
        case "$cpus" in *-*) [ "$last" -eq "$((first + 1))" ] || last=64 ;; esac
        # The mask is plain shell arithmetic, so only CPUs 0-62 qualify.
        if [ "$last" -lt 63 ]; then
            set -- "$@" --cpu-mask "$(printf '%x' "$(((1 << first) | (1 << last)))")" --cpu-strict 1
        fi ;;
esac
exec "$root/llama-b13044/llama-server" --model "${YAP_MODEL_PATH:-$root/model.gguf}" \
    --host 127.0.0.1 --port "${YAP_MODEL_PORT:-8427}" \
    --threads 2 --threads-batch 2 --parallel "$slots" --ctx-size "$((slots * context))" \
    --batch-size 512 --ubatch-size 256 --no-context-shift --no-webui --log-verbosity 2 "$@"
