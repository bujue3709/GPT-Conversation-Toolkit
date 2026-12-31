/*
 * ChatGPT Conversation Toolkit - Response lineage
 *
 * Copies one explicitly selected assistant response from conversation data the
 * extension loads through the conversation API, together with a receipt that
 * binds the exact text to the native conversation, active branch, message ID,
 * parent prompt and completion status. It never inserts text into the composer
 * or sends anything.
 */
const RESPONSE_LINEAGE_SCHEMA = "chatgpt-conversation-toolkit/response-lineage/v1";
const RESPONSE_LINEAGE_TERMINAL_STATUS = "finished_successfully";
const RESPONSE_LINEAGE_SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const responseLineageUtf8Bytes = (value) => {
  const bytes = [];
  for (let index = 0; index < value.length; index += 1) {
    let code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
};

// Synchronous UTF-8 SHA-256 so the receipt digest is stable without WebCrypto.
const responseLineageSha256Hex = (value) => {
  const bytes = responseLineageUtf8Bytes(String(value));
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  bytes.push(
    (high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff,
    (low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff,
  );
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const at = offset + i * 4;
      w[i] = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + s1 + ch + RESPONSE_LINEAGE_SHA256_K[i] + w[i]) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
};

const responseLineageFailure = (code, message) => ({ ok: false, code, message });

let responseLineageSnapshot = null;
let responseLineageSnapshotGeneration = 0;

const getResponseLineageSnapshot = (conversationId = "") => {
  if (!responseLineageSnapshot) return null;
  if (conversationId && responseLineageSnapshot.conversationId !== conversationId) {
    return null;
  }
  return responseLineageSnapshot;
};

const setResponseLineageSnapshot = (payload = {}) => {
  if (!payload?.data) return null;
  const conversationId = typeof payload.conversationId === "string"
    ? payload.conversationId.trim()
    : "";
  if (!conversationId) return null;
  responseLineageSnapshotGeneration += 1;
  responseLineageSnapshot = {
    data: payload.data,
    conversationId,
    url: typeof payload.url === "string" ? payload.url : "",
    capturedAt: Number.isFinite(payload.capturedAt) && payload.capturedAt > 0
      ? payload.capturedAt
      : Date.now(),
    source: typeof payload.source === "string" && payload.source
      ? payload.source
      : "conversation-api",
    generation: responseLineageSnapshotGeneration,
  };
  return responseLineageSnapshot;
};

const clearResponseLineageSnapshot = (conversationId = "") => {
  if (!responseLineageSnapshot) return;
  if (!conversationId || responseLineageSnapshot.conversationId === conversationId) {
    responseLineageSnapshot = null;
  }
};

const ensureResponseLineageSnapshot = async (options = {}) => {
  const candidates = typeof getConversationIndexIdCandidates === "function"
    ? getConversationIndexIdCandidates()
    : [];
  const requested = typeof options.conversationId === "string"
    ? options.conversationId.trim()
    : "";
  const conversationId = requested || candidates[0] || "";
  if (!conversationId) {
    return responseLineageFailure("NO_CONVERSATION_ID", "This page has no conversation ID.");
  }
  if (!options.force) {
    const existing = getResponseLineageSnapshot(conversationId);
    if (existing) return { ok: true, snapshot: existing };
  }
  if (typeof fetchConversationByIdCandidates !== "function") {
    return responseLineageFailure("NO_DATA_SOURCE", "Conversation API is unavailable.");
  }
  try {
    const fetchCandidates = candidates.includes(conversationId)
      ? candidates
      : [conversationId, ...candidates];
    const response = await fetchConversationByIdCandidates(fetchCandidates);
    if (!response?.data) {
      return responseLineageFailure("NO_LOADED_DATA", "No conversation data was returned.");
    }
    const responseConversationId = typeof response.conversationId === "string" && response.conversationId
      ? response.conversationId
      : conversationId;
    if (responseConversationId !== conversationId && !candidates.includes(responseConversationId)) {
      return responseLineageFailure(
        "CONVERSATION_MISMATCH",
        "Conversation changed while loading response data.",
      );
    }
    const currentCandidates = typeof getConversationIndexIdCandidates === "function"
      ? getConversationIndexIdCandidates()
      : [];
    if (currentCandidates.length && !currentCandidates.includes(conversationId)) {
      return responseLineageFailure(
        "CONVERSATION_MISMATCH",
        "The conversation changed while response data was loading.",
      );
    }
    const snapshot = setResponseLineageSnapshot({
      data: response.data,
      conversationId: responseConversationId,
      url: typeof window !== "undefined" ? window.location.href : "",
      capturedAt: Date.now(),
      source: "conversation-api",
    });
    if (!snapshot) {
      return responseLineageFailure("NO_LOADED_DATA", "No conversation data is available.");
    }
    return { ok: true, snapshot };
  } catch (error) {
    return responseLineageFailure(
      error?.code || "LINEAGE_DATA_FAILED",
      error?.message || "Could not load conversation data.",
    );
  }
};

const getResponseLineageMapping = (data) => {
  const mapping = data?.mapping || data?.conversation?.mapping;
  return mapping && typeof mapping === "object" && !Array.isArray(mapping) ? mapping : null;
};

const getResponseLineageConversationId = (data) => {
  const direct =
    data?.conversation_id ||
    data?.conversation?.conversation_id ||
    data?.id ||
    data?.conversation?.id ||
    "";
  return typeof direct === "string" ? direct.trim() : "";
};

const getResponseLineageCurrentNodeId = (data) => {
  const direct =
    data?.current_node ||
    data?.current_node_id ||
    data?.conversation?.current_node ||
    data?.conversation?.current_node_id ||
    "";
  return typeof direct === "string" ? direct : "";
};

const getResponseLineagePageInfo = (data) =>
  data?.page_info ||
  data?.pageInfo ||
  data?.conversation?.page_info ||
  data?.conversation?.pageInfo ||
  null;

const isResponseLineageHidden = (message) =>
  Boolean(message?.metadata?.is_visually_hidden_from_conversation);

const isResponseLineageVisibleAssistant = (message) => {
  if (!message || typeof message !== "object") return false;
  if (message.author?.role !== "assistant") return false;
  if (isResponseLineageHidden(message)) return false;
  const recipient = typeof message.recipient === "string" ? message.recipient.trim() : "";
  return !recipient || recipient === "all";
};

/*
 * A target text is only accepted when it is one exact string part. Multiple
 * non-empty parts would need an invented join, so they are refused instead.
 */
const extractResponseLineageExactText = (message) => {
  const content = message?.content;
  if (!content || typeof content !== "object") {
    return responseLineageFailure("UNSUPPORTED_CONTENT", "Response has no text content object.");
  }
  const contentType = typeof content.content_type === "string" ? content.content_type : "";
  if (contentType && contentType !== "text" && contentType !== "multimodal_text") {
    return responseLineageFailure("UNSUPPORTED_CONTENT", `Content type ${contentType} is not assistant text.`);
  }
  const parts = Array.isArray(content.parts) ? content.parts : [];
  if (parts.length === 0) {
    return responseLineageFailure("EMPTY_TEXT", "Response has no content parts.");
  }
  if (parts.some((part) => typeof part !== "string")) {
    return responseLineageFailure("NON_TEXT_PARTS", "Response includes non-text parts that cannot be copied exactly.");
  }
  const nonEmpty = parts.filter((part) => part.length > 0);
  if (nonEmpty.length === 0 || !nonEmpty[0].trim()) {
    return responseLineageFailure("EMPTY_TEXT", "Response text is empty.");
  }
  if (nonEmpty.length > 1) {
    return responseLineageFailure(
      "MULTIPLE_TEXT_PARTS",
      "Response has several text parts; exact bytes would need an invented join.",
    );
  }
  return { ok: true, text: nonEmpty[0] };
};

const describeResponseLineageCompletion = (message) => {
  const status = typeof message?.status === "string" ? message.status : "";
  const endTurn = typeof message?.end_turn === "boolean" ? message.end_turn : null;
  const isComplete = typeof message?.metadata?.is_complete === "boolean" ? message.metadata.is_complete : null;
  const terminal =
    status === RESPONSE_LINEAGE_TERMINAL_STATUS && endTurn !== false && isComplete !== false;
  return { terminal, status, endTurn, isComplete };
};

const validateResponseLineageConversation = (data, options = {}) => {
  const conversationId = getResponseLineageConversationId(data);
  if (!conversationId) {
    return responseLineageFailure("CONVERSATION_ID_MISSING", "Conversation data has no conversation ID.");
  }
  const expected = typeof options.conversationId === "string" ? options.conversationId.trim() : "";
  if (expected && conversationId !== expected) {
    return responseLineageFailure(
      "CONVERSATION_MISMATCH",
      `Loaded data is for conversation ${conversationId}, not ${expected}.`,
    );
  }
  return { ok: true, conversationId };
};

const walkResponseLineageBranch = (data) => {
  const mapping = getResponseLineageMapping(data);
  if (!mapping) {
    return responseLineageFailure("NO_MAPPING", "Conversation data has no raw message mapping.");
  }
  if (getResponseLineagePageInfo(data)) {
    return responseLineageFailure(
      "PAGINATED_RESPONSE",
      "Conversation data is paginated; its parent links are not host evidence.",
    );
  }
  const currentNodeId = getResponseLineageCurrentNodeId(data);
  if (!currentNodeId || !Object.prototype.hasOwnProperty.call(mapping, currentNodeId)) {
    return responseLineageFailure(
      "NO_CURRENT_NODE",
      "Conversation data does not declare its active branch (current_node).",
    );
  }
  const branch = [];
  const seen = new Set();
  let cursor = currentNodeId;
  while (cursor) {
    if (typeof cursor !== "string" || !Object.prototype.hasOwnProperty.call(mapping, cursor)) {
      return responseLineageFailure("BROKEN_ANCESTRY", `Ancestor ${cursor} is missing from the mapping.`);
    }
    if (seen.has(cursor)) {
      return responseLineageFailure("BROKEN_ANCESTRY", "The active branch loops back on itself.");
    }
    const node = mapping[cursor];
    if (!node || typeof node !== "object") {
      return responseLineageFailure("BROKEN_ANCESTRY", `Node ${cursor} is not an object.`);
    }
    if (typeof node.id === "string" && node.id && node.id !== cursor) {
      return responseLineageFailure(
        "INCONSISTENT_NODE_ID",
        `Mapping key ${cursor} disagrees with node.id ${node.id}.`,
      );
    }
    seen.add(cursor);
    branch.push(cursor);
    const parent = node.parent;
    if (parent === null || parent === undefined || parent === "") break;
    if (typeof parent !== "string") {
      return responseLineageFailure("BROKEN_ANCESTRY", `Node ${cursor} has an invalid parent pointer.`);
    }
    cursor = parent;
  }
  branch.reverse();
  return {
    ok: true,
    mapping,
    currentNodeId,
    activePath: branch,
    positionByMessageId: new Map(branch.map((id, index) => [id, index])),
  };
};

const findResponseLineageParentPrompt = (mapping, messageId) => {
  const seen = new Set();
  let cursor = mapping[messageId]?.parent || "";
  while (cursor) {
    if (seen.has(cursor) || !Object.prototype.hasOwnProperty.call(mapping, cursor)) {
      return responseLineageFailure("BROKEN_ANCESTRY", "Parent chain is missing or loops.");
    }
    seen.add(cursor);
    const node = mapping[cursor];
    const message = node?.message;
    if (message?.author?.role === "user" && !isResponseLineageHidden(message)) {
      return { ok: true, messageId: cursor, node };
    }
    cursor = node?.parent || "";
  }
  return responseLineageFailure("NO_PARENT_PROMPT", "No user prompt was found above the selected response.");
};

const extractResponseLineagePromptText = (node) => {
  const result = extractResponseLineageExactText({
    ...(node?.message || {}),
    author: { role: "assistant" },
  });
  if (!result.ok) {
    return { text: null, textDigest: null, textLength: null };
  }
  return {
    text: result.text,
    textDigest: responseLineageSha256Hex(result.text),
    textLength: result.text.length,
  };
};

const responseLineagePreview = (text, maxLength = 90) => {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length <= maxLength ? flat : `${flat.slice(0, maxLength)}…`;
};

const listResponseLineageTargets = (data, options = {}) => {
  const conversation = validateResponseLineageConversation(data, options);
  if (!conversation.ok) return conversation;
  const branch = walkResponseLineageBranch(data);
  if (!branch.ok) return branch;
  const targets = [];
  branch.activePath.forEach((messageId, pathIndex) => {
    const node = branch.mapping[messageId];
    const message = node?.message;
    if (!isResponseLineageVisibleAssistant(message)) return;
    const text = extractResponseLineageExactText(message);
    if (!text.ok) return;
    const completion = describeResponseLineageCompletion(message);
    const prompt = findResponseLineageParentPrompt(branch.mapping, messageId);
    targets.push({
      messageId,
      order: targets.length + 1,
      branchIndex: pathIndex + 1,
      preview: responseLineagePreview(text.text),
      complete: completion.terminal,
      status: completion.status,
      parentPromptId: prompt.ok ? prompt.messageId : null,
    });
  });
  if (targets.length === 0) {
    return responseLineageFailure(
      "NO_RESPONSE_TARGETS",
      "No visible assistant text response with a stable message ID was found on the active branch.",
    );
  }
  return {
    ok: true,
    conversationId: conversation.conversationId,
    currentNodeId: branch.currentNodeId,
    targets,
  };
};

const buildResponseLineageReceipt = (data, options = {}) => {
  const conversation = validateResponseLineageConversation(data, options);
  if (!conversation.ok) return conversation;
  const branch = walkResponseLineageBranch(data);
  if (!branch.ok) return branch;
  const messageId = typeof options.messageId === "string" ? options.messageId : "";
  if (!messageId) {
    return responseLineageFailure("TARGET_REQUIRED", "Select an assistant response first.");
  }
  const pathIndex = branch.positionByMessageId.get(messageId);
  if (pathIndex === undefined) {
    if (Object.prototype.hasOwnProperty.call(branch.mapping, messageId)) {
      return responseLineageFailure(
        "TARGET_NOT_ON_BRANCH",
        `Response ${messageId} is not on the active branch.`,
      );
    }
    return responseLineageFailure("TARGET_NOT_FOUND", `Response ${messageId} is not in the loaded conversation data.`);
  }
  const node = branch.mapping[messageId];
  const message = node?.message;
  if (!message || typeof message !== "object") {
    return responseLineageFailure("TARGET_NOT_FOUND", `Response ${messageId} has no message.`);
  }
  if (message.author?.role !== "assistant") {
    return responseLineageFailure("NOT_ASSISTANT", `Message ${messageId} is not an assistant response.`);
  }
  if (!isResponseLineageVisibleAssistant(message)) {
    return responseLineageFailure("NOT_VISIBLE_RESPONSE", `Message ${messageId} is not a visible assistant response.`);
  }
  const messageIdValue = typeof message.id === "string" ? message.id : "";
  if (messageIdValue && messageIdValue !== messageId) {
    return responseLineageFailure(
      "INCONSISTENT_MESSAGE_ID",
      `Message ${messageId} declares a different id (${messageIdValue}).`,
    );
  }
  const text = extractResponseLineageExactText(message);
  if (!text.ok) return text;
  const completion = describeResponseLineageCompletion(message);
  if (!completion.terminal) {
    const why = completion.status ? `status ${completion.status}` : "missing completion status";
    return responseLineageFailure("RESPONSE_NOT_COMPLETE", `Response is not finished (${why}).`);
  }
  const prompt = findResponseLineageParentPrompt(branch.mapping, messageId);
  if (!prompt.ok) return prompt;
  const promptText = extractResponseLineagePromptText(prompt.node);
  const exactText = text.text;
  const textDigest = responseLineageSha256Hex(exactText);
  const turnIdSource = messageIdValue ? "message.id" : "node.id";
  const selectedAncestry = branch.activePath.slice(0, pathIndex + 1).reverse();
  const receipt = {
    schema: RESPONSE_LINEAGE_SCHEMA,
    scope: "selected-response",
    conversation: { id: conversation.conversationId },
    branch: {
      headMessageId: branch.currentNodeId,
      pathMessageIds: branch.activePath.slice(),
      selectedOnActiveBranch: true,
    },
    turn: { messageId, idSource: turnIdSource },
    parent: {
      messageId: prompt.messageId,
      role: "user",
      text: promptText.text,
      textDigest: promptText.textDigest,
      textLength: promptText.textLength,
    },
    selectedResponse: {
      role: "assistant",
      exactText,
      textDigest,
      textLength: exactText.length,
      digestAlgorithm: "SHA-256 over UTF-8 bytes",
    },
    completion: {
      terminal: true,
      status: completion.status,
      endTurn: completion.endTurn,
      isCompleteMetadata: completion.isComplete,
    },
    ancestry: selectedAncestry,
    source: {
      kind: options.source || "unknown",
      url: typeof options.url === "string" ? options.url : "",
      capturedAt: Number.isFinite(options.capturedAt) && options.capturedAt > 0 ? options.capturedAt : null,
    },
  };
  return { ok: true, text: exactText, receipt, receiptJson: JSON.stringify(receipt) };
};
