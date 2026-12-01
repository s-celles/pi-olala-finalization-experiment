/**
 * SPDX-License-Identifier: MIT
 *
 * Unit tests for the E3-v3 post-tool finalization policy.
 *
 * The policy inspects an OpenAI-compatible provider payload, detects the
 * latest completed assistant tool-call batch when every call is a `read`
 * and every corresponding tool result is present and successful, and
 * returns a transformed payload in which the assistant's premature
 * natural-language content is cleared and `tool_choice` is `none`.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  detectSuccessfulReadBatch,
  transformProviderPayload,
} from "../extensions/policy.ts";

type JsonObject = Record<string, unknown>;

function readCall(id: string, args: JsonObject = {}): JsonObject {
  return {
    id,
    type: "function",
    function: {
      name: "read",
      arguments: JSON.stringify({
        path: "/tmp/olala-pi-pagination-compact.txt",
        ...args,
      }),
    },
  };
}

function toolResult(id: string, content: unknown): JsonObject {
  return { role: "tool", tool_call_id: id, content };
}

function assistantMessage(
  content: unknown,
  toolCalls: JsonObject[],
): JsonObject {
  return { role: "assistant", content, tool_calls: toolCalls };
}

/** Builds a payload shaped like the captured Pi 1.7.0 openai-completions payload. */
function basePayload(messages: JsonObject[]): JsonObject {
  return {
    model: "olala",
    messages,
    stream: true,
    store: false,
    stream_options: { include_usage: true },
    max_tokens: 4096,
    temperature: 0,
    top_p: 0.9,
    top_k: 40,
    chat_template_kwargs: { reasoning_effort: "disabled" },
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read the contents of a file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
    ],
  };
}

function systemMessage(): JsonObject {
  return { role: "system", content: "You are a coding assistant." };
}

function userMessage(): JsonObject {
  return {
    role: "user",
    content: [{ type: "text", text: "Read line 888 and line 1121." }],
  };
}

function successfulSingleReadPayload(): JsonObject {
  return basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("Line 888: 888", [readCall("call_0", { offset: 888, limit: 1 })]),
    toolResult("call_0", "CONT-1512fff7c64f"),
  ]);
}

function successfulDoubleReadPayload(): JsonObject {
  return basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("888|1121", [
      readCall("call_0", { offset: 888, limit: 1 }),
      readCall("call_1", { offset: 1121, limit: 1 }),
    ]),
    toolResult("call_0", "CONT-1512fff7c64f"),
    toolResult("call_1", "END-72613eb35270"),
  ]);
}

function deepFreeze(value: unknown): void {
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value)) {
      deepFreeze((value as JsonObject)[key]);
    }
    Object.freeze(value);
  }
}

// ---------------------------------------------------------------------------
// Successful single-read batch
// ---------------------------------------------------------------------------

test("single successful read batch: assistant content cleared, tool_choice=none", () => {
  const payload = successfulSingleReadPayload();
  const transformed = transformProviderPayload(payload);

  assert.ok(transformed !== null, "policy must activate");
  assert.equal(transformed.tool_choice, "none");

  const messages = transformed.messages as JsonObject[];
  const assistant = messages[2];
  assert.equal(assistant.content, null, "premature content must become null");
  assert.deepEqual(assistant.tool_calls, payload.messages[2].tool_calls);
  assert.deepEqual(messages[3], payload.messages[3], "tool result unchanged");
});

test("single successful read batch: detection reports assistant index and call id", () => {
  const batch = detectSuccessfulReadBatch(successfulSingleReadPayload());
  assert.ok(batch);
  assert.equal(batch.assistantIndex, 2);
  assert.deepEqual(batch.toolCallIds, ["call_0"]);
});

// ---------------------------------------------------------------------------
// Successful multiple-read batch
// ---------------------------------------------------------------------------

test("multiple successful read batch: only premature content cleared", () => {
  const payload = successfulDoubleReadPayload();
  const transformed = transformProviderPayload(payload);

  assert.ok(transformed !== null);
  assert.equal(transformed.tool_choice, "none");

  const messages = transformed.messages as JsonObject[];
  const assistant = messages[2];
  assert.equal(assistant.content, null);
  assert.equal(assistant.tool_calls.length, 2);
  assert.deepEqual(messages[3], payload.messages[3]);
  assert.deepEqual(messages[4], payload.messages[4]);
  assert.equal((messages[3] as JsonObject).tool_call_id, "call_0");
  assert.equal((messages[4] as JsonObject).tool_call_id, "call_1");
});

test("multiple read batch: results may arrive in any order as long as IDs match", () => {
  const payload = successfulDoubleReadPayload();
  const messages = payload.messages as JsonObject[];
  const swapped = [...messages];
  swapped[3] = toolResult("call_1", "END-72613eb35270");
  swapped[4] = toolResult("call_0", "CONT-1512fff7c64f");
  payload.messages = swapped;

  const transformed = transformProviderPayload(payload);
  assert.ok(transformed !== null);
  assert.equal(transformed.tool_choice, "none");
});

// ---------------------------------------------------------------------------
// Preservation of unrelated fields and messages
// ---------------------------------------------------------------------------

test("transformation preserves all unrelated payload fields", () => {
  const payload = successfulDoubleReadPayload();
  payload.presence_penalty = 0.5;
  payload.custom_provider_field = { nested: [1, 2, 3] };

  const transformed = transformProviderPayload(payload) as JsonObject;
  assert.ok(transformed);

  assert.equal(transformed.model, "olala");
  assert.equal(transformed.max_tokens, 4096);
  assert.equal(transformed.temperature, 0);
  assert.equal(transformed.top_p, 0.9);
  assert.equal(transformed.top_k, 40);
  assert.deepEqual(transformed.chat_template_kwargs, { reasoning_effort: "disabled" });
  assert.deepEqual(transformed.stream_options, { include_usage: true });
  assert.equal(transformed.stream, true);
  assert.equal(transformed.store, false);
  assert.deepEqual(transformed.tools, payload.tools);
  assert.deepEqual(transformed.presence_penalty, 0.5);
  assert.deepEqual(transformed.custom_provider_field, { nested: [1, 2, 3] });

  const messages = transformed.messages as JsonObject[];
  assert.deepEqual(messages[0], systemMessage(), "system message preserved");
  assert.deepEqual(messages[1], userMessage(), "user message preserved");

  const assistant = messages[2];
  const originalCalls = (payload.messages as JsonObject[])[2].tool_calls as JsonObject[];
  assert.deepEqual(assistant.tool_calls, originalCalls);
  assert.equal(
    ((assistant.tool_calls as JsonObject[])[0].function as JsonObject).arguments,
    JSON.stringify({ path: "/tmp/olala-pi-pagination-compact.txt", offset: 888, limit: 1 }),
    "tool call arguments preserved verbatim",
  );
});

test("transformation preserves unrelated assistant fields besides content", () => {
  const payload = successfulSingleReadPayload();
  const messages = payload.messages as JsonObject[];
  messages[2].reasoning_content = "";
  messages[2].custom_field = "keep-me";

  const transformed = transformProviderPayload(payload) as JsonObject;
  const assistant = (transformed.messages as JsonObject[])[2];
  assert.equal(assistant.content, null);
  assert.equal(assistant.reasoning_content, "");
  assert.equal(assistant.custom_field, "keep-me");
});

test("transformation preserves earlier historical messages untouched", () => {
  const payload = basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("old answer", [readCall("call_old")]),
    toolResult("call_old", "OLD-0000000000"),
    assistantMessage("final", []),
    userMessage(),
    assistantMessage("888|1121", [
      readCall("call_0", { offset: 888, limit: 1 }),
      readCall("call_1", { offset: 1121, limit: 1 }),
    ]),
    toolResult("call_0", "CONT-1512fff7c64f"),
    toolResult("call_1", "END-72613eb35270"),
  ]);

  const transformed = transformProviderPayload(payload) as JsonObject;
  assert.ok(transformed);
  const messages = transformed.messages as JsonObject[];
  // Only the latest batch (index 6) is modified; history is untouched.
  assert.equal(messages[2].content, "old answer");
  assert.equal(messages[4].content, "final");
  assert.equal(messages[6].content, null);
});

// ---------------------------------------------------------------------------
// Non-transformation cases
// ---------------------------------------------------------------------------

test("does not activate when a tool call is not a read", () => {
  const payload = basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("thinking", [
      { id: "call_0", type: "function", function: { name: "bash", arguments: "{}" } },
    ]),
    toolResult("call_0", "ok"),
  ]);
  assert.equal(detectSuccessfulReadBatch(payload), null);
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate when a read result is missing", () => {
  const payload = successfulDoubleReadPayload();
  (payload.messages as JsonObject[]).pop();
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate when the trailing messages are not exactly the batch results", () => {
  const payload = successfulSingleReadPayload();
  (payload.messages as JsonObject[]).push(userMessage());
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate when a tool result is flagged as an error", () => {
  const payload = successfulSingleReadPayload();
  const result = (payload.messages as JsonObject[])[3];
  result.is_error = true;
  assert.equal(transformProviderPayload(payload), null);

  const payload2 = successfulSingleReadPayload();
  ((payload2.messages as JsonObject[])[3] as JsonObject).isError = true;
  assert.equal(transformProviderPayload(payload2), null);
});

test("does not activate when a result contains an explicit read failure", () => {
  const payload = successfulSingleReadPayload();
  (payload.messages as JsonObject[])[3] = toolResult(
    "call_0",
    "Read failed: offset 888 is beyond end of file (10 lines total).",
  );
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate on Pi tool-argument parse/validation errors", () => {
  // Pi reports malformed model-generated tool arguments as tool errors whose
  // text reaches the provider payload without an is_error flag.
  for (const errText of [
    'Invalid arguments for tool "read": Unexpected non-whitespace character after JSON at position 59',
    'Validation failed for tool "read":\n  - path: expected string\n\nReceived arguments:\n{}',
  ]) {
    const payload = successfulSingleReadPayload();
    (payload.messages as JsonObject[])[3] = toolResult("call_0", errText);
    assert.equal(transformProviderPayload(payload), null, `error text: ${errText.slice(0, 60)}`);
  }
});

test("does not activate when a result contains a truncation notice", () => {
  for (const notice of [
    "LINE-0001\n... [truncated]",
    "LINE-0001\n\n[Showing lines 1-2000 of 1121. Use offset=2001 to continue.]",
    "LINE-0001\nUse offset=2001 to continue.",
    "LINE-0001\n[more lines in file]",
  ]) {
    const payload = successfulSingleReadPayload();
    (payload.messages as JsonObject[])[3] = toolResult("call_0", notice);
    assert.equal(transformProviderPayload(payload), null, `notice: ${notice}`);
  }
});

test("does not activate when tool call IDs do not match the results", () => {
  const payload = successfulDoubleReadPayload();
  (payload.messages as JsonObject[])[4] = toolResult("call_9", "END-72613eb35270");
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate when a tool call ID is duplicated between results", () => {
  const payload = successfulDoubleReadPayload();
  (payload.messages as JsonObject[])[4] = toolResult("call_0", "END-72613eb35270");
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate when the latest assistant message has no tool calls", () => {
  const payload = basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("just an answer", []),
  ]);
  assert.equal(detectSuccessfulReadBatch(payload), null);
  assert.equal(transformProviderPayload(payload), null);
});

test("does not activate on malformed payloads", () => {
  assert.equal(transformProviderPayload(null), null);
  assert.equal(transformProviderPayload(undefined), null);
  assert.equal(transformProviderPayload("payload"), null);
  assert.equal(transformProviderPayload({}), null);
  assert.equal(transformProviderPayload({ messages: "nope" }), null);
  assert.equal(transformProviderPayload({ messages: [] }), null);
  assert.equal(
    transformProviderPayload(basePayload([assistantMessage("x", [readCall("c")])])),
    null,
    "assistant batch without any tool result must not activate",
  );
});

test("does not activate when a tool call lacks an id or a function name", () => {
  const noId = basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("x", [{ type: "function", function: { name: "read", arguments: "{}" } }]),
    toolResult("call_0", "CONT-1512fff7c64f"),
  ]);
  assert.equal(transformProviderPayload(noId), null);

  const noName = basePayload([
    systemMessage(),
    userMessage(),
    assistantMessage("x", [{ id: "call_0", type: "function", function: { arguments: "{}" } }]),
    toolResult("call_0", "CONT-1512fff7c64f"),
  ]);
  assert.equal(transformProviderPayload(noName), null);
});

test("does not activate when a result has empty content", () => {
  const payload = successfulSingleReadPayload();
  (payload.messages as JsonObject[])[3] = toolResult("call_0", "");
  assert.equal(transformProviderPayload(payload), null);
});

test("accepts array-form tool result content with text blocks", () => {
  const payload = successfulSingleReadPayload();
  (payload.messages as JsonObject[])[3] = toolResult("call_0", [
    { type: "text", text: "CONT-1512fff7c64f" },
  ]);
  const transformed = transformProviderPayload(payload);
  assert.ok(transformed, "array content blocks are a valid successful result");
  assert.equal(transformed.tool_choice, "none");
});

// ---------------------------------------------------------------------------
// Immutability
// ---------------------------------------------------------------------------

test("transformation does not modify the original payload", () => {
  const payload = successfulDoubleReadPayload();
  const snapshot = JSON.parse(JSON.stringify(payload));
  deepFreeze(payload);

  const transformed = transformProviderPayload(payload);

  assert.ok(transformed);
  assert.notEqual(transformed, payload, "must create a new payload object");
  assert.notEqual(transformed.messages, payload.messages, "must create a new messages array");
  assert.deepEqual(payload, snapshot, "original payload must be unchanged");
  assert.equal(
    (payload.messages as JsonObject[])[2].content,
    "888|1121",
    "original assistant message keeps its content",
  );
});

// ---------------------------------------------------------------------------
// Idempotence
// ---------------------------------------------------------------------------

test("applying the policy twice yields the same payload", () => {
  const payload = successfulDoubleReadPayload();
  const once = transformProviderPayload(payload);
  assert.ok(once);
  const twice = transformProviderPayload(once);
  assert.ok(twice);
  assert.deepEqual(twice, once);
  assert.equal(twice.tool_choice, "none");
  assert.equal((twice.messages as JsonObject[])[2].content, null);
});
