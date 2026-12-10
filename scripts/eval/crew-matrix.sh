#!/usr/bin/env bash
# YAP_EVAL_WORKLOADS optionally overrides the workloads (e.g. "dev:8").
# Sequentially admit and observe each local experiment (NAME[:SEED[:VARIANT]]), each in its own 4G/no-swap/2-CPU cgroup.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${YAP_EVAL_REPORT:?}" "${YAP_RUNTIME_DIR:?}"
caller=()
[[ -z ${YAP_CREW_FROM:-} ]] || caller+=(--from "$YAP_CREW_FROM")
[[ -z ${YAP_CREW_CONVERSATION:-} ]] || caller+=(--conversation "$YAP_CREW_CONVERSATION")
for entry in "$@"; do
  IFS=: read -r name seed variant <<< "$entry"
  seed=${seed:-0}
  label="$name-$seed${variant:+-$variant}"
  job="yap-fast-$label"
  admission="$YAP_EVAL_REPORT/$label-admission.json"
  result="$YAP_EVAL_REPORT/$label-exit.json"
  [[ ! -e "$admission" && ! -e "$result" ]] || { echo "Existing job record $label" >&2; exit 1; }
  crew job run "$job" "${caller[@]}" \
    --memory-max 4G --memory-swap-max 0 --allowed-cpus 10,11 --timeout 1200 -- \
    env YAP_EVAL_REPORT="$YAP_EVAL_REPORT" YAP_RUNTIME_DIR="$YAP_RUNTIME_DIR" YAP_EVAL_VARIANT="${variant:-}" \
    scripts/eval/run-case.sh "$name" "$seed" ${YAP_EVAL_WORKLOADS:-} > "$admission"
  id=$(node -p 'require(process.argv[1]).id' "$admission")
  printf '%s admitted %s\n' "$label" "$id"
  crew job wait "$job" "${caller[@]:0:2}" --id "$id" --timeout 1250 --tail > "$result"
  node -e 'const a=require(process.argv[1]); if(!a.finished_at || !Number.isInteger(a.exit_code)) {console.error(a);process.exit(2)}; console.log(a.name,"exit",a.exit_code)' "$result"
done
