/**
 * SPDX-License-Identifier: MIT
 *
 * E3-v3 experimental finalization extension for Pi 1.7.0.
 *
 * Load order matters: register this extension BEFORE provider-debug so the
 * debugger observes the transformed payload:
 *
 *   pi -e deterministic-read-controller/index.ts \
 *      -e olala-finalization-experiment/index.ts \
 *      -e provider-debug/index.ts ...
 *
 * On every `before_provider_request`, the policy checks whether the latest
 * assistant tool-call batch is a fully successful `read` batch. If so, it
 * returns a replacement payload in which the assistant's premature
 * natural-language content is cleared (tool calls preserved) and
 * `tool_choice` is `none`. Otherwise it returns `undefined`, leaving the
 * payload untouched.
 *
 * When the environment variable OLALA_FINALIZATION_TRIGGER_LOG is set, one
 * JSON line per activation is appended to that file for experiment metrics.
 *
 * Benchmark/experiment only: do not load this in general agent workflows
 * where the model may legitimately need tools after reading.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

import {
  detectSuccessfulReadBatch,
  isJsonObject,
  transformProviderPayload,
} from "./policy.ts";

function logTrigger(record: Record<string, unknown>): void {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), ...record });
  console.error(`[olala-finalization-experiment] ${line}`);

  const logPath = process.env.OLALA_FINALIZATION_TRIGGER_LOG;
  if (logPath) {
    appendFileSync(logPath, line + "\n", { encoding: "utf8", mode: 0o600 });
  }
}

export default function (pi: ExtensionAPI): void {
  pi.on("before_provider_request", (event) => {
    const payload = event.payload;
    const batch = detectSuccessfulReadBatch(payload);
    if (batch === null) return undefined;

    const messages = (payload as Record<string, unknown>).messages as unknown[];
    const assistant = messages[batch.assistantIndex] as Record<string, unknown>;
    const alreadyCleared = assistant.content === null;
    const alreadyNone = isJsonObject(payload) && payload.tool_choice === "none";

    if (alreadyCleared && alreadyNone) {
      // Idempotent: the payload was already transformed (e.g. by a retry or
      // an earlier handler); replacing it again would change nothing.
      return undefined;
    }

    const clearedContent =
      typeof assistant.content === "string" ? assistant.content : null;

    logTrigger({
      event: "finalized",
      toolCallIds: batch.toolCallIds,
      toolChoiceBefore: isJsonObject(payload) ? payload.tool_choice ?? null : null,
      clearedContentPreview:
        clearedContent === null ? null : clearedContent.slice(0, 200),
    });

    return transformProviderPayload(payload);
  });
}
