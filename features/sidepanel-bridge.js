/*
 * ChatGPT Conversation Toolkit - Side panel message bridge
 *
 * The side panel never reads page DOM or network state directly. It asks the
 * isolated content script for serialized conversation state and performs
 * explicit actions through this bounded message protocol.
 */
const TOOLKIT_SIDEPANEL_MESSAGE_PREFIX = "toolkit-sidepanel-";
const SIDEPANEL_JUMP_TIMEOUT_MS = 8000;
// Bounds for one message page. A page never carries full message text, so its
// size does not depend on how long the conversation or its messages are.
const SIDEPANEL_MESSAGE_PAGE_SIZE = 120;
const SIDEPANEL_PREVIEW_MAX_LENGTH = 320;
const SIDEPANEL_QUERY_MAX_LENGTH = 200;
const SIDEPANEL_SNIPPET_LEAD = 70;
const SIDEPANEL_MESSAGE_ROLES = ["all", "user", "assistant"];

const getSidepanelConversationCandidates = () =>
  typeof getStrictConversationIdCandidates === "function"
    ? getStrictConversationIdCandidates()
    : [];

const getSidepanelReadyIndex = () =>
  typeof getReadyConversationIndex === "function" ? getReadyConversationIndex() : null;

const getSidepanelIndexMessages = (index) =>
  Array.isArray(index?.messages) ? index.messages : [];

const getSidepanelIndexRevision = (index) =>
  `${Number(index.version) || 0}:${Number(index.loadedAt) || 0}`;

const boundSidepanelText = (text, start = 0) => {
  const end = start + SIDEPANEL_PREVIEW_MAX_LENGTH;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
};

const serializeSidepanelMessage = (message, previewText) => ({
  index: Number(message.index) || 0,
  messageId: message.messageId || "",
  role: message.role || "unknown",
  userOrder: Number.isFinite(message.userOrder) ? message.userOrder : null,
  previewText,
});

const getSidepanelMessagePage = (index, { query = "", role = "all", offset = 0 } = {}) => {
  const needle = query.toLowerCase();
  const end = offset + SIDEPANEL_MESSAGE_PAGE_SIZE;
  const messages = [];
  let total = 0;
  for (const message of getSidepanelIndexMessages(index)) {
    if (role !== "all" && message.role !== role) continue;
    const previewText = message.previewText || "";
    let preview = null;
    if (needle) {
      const text = typeof message.text === "string" ? message.text : "";
      const at = text.toLowerCase().indexOf(needle);
      if (at >= 0) {
        preview = () => boundSidepanelText(text, Math.max(0, at - SIDEPANEL_SNIPPET_LEAD));
      } else if (!previewText.toLowerCase().includes(needle)) {
        continue;
      }
    }
    if (total >= offset && total < end) {
      messages.push(serializeSidepanelMessage(
        message,
        preview ? preview() : boundSidepanelText(previewText),
      ));
    }
    total += 1;
  }
  return {
    messages,
    total,
    nextOffset: end < total ? end : null,
    revision: getSidepanelIndexRevision(index),
  };
};

const serializeSidepanelConversation = (index) => {
  if (!index) return null;
  const completeness = index.completeness
    ? {
        complete: index.completeness.complete !== false,
        chainComplete: index.completeness.chainComplete !== false,
        paginationComplete: index.completeness.paginationComplete !== false,
        paginated: index.completeness.paginated === true,
        pageCount: Number(index.completeness.pageCount) || 0,
      }
    : null;
  const allMessages = getSidepanelIndexMessages(index);
  const page = getSidepanelMessagePage(index);
  return {
    conversationId: index.conversationId || "",
    title: index.title || "",
    status: index.status || "idle",
    version: Number(index.version) || 0,
    loadedAt: Number(index.loadedAt) || 0,
    updatedAt: Number(index.updatedAt) || 0,
    completeness,
    branchId: index.branchId || "",
    dataSource: index.dataSource || "",
    warnings: Array.isArray(index.warnings) ? index.warnings.slice() : [],
    error: index.error
      ? {
          code: index.error.code || "ERROR",
          message: index.error.message || String(index.error),
        }
      : null,
    messageCount: allMessages.length,
    userTurnCount: allMessages.filter((message) => message.role === "user").length,
    revision: page.revision,
    messages: page.messages,
    nextOffset: page.nextOffset,
  };
};

const getSidepanelConversationState = async (options = {}) => {
  const candidates = getSidepanelConversationCandidates();
  const page = {
    url: typeof location !== "undefined" ? location.href : "",
    title: typeof document !== "undefined" ? document.title : "",
    conversationId: candidates[0] || "",
    candidates,
  };
  if (!candidates.length) {
    return {
      ok: true,
      page,
      snapshot: serializeSidepanelConversation(
        typeof conversationIndexState !== "undefined" ? conversationIndexState : null,
      ),
      error: null,
    };
  }
  let loadError = null;
  let index = null;
  try {
    index = await loadConversationIndex({ force: Boolean(options.refresh) });
  } catch (error) {
    loadError = error;
    index = typeof getReadyConversationIndex === "function"
      ? getReadyConversationIndex()
      : (typeof conversationIndexState !== "undefined" ? conversationIndexState : null);
  }
  return {
    ok: true,
    page,
    snapshot: serializeSidepanelConversation(index),
    error: loadError
      ? {
          code: loadError.code || "LOAD_FAILED",
          message: loadError.message || String(loadError),
        }
      : null,
  };
};

// Reads only the index already loaded in this tab; it never starts a request.
const sidepanelSearchMessages = (payload = {}) => {
  const query = typeof payload.query === "string" ? payload.query.trim() : "";
  if (query.length > SIDEPANEL_QUERY_MAX_LENGTH) {
    return {
      ok: false,
      code: "QUERY_TOO_LONG",
      message: `Search with at most ${SIDEPANEL_QUERY_MAX_LENGTH} characters.`,
    };
  }
  const index = getSidepanelReadyIndex();
  if (!index) {
    return { ok: false, code: "NO_LOADED_DATA", message: "Refresh the conversation before searching it." };
  }
  // A page number only means something within the exact data it was counted in.
  if (index.conversationId !== payload.conversationId ||
      (payload.revision && payload.revision !== getSidepanelIndexRevision(index))) {
    return { ok: false, code: "DATA_CHANGED", message: "The conversation changed. Refresh the panel." };
  }
  return {
    ok: true,
    ...getSidepanelMessagePage(index, {
      query,
      role: SIDEPANEL_MESSAGE_ROLES.includes(payload.role) ? payload.role : "all",
      offset: Math.max(0, Math.trunc(Number(payload.offset)) || 0),
    }),
  };
};

const sidepanelCancelJump = () => {
  if (typeof cancelVirtualizedJump === "function") {
    cancelVirtualizedJump();
  } else if (typeof cancelToolkitVirtualJump === "function") {
    cancelToolkitVirtualJump();
  }
};

const sidepanelJumpToMessage = async (payload = {}) => {
  const index = Number(payload.index) || 0;
  const messageId = typeof payload.messageId === "string" ? payload.messageId : "";
  if (!messageId && !index) {
    return { ok: false, code: "TARGET_REQUIRED", message: "Select a message to jump to." };
  }
  // The panel holds only bounded previews, and a search snippet may start in
  // the middle of a message, so matching text comes from the loaded index.
  const indexed = getSidepanelIndexMessages(getSidepanelReadyIndex()).find((message) =>
    messageId ? message.messageId === messageId : message.index === index);
  const target = {
    index,
    messageIndex: index,
    messageId,
    role: typeof payload.role === "string" ? payload.role : "",
    text: indexed?.text || "",
    previewText: indexed?.previewText || "",
  };
  const timeoutMs =
    Number.isFinite(payload.timeoutMs) && payload.timeoutMs > 0
      ? Math.min(Math.max(Math.trunc(payload.timeoutMs), 1), 30000)
      : SIDEPANEL_JUMP_TIMEOUT_MS;
  let timeoutId = 0;
  let timedOut = false;
  const timeoutMessage =
    "The message did not become available in time. Scroll nearby, refresh the conversation, or try in page.";
  const work = (async () => {
    try {
      if (typeof jumpToConversationMessage === "function") {
        const result = await jumpToConversationMessage(target, { finalBehavior: "auto" });
        if (timedOut) {
          return { ok: false, code: "JUMP_TIMEOUT", message: timeoutMessage };
        }
        if (result?.ok) return { ok: true, method: result.reason || "jump" };
        if (result?.reason === "cancelled") {
          return { ok: false, code: "JUMP_CANCELLED", message: "Jump cancelled." };
        }
      }
      if (typeof scrollToMessageIndex === "function") {
        const result = await scrollToMessageIndex(index, {
          role: target.role,
          messageId: target.messageId,
          text: target.text,
          previewText: target.previewText,
        });
        if (timedOut) {
          return { ok: false, code: "JUMP_TIMEOUT", message: timeoutMessage };
        }
        if (result?.ok) return { ok: true, method: result.reason || "scroll-index" };
        if (result?.reason === "cancelled") {
          return { ok: false, code: "JUMP_CANCELLED", message: "Jump cancelled." };
        }
      }
      return {
        ok: false,
        code: "TARGET_NOT_VISIBLE",
        message: "The message is not currently rendered. Scroll nearby, refresh the conversation, or try in page.",
      };
    } catch (error) {
      return {
        ok: false,
        code: error?.code || "JUMP_FAILED",
        message: error?.message || "Could not locate the message.",
      };
    }
  })();
  const timeout = new Promise((resolve) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      sidepanelCancelJump();
      resolve({ ok: false, code: "JUMP_TIMEOUT", message: timeoutMessage });
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
};

const sidepanelRunExport = async (payload = {}) => {
  const format = TOOLKIT_EXPORT_FORMAT_VALUES.includes(payload.format)
    ? payload.format
    : TOOLKIT_EXPORT_FORMAT;
  const roleFilter = TOOLKIT_EXPORT_ROLE_VALUES.includes(payload.roleFilter)
    ? payload.roleFilter
    : TOOLKIT_EXPORT_ROLE;
  const includeImages = Boolean(payload.includeImages);
  try {
    const result = await exportMessages({
      format,
      scope: EXPORT_SCOPE_ALL,
      roleFilter,
      includeImages,
    });
    if (!result) {
      return {
        ok: false,
        code: "EXPORT_FAILED",
        message: "Export did not produce a file. Try the full export dialog for more options.",
      };
    }
    return {
      ok: true,
      format,
      roleFilter,
      includeImages,
      messageCount: Number(result.messageCount) || 0,
    };
  } catch (error) {
    const normalized = typeof normalizeExportApiError === "function"
      ? normalizeExportApiError(error, "Export failed.")
      : error;
    return {
      ok: false,
      code: normalized?.code || "EXPORT_FAILED",
      message: normalized?.message || "Export failed.",
    };
  }
};

const sidepanelOpenExportDialog = async () => {
  if (typeof openExportSelectionModal !== "function") {
    return { ok: false, code: "UNAVAILABLE", message: "Full export dialog is unavailable." };
  }
  try {
    await openExportSelectionModal();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "OPEN_FAILED",
      message: error?.message || "Could not open the full export dialog.",
    };
  }
};

const sidepanelLineageList = async (payload = {}) => {
  const candidates = getSidepanelConversationCandidates();
  const conversationId = candidates[0] || "";
  if (!conversationId) {
    return { ok: false, code: "NO_CONVERSATION_ID", message: "This page has no conversation ID." };
  }
  if (typeof ensureResponseLineageSnapshot !== "function") {
    return { ok: false, code: "UNAVAILABLE", message: "Response lineage is unavailable." };
  }
  const ensured = await ensureResponseLineageSnapshot({
    conversationId,
    force: Boolean(payload.refresh),
  });
  if (!ensured.ok) return ensured;
  const listed = typeof listResponseLineageTargets === "function"
    ? listResponseLineageTargets(ensured.snapshot.data, { conversationId })
    : { ok: false, code: "UNAVAILABLE", message: "Response lineage is unavailable." };
  if (!listed.ok) return listed;
  return {
    ok: true,
    conversationId,
    branchId: listed.currentNodeId,
    snapshotToken: ensured.snapshot.generation,
    source: ensured.snapshot.source,
    url: ensured.snapshot.url,
    capturedAt: ensured.snapshot.capturedAt,
    targets: listed.targets,
  };
};

const sidepanelLineageReceipt = async (payload = {}) => {
  const candidates = getSidepanelConversationCandidates();
  const conversationId = candidates[0] || "";
  const messageId = typeof payload.messageId === "string" ? payload.messageId : "";
  if (!conversationId) {
    return { ok: false, code: "NO_CONVERSATION_ID", message: "This page has no conversation ID." };
  }
  if (!messageId) {
    return { ok: false, code: "TARGET_REQUIRED", message: "Choose a response first." };
  }
  const snapshot = typeof getResponseLineageSnapshot === "function"
    ? getResponseLineageSnapshot(conversationId)
    : null;
  if (!snapshot) {
    return { ok: false, code: "NO_LOADED_DATA", message: "No loaded conversation data is available for this page." };
  }
  if (payload.snapshotToken !== undefined && payload.snapshotToken !== null &&
      Number(payload.snapshotToken) !== snapshot.generation) {
    return {
      ok: false,
      code: "DATA_CHANGED",
      message: "Conversation data changed while this panel was open. Reload the responses.",
    };
  }
  const result = typeof buildResponseLineageReceipt === "function"
    ? buildResponseLineageReceipt(snapshot.data, {
        messageId,
        conversationId,
        url: snapshot.url,
        source: snapshot.source,
        capturedAt: snapshot.capturedAt,
      })
    : { ok: false, code: "UNAVAILABLE", message: "Response lineage is unavailable." };
  if (!result.ok) return result;
  return {
    ok: true,
    text: result.text,
    receipt: result.receipt,
    receiptJson: result.receiptJson,
    snapshotToken: snapshot.generation,
  };
};

const sidepanelListPrompts = async () => {
  try {
    await ensurePromptLibraryLoaded();
    return {
      ok: true,
      items: promptState.items.map((item) => ({
        id: item.id,
        title: item.title,
        category: item.category,
        content: item.content,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
    };
  } catch (error) {
    return { ok: false, code: "PROMPTS_FAILED", message: error?.message || "Could not load prompts." };
  }
};

const sidepanelSavePrompt = async (payload = {}) => {
  const content = typeof payload.content === "string" ? payload.content.trim() : "";
  if (!content) {
    return { ok: false, code: "CONTENT_REQUIRED", message: "Prompt content is required." };
  }
  try {
    await ensurePromptLibraryLoaded();
    const now = Date.now();
    const item = normalizePromptItem({
      title: payload.title,
      category: payload.category,
      content,
      createdAt: now,
      updatedAt: now,
    });
    if (!item) {
      return { ok: false, code: "INVALID_PROMPT", message: "Prompt content is required." };
    }
    const nextItems = [item, ...promptState.items.filter((existing) => existing.id !== item.id)];
    await savePromptItems(nextItems);
    return { ok: true, item, items: promptState.items.slice() };
  } catch (error) {
    return { ok: false, code: "SAVE_FAILED", message: error?.message || "Could not save the prompt." };
  }
};

const sidepanelDeletePrompt = async (payload = {}) => {
  const promptId = typeof payload.id === "string" ? payload.id : "";
  if (!promptId) {
    return { ok: false, code: "ID_REQUIRED", message: "Prompt id is required." };
  }
  try {
    await ensurePromptLibraryLoaded();
    const nextItems = promptState.items.filter((item) => item.id !== promptId);
    if (nextItems.length === promptState.items.length) {
      return { ok: false, code: "NOT_FOUND", message: "Prompt was not found." };
    }
    await savePromptItems(nextItems);
    return { ok: true, items: promptState.items.slice() };
  } catch (error) {
    return { ok: false, code: "DELETE_FAILED", message: error?.message || "Could not delete the prompt." };
  }
};

const sidepanelHistorySearch = async (payload = {}) => {
  if (typeof searchConversationHistory !== "function") {
    return { ok: false, code: "UNAVAILABLE", message: "History search is unavailable." };
  }
  try {
    const result = await searchConversationHistory(payload.query, {
      cursor: payload.cursor,
      limit: payload.limit,
    });
    return { ok: true, ...result };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "HISTORY_SEARCH_FAILED",
      message: error?.message || "Could not search ChatGPT history.",
    };
  }
};

const sidepanelMessageHandlers = {
  "toolkit-sidepanel-context": async () => ({
    ok: true,
    page: {
      url: location.href,
      title: document.title,
      conversationId: getSidepanelConversationCandidates()[0] || "",
      candidates: getSidepanelConversationCandidates(),
    },
  }),
  "toolkit-sidepanel-state": (message) => getSidepanelConversationState(message),
  "toolkit-sidepanel-jump": (message) => sidepanelJumpToMessage(message),
  "toolkit-sidepanel-jump-cancel": () => {
    sidepanelCancelJump();
    return { ok: true };
  },
  "toolkit-sidepanel-search": (message) => sidepanelSearchMessages(message),
  "toolkit-sidepanel-export": (message) => sidepanelRunExport(message),
  "toolkit-sidepanel-open-export-dialog": () => sidepanelOpenExportDialog(),
  "toolkit-sidepanel-lineage-list": (message) => sidepanelLineageList(message),
  "toolkit-sidepanel-lineage-receipt": (message) => sidepanelLineageReceipt(message),
  "toolkit-sidepanel-prompts-list": () => sidepanelListPrompts(),
  "toolkit-sidepanel-prompts-save": (message) => sidepanelSavePrompt(message),
  "toolkit-sidepanel-prompts-delete": (message) => sidepanelDeletePrompt(message),
  "toolkit-sidepanel-history-search": (message) => sidepanelHistorySearch(message),
};

if (!window[TOOLKIT_SIDEPANEL_MESSAGE_PREFIX + "Installed"]) {
  window[TOOLKIT_SIDEPANEL_MESSAGE_PREFIX + "Installed"] = true;
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const type = message && typeof message.type === "string" ? message.type : "";
    const handler = sidepanelMessageHandlers[type];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(message))
      .then((result) => respond(result))
      .catch((error) => respond({
        ok: false,
        code: error?.code || "ERROR",
        message: error?.message || String(error),
      }));
    return true;
  });
}
