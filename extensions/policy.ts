/**
 * SPDX-License-Identifier: MIT
 *
 * E3-v3 post-tool finalization policy (pure, provider-payload level).
 *
 * Pi 1.7.0 serializes the conversation into an OpenAI-compatible payload
 * before every provider request. Assistant messages look like:
 *
 *   { role: "assistant", content: string | null, tool_calls: [...] }
 *
 * and tool results look like:
 *
 *   { role: "tool", tool_call_id: "call_0", content: string }
 *
 * Tool results carry no `name`; the tool name is recovered from the
 * assistant tool call that shares the same `id`.
 *
 * When the latest assistant tool-call batch consists solely of `read` calls
 * and every corresponding tool result is present and successful, this
 * module produces a transformed payload in which:
 *
 *   - the assistant message's natural-language `content` is set to `null`
 *     (tool calls are preserved), removing any premature answer from the
 *     next provider request;
 *   - `tool_choice` is set to `none`;
 *   - every other payload field and message is preserved.
 *
 * The original payload is never mutated.
 */

export const READ_TOOL_NAME = "read";

export type JsonObject = Record<string, unknown>;

export interface SuccessfulReadBatch {
  /** Index of the latest assistant message that requested the batch. */
  assistantIndex: number;
  /** Tool call IDs of the batch, in assistant-message order. */
  toolCallIds: string[];
}

/**
 * Markers that indicate a tool result is not a complete, successful read.
 * They cover the deterministic read controller's explicit failures
 * ("Read failed: ...") and Pi's native truncation/continuation notices
 * ("[truncated]", "[Showing lines ... Use offset=N to continue.]").
 */
export const READ_FAILURE_PATTERNS: readonly RegExp[] = [
  /read failed:/i,
  // Pi reports malformed model-generated tool arguments as tool errors whose
  // text reaches the provider payload without an is_error flag.
  /invalid arguments for tool/i,
  /validation failed for tool/i,
  /\[truncated\]/i,
  /\[showing lines\b.*\bto continue\]/i,
  /use offset\s*=\s*\d+/i,
  /more lines in file/i,
];

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolCallName(toolCall: unknown): string | undefined {
  if (!isJsonObject(toolCall) || !isJsonObject(toolCall.function)) {
    return undefined;
  }
  return typeof toolCall.function.name === "string"
    ? toolCall.function.name
    : undefined;
}

function toolCallId(toolCall: unknown): string | undefined {
  if (!isJsonObject(toolCall)) return undefined;
  return typeof toolCall.id === "string" && toolCall.id.length > 0
    ? toolCall.id
    : undefined;
}

/** Extracts the text of a provider tool result (string or text-block array). */
function resultText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const item of content) {
      if (
        isJsonObject(item) &&
        item.type === "text" &&
        typeof item.text === "string"
      ) {
        chunks.push(item.text);
      }
    }
    return chunks.length > 0 ? chunks.join("\n") : undefined;
  }
  return undefined;
}

/** True when a tool result message represents a complete, successful read. */
export function isSuccessfulReadResult(message: unknown): boolean {
  if (!isJsonObject(message)) return false;
  if (message.role !== "tool") return false;
  if (message.is_error === true || message.isError === true) return false;

  const text = resultText(message.content);
  if (text === undefined || text.trim().length === 0) return false;

  // Fail closed if a partial, erroneous, or continuation-notice result
  // has reached the provider payload.
  for (const pattern of READ_FAILURE_PATTERNS) {
    if (pattern.test(text)) return false;
  }
  return true;
}

/**
 * Detects the latest completed assistant tool-call batch and verifies that
 * every call is a `read` and every corresponding tool result exists,
 * correlates by `tool_call_id`, and is successful and complete.
 *
 * Returns `null` when the policy must not activate.
 */
export function detectSuccessfulReadBatch(
  payload: unknown,
): SuccessfulReadBatch | null {
  if (!isJsonObject(payload) || !Array.isArray(payload.messages)) {
    return null;
  }

  const messages = payload.messages as unknown[];

  // The latest assistant message carrying tool calls is the batch under
  // test. Tool call IDs are only unique within one batch, so historical
  // messages are never consulted.
  let assistantIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      isJsonObject(message) &&
      message.role === "assistant" &&
      Array.isArray(message.tool_calls) &&
      message.tool_calls.length > 0
    ) {
      assistantIndex = index;
      break;
    }
  }
  if (assistantIndex < 0) return null;

  const assistantMessage = messages[assistantIndex] as JsonObject;
  const calls = assistantMessage.tool_calls as unknown[];

  const callIds: string[] = [];
  for (const call of calls) {
    if (toolCallName(call) !== READ_TOOL_NAME) return null;
    const id = toolCallId(call);
    if (id === undefined) return null;
    callIds.push(id);
  }
  if (new Set(callIds).size !== callIds.length) return null;

  // Everything after the assistant message must be exactly the batch's
  // tool results: one per call, IDs matching, no extras, no other roles.
  const trailing = messages.slice(assistantIndex + 1);
  if (trailing.length !== calls.length) return null;

  const seen = new Set<string>();
  for (const result of trailing) {
    if (!isJsonObject(result) || result.role !== "tool") return null;
    const id = result.tool_call_id;
    if (typeof id !== "string" || !callIds.includes(id) || seen.has(id)) {
      return null;
    }
    if (!isSuccessfulReadResult(result)) return null;
    seen.add(id);
  }

  return { assistantIndex, toolCallIds: callIds };
}

/**
 * Returns a new payload with the premature assistant content cleared and
 * `tool_choice: "none"`, or `null` when the policy must not activate.
 * The input payload is never mutated; applying the result again is a no-op
 * that produces a deep-equal payload.
 */
export function transformProviderPayload(
  payload: unknown,
): JsonObject | null {
  const batch = detectSuccessfulReadBatch(payload);
  if (batch === null) return null;
  if (!isJsonObject(payload)) return null;

  const messages = payload.messages as unknown[];
  const assistantMessage = messages[batch.assistantIndex] as JsonObject;

  const newAssistant: JsonObject = { ...assistantMessage, content: null };
  const newMessages = messages.slice();
  newMessages[batch.assistantIndex] = newAssistant;

  return { ...payload, messages: newMessages, tool_choice: "none" };
}
