#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root=${YAP_RUNTIME_DIR:-.runtime}
slots=${YAP_MODEL_SLOTS:-8}
context=${YAP_CONTEXT_PER_SLOT:-3072}
exec "$root/llama-b13044/llama-server" --model "$root/model.gguf" \
    --host 127.0.0.1 --port "${YAP_MODEL_PORT:-8427}" \
    --threads 2 --threads-batch 2 --parallel "$slots" --ctx-size "$((slots * context))" \
    --batch-size 512 --ubatch-size 256 --no-context-shift --no-webui --log-verbosity 2
