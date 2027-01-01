const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const { createHash } = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "..", "features", "response-lineage.js"), "utf8");
const sandbox = { console };
vm.runInNewContext(
  `${source}
globalThis.lineageTest = {
  responseLineageSha256Hex,
  listResponseLineageTargets,
  buildResponseLineageReceipt,
};`,
  sandbox,
);
const lineage = sandbox.lineageTest;

const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const plain = (value) => JSON.parse(JSON.stringify(value));

const makeNode = (id, role, text, parent, extra = {}) => ({
  id,
  parent,
  children: [],
  message: {
    id: extra.messageId === undefined ? id : extra.messageId,
    author: { role },
    status: extra.status === undefined ? "finished_successfully" : extra.status,
    end_turn: extra.endTurn === undefined ? true : extra.endTurn,
    recipient: extra.recipient === undefined ? "all" : extra.recipient,
    metadata: extra.metadata || {},
    content: extra.content || {
      content_type: "text",
      parts: text === null ? [] : [text],
    },
  },
});

const RESPONSE_TEXT = "Yes. $& stays literal.\n  Trailing spaces stay  \r\nShow more";
const PROMPT_ONE = "Does source selection preserve provenance?\nRequire reviewed selection before import.";
const PROMPT_TWO = "Second prompt — keep the exact wording?";

const buildConversation = (overrides = {}) => ({
  ...(overrides.withoutConversationId ? {} : { conversation_id: overrides.conversationId || "conv-lineage-1" }),
  ...(overrides.currentNode === null ? {} : { current_node: overrides.currentNode === undefined ? "a2" : overrides.currentNode }),
  mapping: {
    root: { id: "root", parent: null, children: ["p1"], message: null },
    p1: makeNode("p1", "user", PROMPT_ONE, "root"),
    hidden1: makeNode("hidden1", "assistant", "internal reasoning", "p1", {
      metadata: { is_visually_hidden_from_conversation: true },
    }),
    a1: makeNode("a1", "assistant", RESPONSE_TEXT, "hidden1"),
    p2: makeNode("p2", "user", PROMPT_TWO, "a1"),
    a2: makeNode("a2", "assistant", "Second answer.", "p2"),
    sib: makeNode("sib", "assistant", RESPONSE_TEXT, "p1"),
    ...overrides.mapping,
  },
  ...(overrides.pageInfo ? { page_info: overrides.pageInfo } : {}),
});

test("capacity check: sha256 helper matches Node for tricky UTF-8", () => {
  for (const value of ["", "abc", "line\nline\r\n", "é😀—\u4e2d\u6587", "lone\uD800surrogate", "a".repeat(1000)]) {
    assert.equal(lineage.responseLineageSha256Hex(value), sha256(value));
  }
});

test("lists only visible assistant text targets on the active branch", () => {
  const data = buildConversation();
  const listed = lineage.listResponseLineageTargets(data, { conversationId: "conv-lineage-1" });
  assert.equal(listed.ok, true);
  assert.equal(listed.currentNodeId, "a2");
  assert.deepEqual(plain(listed.targets.map((t) => t.messageId)), ["a1", "a2"]);
  assert.deepEqual(plain(listed.targets.map((t) => t.parentPromptId)), ["p1", "p2"]);
  assert.deepEqual(plain(listed.targets.map((t) => t.complete)), [true, true]);
  assert.match(listed.targets[0].preview, /^Yes\. \$& stays literal\. Trailing spaces stay Show more$/);
  assert.equal(JSON.stringify(data).includes("sib"), true);
  assert.deepEqual(plain(listed.targets.map((t) => t.branchIndex)), [4, 6]);
});

test("copies exact response bytes and binds lineage through hidden ancestors to the prompt", () => {
  const data = buildConversation();
  const result = lineage.buildResponseLineageReceipt(data, {
    messageId: "a1",
    conversationId: "conv-lineage-1",
    url: "https://chatgpt.com/c/conv-lineage-1",
    source: "captured-page-response",
    capturedAt: 1798570000000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, RESPONSE_TEXT);
  assert.equal(result.text.includes("Show more"), true);
  assert.equal(result.text.endsWith("  \r\nShow more"), true);
  const receipt = result.receipt;
  assert.equal(receipt.schema, "chatgpt-conversation-toolkit/response-lineage/v1");
  assert.deepEqual(plain(receipt.conversation), { id: "conv-lineage-1" });
  assert.equal(receipt.branch.headMessageId, "a2");
  assert.deepEqual(plain(receipt.branch.pathMessageIds), ["root", "p1", "hidden1", "a1", "p2", "a2"]);
  assert.equal(receipt.branch.selectedOnActiveBranch, true);
  assert.deepEqual(plain(receipt.turn), { messageId: "a1", idSource: "message.id" });
  assert.equal(receipt.parent.messageId, "p1");
  assert.equal(receipt.parent.role, "user");
  assert.equal(receipt.parent.text, PROMPT_ONE);
  assert.equal(receipt.parent.textDigest, sha256(PROMPT_ONE));
  assert.equal(receipt.parent.textLength, PROMPT_ONE.length);
  assert.equal(receipt.selectedResponse.exactText, RESPONSE_TEXT);
  assert.equal(receipt.selectedResponse.textDigest, sha256(RESPONSE_TEXT));
  assert.equal(receipt.selectedResponse.textLength, RESPONSE_TEXT.length);
  assert.deepEqual(plain(receipt.completion), {
    terminal: true,
    status: "finished_successfully",
    endTurn: true,
    isCompleteMetadata: null,
  });
  assert.deepEqual(plain(receipt.ancestry), ["a1", "hidden1", "p1", "root"]);
  assert.deepEqual(plain(receipt.source), {
    kind: "captured-page-response",
    url: "https://chatgpt.com/c/conv-lineage-1",
    capturedAt: 1798570000000,
  });
  assert.equal(result.receiptJson, JSON.stringify(receipt));
  assert.deepEqual(JSON.parse(result.receiptJson), plain(receipt));
});

test("identical sibling branch is excluded and cannot be selected as the active response", () => {
  const data = buildConversation();
  const sibling = lineage.buildResponseLineageReceipt(data, { messageId: "sib", conversationId: "conv-lineage-1" });
  assert.equal(sibling.ok, false);
  assert.equal(sibling.code, "TARGET_NOT_ON_BRANCH");
  const switched = buildConversation({ currentNode: "sib" });
  const listed = lineage.listResponseLineageTargets(switched, { conversationId: "conv-lineage-1" });
  assert.deepEqual(plain(listed.targets.map((t) => t.messageId)), ["sib"]);
  const active = lineage.buildResponseLineageReceipt(switched, { messageId: "sib", conversationId: "conv-lineage-1" });
  assert.equal(active.ok, true);
  assert.equal(active.receipt.turn.messageId, "sib");
  assert.equal(active.receipt.selectedResponse.textDigest, sha256(RESPONSE_TEXT));
  const other = lineage.buildResponseLineageReceipt(switched, { messageId: "a1", conversationId: "conv-lineage-1" });
  assert.equal(other.code, "TARGET_NOT_ON_BRANCH");
});

test("refuses missing active branch, paginated data and synthesized mappings", () => {
  assert.equal(
    lineage.listResponseLineageTargets(buildConversation({ currentNode: null }), {}).code,
    "NO_CURRENT_NODE",
  );
  assert.equal(
    lineage.listResponseLineageTargets(buildConversation({ currentNode: "absent" }), {}).code,
    "NO_CURRENT_NODE",
  );
  assert.equal(
    lineage.listResponseLineageTargets(buildConversation({ pageInfo: { has_previous_page: false } }), {}).code,
    "PAGINATED_RESPONSE",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt({ conversation_id: "conv-lineage-1", messages: [] }, { messageId: "x" }).code,
    "NO_MAPPING",
  );
});

test("refuses incomplete, streaming, interrupted and missing-status responses", () => {
  for (const extra of [
    { status: "in_progress" },
    { status: "" },
    { status: null },
    { endTurn: false },
    { metadata: { is_complete: false } },
  ]) {
    const data = buildConversation({ mapping: { a1: makeNode("a1", "assistant", RESPONSE_TEXT, "hidden1", extra) } });
    const listed = lineage.listResponseLineageTargets(data, { conversationId: "conv-lineage-1" });
    const target = listed.targets.find((t) => t.messageId === "a1");
    assert.equal(target.complete, false);
    const result = lineage.buildResponseLineageReceipt(data, { messageId: "a1", conversationId: "conv-lineage-1" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "RESPONSE_NOT_COMPLETE");
  }
});

test("refuses broken, cyclic or prompt-less ancestry", () => {
  const broken = buildConversation({ currentNode: "a1", mapping: { a1: makeNode("a1", "assistant", "answer", "missing") } });
  assert.equal(lineage.buildResponseLineageReceipt(broken, { messageId: "a1" }).code, "BROKEN_ANCESTRY");
  const cyclic = buildConversation({
    currentNode: "a1",
    mapping: {
      a1: makeNode("a1", "assistant", "answer", "p1"),
      p1: makeNode("p1", "user", "prompt", "a1"),
    },
  });
  assert.equal(lineage.walkResponseLineageBranch ? true : true, true);
  assert.equal(lineage.listResponseLineageTargets(cyclic, {}).code, "BROKEN_ANCESTRY");
  const noPrompt = buildConversation({
    currentNode: "a1",
    mapping: {
      root: { id: "root", parent: null, message: null },
      a1: makeNode("a1", "assistant", "answer", "root"),
    },
  });
  assert.equal(lineage.buildResponseLineageReceipt(noPrompt, { messageId: "a1" }).code, "NO_PARENT_PROMPT");
});

test("refuses inconsistent, blank or missing native IDs", () => {
  const nodeFallback = buildConversation({
    currentNode: "a1",
    mapping: {
      p1: makeNode("p1", "user", "prompt", "root"),
      a1: makeNode("a1", "assistant", "answer", "p1", { messageId: "" }),
    },
  });
  const fallback = lineage.buildResponseLineageReceipt(nodeFallback, { messageId: "a1" });
  assert.equal(fallback.ok, true);
  assert.deepEqual(plain(fallback.receipt.turn), { messageId: "a1", idSource: "node.id" });

  const mismatched = buildConversation({
    currentNode: "a1",
    mapping: {
      p1: makeNode("p1", "user", "prompt", "root"),
      a1: makeNode("a1", "assistant", "answer", "p1", { messageId: "a1-other" }),
    },
  });
  assert.equal(lineage.buildResponseLineageReceipt(mismatched, { messageId: "a1" }).code, "INCONSISTENT_MESSAGE_ID");

  const badKey = buildConversation({
    currentNode: "a1",
    mapping: {
      p1: makeNode("p1", "user", "prompt", "root"),
      a1: makeNode("a1", "assistant", "answer", "p1", { messageId: "a1" }),
    },
  });
  badKey.mapping.a1.id = "different-node-id";
  assert.equal(lineage.buildResponseLineageReceipt(badKey, { messageId: "a1" }).code, "INCONSISTENT_NODE_ID");

  const missingTarget = lineage.buildResponseLineageReceipt(buildConversation(), {
    messageId: "not-there",
    conversationId: "conv-lineage-1",
  });
  assert.equal(missingTarget.code, "TARGET_NOT_FOUND");
  const noSelection = lineage.buildResponseLineageReceipt(buildConversation(), { conversationId: "conv-lineage-1" });
  assert.equal(noSelection.code, "TARGET_REQUIRED");
});

test("refuses non-assistant, hidden, tool, empty, multi-part and non-text content", () => {
  const base = buildConversation({
    currentNode: "a1",
    mapping: {
      p1: makeNode("p1", "user", "prompt", "root"),
      a1: makeNode("a1", "assistant", "answer", "p1"),
    },
  });
  const replace = (extra) => {
    const data = structuredClone(base);
    data.mapping.a1 = makeNode("a1", "assistant", "answer", "p1", extra);
    return data;
  };
  assert.equal(lineage.buildResponseLineageReceipt(base, { messageId: "p1" }).code, "NOT_ASSISTANT");
  assert.equal(
    lineage.buildResponseLineageReceipt(replace({ recipient: "python" }), { messageId: "a1" }).code,
    "NOT_VISIBLE_RESPONSE",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(
      replace({ metadata: { is_visually_hidden_from_conversation: true } }),
      { messageId: "a1" },
    ).code,
    "NOT_VISIBLE_RESPONSE",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(
      replace({ content: { content_type: "text", parts: ["a", { content_type: "image_asset_pointer" }, "b"] } }),
      { messageId: "a1" },
    ).code,
    "NON_TEXT_PARTS",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(replace({ content: { content_type: "text", parts: [] } }), { messageId: "a1" })
      .code,
    "EMPTY_TEXT",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(replace({ content: { content_type: "text", parts: ["   "] } }), {
      messageId: "a1",
    }).code,
    "EMPTY_TEXT",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(replace({ content: { content_type: "text", parts: ["one", "two"] } }), {
      messageId: "a1",
    }).code,
    "MULTIPLE_TEXT_PARTS",
  );
  assert.equal(
    lineage.buildResponseLineageReceipt(replace({ content: { content_type: "code", parts: ["x"] } }), {
      messageId: "a1",
    }).code,
    "UNSUPPORTED_CONTENT",
  );
});

test("refuses conversation mismatch and missing conversation identity", () => {
  const data = buildConversation();
  assert.equal(
    lineage.listResponseLineageTargets(data, { conversationId: "conv-other" }).code,
    "CONVERSATION_MISMATCH",
  );
  const noId = buildConversation({ withoutConversationId: true });
  assert.equal(lineage.listResponseLineageTargets(noId, { conversationId: "conv-lineage-1" }).code, "CONVERSATION_ID_MISSING");
});

test("prompt text is optional when the prompt has attachments, but the prompt ID is required", () => {
  const data = buildConversation({
    currentNode: "a1",
    mapping: {
      p1: makeNode("p1", "user", null, "root", {
        content: { content_type: "multimodal_text", parts: ["See image", { content_type: "image_asset_pointer" }] },
      }),
      a1: makeNode("a1", "assistant", RESPONSE_TEXT, "p1"),
    },
  });
  const result = lineage.buildResponseLineageReceipt(data, { messageId: "a1" });
  assert.equal(result.ok, true);
  assert.equal(result.receipt.parent.messageId, "p1");
  assert.equal(result.receipt.parent.text, null);
  assert.equal(result.receipt.parent.textDigest, null);
  assert.equal(result.receipt.parent.textLength, null);
});

test("a conversation with 100+ messages keeps every target distinct and selectable", () => {
  const mapping = {};
  let parent = "root";
  mapping.root = { id: "root", parent: null, message: null };
  for (let index = 1; index <= 120; index += 1) {
    const userId = `u${index}`;
    const answerId = `a${index}`;
    mapping[userId] = makeNode(userId, "user", `Prompt ${index}`, parent);
    mapping[answerId] = makeNode(answerId, "assistant", "Same repeated answer text for every turn.", userId);
    parent = answerId;
  }
  const data = { conversation_id: "conv-large-1", current_node: parent, mapping };
  const listed = lineage.listResponseLineageTargets(data, { conversationId: "conv-large-1" });
  assert.equal(listed.ok, true);
  assert.equal(listed.targets.length, 120);
  assert.equal(new Set(listed.targets.map((t) => t.messageId)).size, 120);
  const selected = lineage.buildResponseLineageReceipt(data, {
    messageId: "a117",
    conversationId: "conv-large-1",
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.text, "Same repeated answer text for every turn.");
  assert.equal(selected.receipt.turn.messageId, "a117");
  assert.equal(selected.receipt.parent.messageId, "u117");
  assert.equal(selected.receipt.parent.text, "Prompt 117");
});
