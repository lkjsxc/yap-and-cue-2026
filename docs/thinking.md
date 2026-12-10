# Bounded thinking: server and model contract

The game never supplies the randomly assigned ending to inference. Only the player's
request and the existing generic system message are sent to the model. No answer
is rewritten to force a hit.

## Local configuration

The defaults are the public game's setup: Qwen3-0.6B IQ4_NL (Unsloth) with thinking off
(`YAP_THINKING_BUDGET=0` in both processes), eight slots, q8_0 K/V and a 128 MiB
prompt cache. Points always count the visible answer's tokens. To try native
reasoning, use the same explicit budget in both processes:

```sh
YAP_MODEL_PATH=/absolute/path/to/verified-model.gguf \
YAP_THINKING_BUDGET=64 YAP_MODEL_SLOTS=8 \
YAP_MODEL_KV_CACHE_TYPE=q8_0 YAP_MODEL_CACHE_RAM_MIB=128 scripts/run-model.sh
```

```sh
YAP_THINKING_BUDGET=64 YAP_CONCURRENT_RUNS=8 npm start
```

These are configuration examples, not a production recommendation. Use the
measured model, budget and slot count in the evaluation report. The two-core
runtime uses llama.cpp b13044. `YAP_THINKING_BUDGET=0` disables reasoning explicitly
and still counts visible-answer tokens, for a matched non-thinking control.
Omitting the cache setting retains f16 K/V; `q8_0` selects the smaller K/V cache
for supported models. `YAP_MODEL_CACHE_RAM_MIB` limits llama.cpp’s separate
prompt-cache RAM (`0` disables it); the runtime otherwise defaults to 8192 MiB.
A small timing run does not establish sustained memory fit: the cache can grow
over repeated requests. This setting is not a whole-process memory limit.
Match the model URL and ports when using isolated tests.

The runtime's `max_tokens=1024` includes reasoning and answer generation. The
thinking budget limits the reasoning portion; it does not guarantee an answer
or increase the total generation limit. Each generation attempt has the existing
120-second timeout; the echo guard may retry a copied answer up to twice.

## HTTP/SSE contract

`GET /api/runs/:id/events` still emits full run snapshots, with named events.
`GET /api/runs/:id` returns the same state for polling/reconnect.

| Event | State / phase | Meaning |
|---|---|---|
| `queued` | `queued` / `waiting` | Waiting for a slot. |
| `token` | `running` / `waiting` | Started; no answer or reasoning progress yet. |
| `thinking` | `running` / `thinking` | Native reasoning progress; `thinkingTokens` is an estimate, `answer` is empty, `tokens` is zero. |
| `token` | `running` / `answering` | Only the visible answer, with its running token estimate. |
| `finished` | `finished` / `answering` | Authoritative answer, answer token count, judge result and score. |
| `failed`, `cancelled` | Existing terminal states | Existing failure/cancel handling; no score or entry. |

Older persisted runs may not contain `phase` or `thinkingTokens`. Treat an
absent phase as the legacy answer-only flow. No reasoning text is exposed,
logged by the application, persisted, or supplied to the judge. The client
can show a progress indicator for `thinking`; do not append it to the answer
or count it as points. `thinkingTokens` is per-attempt progress, not a lifetime
counter; an echo retry can reset it. The terminal snapshot is authoritative.

The model's streamed `reasoning_content` and `content` are separate channels.
For a thinking-capable route, the final `tokens` value is obtained from the
same model's `/tokenize` endpoint on the visible answer, without special tokens.
This avoids counting reasoning, framing or stop tokens from completion usage.
It is the tokenizer's count of the answer text, not necessarily the count of
individual sampled tokens before decoding. Streaming counts are estimates;
replace them with the terminal count. A reasoning-only capped response has no
visible answer and zero answer tokens. Unparsed think tags, late reasoning,
invalid completion metadata or tokenizer errors fail the run instead of awarding
ambiguous points. The normal hit and near-miss rules are unchanged.

## Reproducing the evaluation

`node scripts/player-eval.mjs MODEL_PORT CONCURRENCY full|timing|http|http-full OUTPUT [thinking-budget]`
uses the live 100-cue bank, matched deterministic seeds, and the application
inference and judge. `full` covers 300 requests, `timing` a stratified 24-request
subset, and `http` (or `http-full` for all 300) exercises it through actual game
HTTP, SSE, and SQLite in a temporary directory. `scripts/eval/crew-matrix.sh`
runs each model/setting case (`scripts/eval/run-case.sh`) as its own crew job in a
4 GiB, no-swap, two-CPU cgroup, and `scripts/eval/summarize-fast.mjs REPORT_DIR`
tabulates hits, surface ending defects, latency at 1/4/8 players and memory. `node scripts/summarize-player-eval.mjs OUTPUT`
reports the hit/near-miss/recital counts, additional-constraint heuristic and
latency percentiles. The timing mode measures callbacks, not browser paint.

See the evaluation report for weights, settings, peak model RSS, comparisons,
and the recommended deployment decision. Do not select a model on exact-hit
rate alone: repeated instructions and detached cue fragments can still score.
