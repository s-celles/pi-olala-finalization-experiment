# Install as a Pi package

```bash
pi install git:github.com/s-celles/pi-olala-finalization-experiment
# or try it for one invocation:
pi -e git:github.com/s-celles/pi-olala-finalization-experiment
```

The package manifest loads `extensions/index.ts` only; tests and the
experiment runner are not loaded as extensions.

# Olala Finalization Experiment (E3-v3)

Experimental Pi 1.7.0 extension that tests whether removing an assistant's
premature pre-tool natural-language response from the next provider request
improves the final answer after successful tool execution.

## Hypothesis

In the E3 baseline (E3-v2 policy: `tool_choice=none` after a successful read
batch, premature assistant text preserved), Olala emitted the premature text
`Line 888: 888\nLine 1121: 1121\n888|1121` together with its two `read` tool
calls, received the correct tool results (`CONT-1512fff7c64f`,
`END-72613eb35270`), and still answered `888|1121`. The hypothesis is that
the premature assistant text anchors the final generation and that clearing
it lets the model reconstruct the answer from the actual tool results.

## What the extension does

On every `before_provider_request`, the policy (`policy.ts`) inspects the
OpenAI-compatible provider payload and activates only when **all** of the
following hold for the *latest* assistant tool-call batch:

1. every tool call in the batch is a `read`;
2. every call has a corresponding `role: "tool"` result, correlated by
   `tool_call_id` (tool results carry no `name`; the name comes from the
   assistant tool call);
3. every result is successful and complete (not flagged as an error, and free
   of `Read failed:`, `[truncated]`, `Use offset=N to continue`,
   `[Showing lines ... to continue]`, or `more lines in file` notices);
4. the batch is the last thing in the message list (only its tool results
   follow the assistant message).

When the policy activates, it returns a **new** payload (the original is
never mutated) in which:

- the assistant message's `content` is set to `null` while its `tool_calls`
  are preserved verbatim;
- `tool_choice` is set to `none`;
- every other payload field (`model`, `max_tokens`, `temperature`, `top_p`,
  `top_k`, system/user messages, tool definitions, stream options, provider
  extensions such as `chat_template_kwargs`, ...) is preserved.

Applying the policy twice is a no-op (idempotent).

## Layout

```text
olala-finalization-experiment/
├── index.ts                              # Pi extension entry point (before_provider_request)
├── policy.ts                             # pure detection + transformation logic
├── policy.test.ts                        # node:test unit tests (22 cases)
├── package.json                          # test script
├── run-e3-v3.sh                          # reproducible experiment runner (E3-v3 and E3-v2 baseline)
├── baseline/
│   └── olala-finalize-after-read-v2.ts   # vendored E3-v2 baseline policy (verbatim)
├── README.md                             # this file
└── REPORT.md                             # experimental report with results
```

## Loading order

Load the finalizer **before** `provider-debug` so the debugger observes the
transformed payload:

```bash
pi --provider olala-mlx \
   --model olala \
   --thinking off \
   --no-skills \
   --tools read \
   -e "$LOCAL_AI/agents/pi/extensions/deterministic-read-controller/index.ts" \
   -e "$LOCAL_AI/agents/pi/extensions/olala-finalization-experiment/index.ts" \
   -e "$LOCAL_AI/agents/pi/extensions/provider-debug/index.ts" \
   --mode json "$PROMPT"
```

## Tests

```bash
npm test        # node --experimental-strip-types --test policy.test.ts
```

## Running the experiment

```bash
./run-e3-v3.sh 3            # 3 runs of the E3-v3 intervention
./run-e3-v3.sh --baseline 3 # 3 runs of the E3-v2 baseline
START_RUN=4 ./run-e3-v3.sh 3          # append runs 4..6 (E3-v3)
START_RUN=4 ./run-e3-v3.sh --baseline 3
```

Each run preserves, under `/tmp`:

- `olala-extraction-E3-<mode>-run-<n>.jsonl` — raw Pi JSON-mode output
- `olala-extraction-E3-<mode>-run-<n>.stderr` — stderr (finalizer trigger line)
- `pi-provider-debug-E3-<mode>-run-<n>.jsonl` — provider payloads observed by
  provider-debug **after** the finalizer ran
- `olala-finalization-triggers-E3-<mode>-run-<n>.jsonl` — finalizer trigger
  records (E3-v3 only; written when `OLALA_FINALIZATION_TRIGGER_LOG` is set)

## Scope and safety

- Experimental/benchmark only. Do not load this in general agent workflows
  where the model may legitimately need tools after reading.
- Does not modify Pi, MLX Engine, the deterministic read controller, the
  provider, or the model configuration.
- Never logs file contents; the trigger log stores at most a 200-character
  preview of the cleared premature assistant text.
