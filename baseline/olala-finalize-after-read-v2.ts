/**
 * SPDX-License-Identifier: MIT
 *
 * E3-v2 baseline finalization policy, vendored verbatim from the previous
 * experiment artifact /tmp/olala-finalize-after-read-v2.ts (2026-11-30)
 * so the baseline remains reproducible. It sets tool_choice=none after a
 * successful read batch but PRESERVES the premature assistant content.
 */

/**
 * One-shot experimental policy for read-and-answer benchmarks.
 *
 * After Pi has received successful results for every `read` call in the
 * immediately preceding assistant tool-call batch, disable tools for the
 * next provider request. This prevents repeated reads of the same complete
 * file while the model should be producing its answer.
 *
 * Benchmark-only: do not load this extension for general agent workflows
 * where the model may legitimately need more tools after reading.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolCallName(value: unknown): string | undefined {
  if (!isObject(value) || !isObject(value.function)) return undefined;
  return typeof value.function.name === "string"
    ? value.function.name
    : undefined;
}

function toolCallId(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  return typeof value.id === "string" ? value.id : undefined;
}

function resultText(value: unknown): string | undefined {
  if (typeof value === "string") return value;

  if (Array.isArray(value)) {
    const chunks: string[] = [];
    for (const item of value) {
      if (isObject(item) && item.type === "text" && typeof item.text === "string") {
        chunks.push(item.text);
      }
    }
    return chunks.length > 0 ? chunks.join("\n") : undefined;
  }

  return undefined;
}

function isSuccessfulReadResult(message: unknown, expectedId: string): boolean {
  if (!isObject(message)) return false;

  // Pi's OpenAI-compatible tool result has role="tool" and tool_call_id.
  // It does not include a `name` property, so correlate by call ID only.
  if (message.role !== "tool" || message.tool_call_id !== expectedId) {
    return false;
  }
  if (message.is_error === true || message.isError === true) return false;

  const text = resultText(message.content);
  if (!text || text.length === 0) return false;

  // Fail closed if a partial/error result has reached the provider.
  if (/^Read failed:/i.test(text)) return false;
  if (/Use offset\s*=|more lines in file|\[truncated\]/i.test(text)) return false;

  return true;
}

/**
 * Exported to make the policy independently testable with captured provider
 * payloads. A successful match requires every call in the latest batch to be
 * a read and every corresponding tool result to be present and successful.
 */
export function shouldFinalizeAfterRead(payload: unknown): payload is JsonObject {
  if (!isObject(payload) || !Array.isArray(payload.messages)) return false;

  const messages = payload.messages;
  let assistantIndex = -1;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      isObject(message) &&
      message.role === "assistant" &&
      Array.isArray(message.tool_calls) &&
      message.tool_calls.length > 0
    ) {
      assistantIndex = index;
      break;
    }
  }

  if (assistantIndex < 0) return false;

  const assistantMessage = messages[assistantIndex];
  if (!isObject(assistantMessage) || !Array.isArray(assistantMessage.tool_calls)) {
    return false;
  }

  const calls = assistantMessage.tool_calls;
  if (calls.length === 0 || calls.some((call) => toolCallName(call) !== "read")) {
    return false;
  }

  const expectedIds = calls.map(toolCallId);
  if (expectedIds.some((id) => !id)) return false;

  const results = messages.slice(assistantIndex + 1);
  if (results.length !== calls.length) return false;

  const seenIds = new Set<string>();
  for (const result of results) {
    if (!isObject(result) || result.role !== "tool") return false;

    const id = typeof result.tool_call_id === "string"
      ? result.tool_call_id
      : undefined;

    if (!id || !expectedIds.includes(id) || seenIds.has(id)) return false;
    if (!isSuccessfulReadResult(result, id)) return false;
    seenIds.add(id);
  }

  return seenIds.size === expectedIds.length;
}

export default function (pi: ExtensionAPI): void {
  pi.on("before_provider_request", (event) => {
    if (!shouldFinalizeAfterRead(event.payload)) return;

    const payload = event.payload;
    if (payload.tool_choice === "none") return;

    console.error(
      "[olala-finalize-after-read] successful read batch detected; " +
      "setting tool_choice=none for this provider request",
    );

    return {
      ...payload,
      tool_choice: "none",
    };
  });
}
