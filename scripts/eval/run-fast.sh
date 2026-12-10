#!/usr/bin/env bash
# Local-only measurement. Run the entire process tree as one resource-enveloped crew job.
set -euo pipefail
cd "$(dirname "$0")/../.."
name=${1:?experiment name}; shift
[[ $name =~ ^[a-zA-Z0-9_-]+$ ]]
report=${YAP_EVAL_REPORT:?report directory}
runtime=${YAP_RUNTIME_DIR:?pinned runtime directory}
weights=${YAP_MODEL_PATH:?pinned GGUF file}
port=${YAP_MODEL_PORT:-19880}
appport=${YAP_EVAL_APP_PORT:-19881}
cg=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)
[[ $(cat "$cg/memory.max") == 4294967296 && $(cat "$cg/memory.swap.max") == 0 ]]
affinity=$(awk '/Cpus_allowed_list:/{print $2}' /proc/self/status)
[[ $affinity == 10-11 || $affinity == 10,11 ]]
for p in "$port" "$appport"; do
  if ss -ltnH "sport = :$p" | grep -q .; then echo "Port busy: $p" >&2; exit 1; fi
done
[[ ! -e "$report/$name-cgroup.txt" ]] || { echo "Experiment already exists: $name" >&2; exit 1; }
{
  printf 'cgroup: %s\nallowed CPUs: %s\n' "$cg" "$affinity"
  cat "$cg/memory.max" "$cg/memory.swap.max" "$cg/memory.events"
  printf 'commit: '; git rev-parse HEAD
  printf 'model: '; sha256sum "$weights"
  printf 'model options: threads=%s batchThreads=%s context=%s batch=%s ubatch=%s cacheRam=%s reuse=%s requestCache=%s\n' "${YAP_EVAL_THREADS:-2}" "${YAP_EVAL_THREADS_BATCH:-2}" "${YAP_CONTEXT_PER_SLOT:-3072}" "${YAP_EVAL_BATCH:-512}" "${YAP_EVAL_UBATCH:-256}" "${YAP_MODEL_CACHE_RAM_MIB:-128}" "${YAP_EVAL_CACHE_REUSE:-0}" "${YAP_EVAL_SERVER_CACHE:-on}"
  printf 'seed offset: %s\ncap: %s\nsystem override: %s\n' "${YAP_EVAL_SEED_OFFSET:-0}" "${YAP_EVAL_SERVER_CAP:-1024}" "${YAP_EVAL_SERVER_SYSTEM:-<default>}"
} > "$report/$name-cgroup.txt"
data=$(mktemp -d /tmp/yap-fast-eval.XXXXXX)
model=''; app=''
record() {
  { printf '\n%s\n' "$1"; cat "$cg/memory.peak" "$cg/memory.events"; if [[ -n $model ]]; then awk '$1=="VmHWM:"{print "model VmHWM KiB", $2}' /proc/"$model"/status 2>/dev/null || true; fi; } >> "$report/$name-cgroup.txt"
}
cleanup() {
  local rc=$?
  record "exit $rc" || true
  for pid in "$app" "$model"; do if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; done
  rm -rf "$data"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export YAP_MODEL_PORT="$port" YAP_MODEL_SLOTS=8 YAP_THINKING_BUDGET=0 YAP_MODEL_KV_CACHE_TYPE=q8_0
lora=()
if [[ -n ${YAP_EVAL_LORA:-} ]]; then
  lora=(--lora "$YAP_EVAL_LORA")
  sha256sum "$YAP_EVAL_LORA" >> "$report/$name-cgroup.txt"
fi
if [[ ${YAP_EVAL_EXACT_LAUNCHER:-0} == 1 && ${#lora[@]} == 0 ]]; then
  scripts/run-model.sh > "$report/$name-model.log" 2>&1 &
else
  "$runtime/llama-b13044/llama-server" --model "$weights" --host 127.0.0.1 --port "$port" \
    --threads "${YAP_EVAL_THREADS:-2}" --threads-batch "${YAP_EVAL_THREADS_BATCH:-2}" --parallel 8 --ctx-size "$((8 * ${YAP_CONTEXT_PER_SLOT:-3072}))" \
    --batch-size "${YAP_EVAL_BATCH:-512}" --ubatch-size "${YAP_EVAL_UBATCH:-256}" --no-context-shift --no-webui --log-verbosity 2 \
    --reasoning off --reasoning-format deepseek --reasoning-budget 0 --cache-type-k q8_0 --cache-type-v q8_0 \
    --cache-ram "${YAP_MODEL_CACHE_RAM_MIB:-128}" --cache-reuse "${YAP_EVAL_CACHE_REUSE:-0}" "${lora[@]}" > "$report/$name-model.log" 2>&1 &
fi
model=$!
ready() {
  local url=$1 pid=$2
  for i in $(seq 120); do
    if curl --max-time 1 -fs "$url" >/dev/null; then return 0; fi
    kill -0 "$pid" || return 1
    sleep .25
  done
  return 1
}
ready "http://127.0.0.1:$port/health" "$model"
node scripts/player-eval-server.mjs "$port" "$appport" "$data" 0 > "$report/$name-app.log" 2>&1 &
app=$!
ready "http://127.0.0.1:$appport/healthz" "$app"
export YAP_EVAL_APP_PORT="$appport"
for workload in "$@"; do
  IFS=: read -r set c <<< "$workload"
  if [[ $set == profile ]]; then
    node scripts/eval/profile.mjs "$port" > "$report/$name-profile.json"
  elif [[ $set == dev ]]; then
    file="$report/$name-dev-c$c.jsonl"
    node scripts/eval/dev-eval.mjs "$port" "$c" "$report/training/dev.jsonl" "$file"
    node scripts/eval/summarize-dev.mjs "$file"
  else
    file="$report/$name-$set-c$c.jsonl"
    node scripts/player-eval.mjs "$port" "$c" "$set" "$file" 0
    node scripts/summarize-player-eval.mjs "$file"
  fi
  record "$workload"
done
