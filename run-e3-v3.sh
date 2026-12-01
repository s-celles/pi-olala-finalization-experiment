#!/usr/bin/env bash
#
# Reproducible E3-v3 experiment runner (and E3-v2 baseline).
#
# Usage:
#   ./run-e3-v3.sh [runs]            # E3-v3 (intervention), default 3 runs
#   ./run-e3-v3.sh --baseline [runs] # E3-v2 baseline, default 3 runs
#   ./run-e3-v3.sh --none [runs]     # control: read controller only, no finalizer
#
# Each run uses identical provider/model/tool configuration and the E3 prompt
# (override with PROMPT). Raw JSONL output, stderr, provider payload captures,
# and finalizer trigger records are preserved independently under /tmp.
#
# Environment:
#   LOCAL_AI    Repository root (defaults to this script's repo layout).
#   PROMPT      Prompt override for custom experiment tasks.
#   LABEL       Output label prefix (default E3-<mode>).
#   THINKING    Thinking level (default off).
#   START_RUN   First run index (default 1).
#
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOCAL_AI="${LOCAL_AI:-$(cd "$SCRIPT_DIR/../../../.." && pwd)}"

READ_CONTROLLER="${READ_CONTROLLER:-${LOCAL_AI:-$SCRIPT_DIR}/agents/pi/extensions/deterministic-read-controller/index.ts}"
PROVIDER_DEBUG="${PROVIDER_DEBUG:-${LOCAL_AI:-$SCRIPT_DIR}/agents/pi/extensions/provider-debug/index.ts}"
V3_FINALIZER="$SCRIPT_DIR/index.ts"
V2_FINALIZER="$SCRIPT_DIR/baseline/olala-finalize-after-read-v2.ts"

PROMPT="${PROMPT:-Read line 888 and line 1121 of /tmp/olala-pi-pagination-compact.txt.
Use offset=888 limit=1 for the first read and offset=1121 limit=1 for the second read.
Return exactly the two line contents separated by one pipe character.
No explanation, no spaces around the pipe, no additional text.}"

MODE="v3"
RUNS=3
if [[ "${1:-}" == "--baseline" ]]; then
  MODE="v2"
  RUNS="${2:-3}"
elif [[ "${1:-}" == "--none" ]]; then
  MODE="none"
  RUNS="${2:-3}"
else
  RUNS="${1:-3}"
fi
# START_RUN allows appending more repetitions (e.g. START_RUN=4 ./run-e3-v3.sh 3
# produces run-4..6) without overwriting earlier evidence.
START_RUN="${START_RUN:-1}"
# LABEL prefixes output files (e.g. LABEL=E3-v3-minimal) and THINKING sets the
# thinking level, so extra experiment batches do not overwrite the baseline runs.
LABEL="${LABEL:-E3-${MODE}}"
THINKING="${THINKING:-off}"

FINALIZER_ARGS=()
if [[ "$MODE" == "v3" ]]; then
  FINALIZER_ARGS=(-e "$V3_FINALIZER")
elif [[ "$MODE" == "v2" ]]; then
  FINALIZER_ARGS=(-e "$V2_FINALIZER")
fi

for i in $(seq "$START_RUN" $((START_RUN + RUNS - 1))); do
  OUT="/tmp/olala-extraction-${LABEL}-run-${i}.jsonl"
  ERR="/tmp/olala-extraction-${LABEL}-run-${i}.stderr"
  PAYLOADS="/tmp/pi-provider-debug-${LABEL}-run-${i}.jsonl"
  TRIGGERS="/tmp/olala-finalization-triggers-${LABEL}-run-${i}.jsonl"

  rm -f /tmp/pi-provider-debug.jsonl "$TRIGGERS"

  echo "=== ${LABEL} run ${i} (batch of ${RUNS} starting at ${START_RUN}, thinking=${THINKING}) ==="
  OLALA_FINALIZATION_TRIGGER_LOG="$TRIGGERS" \
  pi --provider olala-mlx \
     --model olala \
     --thinking "$THINKING" \
     --no-skills \
     --tools read \
     -e "$READ_CONTROLLER" \
     "${FINALIZER_ARGS[@]+"${FINALIZER_ARGS[@]}"}" \
     -e "$PROVIDER_DEBUG" \
     --mode json \
     "$PROMPT" > "$OUT" 2> "$ERR" || { echo "run ${i} exited non-zero; see $ERR"; }

  if [[ -f /tmp/pi-provider-debug.jsonl ]]; then
    cp /tmp/pi-provider-debug.jsonl "$PAYLOADS"
  else
    echo "WARNING: no provider payload captured for run ${i}" >&2
  fi
  echo "run ${i}: output=$OUT stderr=$ERR payloads=$PAYLOADS triggers=$TRIGGERS"
done

echo "All ${LABEL} runs complete."
