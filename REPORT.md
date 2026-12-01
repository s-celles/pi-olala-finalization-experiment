# E3-v3 Experiment Report — Post-Tool Context Correction for Olala

- **Date:** 2026-12-01
- **Runtime:** Pi CLI 1.7.0 (`@earendil-works/pi-coding-agent`), Node.js 26.9.0, macOS
- **Provider / model:** `olala-mlx` / `olala` (openai-completions API, MLX Engine at `http://127.0.0.1:8000/v1`)
- **Sampling:** thinking off, temperature 0, top-p 0.9, top-k 40, context 24,576, max generation 4,096
- **Fixture:** `/tmp/olala-pi-pagination-compact.txt` (1,121 lines; line 888 = `CONT-1512fff7c64f`, line 1121 = `END-72613eb35270`)
- **Target answer:** `CONT-1512fff7c64f|END-72613eb35270`

## 1. Observed facts (measured, not hypothesized)

### 1.1 Extension mechanics

- The extension loads in Pi 1.7.0 and its `before_provider_request` hook demonstrably executes: 6/6 E3-v3 runs wrote a trigger record (`/tmp/olala-finalization-triggers-E3-v3-run-*.jsonl`) and a stderr line.
- Extension load order works as required: the finalizer was registered before `provider-debug`, and the payload captures in `/tmp/pi-provider-debug-E3-v3-run-*.jsonl` show the **transformed** payload.
- Every run made exactly **2 provider requests**. Request 0 has no `tool_choice` key (Pi omits it; the OpenAI-compatible default is `auto`) and `max_tokens=4096`. Request 1 has `tool_choice="none"` and `max_tokens=4096` in all 12 runs (both modes).
- In request 1 of all 6 E3-v3 runs: the assistant message has `content: null`, both `read` tool calls preserved with unchanged IDs (`call_0`, `call_1`) and arguments, and both tool results preserved verbatim (`CONT-1512fff7c64f`, `END-72613eb35270`). Tool call IDs match the tool results.
- In request 1 of all 6 E3-v2 runs: identical, except the assistant `content` still holds the premature text `Line 888: 888\nLine 1121: 1121\n888|1121`.
- All 12 runs: 2 successful `read` calls, 0 tool errors, 0 truncated/continuation results. The read controller returned complete results in every run.
- Unit tests: 22/22 pass (`node --experimental-strip-types --test policy.test.ts`).

### 1.2 Final answers (6 runs per mode)

| Run | Mode | Read arguments | Premature text in req1 | Final answer | Exact match |
|---|---|---|---|---|---|
| v3-1 | v3 | whole file ×2 | cleared | `LINE-0001\|LINE-0002` | no |
| v3-2 | v3 | offset=888/1121 | cleared | `CONT-1512fff7c64f\|END-72613eb35270` | **yes** |
| v3-3 | v3 | whole file ×2 | cleared | `LINE-0001\|LINE-0002` | no |
| v3-4 | v3 | whole file ×2 | cleared | `LINE-0001\|LINE-0002` | no |
| v3-5 | v3 | offset=888/1121 | cleared | `CONT-1512fff7c64f\|END-72613eb35270` | **yes** |
| v3-6 | v3 | whole file ×2 | cleared | `LINE-0001\|LINE-0002` | no |
| v2-1 | v2 | offset=888/1121 | preserved | `888\|1121` | no |
| v2-2 | v2 | whole file ×2 | preserved | dump of file lines (`LINE-0001\|LINE-0002\n...`) | no |
| v2-3 | v2 | whole file ×2 | preserved | dump of file lines | no |
| v2-4 | v2 | whole file ×2 | preserved | dump of file lines | no |
| v2-5 | v2 | offset=888/1121 | preserved | `888\|1121` | no |
| v2-6 | v2 | offset=888/1121 | preserved | `888\|1121` | no |

Raw evidence preserved under `/tmp`:
`olala-extraction-E3-{v2,v3}-run-{1..6}.jsonl` (+ `.stderr`),
`pi-provider-debug-E3-{v2,v3}-run-{1..6}.jsonl`,
`olala-finalization-triggers-E3-v3-run-{1..6}.jsonl`,
machine-readable summary: `/tmp/e3-analysis.json`.

## 2. Comparison metrics

| Metric | E3-v2 (6 runs) | E3-v3 (6 runs) |
|---|---:|---:|
| Successful read calls | 12/12 | 12/12 |
| Provider requests per run | 2 | 2 |
| Premature assistant content preserved in req1 | 6/6 | 0/6 (cleared 6/6) |
| Finalizer triggered | 6/6 | 6/6 |
| Final `tool_choice` = `none` | 6/6 | 6/6 |
| Final `max_tokens` = 4096 | 6/6 | 6/6 |
| Exact marker extraction (both markers in final answer) | 0/6 | 2/6 |
| Canonical output format (exactly `A\|B`) | 0/6 | 2/6 |
| Exact final answer `CONT-1512fff7c64f\|END-72613eb35270` | 0/6 | 2/6 |
| Exact final answer, runs with targeted reads only | 0/3 | 2/2 |

Distinct sub-metrics:

| Sub-metric | E3-v2 | E3-v3 |
|---|---:|---:|
| `acquisition_correctness` (tool results contain both markers) | 6/6 | 6/6 |
| `tool_result_integrity` (markers + call IDs intact in req1 payload) | 6/6 | 6/6 |
| `premature_answer_cleared` | 0/6 | 6/6 |
| `semantic_extraction_accuracy` (both markers in final answer) | 0/6 | 2/6 |
| `canonical_output_accuracy` (exact canonical string) | 0/6 | 2/6 |
| `overall_success` (exact final answer) | 0/6 | 2/6 |

Note: no run ever produced both markers with extra explanatory text, so
`semantic_extraction_accuracy` == `canonical_output_accuracy` == `overall_success`
in this dataset. A response with extra text would not have counted as canonical.

## 3. Experimental results

1. **The intervention is transmitted exactly as designed.** In every E3-v3 run, the
   second provider payload contains `tool_choice="none"`, `max_tokens=4096`,
   `content: null` on the tool-calling assistant message, and both intact tool
   results with the exact marker strings. The provider debugger (loaded after
   the finalizer) observed this transformed payload.
2. **The transformation is the only difference between E3-v2 and E3-v3.** Model,
   prompt, tools, sampling parameters, read controller, and fixture were
   identical; the first provider request is byte-identical in shape in both modes.
3. **When the model issues the instructed targeted reads** (`offset=888 limit=1`,
   `offset=1121 limit=1` — 3 of 6 v2 runs, 2 of 6 v3 runs), the outcome differs
   deterministically:
   - E3-v2: the final answer is `888|1121` — exactly the premature assistant text
     (`888|1121`), not the tool results. 0/3 correct.
   - E3-v3: the final answer is `CONT-1512fff7c64f|END-72613eb35270` — exactly the
     tool results. 2/2 correct.
4. **When the model ignores the offset/limit instruction and reads the whole file
   twice** (the remaining runs), both modes fail, but differently: E3-v2 dumps the
   file content, E3-v3 answers `LINE-0001|LINE-0002`. In these runs the failure is
   upstream of the intervention: the tool results contain the whole file and the
   model picks/echoes the wrong lines. This behavior occurred in request 0's
   response, before any finalization, at the same rate in both modes (3/6 vs 4/6),
   despite temperature 0.

## 4. Hypotheses (interpretation, not proof)

- **H1 (supported):** The premature assistant text anchors the final generation.
  With identical tool results and identical request structure, removing the
  premature text changed the final answer from the premature `888|1121` to the
  correct marker string in every targeted-read run (2/2 v3 vs 0/3 v2). This is
  consistent with an anchoring/copying effect: with the premature text present,
  the model reproduces its earlier (wrong) answer instead of reading the tool
  results.
- **H2 (supported as a description of the mechanism):** Setting assistant
  `content: null` while keeping `tool_calls` is a valid message shape for this
  stack — Pi's own serializer produces exactly this shape for tool-only
  assistant messages (observed in earlier captures), and MLX Engine accepted it
  and generated normally.
- **H3 (unrelated to the intervention, but observed):** Olala via MLX Engine is
  not fully deterministic at temperature 0 in this setup: ~half of the runs
  ignored the explicit `offset`/`limit` instruction and issued whole-file reads.
  This is consistent with this repository's existing MLX batch-invariance
  benchmark concerns and is independent of the payload transformation (it happens
  in request 0, which the finalizer never touches).

## 5. Conclusions

- **Outcome A holds for the condition the intervention targets.** When the
  read batch is the instructed targeted read and all results are successful,
  clearing the premature assistant content before the finalization request
  reliably produced the exact target answer (2/2), while the E3-v2 baseline
  (premature content preserved, same `tool_choice=none`) reliably reproduced the
  wrong premature answer (0/3). Combined with the original E3 observation
  (`888|1121`), all targeted-read observations with preserved premature text
  failed and all with cleared content succeeded.
- The policy is safe at the payload level: tool calls, tool results, IDs,
  `max_tokens`, sampling parameters, and all other fields are preserved; the
  original payload object is never mutated; the transformation is idempotent
  (22 unit tests).
- The policy does not fix — and is not intended to fix — the model ignoring
  tool arguments. Overall exact-answer rate was 2/6 because the model issued
  whole-file reads in 4/6 runs.

## 6. Remaining uncertainties

- Sample size is small (6 runs per mode). The targeted-read subset is 2/2 vs 0/3;
  more repetitions would tighten the confidence interval. The runner supports
  this: `START_RUN=7 ./run-e3-v3.sh 3` (and `--baseline`).
- Run-to-run variation in the *first* response (targeted vs whole-file reads at
  temperature 0) is unexplained; it may be MLX Engine batching/scheduling
  nondeterminism rather than true sampling noise.
- Whether the effect generalizes beyond two single-line reads, beyond the
  `read` tool, or beyond this model/provider is untested.
- Whether clearing content could ever hurt (e.g. when the premature text contains
  a correct intermediate conclusion the model should keep) is untested; the
  policy only activates on fully successful read batches, which limits exposure.

## 7. Recommendation

Keep the policy **experimental**, but adopt it for this class of
read-and-answer benchmark (opt-in extension, loaded before any provider
debugger). It should **not** become a default reusable Pi extension yet:
`tool_choice=none` after any successful read batch can suppress legitimate
follow-up tools in multi-step workflows, and the anchoring benefit is only
demonstrated for the narrow single-turn read-and-answer task. If promoted later,
it should remain scoped to an explicit task mode, exactly as the read
controller's specification (RDC-AGENT-004) recommends.

## 8. Reproduce

```bash
cd agents/pi/extensions/olala-finalization-experiment
npm test                 # 22 unit tests
./run-e3-v3.sh 3         # E3-v3 intervention, runs 1-3
./run-e3-v3.sh --baseline 3   # E3-v2 baseline, runs 1-3
START_RUN=4 ./run-e3-v3.sh 3  # append runs 4-6
LABEL=E3-v3-minimal THINKING=minimal ./run-e3-v3.sh 3   # labelled batch
LABEL=E3-v3-q8 ./run-e3-v3.sh 5                          # against a q8 server
```

## 9. Follow-up experiments (low-hanging fruits, 2026-12-01)

Raw outputs: `/tmp/olala-extraction-E3-v3-run-{7,8,9}.*`,
`/tmp/olala-extraction-E3-v3-minimal-run-{1..3}.*`,
`/tmp/olala-extraction-E3-v3-low-run-{1..3}.*`,
`/tmp/olala-extraction-E3-v3-q8-run-{1..5}.*` (+ matching
`pi-provider-debug-*` payloads and trigger logs).

### 9.1 Extended E3-v3 sample (9 runs total, q5e6, thinking off)

- Targeted reads: 5/9 runs; **exact answer in 5/5 targeted runs** (runs 2, 5, 7, 8, 9).
- E3-v2 baseline remains 0/3 on targeted runs (always answers the premature `888|1121`).
- Whole-file runs still fail in both modes (`LINE-0001|LINE-0002` in v3), but v3
  stops after ~18 output tokens while v2 burns the full 4,096-token budget dumping
  file content (`stopReason=length`).

### 9.2 Determinism: seed is not the cause

The canonical server (`probe_canonical_prefill.py --serve-only --policy cold-1`)
already launches `mlx_engine.server` with `--seed 42`. With seed fixed and
temperature 0, the first response still alternates between targeted and
whole-file reads (~50/50). The run-to-run variance therefore comes from the
MLX engine internals (batching/scheduling), not from sampling.

### 9.3 Prompt cache: no observable cost of the transformation

Under the `cold-1` policy, `usage.cacheRead/cacheWrite` are 0 in every run and
the server logs `Prompt cache: using 0/N tokens from cache`. Clearing the
assistant content therefore has no measurable cache penalty in this setup
(the prefix cache is disabled by policy anyway).

### 9.4 Thinking levels (minimal / low), 3 runs each

- Targeted reads: **3/3 in both levels** — enabling thinking removes the
  "whole-file read" failure mode.
- But the final answer is **empty**: the model spends the entire 4,096-token
  budget on a thinking block (`output=4096`, no text block, `stopReason=length`).
  `chat_template_kwargs.reasoning_effort` is correctly `low` in request 1, and
  the finalizer preserves the `reasoning_content` field while clearing `content`.
- Consequence: the finalization policy is only meaningful with
  `--thinking off` (or with a separate reasoning budget).

### 9.5 q8 quantization, 5 runs

Against a plain `mlx-serve q8 24576` server: **0/5 runs issued any tool call**.
The tools were present in the payload (`tools` array, `tool_choice` auto), but
the model answered directly with hallucinated text
(`line 888: line 888 content...`) until `stopReason=length`. q8 does not follow
the tool-calling instruction on this prompt at all; q5e6 remains the usable
quantization for Pi tool use.

### 9.6 Follow-up tasks: chained reads, large file, 20 markers

Fixtures: `/tmp/olala-chain.txt` (line 500 = `GOTO-777`, line 777 =
`CHAIN-abc123def456`), `/tmp/olala-big.txt` (20,000 lines, ~500 KB, markers at
lines 1/10000/20000), `/tmp/olala-markers20.txt` (20 markers, oracle in
`/tmp/olala-markers20.expected.json`). Runner generalized with `PROMPT`,
`LABEL` and a `--none` control mode (no finalizer).

- **Chained reads (CHAIN, 3 runs v3 + 3 control):** the model emitted malformed
  tool-call JSON (two concatenated objects) → Pi rejected it with
  `Invalid arguments for tool "read": ...`. **This exposed a real bug**: the
  error text carries no `is_error` flag in the provider payload and matched none
  of the failure patterns, so the v3 finalizer fired on an *errored* read
  (3/3). Fixed by adding `/invalid arguments for tool/i` and
  `/validation failed for tool/i` to `READ_FAILURE_PATTERNS` (+ unit test,
  23/23). Re-run as CHAIN-v3fix: finalizer correctly stayed off 3/3
  (`tool_choice` remained auto); E3-v3fix regression: 2/2 exact answers.
- **Whole-file read of a 500 KB file (BIGW, 2 runs):** the read controller
  correctly failed closed (`Read failed: selected range exceeds the configured
  output limit`), and the finalizer correctly did **not** trigger (the
  `read failed:` pattern worked). The model then answered with an explanation
  instead of retrying with `offset`/`limit` ranges.
- **Targeted reads in the big file (BIGT) and 20-marker extraction (M20):**
  0 tool calls in all 5 runs — with these longer prompts the model apologized
  without calling any tool (`req=1`, final answer is a refusal). A model/prompt
  limitation, independent of the finalizer (no second request was ever made).

### 9.7 Multi-step risk of the finalizer (design conclusion)

The CHAIN experiment could not complete the second read because the model's
first tool call was malformed — but the structural risk is confirmed by
design and by the E3 data: after any fully successful read batch, v3 forces
`tool_choice=none`, so a task that legitimately needs a *dependent* second read
(e.g. line 500 says `GOTO-777`) cannot proceed. This is why the policy must
stay opt-in/benchmark-only (see section 7).
