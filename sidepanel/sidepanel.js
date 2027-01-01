/*
 * ChatGPT Conversation Toolkit - Side panel UI
 *
 * All conversation data comes from the active ChatGPT tab's isolated content
 * script bridge. The panel never reads cookies, tokens, or page DOM directly.
 */
const createMessageView = (view = {}) => ({
  conversationId: "",
  revision: "",
  query: "",
  role: "all",
  items: [],
  total: 0,
  nextOffset: null,
  loading: false,
  error: "",
  ...view,
});

const sidepanelState = {
  activeTabId: null,
  pageUrl: "",
  pageTitle: "",
  snapshot: null,
  loadError: null,
  loading: false,
  messageView: createMessageView(),
  panel: "conversation",
  lineage: {
    targets: [],
    selectedId: "",
    snapshotToken: null,
    receiptJson: "",
  },
  prompts: [],
  history: {
    query: "",
    cursor: "",
    items: [],
  },
  edgefactory: {
    status: { acp: null, vault: null },
    tools: { acp: null, vault: null },
    attention: null,
    approval: null,
    drafts: [],
    knowledge: { query: "", selectedId: "" },
    vault: { args: "{}" },
  },
};

const SIDE_PANEL_REFRESH_DEBOUNCE_MS = 180;
const MESSAGE_SEARCH_DEBOUNCE_MS = 150;
let sidepanelRefreshTimer = null;
let messageSearchTimer = null;

const sidepanelRequestTokens = {
  conversation: 0,
  messages: 0,
  lineage: 0,
  lineageReceipt: 0,
  prompts: 0,
  promptsMutation: 0,
  history: 0,
  export: 0,
};

const $ = (id) => document.getElementById(id);

const setStatus = (element, message, tone = "") => {
  if (!element) return;
  element.textContent = message || "";
  if (tone) element.dataset.tone = tone;
  else delete element.dataset.tone;
};

const setFooter = (message) => {
  const footer = $("footerStatus");
  if (footer) footer.textContent = message || "";
};

const formatError = (result) => {
  if (!result) return "Unknown error";
  if (result.code && result.message) return `${result.code}: ${result.message}`;
  return result.message || result.code || String(result);
};

const isChatGptUrl = (value) =>
  /^https:\/\/(chatgpt\.com|chat\.openai\.com)(\/|$)/.test(String(value || ""));

const formatDate = (value) => {
  if (!value) return "";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return String(value);
  }
};

const truncateText = (value, maxLength = 300) => {
  const text = String(value || "");
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`;
};

const copyText = async (text) => {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to a temporary textarea.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  textarea.remove();
  return copied;
};

const getActiveTab = async () => {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs && tabs.length) return tabs[0];
  } catch {
    // Fall back to the focused window below.
  }
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  } catch {
    return null;
  }
};

const sendToTab = async (tabId, type, payload = {}) => {
  if (!tabId) {
    return { ok: false, code: "NO_ACTIVE_TAB", message: "Open a ChatGPT tab first." };
  }
  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      ...payload,
      type,
    });
    return response || { ok: false, code: "EMPTY_RESPONSE", message: "The ChatGPT tab did not respond." };
  } catch (error) {
    const reason = error?.message || String(error);
    return {
      ok: false,
      code: "NO_CONTENT_SCRIPT",
      message: /Receiving end does not exist|Could not establish connection/i.test(reason)
        ? "Reload the ChatGPT tab so the extension can connect."
        : reason,
    };
  }
};

const emptyLineageState = () => ({
  targets: [],
  selectedId: "",
  snapshotToken: null,
  receiptJson: "",
});

const emptyHistoryState = () => ({
  query: "",
  cursor: "",
  items: [],
});

const nextSidepanelRequest = (scope, tabId = sidepanelState.activeTabId) => ({
  scope,
  token: ++sidepanelRequestTokens[scope],
  tabId,
});

const isSidepanelRequestCurrent = (request) =>
  Boolean(request) &&
  request.token === sidepanelRequestTokens[request.scope] &&
  request.tabId === sidepanelState.activeTabId;

const invalidateSidepanelRequests = (scopes) => {
  scopes.forEach((scope) => {
    sidepanelRequestTokens[scope] += 1;
  });
};

const cancelSidepanelJump = (tabId) => {
  if (!tabId) return;
  try {
    const pending = chrome.tabs.sendMessage(tabId, {
      type: "toolkit-sidepanel-jump-cancel",
    });
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {
    // The tab may already be gone.
  }
};

const resetTabScopedState = () => {
  setConversationSnapshot(null);
  sidepanelState.loadError = null;
  sidepanelState.loading = false;
  sidepanelState.lineage = emptyLineageState();
  sidepanelState.history = emptyHistoryState();
  invalidateSidepanelRequests([
    "lineage",
    "lineageReceipt",
    "prompts",
    "promptsMutation",
    "history",
    "export",
  ]);
  const select = $("lineageSelect");
  if (select) select.replaceChildren();
  setStatus($("lineageStatus"), "");
  setStatus($("historyStatus"), "");
  setStatus($("promptStatus"), "");
  setStatus($("exportStatus"), "");
  renderHistory();
  renderLineageSelection();
};

const setConnectionNotice = (message, tone = "") => {
  const notice = $("connectionNotice");
  if (!notice) return;
  if (!message) {
    notice.hidden = true;
    notice.textContent = "";
    delete notice.dataset.tone;
    return;
  }
  notice.hidden = false;
  notice.textContent = message;
  if (tone) notice.dataset.tone = tone;
  else delete notice.dataset.tone;
};

const setPageBadge = (label, tone = "muted") => {
  const badge = $("pageBadge");
  if (!badge) return;
  badge.textContent = label;
  badge.dataset.tone = tone;
};

const updateConversationButtons = () => {
  const connected = Boolean(sidepanelState.activeTabId && isChatGptUrl(sidepanelState.pageUrl));
  const hasSnapshot = Boolean(sidepanelState.snapshot);
  const loading = sidepanelState.loading;
  const refreshButton = $("refreshConversationButton");
  if (refreshButton) refreshButton.disabled = !connected || loading;
  const exportButton = $("exportButton");
  if (exportButton) exportButton.disabled = !connected || loading || !hasSnapshot;
  const dialogButton = $("openExportDialogButton");
  if (dialogButton) dialogButton.disabled = !connected || loading;
};

const readMessageFilter = () => ({
  query: $("messageSearch")?.value.trim() || "",
  role: $("messageRoleFilter")?.value || "all",
});

const isMessageFilterActive = ({ query, role }) => Boolean(query) || role !== "all";

const cancelMessageRequests = () => {
  clearTimeout(messageSearchTimer);
  messageSearchTimer = null;
  invalidateSidepanelRequests(["messages"]);
};

// Full text stays in the ChatGPT tab: the panel holds previews for the pages it
// has shown and asks the content script to search or load the next page.
const loadMessagePage = async (append = false) => {
  const view = sidepanelState.messageView;
  const request = nextSidepanelRequest("messages");
  view.loading = true;
  view.error = "";
  renderMessages();
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-search", {
    conversationId: view.conversationId,
    query: view.query,
    role: view.role,
    offset: append ? view.nextOffset : 0,
    revision: append ? view.revision : "",
  });
  if (!isSidepanelRequestCurrent(request)) return;
  if (append && result.code === "DATA_CHANGED") {
    // Pages from two revisions cannot be joined, so start again on the new one.
    await loadMessagePage();
    return;
  }
  view.loading = false;
  if (result.ok) {
    view.items = append ? view.items.concat(result.messages) : result.messages;
    view.total = result.total;
    view.nextOffset = result.nextOffset;
    view.revision = result.revision;
  } else {
    view.error = formatError(result);
  }
  renderMessages();
};

const startMessageView = (delay = 0) => {
  cancelMessageRequests();
  const snapshot = sidepanelState.snapshot;
  const filter = readMessageFilter();
  if (!snapshot) {
    sidepanelState.messageView = createMessageView(filter);
  } else if (isMessageFilterActive(filter)) {
    sidepanelState.messageView = createMessageView({
      ...filter,
      conversationId: snapshot.conversationId,
      loading: true,
    });
    messageSearchTimer = setTimeout(() => void loadMessagePage(), delay);
  } else {
    sidepanelState.messageView = createMessageView({
      ...filter,
      conversationId: snapshot.conversationId,
      revision: snapshot.revision,
      items: snapshot.messages,
      total: snapshot.messageCount,
      nextOffset: snapshot.nextOffset,
    });
  }
  renderMessages();
};

const setConversationSnapshot = (snapshot) => {
  sidepanelState.snapshot = snapshot;
  const view = sidepanelState.messageView;
  // Background refreshes often return unchanged data; keep the loaded pages.
  if (snapshot && view.revision && view.revision === snapshot.revision &&
      view.conversationId === snapshot.conversationId) return;
  startMessageView();
};

const renderMessages = () => {
  const list = $("messageList");
  const matchCount = $("messageMatchCount");
  const showMore = $("showMoreMessagesButton");
  if (!list) return;
  list.replaceChildren();
  const snapshot = sidepanelState.snapshot;
  if (!snapshot) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No conversation messages are available yet.";
    list.appendChild(empty);
    if (matchCount) matchCount.textContent = "";
    if (showMore) showMore.hidden = true;
    return;
  }
  const view = sidepanelState.messageView;
  if (matchCount) {
    matchCount.textContent = view.loading
      ? "Loading…"
      : view.error
        ? ""
        : isMessageFilterActive(view)
          ? `${view.total} / ${snapshot.messageCount}`
          : `${view.total} messages`;
  }
  if (showMore) {
    showMore.hidden = view.nextOffset === null;
    showMore.disabled = view.loading;
  }
  if (view.error || view.items.length === 0) {
    const notice = document.createElement("p");
    notice.className = "empty-state";
    notice.textContent = view.error || (view.loading ? "Searching…" : "No messages match this filter.");
    list.appendChild(notice);
  }
  const fragment = document.createDocumentFragment();
  view.items.forEach((message) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "message-item";
    button.dataset.role = message.role || "unknown";
    button.title = "Jump to this message";
    const meta = document.createElement("span");
    meta.className = "message-meta";
    const role = document.createElement("strong");
    role.textContent = message.role === "user" ? "User" : message.role === "assistant" ? "Assistant" : message.role || "Message";
    const order = document.createElement("span");
    order.textContent = message.role === "user" && Number.isFinite(message.userOrder)
      ? `#${message.index} · turn ${message.userOrder}`
      : `#${message.index}`;
    meta.append(role, order);
    const preview = document.createElement("span");
    preview.className = "message-preview";
    preview.textContent = message.previewText || "(empty message)";
    button.append(meta, preview);
    button.addEventListener("click", async () => {
      const tabId = sidepanelState.activeTabId;
      setFooter("Locating message…");
      const result = await sendToTab(tabId, "toolkit-sidepanel-jump", {
        messageId: message.messageId,
        index: message.index,
        role: message.role,
      });
      if (sidepanelState.activeTabId !== tabId) return;
      if (result.ok) setFooter("Message located.");
      else setFooter(`Jump failed: ${formatError(result)}`);
    });
    fragment.appendChild(button);
  });
  list.appendChild(fragment);
};

const renderConversation = () => {
  const snapshot = sidepanelState.snapshot;
  const title = $("conversationTitle");
  const meta = $("conversationMeta");
  const statusBadge = $("conversationStatusBadge");
  const counts = $("conversationCounts");
  const connected = Boolean(sidepanelState.activeTabId && isChatGptUrl(sidepanelState.pageUrl));
  if (!connected) {
    if (title) title.textContent = "No ChatGPT tab detected";
    if (meta) meta.textContent = "Open a ChatGPT conversation in this window.";
    if (statusBadge) {
      statusBadge.textContent = "Not connected";
      statusBadge.dataset.tone = "warn";
    }
    if (counts) counts.textContent = "";
    renderMessages();
    updateConversationButtons();
    return;
  }
  if (!snapshot) {
    if (title) title.textContent = sidepanelState.pageTitle || "ChatGPT";
    if (meta) meta.textContent = sidepanelState.pageUrl;
    if (statusBadge) {
      statusBadge.textContent = sidepanelState.loading ? "Loading…" : sidepanelState.loadError ? "Unavailable" : "No data";
      statusBadge.dataset.tone = sidepanelState.loadError ? "error" : "muted";
    }
    if (counts) counts.textContent = "";
    renderMessages();
    updateConversationButtons();
    return;
  }
  if (title) title.textContent = snapshot.title || sidepanelState.pageTitle || "Untitled conversation";
  if (meta) meta.textContent = `Conversation ${snapshot.conversationId || "unknown"}`;
  const complete = snapshot.completeness?.complete !== false;
  const stale = snapshot.status === "stale" || snapshot.dataSource === "storage-cache";
  let badgeText = snapshot.status === "failed" ? "Failed" : complete ? "Complete branch" : "Partial branch";
  if (stale && snapshot.status !== "failed") badgeText = complete ? "Cached branch" : "Partial cache";
  if (statusBadge) {
    statusBadge.textContent = sidepanelState.loading ? "Loading…" : badgeText;
    statusBadge.dataset.tone = snapshot.status === "failed" || !complete ? "error" : stale ? "warn" : "ok";
  }
  if (counts) {
    const source = snapshot.dataSource ? ` · ${snapshot.dataSource}` : "";
    counts.textContent = `${snapshot.messageCount} messages · ${snapshot.userTurnCount} user turns${source}`;
  }
  renderMessages();
  updateConversationButtons();
};

const refreshConversation = async (options = {}) => {
  const token = ++sidepanelRequestTokens.conversation;
  const tab = await getActiveTab();
  if (token !== sidepanelRequestTokens.conversation) return;
  const tabId = tab?.id ?? null;
  const nextUrl = tab?.url || tab?.pendingUrl || "";
  const previousTabId = sidepanelState.activeTabId;
  const tabChanged = tabId !== previousTabId || nextUrl !== sidepanelState.pageUrl;
  if (tabChanged) {
    if (previousTabId && tabId !== previousTabId) cancelSidepanelJump(previousTabId);
    resetTabScopedState();
  }
  sidepanelState.activeTabId = tabId;
  sidepanelState.pageUrl = nextUrl;
  sidepanelState.pageTitle = tab?.title || "";
  if (!tab || !isChatGptUrl(sidepanelState.pageUrl)) {
    setConversationSnapshot(null);
    sidepanelState.loadError = null;
    sidepanelState.loading = false;
    setPageBadge("No ChatGPT tab", "warn");
    setConnectionNotice("", "");
    renderConversation();
    return;
  }
  const request = { scope: "conversation", token, tabId };
  setPageBadge("ChatGPT connected", "ok");
  sidepanelState.loading = true;
  updateConversationButtons();
  const result = await sendToTab(tabId, "toolkit-sidepanel-state", {
    refresh: Boolean(options.refresh),
  });
  if (!isSidepanelRequestCurrent(request)) return;
  sidepanelState.loading = false;
  if (!result.ok) {
    sidepanelState.loadError = result;
    setConversationSnapshot(null);
    setConnectionNotice(formatError(result), "error");
    renderConversation();
    return;
  }
  setConversationSnapshot(result.snapshot || null);
  sidepanelState.loadError = result.error || null;
  if (result.page) {
    sidepanelState.pageUrl = result.page.url || sidepanelState.pageUrl;
    sidepanelState.pageTitle = result.page.title || sidepanelState.pageTitle;
  }
  if (result.error) {
    setConnectionNotice(`Loaded the cached branch, but refresh failed: ${formatError(result.error)}`, "error");
  } else {
    setConnectionNotice("", "");
  }
  renderConversation();
  if (sidepanelState.panel === "lineage" && sidepanelState.lineage.targets.length === 0) {
    void loadLineage(false);
  }
};

const scheduleRefreshConversation = () => {
  clearTimeout(sidepanelRefreshTimer);
  sidepanelRefreshTimer = setTimeout(() => {
    sidepanelRefreshTimer = null;
    void refreshConversation({ refresh: false });
  }, SIDE_PANEL_REFRESH_DEBOUNCE_MS);
};

const renderLineageSelection = () => {
  const select = $("lineageSelect");
  const preview = $("lineagePreview");
  const copyResponse = $("copyLineageResponseButton");
  const copyReceipt = $("copyLineageReceiptButton");
  const receiptWrap = $("lineageReceiptWrap");
  const receipt = $("lineageReceipt");
  const target = sidepanelState.lineage.targets.find((item) => item.messageId === sidepanelState.lineage.selectedId) || null;
  if (preview) {
    preview.hidden = !target;
    preview.textContent = target ? target.preview || "" : "";
  }
  if (copyResponse) copyResponse.disabled = !target;
  if (copyReceipt) copyReceipt.disabled = !sidepanelState.lineage.receiptJson;
  if (receiptWrap) receiptWrap.hidden = !sidepanelState.lineage.receiptJson;
  if (receipt) receipt.textContent = sidepanelState.lineage.receiptJson || "";
  if (select) select.disabled = sidepanelState.lineage.targets.length === 0;
};

const loadLineage = async (force = false) => {
  const status = $("lineageStatus");
  const select = $("lineageSelect");
  const request = nextSidepanelRequest("lineage");
  invalidateSidepanelRequests(["lineageReceipt"]);
  if (!sidepanelState.activeTabId || !isChatGptUrl(sidepanelState.pageUrl)) {
    if (isSidepanelRequestCurrent(request)) {
      setStatus(status, "Open a ChatGPT conversation first.", "error");
    }
    return;
  }
  setStatus(status, "Loading assistant responses…");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-lineage-list", {
    refresh: Boolean(force),
  });
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) {
    sidepanelState.lineage = emptyLineageState();
    if (select) select.replaceChildren(new Option("No responses available", ""));
    renderLineageSelection();
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.lineage = {
    targets: Array.isArray(result.targets) ? result.targets : [],
    selectedId: result.targets?.[0]?.messageId || "",
    snapshotToken: result.snapshotToken ?? null,
    receiptJson: "",
  };
  if (select) {
    select.replaceChildren();
    if (sidepanelState.lineage.targets.length === 0) {
      select.appendChild(new Option("No complete visible assistant responses", ""));
    } else {
      sidepanelState.lineage.targets.forEach((target) => {
        const suffix = target.complete ? "" : " · not finished";
        select.appendChild(new Option(`Response ${target.order} · ${truncateText(target.preview, 86)}${suffix}`, target.messageId));
      });
      select.value = sidepanelState.lineage.selectedId;
    }
  }
  renderLineageSelection();
  setStatus(status, `${sidepanelState.lineage.targets.length} assistant responses found.`);
};

const requestLineageReceipt = async () => {
  if (!sidepanelState.lineage.selectedId) {
    return { ok: false, code: "TARGET_REQUIRED", message: "Choose a response first." };
  }
  const request = nextSidepanelRequest("lineageReceipt");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-lineage-receipt", {
    messageId: sidepanelState.lineage.selectedId,
    snapshotToken: sidepanelState.lineage.snapshotToken,
  });
  if (!isSidepanelRequestCurrent(request)) {
    return { ok: false, code: "STALE", message: "The conversation changed." };
  }
  if (!result.ok) return result;
  sidepanelState.lineage.receiptJson = result.receiptJson;
  renderLineageSelection();
  return result;
};

const copyLineageResponse = async () => {
  const status = $("lineageStatus");
  const tabId = sidepanelState.activeTabId;
  const result = await requestLineageReceipt();
  if (sidepanelState.activeTabId !== tabId || result.code === "STALE") return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  const copied = await copyText(result.text);
  if (!copied) {
    setStatus(status, "Clipboard copy failed. Nothing was copied.", "error");
    return;
  }
  const digest = result.receipt?.selectedResponse?.textDigest || "";
  setStatus(status, `Copied ${result.text.length} characters from message ${result.receipt?.turn?.messageId || ""}. Digest ${digest}.`, "ok");
};

const copyLineageReceipt = async () => {
  const status = $("lineageStatus");
  const tabId = sidepanelState.activeTabId;
  const result = sidepanelState.lineage.receiptJson
    ? { ok: true, receiptJson: sidepanelState.lineage.receiptJson }
    : await requestLineageReceipt();
  if (sidepanelState.activeTabId !== tabId || result.code === "STALE") return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  const copied = await copyText(result.receiptJson);
  if (!copied) {
    setStatus(status, "Clipboard copy failed. Nothing was copied.", "error");
    return;
  }
  setStatus(status, "Copied the lineage receipt JSON.", "ok");
};

const renderPrompts = () => {
  const list = $("promptList");
  if (!list) return;
  list.replaceChildren();
  const query = $("promptSearch")?.value.trim().toLowerCase() || "";
  const items = sidepanelState.prompts.filter((item) => {
    if (!query) return true;
    return `${item.title} ${item.category} ${item.content}`.toLowerCase().includes(query);
  });
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = query ? "No prompts match this search." : "No prompts saved yet.";
    list.appendChild(empty);
    return;
  }
  items.forEach((item) => {
    const card = document.createElement("article");
    card.className = "prompt-item";
    const head = document.createElement("div");
    head.className = "prompt-item-head";
    const title = document.createElement("span");
    title.className = "prompt-title";
    title.textContent = item.title;
    const category = document.createElement("span");
    category.className = "badge";
    category.textContent = item.category || "Uncategorized";
    head.append(title, category);
    const content = document.createElement("div");
    content.className = "prompt-content";
    content.textContent = item.content;
    const actions = document.createElement("div");
    actions.className = "prompt-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      const copied = await copyText(item.content);
      setStatus($("promptStatus"), copied ? `Copied prompt: ${item.title}` : "Clipboard copy failed.", copied ? "ok" : "error");
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Delete";
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Delete prompt “${item.title}”?`)) return;
      const request = nextSidepanelRequest("promptsMutation");
      const result = await sendToTab(request.tabId, "toolkit-sidepanel-prompts-delete", {
        id: item.id,
      });
      if (!isSidepanelRequestCurrent(request)) return;
      if (!result.ok) {
        setStatus($("promptStatus"), formatError(result), "error");
        return;
      }
      sidepanelState.prompts = result.items || [];
      renderPrompts();
      setStatus($("promptStatus"), "Prompt deleted.", "ok");
    });
    actions.append(copy, remove);
    card.append(head, content, actions);
    list.appendChild(card);
  });
};

const loadPrompts = async () => {
  const status = $("promptStatus");
  const request = nextSidepanelRequest("prompts");
  if (!sidepanelState.activeTabId || !isChatGptUrl(sidepanelState.pageUrl)) {
    if (isSidepanelRequestCurrent(request)) {
      setStatus(status, "Open a ChatGPT conversation first.", "error");
    }
    return;
  }
  setStatus(status, "Loading prompts…");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-prompts-list");
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.prompts = result.items || [];
  renderPrompts();
  setStatus(status, `${sidepanelState.prompts.length} prompts available.`);
};

const addPrompt = async (event) => {
  event.preventDefault();
  const status = $("promptStatus");
  const content = $("promptContent")?.value || "";
  if (!content.trim()) {
    setStatus(status, "Prompt content is required.", "error");
    return;
  }
  const request = nextSidepanelRequest("promptsMutation");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-prompts-save", {
    title: $("promptTitle")?.value || "",
    category: $("promptCategory")?.value || "",
    content,
  });
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.prompts = result.items || [];
  if ($("promptTitle")) $("promptTitle").value = "";
  if ($("promptCategory")) $("promptCategory").value = "";
  if ($("promptContent")) $("promptContent").value = "";
  renderPrompts();
  setStatus(status, "Prompt added.", "ok");
};

const renderHistory = () => {
  const list = $("historyList");
  if (!list) return;
  list.replaceChildren();
  const items = sidepanelState.history.items;
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = sidepanelState.history.query ? "No results yet." : "Search your ChatGPT history above.";
    list.appendChild(empty);
  } else {
    items.forEach((item) => {
      const card = document.createElement("article");
      card.className = "history-item";
      const head = document.createElement("div");
      head.className = "history-item-head";
      const title = document.createElement("span");
      title.className = "history-title";
      title.textContent = item.title || "Untitled conversation";
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "Open";
      open.addEventListener("click", () => {
        void chrome.tabs.create({ url: `https://chatgpt.com/c/${encodeURIComponent(item.conversationId)}` });
      });
      head.append(title, open);
      card.appendChild(head);
      if (item.snippet) {
        const snippet = document.createElement("div");
        snippet.className = "history-snippet";
        snippet.textContent = item.snippet;
        card.appendChild(snippet);
      }
      if (item.updatedAt) {
        const time = document.createElement("span");
        time.className = "muted small";
        time.textContent = formatDate(item.updatedAt);
        card.appendChild(time);
      }
      list.appendChild(card);
    });
  }
  const more = $("historyMoreButton");
  if (more) more.hidden = !sidepanelState.history.cursor;
};

const searchHistory = async (event) => {
  event?.preventDefault();
  const status = $("historyStatus");
  const query = $("historyQuery")?.value.trim() || "";
  if (!query) {
    setStatus(status, "Enter a history search query.", "error");
    return;
  }
  const request = nextSidepanelRequest("history");
  if (!sidepanelState.activeTabId || !isChatGptUrl(sidepanelState.pageUrl)) {
    if (isSidepanelRequestCurrent(request)) {
      setStatus(status, "Open a ChatGPT tab first; history search uses the signed-in page.", "error");
    }
    return;
  }
  setStatus(status, "Searching ChatGPT history…");
  sidepanelState.history = { query, cursor: "", items: [] };
  renderHistory();
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-history-search", { query });
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.history = {
    query,
    cursor: result.cursor || "",
    items: Array.isArray(result.items) ? result.items : [],
  };
  renderHistory();
  setStatus(status, `${sidepanelState.history.items.length} results.`);
};

const loadMoreHistory = async () => {
  const status = $("historyStatus");
  if (!sidepanelState.history.cursor) return;
  const request = nextSidepanelRequest("history");
  const query = sidepanelState.history.query;
  const cursor = sidepanelState.history.cursor;
  setStatus(status, "Loading more results…");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-history-search", {
    query,
    cursor,
  });
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.history.cursor = result.cursor || "";
  sidepanelState.history.items = sidepanelState.history.items.concat(
    Array.isArray(result.items) ? result.items : [],
  );
  renderHistory();
  setStatus(status, `${sidepanelState.history.items.length} results.`);
};

const switchPanel = (panel) => {
  sidepanelState.panel = panel;
  document.querySelectorAll(".tab").forEach((tab) => {
    const active = tab.dataset.panel === panel;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".panel").forEach((section) => {
    const active = section.dataset.panel === panel;
    section.classList.toggle("is-active", active);
    section.hidden = !active;
  });
  if (panel === "lineage" && sidepanelState.lineage.targets.length === 0) {
    void loadLineage(false);
  }
  if (panel === "prompts" && sidepanelState.prompts.length === 0) {
    void loadPrompts();
  }
  if (panel === "edgefactory") {
    updateEdgeCaptureSourcePreview();
    void refreshEdgeFactoryStatus();
    void loadEdgeCaptureDrafts();
    renderEdgeKnowledge();
    renderEdgeVaultRead();
  }
};

const runExport = async () => {
  const status = $("exportStatus");
  if (!sidepanelState.activeTabId || !isChatGptUrl(sidepanelState.pageUrl)) {
    setStatus(status, "Open a ChatGPT conversation first.", "error");
    return;
  }
  const format = $("exportFormat")?.value || "json";
  const roleFilter = $("exportRole")?.value || "all";
  const includeImages = Boolean($("exportImages")?.checked);
  const button = $("exportButton");
  const request = nextSidepanelRequest("export");
  if (button) button.disabled = true;
  setStatus(status, "Preparing export…");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-export", {
    format,
    roleFilter,
    includeImages,
  });
  if (!isSidepanelRequestCurrent(request)) {
    updateConversationButtons();
    return;
  }
  if (button) button.disabled = false;
  if (!result.ok) {
    setStatus(status, formatError(result), "error");
    return;
  }
  setStatus(status, `Export started: ${result.messageCount} messages (${result.format}). Check downloads.`, "ok");
};

const openExportDialog = async () => {
  const status = $("exportStatus");
  const request = nextSidepanelRequest("export");
  const result = await sendToTab(request.tabId, "toolkit-sidepanel-open-export-dialog");
  if (!isSidepanelRequestCurrent(request)) return;
  if (!result.ok) setStatus(status, formatError(result), "error");
  else setStatus(status, "Opened the full export dialog in the ChatGPT tab.", "ok");
};

const sendToBackground = async (type, payload = {}) => {
  if (!chrome.runtime?.sendMessage) {
    return { ok: false, code: "NO_BACKGROUND", message: "Extension background is unavailable." };
  }
  try {
    const response = await chrome.runtime.sendMessage({ ...payload, type });
    return response || { ok: false, code: "EMPTY_RESPONSE", message: "The extension background did not respond." };
  } catch (error) {
    return { ok: false, code: "BACKGROUND_ERROR", message: error?.message || String(error) };
  }
};

const EDGE_HOST_ORIGINS = {
  acp: ["https://approval-mcp-acp-staging.thinking.systems/*"],
  vault: ["https://node.thinking.systems/*"],
};

const edgeSetBadge = (id, text, tone = "muted") => {
  const badge = $(id);
  if (!badge) return;
  badge.textContent = text;
  badge.dataset.tone = tone;
};

const renderEdgeFactoryConnections = () => {
  const renderService = (service, ids) => {
    const status = sidepanelState.edgefactory.status[service];
    const badge = $(ids.badge);
    const detail = $(ids.detail);
    const connect = $(ids.connect);
    const disconnect = $(ids.disconnect);
    const tools = $(ids.tools);
    if (!status) {
      edgeSetBadge(ids.badge, "Not checked");
      if (detail) detail.textContent = "Open EdgeFactory to check connection status.";
      if (connect) connect.hidden = false;
      if (disconnect) disconnect.hidden = true;
      if (tools) tools.hidden = true;
      return;
    }
    const connected = Boolean(status.connected);
    edgeSetBadge(ids.badge, connected ? "Connected" : "Not connected", connected ? "ok" : "muted");
    if (detail) {
      const parts = [status.label, status.mcpUrl, `scopes: ${(status.scopes || []).join(", ")}`];
      if (status.clientId) parts.push(`OAuth client: ${status.clientId}`);
      parts.push("tokens live in background IndexedDB; authority_effect: NONE");
      detail.textContent = parts.join(" · ");
    }
    if (connect) connect.hidden = connected;
    if (disconnect) disconnect.hidden = !connected;
    if (tools) tools.hidden = !connected;
  };
  renderService("acp", {
    badge: "edgeAcpBadge",
    detail: "edgeAcpDetail",
    connect: "edgeAcpConnectButton",
    disconnect: "edgeAcpDisconnectButton",
    tools: "edgeAcpToolsButton",
  });
  renderService("vault", {
    badge: "edgeVaultBadge",
    detail: "edgeVaultDetail",
    connect: "edgeVaultConnectButton",
    disconnect: "edgeVaultDisconnectButton",
    tools: "edgeVaultToolsButton",
  });
  const copy = $("edgeCopyClientButton");
  if (copy) copy.hidden = !sidepanelState.edgefactory.status.acp?.clientId;
};

const refreshEdgeFactoryStatus = async () => {
  const result = await sendToBackground("toolkit-edgefactory-status");
  if (!result.ok) {
    setStatus($("edgeAcpStatus"), formatError(result), "error");
    return result;
  }
  sidepanelState.edgefactory.status = {
    acp: result.services?.acp || null,
    vault: result.services?.vault || null,
  };
  for (const service of ["acp", "vault"]) {
    const tools = result.services?.[service]?.tools;
    if (Array.isArray(tools)) sidepanelState.edgefactory.tools[service] = tools;
  }
  renderEdgeFactoryConnections();
  renderEdgeVaultRead();
  return result;
};

const requestEdgeFactoryHostPermission = async (service) => {
  const origins = EDGE_HOST_ORIGINS[service];
  if (!origins || !origins.length) return true;
  if (typeof chrome === "undefined" || !chrome.permissions?.request) return true;
  try {
    return await chrome.permissions.request({ origins });
  } catch {
    return false;
  }
};

const connectEdgeFactoryService = async (service) => {
  const statusEl = $(service === "acp" ? "edgeAcpStatus" : "edgeVaultStatus");
  setStatus(statusEl, "Requesting host permission and starting OAuth sign-in…");
  const granted = await requestEdgeFactoryHostPermission(service);
  if (!granted) {
    setStatus(statusEl, "Host permission was not granted for this MCP endpoint.", "error");
    return;
  }
  const result = await sendToBackground("toolkit-edgefactory-connect", { service });
  await refreshEdgeFactoryStatus();
  if (!result.ok) {
    const clientHint = result.clientId ? ` Client ID: ${result.clientId}` : "";
    setStatus(statusEl, `${formatError(result)}${clientHint}`, "error");
    return;
  }
  if (Array.isArray(result.tools)) sidepanelState.edgefactory.tools[service] = result.tools;
  renderEdgeVaultRead();
  const suffix = service === "acp" ? "ACP connected." : "Document Vault connected.";
  setStatus(statusEl, `${suffix} authority_effect: NONE`, "ok");
};

const disconnectEdgeFactoryService = async (service) => {
  const statusEl = $(service === "acp" ? "edgeAcpStatus" : "edgeVaultStatus");
  const result = await sendToBackground("toolkit-edgefactory-disconnect", { service });
  sidepanelState.edgefactory.tools[service] = null;
  await refreshEdgeFactoryStatus();
  if (!result.ok) {
    setStatus(statusEl, formatError(result), "error");
    return;
  }
  setStatus(statusEl, "Disconnected; tokens removed from the background store.", "ok");
};

const checkEdgeFactoryTools = async (service) => {
  const statusEl = $(service === "acp" ? "edgeAcpStatus" : "edgeVaultStatus");
  setStatus(statusEl, "Inspecting live tools/list…");
  const result = await sendToBackground("toolkit-edgefactory-tools", { service, refresh: true });
  if (!result.ok) {
    setStatus(statusEl, formatError(result), "error");
    return;
  }
  sidepanelState.edgefactory.tools[service] = Array.isArray(result.tools) ? result.tools : [];
  renderEdgeVaultRead();
  setStatus(statusEl, `${sidepanelState.edgefactory.tools[service].length} tools advertised.`, "ok");
};

const appendEdgeKeyValue = (container, label, value) => {
  const dl = container;
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = typeof value === "string" ? value : JSON.stringify(value ?? null);
  dl.append(dt, dd);
};

const createEdgeSection = (title) => {
  const section = document.createElement("div");
  section.className = "edge-section";
  const heading = document.createElement("h3");
  heading.textContent = title;
  const body = document.createElement("div");
  section.append(heading, body);
  return { section, body };
};

const renderEdgeAttention = () => {
  const container = $("edgeAttentionContent");
  if (!container) return;
  container.replaceChildren();
  const projection = sidepanelState.edgefactory.attention;
  if (!projection || !projection.data) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Connect ACP and refresh to project Attention.";
    container.appendChild(empty);
    return;
  }
  const data = projection.data;
  const now = data.now || {};
  const overview = createEdgeSection("Now · authority_effect: NONE");
  const dl = document.createElement("dl");
  dl.className = "edge-kv";
  const focus = now.focus;
  appendEdgeKeyValue(dl, "Focus", focus ? `${focus.name || focus.id || "Unnamed"} (${focus.status || "unknown"})` : "None");
  const capacity = now.capacity;
  appendEdgeKeyValue(
    dl,
    "Capacity",
    capacity
      ? `today ${capacity.today_hours ?? "?"}h · week ${capacity.week_hours ?? "?"}h · energy ${capacity.energy ?? "?"}`
      : "Not declared",
  );
  appendEdgeKeyValue(dl, "Remaining hours", now.remaining_hours ?? "unknown");
  appendEdgeKeyValue(dl, "Over-allocation", now.over_allocation ? JSON.stringify(now.over_allocation) : "none reported");
  appendEdgeKeyValue(dl, "Safe deferrals", Array.isArray(now.safe_deferrals) ? now.safe_deferrals.length : "0");
  overview.body.appendChild(dl);
  container.appendChild(overview.section);

  const decisions = Array.isArray(data.decisions) ? data.decisions : [];
  const decisionSection = createEdgeSection(`Decision cards (${decisions.length})`);
  if (!decisions.length) {
    const empty = document.createElement("p");
    empty.className = "edge-muted-block";
    empty.textContent = "No decision cards returned.";
    decisionSection.body.appendChild(empty);
  }
  decisions.forEach((decision) => {
    const card = document.createElement("div");
    card.className = "edge-item";
    const title = document.createElement("span");
    title.className = "edge-item-title";
    title.textContent = decision.title || decision.decision_key || decision.id || "Decision";
    const meta = document.createElement("span");
    meta.className = "edge-item-meta";
    const reasons = Array.isArray(decision.ordering_reasons) ? decision.ordering_reasons.join("; ") : "";
    meta.textContent = `priority ${decision.priority_rank ?? "?"} · ${decision.status || "unknown"}${reasons ? ` · ${reasons}` : ""}`;
    card.append(title, meta);
    decisionSection.body.appendChild(card);
  });
  container.appendChild(decisionSection.section);

  const work = Array.isArray(data.work) ? data.work : [];
  const workSection = createEdgeSection(`Work rows (${work.length})`);
  if (!work.length) {
    const empty = document.createElement("p");
    empty.className = "edge-muted-block";
    empty.textContent = "No work rows returned.";
    workSection.body.appendChild(empty);
  }
  work.forEach((row) => {
    const card = document.createElement("div");
    card.className = "edge-item";
    const title = document.createElement("span");
    title.className = "edge-item-title";
    title.textContent = `${row.name || row.project_id || "Project"} · ${row.status || "unknown"}`;
    const meta = document.createElement("span");
    meta.className = "edge-item-meta";
    meta.textContent = `direct ${row.direct_minutes ?? "?"}m · focus-eq ${row.focus_equivalent_minutes ?? "?"}m · overhead ${row.attention_overhead_minutes ?? "?"}m · switches ${row.context_switches ?? "?"} · ${row.confidence || "Confidence: unstated"}`;
    card.append(title, meta);
    workSection.body.appendChild(card);
  });
  container.appendChild(workSection.section);
};

const loadEdgeAttention = async () => {
  const status = $("edgeAttentionStatus");
  setStatus(status, "Loading Attention projection…");
  const result = await sendToBackground("toolkit-edgefactory-attention");
  if (!result.ok) {
    sidepanelState.edgefactory.attention = null;
    renderEdgeAttention();
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.edgefactory.attention = result.projection || null;
  renderEdgeAttention();
  setStatus(status, "Projection refreshed · authority_effect: NONE · read-only.", "ok");
};

const renderEdgeApprovalResult = () => {
  const result = $("edgeApprovalResult");
  const deepLinkButton = $("edgeApprovalDeepLinkButton");
  if (!result) return;
  const approval = sidepanelState.edgefactory.approval;
  result.replaceChildren();
  if (!approval?.projection) {
    result.hidden = true;
    if (deepLinkButton) deepLinkButton.hidden = true;
    return;
  }
  result.hidden = false;
  if (deepLinkButton) deepLinkButton.hidden = !approval.deepLink;
  const meta = document.createElement("p");
  meta.className = "muted small";
  meta.textContent = `request_id: ${approval.projection.request_id} · proposal_revision: ${approval.projection.proposal_revision} · authority_effect: NONE · read-only`;
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(approval.projection.data, null, 2);
  result.append(meta, pre);
};

const lookupEdgeApproval = async () => {
  const status = $("edgeApprovalStatus");
  const requestId = $("edgeApprovalRequestId")?.value.trim() || "";
  const proposalRevision = $("edgeApprovalRevision")?.value.trim() || "";
  if (!requestId || !proposalRevision) {
    setStatus(status, "Enter request_id and proposal_revision.", "error");
    return;
  }
  setStatus(status, "Reading exact approval receipt…");
  const result = await sendToBackground("toolkit-edgefactory-approval", { requestId, proposalRevision });
  if (!result.ok) {
    sidepanelState.edgefactory.approval = null;
    renderEdgeApprovalResult();
    setStatus(status, formatError(result), "error");
    return;
  }
  sidepanelState.edgefactory.approval = result;
  renderEdgeApprovalResult();
  setStatus(status, "Exact approval read returned · authority_effect: NONE.", "ok");
};

const openEdgeApprovalDeepLink = () => {
  const url = sidepanelState.edgefactory.approval?.deepLink;
  if (!url) return;
  if (typeof chrome !== "undefined" && chrome.tabs?.create) {
    void chrome.tabs.create({ url });
    return;
  }
  window.open(url, "_blank", "noopener");
};

const addEdgeSourceField = (source, key, value, maxLength) => {
  if (typeof value !== "string" || !value || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) return;
  source[key] = value;
};

const getEdgeCaptureSource = () => {
  const attach = $("edgeCaptureAttachContext")?.checked;
  if (!attach) return {};
  const source = {};
  const snapshot = sidepanelState.snapshot;
  addEdgeSourceField(source, "url", sidepanelState.pageUrl, 2048);
  addEdgeSourceField(source, "conversationId", snapshot?.conversationId, 256);
  const selected = sidepanelState.lineage.targets.find((item) => item.messageId === sidepanelState.lineage.selectedId);
  addEdgeSourceField(source, "messageId", selected?.messageId, 256);
  try {
    const receipt = sidepanelState.lineage.receiptJson ? JSON.parse(sidepanelState.lineage.receiptJson) : null;
    addEdgeSourceField(source, "receiptDigest", receipt?.selectedResponse?.textDigest || receipt?.receiptDigest, 128);
  } catch {
    // No usable lineage receipt; omit the optional digest.
  }
  if (Object.keys(source).length) source.channel = "chatgpt-sidepanel";
  return source;
};

const updateEdgeCaptureSourcePreview = () => {
  const preview = $("edgeCaptureSourcePreview");
  if (!preview) return;
  const source = getEdgeCaptureSource();
  preview.textContent = Object.keys(source).length
    ? `Provenance: ${JSON.stringify(source)}`
    : "No ChatGPT source context attached.";
};

const renderEdgeCaptureDrafts = () => {
  const list = $("edgeCaptureDrafts");
  if (!list) return;
  list.replaceChildren();
  const drafts = sidepanelState.edgefactory.drafts;
  if (!drafts.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No local capture drafts.";
    list.appendChild(empty);
    return;
  }
  drafts.forEach((draft) => {
    const card = document.createElement("article");
    card.className = "edge-item";
    const title = document.createElement("span");
    title.className = "edge-item-title";
    title.textContent = truncateText(draft.text, 140) || "(empty)";
    const meta = document.createElement("span");
    meta.className = "edge-item-meta";
    meta.textContent = `local draft · ${draft.sensitivity || "Normal"} · id ${draft.id || "unknown"}${Object.keys(draft.source || {}).length ? ` · source ${JSON.stringify(draft.source)}` : ""}`;
    const actions = document.createElement("div");
    actions.className = "button-row";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "secondary";
    retry.textContent = "Retry with ACP";
    retry.addEventListener("click", () => void retryEdgeDraft(draft.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Delete draft";
    remove.addEventListener("click", () => void deleteEdgeDraft(draft.id));
    actions.append(retry, remove);
    card.append(title, meta, actions);
    list.appendChild(card);
  });
};

const loadEdgeCaptureDrafts = async () => {
  const result = await sendToBackground("toolkit-edgefactory-capture-drafts");
  if (!result.ok) {
    sidepanelState.edgefactory.drafts = [];
    renderEdgeCaptureDrafts();
    return;
  }
  sidepanelState.edgefactory.drafts = Array.isArray(result.drafts) ? result.drafts : [];
  renderEdgeCaptureDrafts();
};

const submitEdgeCapture = async (event) => {
  event.preventDefault();
  const status = $("edgeCaptureStatus");
  const text = $("edgeCaptureText")?.value || "";
  if (!text.trim()) {
    setStatus(status, "Capture text is required.", "error");
    return;
  }
  const sensitivity = $("edgeCaptureSensitivity")?.value || "Normal";
  const source = getEdgeCaptureSource();
  setStatus(status, "Proposing capture…");
  const result = await sendToBackground("toolkit-edgefactory-capture", { text, sensitivity, source });
  if (!result.ok) {
    const note = result.draftStored ? " Kept as a local draft." : "";
    setStatus(status, `${formatError(result)}${note}`, "error");
    await loadEdgeCaptureDrafts();
    return;
  }
  await loadEdgeCaptureDrafts();
  if (result.stored === "local-draft") {
    setStatus(status, `Saved as local draft (not sent to ACP): ${result.message || result.reason || ""}`.trim(), "warn");
    return;
  }
  const id = result.data?.id || result.projection?.client_capture_id || "";
  const replay = result.data?.idempotentReplay ? " · idempotent replay" : "";
  setStatus(status, `Capture proposed: ${id}${replay} · authority_effect: NONE · routed: false.`, "ok");
  if ($("edgeCaptureText")) $("edgeCaptureText").value = "";
};

const deleteEdgeDraft = async (id) => {
  const result = await sendToBackground("toolkit-edgefactory-capture-delete", { id });
  if (result.ok) {
    sidepanelState.edgefactory.drafts = Array.isArray(result.drafts) ? result.drafts : [];
    renderEdgeCaptureDrafts();
    setStatus($("edgeCaptureStatus"), "Local draft deleted.", "ok");
  } else {
    setStatus($("edgeCaptureStatus"), formatError(result), "error");
  }
};

const retryEdgeDraft = async (id) => {
  const status = $("edgeCaptureStatus");
  setStatus(status, "Retrying local draft with ACP…");
  const result = await sendToBackground("toolkit-edgefactory-capture-retry", { id });
  if (!result.ok) {
    setStatus(status, result.draftStored ? `${formatError(result)} Local draft kept.` : formatError(result), "error");
    await loadEdgeCaptureDrafts();
    return;
  }
  await loadEdgeCaptureDrafts();
  if (result.stored === "local-draft") {
    setStatus(status, `Still local only: ${result.message || result.reason || "capture contract unavailable"}.`, "warn");
    return;
  }
  setStatus(status, `Capture proposed: ${result.data?.id || ""} · authority_effect: NONE.`, "ok");
};

const getEdgeKnowledge = () =>
  typeof EdgeFactoryKnowledge !== "undefined" ? EdgeFactoryKnowledge : null;

const renderEdgeKnowledgeDetail = () => {
  const detail = $("edgeKnowledgeDetail");
  if (!detail) return;
  const knowledge = getEdgeKnowledge();
  const record = knowledge?.resolve(sidepanelState.edgefactory.knowledge.selectedId);
  detail.replaceChildren();
  if (!record) {
    detail.hidden = true;
    return;
  }
  detail.hidden = false;
  const dl = document.createElement("dl");
  dl.className = "edge-kv";
  appendEdgeKeyValue(dl, "knowledge_id", record.knowledge_id);
  appendEdgeKeyValue(dl, "title", record.title);
  appendEdgeKeyValue(dl, "authority_effect", record.authority_effect || "NONE");
  appendEdgeKeyValue(dl, "source", `${record.source_repository} · ${record.source_path}`);
  appendEdgeKeyValue(dl, "source_revision", record.source_revision);
  appendEdgeKeyValue(dl, "source_mutability", record.source_mutability || "unknown");
  appendEdgeKeyValue(dl, "mutable_claim_policy", record.mutable_claim_policy || "unknown");
  if (record.source_ref) appendEdgeKeyValue(dl, "source_ref", record.source_ref);
  if (record.integration_state) appendEdgeKeyValue(dl, "integration_state", record.integration_state);
  const url = knowledge.sourceUrl(record);
  appendEdgeKeyValue(dl, "pinned source URL", url);
  detail.appendChild(dl);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "secondary";
  open.textContent = "Open pinned source";
  open.addEventListener("click", () => {
    if (typeof chrome !== "undefined" && chrome.tabs?.create) void chrome.tabs.create({ url });
    else window.open(url, "_blank", "noopener");
  });
  detail.appendChild(open);
};

const renderEdgeKnowledgeList = () => {
  const list = $("edgeKnowledgeList");
  if (!list) return;
  list.replaceChildren();
  const knowledge = getEdgeKnowledge();
  const records = knowledge ? knowledge.search(sidepanelState.edgefactory.knowledge.query) : [];
  if (!records.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No knowledge records match this search.";
    list.appendChild(empty);
    return;
  }
  if (!sidepanelState.edgefactory.knowledge.selectedId || !records.some((record) => record.knowledge_id === sidepanelState.edgefactory.knowledge.selectedId)) {
    sidepanelState.edgefactory.knowledge.selectedId = records[0].knowledge_id;
  }
  records.forEach((record) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `edge-item${record.knowledge_id === sidepanelState.edgefactory.knowledge.selectedId ? " is-active" : ""}`;
    const title = document.createElement("span");
    title.className = "edge-item-title";
    title.textContent = record.title || record.knowledge_id;
    const meta = document.createElement("span");
    meta.className = "edge-item-meta";
    meta.textContent = `${record.knowledge_id} · ${record.source_repository}@${String(record.source_revision || "").slice(0, 12)} · authority_effect: NONE`;
    button.append(title, meta);
    button.addEventListener("click", () => {
      sidepanelState.edgefactory.knowledge.selectedId = record.knowledge_id;
      renderEdgeKnowledgeList();
      renderEdgeKnowledgeDetail();
    });
    list.appendChild(button);
  });
};

const renderEdgeKnowledge = () => {
  const snapshotEl = $("edgeKnowledgeSnapshot");
  const knowledge = getEdgeKnowledge();
  if (snapshotEl) {
    snapshotEl.textContent = knowledge
      ? `Snapshot ${knowledge.index.snapshot.repository}@${String(knowledge.index.snapshot.revision).slice(0, 12)} · ${knowledge.records.length} records · determined ${knowledge.index.snapshot.captured_at} · authority_effect: NONE`
      : "Bundled knowledge index unavailable.";
  }
  if (knowledge && knowledge.records.length && !sidepanelState.edgefactory.knowledge.selectedId) {
    sidepanelState.edgefactory.knowledge.selectedId = knowledge.records[0].knowledge_id;
  }
  renderEdgeKnowledgeList();
  renderEdgeKnowledgeDetail();
};

const renderEdgeVaultRead = () => {
  const badge = $("edgeVaultReadBadge");
  const schema = $("edgeVaultReadSchema");
  const button = $("edgeVaultReadButton");
  const select = $("edgeVaultToolSelect");
  if (!badge || !schema || !button) return;
  const setDisabled = (value) => {
    button.disabled = value;
    if (select) select.disabled = value;
  };
  const connected = Boolean(sidepanelState.edgefactory.status.vault?.connected);
  const tools = sidepanelState.edgefactory.tools.vault;
  if (!connected) {
    edgeSetBadge("edgeVaultReadBadge", "UNKNOWN", "warn");
    schema.textContent = "Connect Document Vault first. Read-only tools remain UNKNOWN until live tools/list confirms them.";
    if (select) select.replaceChildren();
    setDisabled(true);
    return;
  }
  if (!Array.isArray(tools)) {
    edgeSetBadge("edgeVaultReadBadge", "UNKNOWN", "warn");
    schema.textContent = "Connection exists but tools/list has not been inspected yet.";
    if (select) select.replaceChildren();
    setDisabled(true);
    return;
  }
  const readOnlyTools = tools.filter((entry) => entry.annotations?.readOnlyHint === true);
  if (!readOnlyTools.length) {
    edgeSetBadge("edgeVaultReadBadge", "UNKNOWN", "warn");
    schema.textContent = `No read-only tools are advertised by live tools/list. Available tools: ${tools.map((entry) => entry.name).join(", ") || "none"}.`;
    if (select) select.replaceChildren();
    setDisabled(true);
    return;
  }
  if (select) {
    const previous = select.value;
    select.replaceChildren();
    readOnlyTools.forEach((tool) => {
      select.appendChild(new Option(tool.name, tool.name));
    });
    if (readOnlyTools.some((tool) => tool.name === previous)) select.value = previous;
  }
  const selectedName = select?.value || readOnlyTools[0].name;
  const selected = readOnlyTools.find((entry) => entry.name === selectedName) || readOnlyTools[0];
  edgeSetBadge("edgeVaultReadBadge", `${readOnlyTools.length} read-only tool(s)`, "ok");
  schema.textContent = `Selected ${selected.name} · live-vault-read · authority_effect: NONE · schema: ${JSON.stringify(selected.inputSchema || {}, null, 2)}`;
  setDisabled(false);
};

const runEdgeVaultRead = async () => {
  const status = $("edgeVaultReadStatus");
  const resultEl = $("edgeVaultReadResult");
  const tool = $("edgeVaultToolSelect")?.value || "";
  if (!tool) {
    setStatus(status, "Select an advertised read-only vault tool first.", "error");
    return;
  }
  const raw = $("edgeVaultArgs")?.value.trim() || "{}";
  let args;
  try {
    args = JSON.parse(raw);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Arguments must be a JSON object.");
  } catch (error) {
    setStatus(status, `Invalid vault tool arguments: ${error.message}`, "error");
    return;
  }
  setStatus(status, `Running ${tool}…`);
  const result = await sendToBackground("toolkit-edgefactory-vault-read", { tool, args });
  if (!result.ok) {
    if (resultEl) resultEl.hidden = true;
    setStatus(status, formatError(result), "error");
    return;
  }
  if (resultEl) {
    resultEl.hidden = false;
    resultEl.textContent = JSON.stringify(result.projection?.data ?? result.projection, null, 2);
  }
  setStatus(status, `${tool} returned · source: live-vault-read · authority_effect: NONE.`, "ok");
};

const bindEvents = () => {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchPanel(tab.dataset.panel));
  });
  $("refreshConversationButton")?.addEventListener("click", () => void refreshConversation({ refresh: true }));
  $("messageSearch")?.addEventListener("input", () => startMessageView(MESSAGE_SEARCH_DEBOUNCE_MS));
  $("messageRoleFilter")?.addEventListener("change", () => startMessageView());
  $("showMoreMessagesButton")?.addEventListener("click", () => void loadMessagePage(true));
  $("exportButton")?.addEventListener("click", () => void runExport());
  $("openExportDialogButton")?.addEventListener("click", () => void openExportDialog());
  $("refreshLineageButton")?.addEventListener("click", () => void loadLineage(true));
  $("lineageSelect")?.addEventListener("change", (event) => {
    invalidateSidepanelRequests(["lineageReceipt"]);
    sidepanelState.lineage.selectedId = event.target.value || "";
    sidepanelState.lineage.receiptJson = "";
    setStatus($("lineageStatus"), "");
    renderLineageSelection();
  });
  $("copyLineageResponseButton")?.addEventListener("click", () => void copyLineageResponse());
  $("copyLineageReceiptButton")?.addEventListener("click", () => void copyLineageReceipt());
  $("refreshPromptsButton")?.addEventListener("click", () => void loadPrompts());
  $("promptSearch")?.addEventListener("input", () => renderPrompts());
  $("addPromptForm")?.addEventListener("submit", (event) => void addPrompt(event));
  $("historySearchForm")?.addEventListener("submit", (event) => void searchHistory(event));
  $("historyMoreButton")?.addEventListener("click", () => void loadMoreHistory());
  $("edgeRefreshStatusButton")?.addEventListener("click", () => void refreshEdgeFactoryStatus());
  $("edgeAcpConnectButton")?.addEventListener("click", () => void connectEdgeFactoryService("acp"));
  $("edgeAcpDisconnectButton")?.addEventListener("click", () => void disconnectEdgeFactoryService("acp"));
  $("edgeAcpToolsButton")?.addEventListener("click", () => void checkEdgeFactoryTools("acp"));
  $("edgeVaultConnectButton")?.addEventListener("click", () => void connectEdgeFactoryService("vault"));
  $("edgeVaultDisconnectButton")?.addEventListener("click", () => void disconnectEdgeFactoryService("vault"));
  $("edgeVaultToolsButton")?.addEventListener("click", () => void checkEdgeFactoryTools("vault"));
  $("edgeCopyClientButton")?.addEventListener("click", async () => {
    const clientId = sidepanelState.edgefactory.status.acp?.clientId || "";
    if (!clientId) return;
    const copied = await copyText(clientId);
    setStatus($("edgeAcpStatus"), copied ? `Copied OAuth client ID: ${clientId}` : "Clipboard copy failed.", copied ? "ok" : "error");
  });
  $("edgeAttentionRefreshButton")?.addEventListener("click", () => void loadEdgeAttention());
  $("edgeApprovalLookupButton")?.addEventListener("click", () => void lookupEdgeApproval());
  $("edgeApprovalDeepLinkButton")?.addEventListener("click", () => openEdgeApprovalDeepLink());
  $("edgeCaptureForm")?.addEventListener("submit", (event) => void submitEdgeCapture(event));
  $("edgeCaptureDraftsRefreshButton")?.addEventListener("click", () => void loadEdgeCaptureDrafts());
  $("edgeCaptureAttachContext")?.addEventListener("change", () => updateEdgeCaptureSourcePreview());
  $("edgeKnowledgeSearch")?.addEventListener("input", (event) => {
    sidepanelState.edgefactory.knowledge.query = event.target.value || "";
    renderEdgeKnowledgeList();
    renderEdgeKnowledgeDetail();
  });
  $("edgeVaultReadButton")?.addEventListener("click", () => void runEdgeVaultRead());
  $("edgeVaultToolSelect")?.addEventListener("change", () => renderEdgeVaultRead());
};

const initialize = () => {
  bindEvents();
  void refreshConversation({ refresh: false });
  if (chrome.tabs?.onActivated) {
    chrome.tabs.onActivated.addListener(() => scheduleRefreshConversation());
  }
  if (chrome.tabs?.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (tabId !== sidepanelState.activeTabId) return;
      if (changeInfo.url || changeInfo.status === "complete" || changeInfo.title) {
        scheduleRefreshConversation();
      }
    });
  }
  renderConversation();
  renderPrompts();
  renderHistory();
  renderLineageSelection();
  renderEdgeFactoryConnections();
  renderEdgeKnowledge();
  renderEdgeCaptureDrafts();
  renderEdgeVaultRead();
  updateEdgeCaptureSourcePreview();
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initialize, { once: true });
} else {
  initialize();
}
