/*
 * ChatGPT Conversation Toolkit - Timeline
 */
// ============ Timeline feature ============

let timelineBoundScrollRoot = null;
let timelineWindowScrollBound = false;
const TIMELINE_SOURCE_SYNC_INTERVAL_MS = 140;
const TIMELINE_JUMP_RETRY_DELAY_MS = 180;
const TIMELINE_JUMP_RETRY_ATTEMPTS = 4;
const TIMELINE_JUMP_STEP_DELAY_MS = 72;
const TIMELINE_JUMP_STEP_MAX_STEPS = 6;
const TIMELINE_PROGRAMMATIC_JUMP_LOCK_MS = 35000;
let timelineJumpResolveTimer = null;
let timelineJumpScrollTimer = null;
let timelineProgrammaticJumpToken = 0;
let timelineProgrammaticJumpUntil = 0;
let timelineJumpUserIntentCleanup = null;
const TIMELINE_SCROLL_INTENT_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
  "Spacebar",
]);

const getTimelineElements = () => {
  const timeline = document.getElementById(TIMELINE_ID);
  if (!timeline) {
    return null;
  }

  return {
    timeline,
    track: timeline.querySelector(`#${TIMELINE_TRACK_ID}`),
    count: timeline.querySelector(`#${TIMELINE_COUNT_ID}`),
    content: timeline.querySelector(`.${TIMELINE_CONTENT_CLASS}`),
    preview: timeline.querySelector(`#${TIMELINE_PREVIEW_ID}`),
    hint: timeline.querySelector(`#${TIMELINE_HINT_ID}`),
  };
};

const ensureTimelineTrackContent = (track) => {
  if (!(track instanceof HTMLElement)) {
    return null;
  }

  const existingContent = track.querySelector(`.${TIMELINE_CONTENT_CLASS}`);
  if (existingContent instanceof HTMLElement) {
    return existingContent;
  }

  const content = document.createElement("div");
  content.className = TIMELINE_CONTENT_CLASS;
  while (track.firstChild) {
    content.appendChild(track.firstChild);
  }
  track.appendChild(content);
  return content;
};

const getTimelineMessageKey = (node, index) => {
  if (!(node instanceof HTMLElement)) {
    return `timeline-user-${index}`;
  }

  const messageId =
    node.getAttribute("data-turn-key") ||
    node.getAttribute("data-chatgpt-selection-message-id") ||
    node.getAttribute("data-turn-id") ||
    node.querySelector("[data-turn-id]")?.getAttribute("data-turn-id") ||
    node.getAttribute("data-message-id") ||
    node.querySelector("[data-message-id]")?.getAttribute("data-message-id") ||
    "";
  if (messageId) {
    return `mid:${messageId}`;
  }

  const turnTestId =
    node.getAttribute("data-testid") ||
    node.querySelector('[data-testid^="conversation-turn-"]')?.getAttribute("data-testid") ||
    "";
  if (turnTestId) {
    // Append index to avoid collisions when testid is duplicated in nested/virtualized structures.
    return `tid:${turnTestId}:${index}`;
  }

  return `timeline-user-${index}`;
};

const getTimelineSourceKey = (source, index) => {
  if (source instanceof HTMLElement) {
    return getTimelineMessageKey(source, index);
  }
  return source?.key || `timeline-user-${index}`;
};

const isTimelineApiSource = (source) =>
  !(source instanceof HTMLElement) && (source?.source === "api" || String(source?.key || "").startsWith("api:"));

const getTimelineSourceNode = (source, options = {}) => {
  const { resolve = true } = options;
  if (source instanceof HTMLElement) {
    return source;
  }
  if (!resolve) {
    return source?.node instanceof HTMLElement && source.node.isConnected ? source.node : null;
  }
  if (isTimelineApiSource(source) && typeof resolveMessageDomNode === "function") {
    return resolveMessageDomNode(source);
  }
  if (typeof resolveCachedMessageNode === "function") {
    return resolveCachedMessageNode(source);
  }
  return source?.node instanceof HTMLElement && source.node.isConnected ? source.node : null;
};

const getTimelineSourceText = (source) => {
  if (source instanceof HTMLElement) {
    return extractMessageText(source);
  }
  return source?.previewText || source?.text || "";
};

const getTimelineSourceOrder = (source, index) => {
  if (source instanceof HTMLElement && typeof getMessageNodeOrder === "function") {
    return getMessageNodeOrder(source, index);
  }
  if (!(source instanceof HTMLElement) && Number.isFinite(source?.userOrder)) {
    return source.userOrder;
  }
  if (!(source instanceof HTMLElement) && Number.isFinite(source?.order)) {
    return source.order;
  }
  return index + 1;
};

const getTimelineSourceBranchIndex = (source, fallbackIndex) => {
  if (!(source instanceof HTMLElement) && Number.isFinite(source?.index)) {
    return source.index;
  }
  return getTimelineSourceOrder(source, fallbackIndex);
};

const getTimelineJumpTarget = (item) => {
  if (item?.sourceMessage) {
    return item.sourceMessage;
  }

  return {
    messageId: item?.messageId || "",
    messageIndex: item?.branchIndex,
    role: item?.role || "user",
    text: item?.text || "",
    previewText: item?.previewText || "",
  };
};

let timelineSourceCache = { signature: "", sources: [] };
let timelineIndexRetryTimer = null;

/*
 * A missing, partial or stale index gets one background completion attempt.
 * Failures leave the retry button available instead of starting a polling loop.
 */
const requestTimelineIndexRefresh = () => {
  if (timelineIndexRetryTimer) return;
  if (typeof loadConversationIndex !== "function") return;
  if (typeof canLoadConversationIndex === "function" && !canLoadConversationIndex()) return;
  if (typeof canAutomaticallyLoadConversationIndex === "function" && !canAutomaticallyLoadConversationIndex()) return;
  if (conversationIndexState.loadingPromise || conversationIndexState.status === "loading") return;
  timelineIndexRetryTimer = setTimeout(() => {
    timelineIndexRetryTimer = null;
    loadConversationIndex()
      .then(() => {
        if (timelineState.visible) scheduleTimelineRefresh();
      })
      .catch(() => {
        if (timelineState.visible) scheduleTimelineRefresh();
      });
  }, 800);
};

const getTimelineSourceNodes = () => {
  const index = typeof getReadyConversationIndex === "function" ? getReadyConversationIndex() : null;
  const refreshing = Boolean(conversationIndexState.loadingPromise) || conversationIndexState.status === "loading";
  const autoCompletion = typeof canAutomaticallyLoadConversationIndex === "function"
    ? canAutomaticallyLoadConversationIndex() : conversationIndexState.status === "idle";
  const signature = [
    state.conversationKey,
    state.messageCacheRevision,
    index?.version,
    index?.loadedAt,
    index?.status,
    index?.branchId,
    index?.completeness?.complete,
    refreshing,
    autoCompletion,
    // The pending placeholder must clear even when no index ever arrives, so the
    // read state itself participates in the cache signature.
    index ? "indexed" : (typeof conversationIndexState !== "undefined" ? conversationIndexState.status : "unknown"),
    !index && typeof isConversationIndexRestoring === "function" && isConversationIndexRestoring() ? "restoring" : "settled",
  ].join(":");
  if (signature === timelineSourceCache.signature) return timelineSourceCache.sources;
  const live = typeof getConversationMessageEntries === "function"
    ? getConversationMessageEntries({ role: "user", mode: TOOLKIT_MESSAGE_MODE_LOADED, refreshDom: false })
    : getUserMessageNodes().map(node => ({node, role:"user", text:extractMessageText(node)}));
  const idsFor = source => typeof getDomMessageIdCandidates === "function" && source.node instanceof HTMLElement
    ? getDomMessageIdCandidates(source.node) : [];
  let sources = [];

  timelineState.countPartial = !index || index.completeness?.complete === false;
  timelineState.countStale = Boolean(index && index.status === "stale");
  timelineState.indexUpdatedAt = index ? (index.updatedAt || index.loadedAt || 0) : 0;
  timelineState.indexBlocked =
    typeof canLoadConversationIndex === "function" && !canLoadConversationIndex();
  /*
   * Before the first index exists, showing "5/5+" was indistinguishable from a
   * broken recovery. While the stored index is being read or the first request
   * is in flight, the count renders as a loading placeholder instead. Switching
   * conversations leaves the previous conversation's index in memory, which is
   * also "not read yet" for this page — it must not be shown as a partial count
   * of the new conversation.
   */
  const currentIndexIds = typeof getConversationIndexIdCandidates === "function"
    ? getConversationIndexIdCandidates()
    : [];
  const indexConversationId = typeof conversationIndexState !== "undefined"
    ? conversationIndexState.conversationId
    : "";
  const indexBelongsToOtherConversation = Boolean(indexConversationId) &&
    currentIndexIds.length > 0 &&
    !currentIndexIds.includes(indexConversationId) &&
    Boolean(conversationIndexState.messages.length);
  timelineState.countPending = timelineState.countPartial && !timelineState.indexBlocked && (
    refreshing || autoCompletion ||
    indexBelongsToOtherConversation ||
    (typeof isConversationIndexRestoring === "function" && isConversationIndexRestoring()) ||
    (typeof conversationIndexState !== "undefined" &&
      (conversationIndexState.status === "loading" ||
        (conversationIndexState.status === "idle" && timelineState.indexBlocked === false)))
  );

  if (index) {
    const sameIndex = timelineSourceCache.indexStamp === `${index.version}:${index.loadedAt}` && timelineSourceCache.conversationKey === state.conversationKey;
    sources = sameIndex ? timelineSourceCache.sources.slice() : index.userMessages.slice();
    const positions = new Map();
    sources.forEach((source, position) => {
      if (source.messageId) positions.set(source.messageId, position);
    });

    // Mounted nodes are attached to the full index; the index itself is never
    // reduced to what happens to be rendered.
    const liveById = new Map();
    for (const entry of live) {
      const knownId = idsFor(entry).find(id => positions.has(id));
      if (knownId && !liveById.has(knownId)) {
        liveById.set(knownId, entry);
      }
    }
    if (liveById.size > 0) {
      sources = sources.map((source) => {
        const entry = source.messageId ? liveById.get(source.messageId) : null;
        if (!entry) return source;
        // Only keep a live reference while the node is really mounted; a
        // detached subtree must not be retained by the timeline cache.
        const liveNode = entry.node instanceof HTMLElement && entry.node.isConnected ? entry.node : null;
        return { ...source, node: liveNode, liveNode, liveEntry: liveNode ? entry : null };
      });
    }

    let anchor = -1;
    let divergent = false;
    for (const entry of live) {
      const ids = idsFor(entry);
      const known = ids.find(id => positions.has(id));
      if (known) {
        anchor = positions.get(known);
        continue;
      }
      if (!ids.length) {
        // No stable id: it cannot be merged safely, so ignore it for the index.
        continue;
      }
      // A new turn may only extend the last known turn of a verified complete
      // branch. Anything else means the page is on a different branch.
      if (anchor !== sources.length - 1 || anchor < 0 || index.completeness?.complete === false) {
        divergent = true;
        break;
      }
      const messageId = ids[0];
      sources.push({ ...entry, key: "live:" + messageId, messageId, userOrder: sources.length + 1 });
      positions.set(messageId, sources.length - 1);
      anchor = sources.length - 1;
    }

    if (divergent) {
      // Keep the full index; re-check the branch in the background instead of
      // overwriting 47 known turns with 6 mounted ones.
      timelineState.branchDiverged = true;
      requestTimelineIndexRefresh();
    } else {
      timelineState.branchDiverged = false;
      if (index.status === "stale" || index.completeness?.complete === false) {
        requestTimelineIndexRefresh();
      }
    }
  } else {
    sources = live;
    timelineState.branchDiverged = false;
    // The index may still sit in extension storage from an earlier session: read
    // it before settling for the few turns the page happens to have mounted.
    if (typeof ensureConversationIndexRestored === "function") {
      void ensureConversationIndexRestored().then((restored) => {
        if (restored && timelineState.visible) scheduleTimelineRefresh();
      });
    }
    if (!timelineState.indexBlocked) {
      requestTimelineIndexRefresh();
    }
  }
  const seen = new Set();
  sources = sources.filter(source => {
    const key = source.messageId || idsFor(source)[0] || source.key || source.node;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }).map((source, i) => ({ ...source, userOrder: i + 1, order: i + 1, messageId: source.messageId || idsFor(source)[0] || "" }));
  timelineSourceCache = { signature, sources, indexStamp: index ? `${index.version}:${index.loadedAt}` : null, conversationKey: state.conversationKey };
  return sources;
};

const normalizeTimelineText = (text) => (text || "").replace(/\s+/g, " ").trim();
const truncateTimelineText = (text, maxLength = 110) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
const clampTimelineValue = (value, min, max) => Math.min(Math.max(value, min), max);

const parseTimelineTimestampCandidate = (value) => {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  const text = String(value).trim();
  if (!text) {
    return null;
  }

  if (/^\d{10}$/.test(text)) {
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric * 1000 : null;
  }

  if (/^\d{11,16}$/.test(text)) {
    const numeric = Number(text);
    return Number.isFinite(numeric) ? numeric : null;
  }

  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return parsed;
};

const extractTimelineTimestamp = (node, index, previousTimestamp) => {
  const directCandidates = [
    node.getAttribute("data-timestamp"),
    node.getAttribute("data-created-at"),
    node.getAttribute("data-time"),
    node.getAttribute("datetime"),
  ];

  for (const candidate of directCandidates) {
    const parsed = parseTimelineTimestampCandidate(candidate);
    if (parsed !== null) {
      return parsed;
    }
  }

  const nestedSelectors = [
    "time[datetime]",
    "[data-timestamp]",
    "[data-created-at]",
    "[datetime]",
  ];

  for (const selector of nestedSelectors) {
    const element = node.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
      continue;
    }
    const parsed = parseTimelineTimestampCandidate(
      element.getAttribute("datetime") ||
      element.getAttribute("data-timestamp") ||
      element.getAttribute("data-created-at") ||
      element.getAttribute("data-time")
    );
    if (parsed !== null) {
      return parsed;
    }
  }

  if (Number.isFinite(previousTimestamp)) {
    return previousTimestamp + 60000;
  }
  return index * 60000;
};

const assignTimelinePositions = (items) => {
  if (items.length <= 1) {
    return items.map((item) => ({ ...item, position: 0.5 }));
  }

  return items.map((item, index) => ({
    ...item,
    position: clampTimelineValue(index / (items.length - 1), 0.02, 0.98),
  }));
};

const buildTimelineSignature = (items) =>
  items.map((item) => `${item.key}:${Math.round(item.position * 1000)}`).join("|");

const buildTimelineSourceSignature = (sources) =>
  `${sources.length}|${sources
    .map((source, index) => `${getTimelineSourceKey(source, index)}:${getTimelineSourceText(source).length}`)
    .join("|")}`;

const isSameTimelineSource = (sources, signature) =>
  timelineState.sourceSignature === signature &&
  timelineState.sourceNodes.length === sources.length &&
  sources.every(
    (source, index) =>
      getTimelineSourceKey(source, index) === getTimelineSourceKey(timelineState.sourceNodes[index], index),
  );

const calculateTimelineContentHeight = (trackHeight, itemCount) => {
  const safeTrackHeight = Math.max(1, Math.round(trackHeight));
  if (itemCount <= TIMELINE_VISIBLE_NODE_CAPACITY) {
    return safeTrackHeight;
  }
  const ratio = itemCount / TIMELINE_VISIBLE_NODE_CAPACITY;
  return Math.max(safeTrackHeight, Math.round(safeTrackHeight * ratio));
};

const getTimelineTrackMaxScrollTop = (track) =>
  Math.max(0, track.scrollHeight - track.clientHeight);

const normalizeTimelineWheelDelta = (event) => {
  let delta = event.deltaY;
  if (event.deltaMode === 1) {
    delta *= 16;
  } else if (event.deltaMode === 2) {
    delta *= Math.max(window.innerHeight * 0.85, 320);
  }

  if (delta !== 0 && Math.abs(delta) < 2) {
    return delta > 0 ? 2 : -2;
  }
  return delta;
};

const compressTimelineWheelDelta = (delta) => {
  if (delta === 0) {
    return 0;
  }
  const distance = clampTimelineValue(
    Math.abs(delta) * TIMELINE_WHEEL_DISTANCE_SCALE,
    TIMELINE_WHEEL_MIN_STEP,
    TIMELINE_WHEEL_MAX_STEP
  );
  return delta > 0 ? distance : -distance;
};

const isTimelineProgrammaticJumpLocked = () =>
  timelineProgrammaticJumpUntil > 0 && Date.now() < timelineProgrammaticJumpUntil;

const clearTimelineJumpUserIntentListeners = () => {
  if (typeof timelineJumpUserIntentCleanup === "function") {
    timelineJumpUserIntentCleanup();
  }
  timelineJumpUserIntentCleanup = null;
};

const isTimelineScrollIntentKeyEvent = (event) => {
  if (!(event instanceof KeyboardEvent) || !TIMELINE_SCROLL_INTENT_KEYS.has(event.key)) {
    return false;
  }

  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return true;
  }
  return !(
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
};

const cancelTimelineProgrammaticJump = () => {
  if (timelineProgrammaticJumpUntil <= 0) {
    return;
  }

  timelineProgrammaticJumpToken += 1;
  timelineProgrammaticJumpUntil = 0;
  clearTimelineJumpUserIntentListeners();
  clearTimelineJumpResolveTimer();
  clearTimelineJumpScrollTimer();
  if (typeof cancelToolkitVirtualJump === "function") {
    cancelToolkitVirtualJump();
  }
  hideTimelineHint();

  const shouldRefresh = timelineState.refreshPending;
  timelineState.refreshPending = false;
  if (shouldRefresh) {
    scheduleTimelineRefresh();
  }
};

const bindTimelineJumpUserIntentListeners = () => {
  clearTimelineJumpUserIntentListeners();

  const cancelOnPointerIntent = (event) => {
    if (event.isTrusted) {
      cancelTimelineProgrammaticJump();
    }
  };
  const cancelOnKeyIntent = (event) => {
    if (event.isTrusted && isTimelineScrollIntentKeyEvent(event)) {
      cancelTimelineProgrammaticJump();
    }
  };
  const passiveCapture = { capture: true, passive: true };

  window.addEventListener("wheel", cancelOnPointerIntent, passiveCapture);
  window.addEventListener("touchstart", cancelOnPointerIntent, passiveCapture);
  window.addEventListener("pointerdown", cancelOnPointerIntent, passiveCapture);
  window.addEventListener("keydown", cancelOnKeyIntent, true);

  timelineJumpUserIntentCleanup = () => {
    window.removeEventListener("wheel", cancelOnPointerIntent, true);
    window.removeEventListener("touchstart", cancelOnPointerIntent, true);
    window.removeEventListener("pointerdown", cancelOnPointerIntent, true);
    window.removeEventListener("keydown", cancelOnKeyIntent, true);
  };
};

const beginTimelineProgrammaticJump = () => {
  timelineProgrammaticJumpToken += 1;
  timelineProgrammaticJumpUntil = Date.now() + TIMELINE_PROGRAMMATIC_JUMP_LOCK_MS;
  bindTimelineJumpUserIntentListeners();
  return timelineProgrammaticJumpToken;
};

const extendTimelineProgrammaticJump = (token) => {
  if (token === timelineProgrammaticJumpToken) {
    timelineProgrammaticJumpUntil = Date.now() + TIMELINE_PROGRAMMATIC_JUMP_LOCK_MS;
  }
};

const finishTimelineProgrammaticJump = (token) => {
  if (token === timelineProgrammaticJumpToken) {
    const shouldRefresh = timelineState.refreshPending;
    timelineProgrammaticJumpUntil = 0;
    clearTimelineJumpUserIntentListeners();
    if (shouldRefresh) {
      timelineState.refreshPending = false;
      scheduleTimelineRefresh();
    }
  }
};

const isTimelineJumpTokenActive = (token) => token === timelineProgrammaticJumpToken;

const isTimelineInteractionLocked = () =>
  timelineState.pointerDown || timelineState.dragging || isTimelineProgrammaticJumpLocked();

const markTimelineRefreshPending = () => {
  timelineState.refreshPending = true;
};

const updateTimelineBubblePlacement = (options = {}) => {
  const elements = getTimelineElements();
  const timeline = elements?.timeline;
  if (!(timeline instanceof HTMLElement)) {
    return;
  }
  if (isTimelineInteractionLocked() && options.force !== true) {
    return;
  }

  const timelineRect = timeline.getBoundingClientRect();
  const previewWidth = elements.preview instanceof HTMLElement
    ? Math.max(220, Math.round(elements.preview.getBoundingClientRect().width || 0))
    : 240;
  const hintWidth = elements.hint instanceof HTMLElement
    ? Math.max(120, Math.round(elements.hint.getBoundingClientRect().width || 0))
    : 140;
  const sideBubbleWidth = Math.max(previewWidth, hintWidth);
  const rightSpace = window.innerWidth - timelineRect.right;
  const leftSpace = timelineRect.left;
  const shouldFlip = rightSpace < sideBubbleWidth + 20 && leftSpace > rightSpace;
  timeline.classList.toggle("is-flipped", shouldFlip);

  const hintHeight = elements.hint instanceof HTMLElement
    ? Math.max(30, Math.round(elements.hint.getBoundingClientRect().height || 0))
    : 30;
  const bottomSpace = window.innerHeight - timelineRect.bottom;
  const shouldShowHintOnTop = bottomSpace < hintHeight + 16;
  timeline.classList.toggle("is-hint-top", shouldShowHintOnTop);
};

const hideTimelineHint = () => {
  const elements = getTimelineElements();
  const hint = elements?.hint;
  if (!(hint instanceof HTMLElement)) {
    return;
  }
  if (timelineHintTimer) {
    clearTimeout(timelineHintTimer);
    timelineHintTimer = null;
  }
  hint.classList.remove("is-visible", "has-action");
  hint.textContent = "";
};

/*
 * Options: { duration, persistent, action: { label, onClick } }. A persistent
 * hint (used while a jump is loading) stays until the jump resolves or the user
 * cancels it.
 */
const showTimelineHint = (message, options = {}) => {
  const elements = getTimelineElements();
  const hint = elements?.hint;
  if (!(hint instanceof HTMLElement)) {
    return;
  }
  const settings = typeof options === "number" ? { duration: options } : options || {};
  if (timelineHintTimer) {
    clearTimeout(timelineHintTimer);
    timelineHintTimer = null;
  }
  hint.textContent = message;
  hint.classList.toggle("has-action", Boolean(settings.action?.label));
  if (settings.action?.label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chatgpt-toolkit-timeline-hint-action";
    button.textContent = settings.action.label;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideTimelineHint();
      settings.action.onClick?.();
    }, { once: true });
    hint.appendChild(button);
  }
  hint.classList.add("is-visible");
  updateTimelineBubblePlacement({ force: true });
  if (settings.persistent) {
    return;
  }
  timelineHintTimer = setTimeout(() => {
    hint.classList.remove("is-visible", "has-action");
    hint.textContent = "";
    timelineHintTimer = null;
  }, settings.duration ?? 2000);
};

const hideTimelinePreview = () => {
  const elements = getTimelineElements();
  const preview = elements?.preview;
  if (!(preview instanceof HTMLElement)) {
    return;
  }
  preview.classList.remove("is-visible");
  preview.textContent = "";
  timelineState.hoverIndex = -1;
};

const showTimelinePreview = (index) => {
  if (index < 0 || index >= timelineState.items.length) {
    hideTimelinePreview();
    return;
  }

  const elements = getTimelineElements();
  const preview = elements?.preview;
  if (!(preview instanceof HTMLElement)) {
    return;
  }

  const item = timelineState.items[index];
  if (!item) {
    hideTimelinePreview();
    return;
  }

  if (timelineState.hoverIndex === index && preview.classList.contains("is-visible")) {
    return;
  }

  timelineState.hoverIndex = index;
  preview.textContent = truncateTimelineText(
    item.previewText || t("timeline.previewFallback", { index: item.order || index + 1 })
  );
  updateTimelineBubblePlacement();
  preview.classList.add("is-visible");
};

const updateTimelineActiveUi = () => {
  const elements = getTimelineElements();
  const track = elements?.track;
  if (!(track instanceof HTMLElement)) {
    return;
  }

  const nodes = track.querySelectorAll(".chatgpt-toolkit-timeline-node");
  nodes.forEach((node) => {
    const element = node;
    if (!(element instanceof HTMLElement)) {
      return;
    }
    const index = Number(element.dataset.timelineIndex);
    if (Number.isNaN(index)) {
      return;
    }
    if (index === timelineState.activeIndex) {
      element.classList.add("is-active");
    } else {
      element.classList.remove("is-active");
    }
  });
};

const highlightTimelineMessageNode = (node) => {
  if (!(node instanceof HTMLElement)) {
    return;
  }
  if (timelineHighlightTimer) {
    clearTimeout(timelineHighlightTimer);
  }
  node.classList.add("chatgpt-toolkit-timeline-target");
  timelineHighlightTimer = setTimeout(() => {
    node.classList.remove("chatgpt-toolkit-timeline-target");
    timelineHighlightTimer = null;
  }, 1400);
};

const clearTimelineJumpResolveTimer = () => {
  if (timelineJumpResolveTimer) {
    clearTimeout(timelineJumpResolveTimer);
    timelineJumpResolveTimer = null;
  }
};

const clearTimelineJumpScrollTimer = () => {
  if (timelineJumpScrollTimer) {
    clearTimeout(timelineJumpScrollTimer);
    timelineJumpScrollTimer = null;
  }
};

const getConversationScrollController = () => {
  const scrollRoot =
    typeof resolveConversationScrollRoot === "function"
      ? resolveConversationScrollRoot()
      : null;
  if (!(scrollRoot instanceof HTMLElement)) {
    return null;
  }

  const isDocumentLike =
    typeof isConversationDocumentScrollRoot === "function" &&
    isConversationDocumentScrollRoot(scrollRoot);

  if (isDocumentLike) {
    const doc = document.scrollingElement || document.documentElement || document.body;
    return {
      isDocumentLike: true,
      viewportHeight: Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 0),
      getTop: () =>
        Math.max(0, window.scrollY || window.pageYOffset || document.documentElement?.scrollTop || 0),
      getMaxTop: () => {
        const viewportHeight = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 0);
        return Math.max(0, (doc?.scrollHeight || 0) - viewportHeight);
      },
      setTop: (top, behavior = "auto") => {
        window.scrollTo({ top, behavior });
      },
    };
  }

  const reverse =
    typeof isConversationReverseScrollRoot === "function" &&
    isConversationReverseScrollRoot(scrollRoot);
  const getMaxTop = () => Math.max(0, scrollRoot.scrollHeight - scrollRoot.clientHeight);

  return {
    isDocumentLike: false,
    viewportHeight: Math.max(1, scrollRoot.clientHeight || 1),
    getTop: () => reverse ? getMaxTop() + scrollRoot.scrollTop : Math.max(0, scrollRoot.scrollTop || 0),
    getMaxTop,
    setTop: (top, behavior = "auto") => {
      const clampedTop = Math.min(Math.max(0, top), getMaxTop());
      scrollRoot.scrollTo({ top: reverse ? clampedTop - getMaxTop() : clampedTop, behavior });
    },
  };
};

const getTimelineOrderTargetTop = (order, totalCount, maxTop) => {
  const normalizedOrder = Number.isFinite(order) ? Math.max(1, Math.trunc(order)) : 1;
  const normalizedTotal = Number.isFinite(totalCount) ? Math.max(1, Math.trunc(totalCount)) : 1;
  const ratio =
    normalizedTotal <= 1 ? 1 : clampTimelineValue((normalizedOrder - 1) / (normalizedTotal - 1), 0, 1);
  if (ratio <= 0.02) {
    return 0;
  }
  if (ratio >= 0.98) {
    return maxTop;
  }
  return Math.round(maxTop * ratio);
};

const scrollConversationToTimelineOrder = (order, totalCount, options = {}) => {
  const { behavior = "smooth" } = options;
  const controller = getConversationScrollController();
  if (!controller) {
    return false;
  }

  const maxTop = controller.getMaxTop();
  const targetTop = getTimelineOrderTargetTop(order, totalCount, maxTop);
  controller.setTop(targetTop, behavior);
  return true;
};

const simulateConversationScrollTowardsTimelineOrder = (order, totalCount, options = {}) => {
  const {
    maxSteps = TIMELINE_JUMP_STEP_MAX_STEPS,
    stepDelayMs = TIMELINE_JUMP_STEP_DELAY_MS,
    onDone = null,
  } = options;
  const controller = getConversationScrollController();
  if (!controller) {
    return false;
  }

  const maxTop = controller.getMaxTop();
  const targetTop = getTimelineOrderTargetTop(order, totalCount, maxTop);
  const safeMaxSteps = Math.max(1, Math.trunc(maxSteps));
  const stepPx = clampTimelineValue(
    Math.round(controller.viewportHeight * 0.72),
    160,
    860,
  );

  clearTimelineJumpScrollTimer();

  let remainingSteps = safeMaxSteps;
  const runStep = () => {
    const currentTop = controller.getTop();
    const distance = targetTop - currentTop;
    if (Math.abs(distance) <= stepPx || remainingSteps <= 0) {
      controller.setTop(targetTop, "auto");
      if (typeof getMessageNodes === "function") {
        getMessageNodes({ forceRefresh: true });
      }
      if (typeof onDone === "function") {
        onDone();
      }
      return;
    }

    const nextTop = currentTop + Math.sign(distance) * stepPx;
    controller.setTop(nextTop, "auto");
    if (typeof getMessageNodes === "function") {
      getMessageNodes({ forceRefresh: true });
    }
    remainingSteps -= 1;
    timelineJumpScrollTimer = setTimeout(runStep, stepDelayMs);
  };

  runStep();
  return true;
};

const queueTimelineNodeResolveAfterJump = (index, options = {}) => {
  clearTimelineJumpResolveTimer();
  clearTimelineJumpScrollTimer();
  const { highlightMessage = false, attempts = TIMELINE_JUMP_RETRY_ATTEMPTS } = options;
  const maxAttempts = Math.max(1, Math.trunc(attempts));

  const attemptResolve = (remainingAttempts) => {
    timelineJumpResolveTimer = setTimeout(() => {
      timelineJumpResolveTimer = null;

      if (!timelineState.visible || document.hidden || document.visibilityState === "hidden") {
        return;
      }

      const item = timelineState.items[index];
      if (!item) {
        return;
      }

      const liveNode = getTimelineSourceNode(item.source, { resolve: false });
      if (liveNode instanceof HTMLElement && liveNode.isConnected) {
        item.node = liveNode;
        if (typeof scrollElementIntoConversationView === "function") {
          scrollElementIntoConversationView(liveNode, { behavior: "smooth", block: "center" });
        } else {
          liveNode.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        if (highlightMessage) {
          highlightTimelineMessageNode(liveNode);
        }
        return;
      }

      if (remainingAttempts <= 1) {
        showTimelineHint(t("timeline.hintMessageNotLoaded"));
        return;
      }

      const currentOrder = Number.isFinite(item.order) ? item.order : index + 1;
      const simulated = simulateConversationScrollTowardsTimelineOrder(
        currentOrder,
        timelineState.totalUserCount,
        {
          maxSteps: TIMELINE_JUMP_STEP_MAX_STEPS,
          stepDelayMs: TIMELINE_JUMP_STEP_DELAY_MS,
          onDone: () => {
            attemptResolve(remainingAttempts - 1);
          },
        },
      );
      if (!simulated) {
        scrollConversationToTimelineOrder(currentOrder, timelineState.totalUserCount, {
          behavior: "auto",
        });
        attemptResolve(remainingAttempts - 1);
        return;
      }
      if (typeof getMessageNodes === "function") {
        getMessageNodes({ forceRefresh: true });
      }
    }, TIMELINE_JUMP_RETRY_DELAY_MS);
  };

  if (typeof getMessageNodes === "function") {
    getMessageNodes({ forceRefresh: true });
  }
  const currentItem = timelineState.items[index];
  if (currentItem) {
    const currentOrder = Number.isFinite(currentItem.order) ? currentItem.order : index + 1;
    simulateConversationScrollTowardsTimelineOrder(currentOrder, timelineState.totalUserCount, {
      maxSteps: Math.max(1, Math.trunc(TIMELINE_JUMP_STEP_MAX_STEPS / 2)),
      stepDelayMs: TIMELINE_JUMP_STEP_DELAY_MS,
      onDone: () => {
        attemptResolve(maxAttempts);
      },
    });
    return;
  }
  attemptResolve(maxAttempts);
};

const setTimelineActiveIndex = (index, options = {}) => {
  if (index < 0 || index >= timelineState.items.length) {
    updateTimelineCount(0, timelineState.totalUserCount);
    return;
  }

  const { scrollToMessage = false, highlightMessage = false } = options;
  timelineState.activeIndex = index;
  updateTimelineActiveUi();

  const item = timelineState.items[index];
  if (!item) {
    updateTimelineCount(0, timelineState.totalUserCount);
    return;
  }
  const currentOrder = Number.isFinite(item.order) ? item.order : index + 1;
  updateTimelineCount(currentOrder, timelineState.totalUserCount);

  const jumpTarget = scrollToMessage ? getTimelineJumpTarget(item) : null;
  let liveNode = null;
  if (scrollToMessage && typeof resolveMessageDomNode === "function") {
    liveNode = resolveMessageDomNode(jumpTarget, { allowWeak: false });
  } else if (!scrollToMessage) {
    liveNode = getTimelineSourceNode(item.source);
  }
  if (liveNode instanceof HTMLElement && liveNode.isConnected) {
    item.node = liveNode;
  }

  if (scrollToMessage) {
    clearTimelineJumpResolveTimer();
    clearTimelineJumpScrollTimer();
    const jumpToken = beginTimelineProgrammaticJump();
    if (typeof jumpToConversationMessage === "function") {
      const jumpPromise = jumpToConversationMessage(jumpTarget, {
        totalMessages:
          typeof getReadyConversationIndex === "function"
            ? getReadyConversationIndex()?.messages?.length
            : timelineState.totalUserCount,
        onBeforeJump() {
          extendTimelineProgrammaticJump(jumpToken);
          showTimelineHint(
            t("timeline.hintLoadingTarget", { index: currentOrder, total: timelineState.totalUserCount }),
            {
              persistent: true,
              action: {
                label: t("timeline.hintCancel"),
                onClick: () => {
                  if (typeof cancelVirtualizedJump === "function") cancelVirtualizedJump();
                  finishTimelineProgrammaticJump(jumpToken);
                },
              },
            },
          );
        },
        onProgress(progress) {
          extendTimelineProgrammaticJump(jumpToken);
          if (!isTimelineJumpTokenActive(jumpToken)) return;
          const attempt = Number(progress?.attempt);
          showTimelineHint(
            [
              t("timeline.hintLoadingTarget", { index: currentOrder, total: timelineState.totalUserCount }),
              Number.isFinite(attempt) && attempt > 0 ? t("timeline.hintAttempt", { attempt }) : "",
            ].filter(Boolean).join(" · "),
            {
              persistent: true,
              action: {
                label: t("timeline.hintCancel"),
                onClick: () => {
                  if (typeof cancelVirtualizedJump === "function") cancelVirtualizedJump();
                  finishTimelineProgrammaticJump(jumpToken);
                },
              },
            },
          );
        },
        onResolved: (resolvedNode) => {
          if (!isTimelineJumpTokenActive(jumpToken)) {
            return;
          }
          item.node = resolvedNode;
          if (item.sourceMessage) {
            item.sourceMessage.node = resolvedNode;
          }
          if (item.source && !(item.source instanceof HTMLElement)) {
            item.source.node = resolvedNode;
          }
          if (highlightMessage) {
            highlightTimelineMessageNode(resolvedNode);
          }
          hideTimelineHint();
          finishTimelineProgrammaticJump(jumpToken);
        },
        onFailed: () => {
          if (!isTimelineJumpTokenActive(jumpToken)) {
            return;
          }
          // The full timeline stays usable; offer a direct retry of this entry.
          showTimelineHint(t("timeline.hintTargetFailed"), {
            persistent: true,
            action: {
              label: t("timeline.retryJump"),
              onClick: () => {
                setTimelineActiveIndex(index, { scrollToMessage: true, highlightMessage: true });
              },
            },
          });
          finishTimelineProgrammaticJump(jumpToken);
        },
      });
      if (jumpPromise && typeof jumpPromise.then === "function") {
        jumpPromise
          .then((result) => {
            if (isTimelineJumpTokenActive(jumpToken) && !result?.ok) {
              finishTimelineProgrammaticJump(jumpToken);
            }
          })
          .catch(() => {
            if (isTimelineJumpTokenActive(jumpToken)) {
              showTimelineHint(t("timeline.hintMessageNotLoaded"));
              finishTimelineProgrammaticJump(jumpToken);
            }
          });
      }
    } else {
      const jumped = scrollConversationToTimelineOrder(currentOrder, timelineState.totalUserCount, {
        behavior: "auto",
      });
      if (jumped) {
        queueTimelineNodeResolveAfterJump(index, { highlightMessage });
        setTimeout(() => finishTimelineProgrammaticJump(jumpToken), TIMELINE_PROGRAMMATIC_JUMP_LOCK_MS);
      } else {
        showTimelineHint(t("timeline.hintMessageNotLoaded"));
        finishTimelineProgrammaticJump(jumpToken);
      }
    }
    return;
  }

  if (highlightMessage && liveNode instanceof HTMLElement && liveNode.isConnected) {
    highlightTimelineMessageNode(liveNode);
  }
};

const buildTimelineItemsFromSourceNodes = (sources) => {
  const withTimestamps = [];
  let previousTimestamp = null;

  sources.forEach((source, index) => {
    const node = getTimelineSourceNode(source, { resolve: false });
    const apiTimestamp = isTimelineApiSource(source)
      ? parseTimelineTimestampCandidate(source.createTime || source.updateTime || "")
      : null;
    const timestamp =
      apiTimestamp !== null
        ? apiTimestamp
        : node instanceof HTMLElement
        ? extractTimelineTimestamp(node, index, previousTimestamp)
        : Number.isFinite(previousTimestamp)
          ? previousTimestamp + 60000
          : getTimelineSourceOrder(source, index) * 60000;
    previousTimestamp = timestamp;
    const order = getTimelineSourceOrder(source, index);
    const branchIndex = getTimelineSourceBranchIndex(source, index);
    const previewText = normalizeTimelineText(getTimelineSourceText(source));
    withTimestamps.push({
      key: getTimelineSourceKey(source, index),
      source,
      sourceMessage: isTimelineApiSource(source) ? source : null,
      node,
      messageId: source?.messageId || "",
      messageIndex: branchIndex,
      userOrder: Number.isFinite(source?.userOrder) ? source.userOrder : order,
      role: source?.role || "user",
      text: source?.text || previewText,
      timestamp,
      order,
      branchIndex,
      previewText,
    });
  });

  return {
    items: assignTimelinePositions(withTimestamps),
    allItems: withTimestamps,
    totalUserCount: withTimestamps.length,
  };
};

const syncTimelineNodeButtons = (content, items, contentHeight) => {
  if (!(content instanceof HTMLElement)) {
    return;
  }

  const existingButtons = Array.from(content.querySelectorAll(".chatgpt-toolkit-timeline-node"));
  const existingByKey = new Map();
  existingButtons.forEach((button) => {
    if (button instanceof HTMLButtonElement) {
      const key = button.dataset.timelineKey || "";
      if (key) {
        existingByKey.set(key, button);
      }
    }
  });

  const fragment = document.createDocumentFragment();
  const verticalPadding = 10;
  const usableHeight = Math.max(1, contentHeight - verticalPadding * 2);

  items.forEach((item, index) => {
    let nodeButton = existingByKey.get(item.key);
    if (!(nodeButton instanceof HTMLButtonElement)) {
      nodeButton = document.createElement("button");
      nodeButton.type = "button";
      nodeButton.className = "chatgpt-toolkit-timeline-node";
      nodeButton.innerHTML = `<span class="chatgpt-toolkit-timeline-dot"></span>`;
    }

    existingByKey.delete(item.key);
    nodeButton.dataset.timelineIndex = String(index);
    nodeButton.dataset.timelineKey = item.key;
    nodeButton.setAttribute("aria-label", t("timeline.jumpAria", { index: item.order || index + 1 }));

    const topPx = verticalPadding + item.position * usableHeight;
    const nextTop = `${topPx.toFixed(2)}px`;
    if (nodeButton.style.top !== nextTop) {
      nodeButton.style.top = nextTop;
    }

    fragment.appendChild(nodeButton);
  });

  existingByKey.forEach((button) => button.remove());
  content.replaceChildren(fragment);
};

const getTimelineActiveScrollRoot = () => {
  if (timelineBoundScrollRoot instanceof HTMLElement && timelineBoundScrollRoot.isConnected) {
    return timelineBoundScrollRoot;
  }

  if (timelineWindowScrollBound) {
    return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
  }

  return resolveTimelineScrollRoot();
};

const getTimelineViewportMetrics = (scrollRoot = getTimelineActiveScrollRoot()) => {
  const windowHeight = Math.max(
    0,
    window.innerHeight || document.documentElement?.clientHeight || 0,
  );
  const windowScrollTop = Math.max(
    0,
    window.scrollY || window.pageYOffset || document.documentElement?.scrollTop || 0,
  );
  const fallbackViewport = {
    top: windowScrollTop,
    bottom: windowScrollTop + windowHeight,
    center: windowScrollTop + windowHeight / 2,
    isDocumentLike: true,
    scrollRoot: null,
    rootRect: null,
  };

  if (!(scrollRoot instanceof HTMLElement) || isDocumentLikeScrollRoot(scrollRoot)) {
    return fallbackViewport;
  }

  const rootHeight = Math.max(0, scrollRoot.clientHeight);
  if (!(rootHeight > 32)) {
    return fallbackViewport;
  }

  const maxTop = Math.max(0, scrollRoot.scrollHeight - rootHeight);
  const top =
    typeof isConversationReverseScrollRoot === "function" && isConversationReverseScrollRoot(scrollRoot)
      ? maxTop + scrollRoot.scrollTop
      : Math.max(0, scrollRoot.scrollTop);
  return {
    top,
    bottom: top + rootHeight,
    center: top + rootHeight / 2,
    isDocumentLike: false,
    scrollRoot,
    rootRect: scrollRoot.getBoundingClientRect(),
  };
};

const getTimelineItemViewportBounds = (node, viewport) => {
  if (!(node instanceof HTMLElement) || !node.isConnected) {
    return null;
  }

  const rect = node.getBoundingClientRect();
  if (!(rect.height > 0)) {
    return null;
  }

  const rootRect = viewport.rootRect;
  if (
    viewport.isDocumentLike ||
    !rootRect ||
    !Number.isFinite(rootRect.top)
  ) {
    const top = rect.top + viewport.top;
    const bottom = rect.bottom + viewport.top;
    return {
      top,
      bottom,
      center: top + (bottom - top) / 2,
    };
  }

  const top = viewport.top + (rect.top - rootRect.top);
  const bottom = top + rect.height;
  return {
    top,
    bottom,
    center: top + rect.height / 2,
  };
};

const refreshTimelineItemViewportCache = (items, viewport = null) => {
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) {
    return false;
  }

  const metrics = viewport || getTimelineViewportMetrics();
  let measured = false;
  const nodesById = new Map();
  document.querySelectorAll("[data-message-author-role], [data-message-id], [data-chatgpt-selection-message-id]").forEach(node => {
    const root = typeof normalizeMessageNode === "function" ? normalizeMessageNode(node) : node;
    if (!(root instanceof HTMLElement)) return;
    if (typeof getDomMessageIdCandidates === "function") for (const id of getDomMessageIdCandidates(root)) nodesById.set(id, root);
  });

  safeItems.forEach((item) => {
    const liveNode = item.messageId ? nodesById.get(item.messageId) : getTimelineSourceNode(item?.source, { resolve: false });
    if (liveNode instanceof HTMLElement && liveNode.isConnected) {
      item.node = liveNode;
    }

    if (!(liveNode instanceof HTMLElement)) item.node = null;
    const bounds = getTimelineItemViewportBounds(liveNode, metrics);
    if (!bounds) {
      item.viewportTop = Number.NaN;
      item.viewportBottom = Number.NaN;
      item.viewportCenter = Number.NaN;
      return;
    }

    measured = true;
    item.viewportTop = bounds.top;
    item.viewportBottom = bounds.bottom;
    item.viewportCenter = bounds.center;
  });

  return measured;
};

const resolveTimelineNearestIndexFromCache = (viewport) => {
  if (!viewport || timelineState.items.length === 0) {
    return -1;
  }

  let nearestVisibleIndex = -1;
  let nearestVisibleDistance = Number.POSITIVE_INFINITY;
  let nearestFallbackIndex = -1;
  let nearestFallbackDistance = Number.POSITIVE_INFINITY;

  timelineState.items.forEach((item, index) => {
    const top = Number(item?.viewportTop);
    const bottom = Number(item?.viewportBottom);
    const center = Number(item?.viewportCenter);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || !Number.isFinite(center)) {
      return;
    }

    const distance = Math.abs(center - viewport.center);
    const isVisible = bottom > viewport.top && top < viewport.bottom;

    if (isVisible) {
      if (distance < nearestVisibleDistance) {
        nearestVisibleDistance = distance;
        nearestVisibleIndex = index;
      }
      return;
    }

    if (distance < nearestFallbackDistance) {
      nearestFallbackDistance = distance;
      nearestFallbackIndex = index;
    }
  });

  return nearestVisibleIndex >= 0 ? nearestVisibleIndex : nearestFallbackIndex;
};

const syncTimelineActiveFromViewport = () => {
  if (isTimelineInteractionLocked()) {
    return true;
  }
  if (timelineState.items.length === 0) {
    return false;
  }

  const viewport = getTimelineViewportMetrics();
  if (Date.now() - (timelineState.viewportMeasuredAt || 0) >= 100) {
    refreshTimelineItemViewportCache(timelineState.items, viewport);
    timelineState.viewportMeasuredAt = Date.now();
  }
  let nextIndex = resolveTimelineNearestIndexFromCache(viewport);
  if (nextIndex < 0) {
    const measured = refreshTimelineItemViewportCache(timelineState.items, viewport);
    if (!measured) {
      return false;
    }
    nextIndex = resolveTimelineNearestIndexFromCache(viewport);
  }

  if (nextIndex >= 0 && nextIndex !== timelineState.activeIndex) {
    setTimelineActiveIndex(nextIndex);
  }
  return nextIndex >= 0;
};

const hasTimelineSourceChangedOnScroll = () => {
  const now = Date.now();
  if (now - (timelineState.sourceCheckAt || 0) < TIMELINE_SOURCE_SYNC_INTERVAL_MS) {
    return false;
  }
  timelineState.sourceCheckAt = now;

  const sourceNodes = getTimelineSourceNodes();
  const sourceSignature = buildTimelineSourceSignature(sourceNodes);
  return !isSameTimelineSource(sourceNodes, sourceSignature);
};

const onTimelineWindowScroll = () => {
  if (document.hidden || document.visibilityState === "hidden") {
    return;
  }
  if (!timelineState.visible) {
    return;
  }
  if (isTimelineInteractionLocked()) {
    return;
  }
  if (timelineScrollTicking) {
    return;
  }
  timelineScrollTicking = true;
  requestAnimationFrame(() => {
    timelineScrollTicking = false;
    if (hasTimelineSourceChangedOnScroll()) {
      scheduleTimelineRefresh();
      return;
    }
    if (timelineState.items.length === 0) {
      scheduleTimelineRefresh();
      return;
    }
    const synced = syncTimelineActiveFromViewport();
    if (!synced) {
      scheduleTimelineRefresh();
    }
  });
};

const isDocumentLikeScrollRoot = (root) =>
  root === document.scrollingElement ||
  root === document.documentElement ||
  root === document.body;

const resolveTimelineScrollRoot = () => {
  if (typeof resolveConversationScrollRoot === "function") {
    const conversationRoot = resolveConversationScrollRoot();
    if (conversationRoot instanceof HTMLElement) {
      return conversationRoot;
    }
  }

  const main =
    typeof getConversationMain === "function"
      ? getConversationMain()
      : document.querySelector("main");
  if (main instanceof HTMLElement) {
    const mainRoot = main.closest("[data-scroll-root]");
    if (mainRoot instanceof HTMLElement) {
      return mainRoot;
    }

    const scopedRoots = Array.from(document.querySelectorAll("[data-scroll-root]")).filter(
      (root) =>
        root instanceof HTMLElement &&
        (root.contains(main) || main.contains(root)),
    );
    const scopedScrollableRoot = scopedRoots.find(
      (root) => root.scrollHeight > root.clientHeight + 24,
    );
    if (scopedScrollableRoot instanceof HTMLElement) {
      return scopedScrollableRoot;
    }
    if (scopedRoots[0] instanceof HTMLElement) {
      return scopedRoots[0];
    }

    let current = main.parentElement;
    while (current instanceof HTMLElement && current !== document.body) {
      const style = window.getComputedStyle(current);
      const overflowY = style?.overflowY || "";
      const hasScrollableOverflow =
        overflowY === "auto" ||
        overflowY === "scroll" ||
        overflowY === "overlay";
      if (hasScrollableOverflow && current.scrollHeight > current.clientHeight + 24) {
        return current;
      }
      current = current.parentElement;
    }
  }

  const fallbackRoot = Array.from(document.querySelectorAll("[data-scroll-root]")).find(
    (root) => root instanceof HTMLElement && root.scrollHeight > root.clientHeight + 24,
  );
  if (fallbackRoot instanceof HTMLElement) {
    return fallbackRoot;
  }

  if (document.scrollingElement instanceof HTMLElement) {
    return document.scrollingElement;
  }

  return null;
};

const getSidebarRightEdge = () => {
  const viewportWidth = window.innerWidth;
  const candidates = [];
  const selectors = [
    'aside',
    '[data-testid*="sidebar"]',
    'nav[aria-label]',
    '[class*="sidebar"]',
  ];

  selectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((element) => {
      if (!(element instanceof HTMLElement)) {
        return;
      }
      const rect = element.getBoundingClientRect();
      if (rect.width < 40 || rect.height < window.innerHeight * 0.35) {
        return;
      }
      if (rect.left > viewportWidth * 0.5 || rect.right <= 0) {
        return;
      }
      candidates.push(rect.right);
    });
  });

  if (candidates.length === 0) {
    return 16;
  }
  return Math.max(...candidates);
};

const updateTimelinePosition = () => {
  const timeline = document.getElementById(TIMELINE_ID);
  if (!(timeline instanceof HTMLElement)) {
    return;
  }
  if (isTimelineInteractionLocked()) {
    return;
  }

  if (
    timelineState.manualPosition &&
    Number.isFinite(timelineState.manualPosition.left) &&
    Number.isFinite(timelineState.manualPosition.top)
  ) {
    const rect = timeline.getBoundingClientRect();
    const width = rect.width || timeline.offsetWidth || 64;
    const height = rect.height || timeline.offsetHeight || Math.round(window.innerHeight * 0.65);
    const maxLeft = Math.max(TIMELINE_DRAG_MARGIN, window.innerWidth - width - TIMELINE_DRAG_MARGIN);
    const maxTop = Math.max(TIMELINE_DRAG_MARGIN, window.innerHeight - height - TIMELINE_DRAG_MARGIN);
    const left = clampTimelineValue(
      Math.round(timelineState.manualPosition.left),
      TIMELINE_DRAG_MARGIN,
      maxLeft
    );
    const top = clampTimelineValue(
      Math.round(timelineState.manualPosition.top),
      TIMELINE_DRAG_MARGIN,
      maxTop
    );
    timeline.style.left = `${left}px`;
    timeline.style.top = `${top}px`;
    timeline.style.transform = "none";
    timelineState.manualPosition = { left, top };
    updateTimelineBubblePlacement();
    return;
  }

  const rightEdge = getSidebarRightEdge();
  const rect = timeline.getBoundingClientRect();
  const width = rect.width || timeline.offsetWidth || 64;
  const height = rect.height || timeline.offsetHeight || Math.round(window.innerHeight * 0.65);
  const maxLeft = Math.max(8, window.innerWidth - 80);
  const left = Math.min(maxLeft, Math.max(8, Math.round(rightEdge + 10)));
  const maxTop = Math.max(TIMELINE_DRAG_MARGIN, window.innerHeight - height - TIMELINE_DRAG_MARGIN);
  const top = clampTimelineValue(
    Math.round((window.innerHeight - height) / 2),
    TIMELINE_DRAG_MARGIN,
    maxTop
  );
  timeline.style.left = `${left}px`;
  timeline.style.top = `${top}px`;
  timeline.style.transform = "none";
  updateTimelineBubblePlacement();
};

const setTimelineManualPosition = (timeline, left, top, options = {}) => {
  if (!(timeline instanceof HTMLElement)) {
    return;
  }

  const { persist = true, updateBubble = true, bounds = null } = options;
  const rect = bounds ? null : timeline.getBoundingClientRect();
  const width = bounds?.width || rect?.width || timeline.offsetWidth || 64;
  const height = bounds?.height || rect?.height || timeline.offsetHeight || Math.round(window.innerHeight * 0.65);
  const maxLeft =
    bounds?.maxLeft || Math.max(TIMELINE_DRAG_MARGIN, window.innerWidth - width - TIMELINE_DRAG_MARGIN);
  const maxTop =
    bounds?.maxTop || Math.max(TIMELINE_DRAG_MARGIN, window.innerHeight - height - TIMELINE_DRAG_MARGIN);
  const nextLeft = clampTimelineValue(Math.round(left), TIMELINE_DRAG_MARGIN, maxLeft);
  const nextTop = clampTimelineValue(Math.round(top), TIMELINE_DRAG_MARGIN, maxTop);

  timeline.style.left = `${nextLeft}px`;
  timeline.style.top = `${nextTop}px`;
  timeline.style.transform = "none";

  timelineState.manualPosition = {
    left: nextLeft,
    top: nextTop,
  };

  if (persist) {
    saveTimelinePosition(timelineState.manualPosition);
  }
  if (updateBubble) {
    updateTimelineBubblePlacement();
  }
};

const enableTimelineDrag = (timeline) => {
  if (!(timeline instanceof HTMLElement) || timeline.dataset.dragEnabled === "1") {
    return;
  }

  const header = timeline.querySelector(".chatgpt-toolkit-timeline-header");
  if (!(header instanceof HTMLElement)) {
    return;
  }

  timeline.dataset.dragEnabled = "1";
  let isDragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;
  let pendingLeft = 0;
  let pendingTop = 0;
  let dragBounds = null;
  let baseTransform = "";

  const dragController = createRafDragController(({ translateX, translateY, transform }) => {
    applyDragTransform(timeline, translateX, translateY, transform);
  });

  const onPointerMove = (event) => {
    if (!isDragging) {
      return;
    }

    const deltaX = event.clientX - startX;
    const deltaY = event.clientY - startY;

    if (!moved) {
      const distanceSquared = deltaX * deltaX + deltaY * deltaY;
      if (distanceSquared < TIMELINE_DRAG_THRESHOLD * TIMELINE_DRAG_THRESHOLD) {
        return;
      }
      moved = true;
      timelineState.dragging = true;
      timeline.classList.add("is-dragging");
      timeline.style.willChange = "transform";
      timeline.style.pointerEvents = "none";
      hideTimelinePreview();
      hideTimelineHint();
      document.documentElement.style.userSelect = "none";
    }

    if (!dragBounds) {
      return;
    }

    const nextLeft = clampTimelineValue(
      startLeft + deltaX,
      TIMELINE_DRAG_MARGIN,
      dragBounds.maxLeft
    );
    const nextTop = clampTimelineValue(
      startTop + deltaY,
      TIMELINE_DRAG_MARGIN,
      dragBounds.maxTop
    );
    pendingLeft = nextLeft;
    pendingTop = nextTop;
    dragController.schedule({
      translateX: nextLeft - startLeft,
      translateY: nextTop - startTop,
      transform: baseTransform,
    });
  };

  const stopDragging = (event) => {
    if (!isDragging) {
      return;
    }
    isDragging = false;
    timelineState.pointerDown = false;
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", stopDragging);
    document.removeEventListener("pointercancel", stopDragging);
    if (moved) {
      dragController.cancel();
      setTimelineManualPosition(timeline, pendingLeft, pendingTop, {
        persist: true,
        updateBubble: true,
        bounds: dragBounds,
      });
    } else {
      dragController.cancel();
      resetDragTransform(timeline, baseTransform);
    }

    timelineState.dragging = false;
    timeline.classList.remove("is-dragging");
    timeline.style.willChange = "";
    timeline.style.pointerEvents = "";
    document.documentElement.style.userSelect = "";
    dragBounds = null;
    baseTransform = "";
    moved = false;
    if (timelineState.refreshPending) {
      timelineState.refreshPending = false;
      scheduleTimelineRefresh();
    }
  };

  header.style.touchAction = "none";
  header.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }

    const target = event.target;
    if (target instanceof Element && target.closest("button, a, input, select, textarea, [role='button']")) {
      return;
    }

    event.preventDefault();
    const rect = timeline.getBoundingClientRect();
    const width = rect.width || timeline.offsetWidth || 64;
    const height = rect.height || timeline.offsetHeight || Math.round(window.innerHeight * 0.65);
    dragBounds = {
      width,
      height,
      maxLeft: Math.max(TIMELINE_DRAG_MARGIN, window.innerWidth - width - TIMELINE_DRAG_MARGIN),
      maxTop: Math.max(TIMELINE_DRAG_MARGIN, window.innerHeight - height - TIMELINE_DRAG_MARGIN),
    };
    isDragging = true;
    timelineState.pointerDown = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    pendingLeft = rect.left;
    pendingTop = rect.top;
    hideTimelinePreview();
    hideTimelineHint();
    baseTransform = timeline.style.transform && timeline.style.transform !== "none"
      ? timeline.style.transform
      : "";
    resetDragTransform(timeline, baseTransform);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", stopDragging);
    document.addEventListener("pointercancel", stopDragging);
  });
};

const handleTimelineWheel = (event) => {
  const elements = getTimelineElements();
  const track = elements?.track;
  if (!(track instanceof HTMLElement)) {
    return;
  }
  const maxScrollTop = getTimelineTrackMaxScrollTop(track);
  // Prevent default scroll only when the timeline has scrollable content
  if (maxScrollTop > 1) {
    event.preventDefault();
    event.stopPropagation();
  } else {
    return;
  }

  if (timelineState.items.length === 0) {
    showTimelineHint(state.isCollapsed ? t("timeline.hintRestore") : t("timeline.hintNoMore"));
    return;
  }

  const rawDelta = normalizeTimelineWheelDelta(event);
  if (rawDelta === 0) {
    return;
  }

  const delta = compressTimelineWheelDelta(rawDelta);
  if (delta === 0) {
    return;
  }

  const previousScrollTop = track.scrollTop;
  const nextScrollTop = clampTimelineValue(previousScrollTop + delta, 0, maxScrollTop);
  track.scrollTop = nextScrollTop;

  if (delta < 0 && previousScrollTop <= 0 && nextScrollTop <= 0) {
    showTimelineHint(state.isCollapsed ? t("timeline.hintRestore") : t("timeline.hintNoMore"));
  }
};

const handleTimelineClick = (event) => {
  const target = event.target;
  const retryButton =
    target instanceof Element ? target.closest('[data-action="timeline-index-retry"]') : null;
  if (retryButton instanceof HTMLElement) {
    event.preventDefault();
    if (typeof loadConversationIndex === "function") {
      loadConversationIndex({ force: true })
        .then(() => {
          if (timelineState.visible) forceTimelineRefresh();
        })
        .catch((error) => {
          showTimelineHint(getExportApiErrorText(error, t("timeline.indexUnavailable")), 4000);
        });
    }
    return;
  }

  const nodeButton =
    target instanceof Element
      ? target.closest("[data-timeline-index]")
      : target instanceof Node && target.parentElement
        ? target.parentElement.closest("[data-timeline-index]")
        : null;

  if (!(nodeButton instanceof HTMLElement)) {
    return;
  }

  const index = Number(nodeButton.dataset.timelineIndex);
  if (Number.isNaN(index)) {
    return;
  }

  setTimelineActiveIndex(index, {
    scrollToMessage: true,
    highlightMessage: true,
  });
};

const resolveTimelineNodeIndex = (target) => {
  const nodeButton =
    target instanceof Element
      ? target.closest("[data-timeline-index]")
      : target instanceof Node && target.parentElement
        ? target.parentElement.closest("[data-timeline-index]")
        : null;

  if (!(nodeButton instanceof HTMLElement)) {
    return -1;
  }

  const index = Number(nodeButton.dataset.timelineIndex);
  return Number.isNaN(index) ? -1 : index;
};

const handleTimelineMouseMove = (event) => {
  const timeline = document.getElementById(TIMELINE_ID);
  if (timeline instanceof HTMLElement && timeline.classList.contains("is-dragging")) {
    return;
  }

  const index = resolveTimelineNodeIndex(event.target);
  if (index < 0) {
    hideTimelinePreview();
    return;
  }
  if (index === timelineState.hoverIndex) {
    return;
  }
  showTimelinePreview(index);
};

const handleTimelineMouseLeave = () => {
  hideTimelinePreview();
};

const clearTimelineRefreshTimer = () => {
  if (timelineRefreshTimer) {
    clearTimeout(timelineRefreshTimer);
    timelineRefreshTimer = null;
  }
};

const forceTimelineRefresh = () => {
  clearTimelineJumpResolveTimer();
  clearTimelineJumpScrollTimer();
  timelineState.rendered = false;
  timelineState.sourceSignature = "";
  timelineState.signature = "";
  timelineState.contentHeight = 0;
  timelineState.sourceCheckAt = 0;

  if (!timelineState.visible) {
    return;
  }

  clearTimelineRefreshTimer();
  renderTimeline();
};

const setTimelineScrollListenerEnabled = (enabled) => {
  if (enabled && (document.hidden || document.visibilityState === "hidden")) {
    enabled = false;
  }

  if (enabled) {
    const nextRoot = resolveTimelineScrollRoot();
    if (timelineBoundScrollRoot && timelineBoundScrollRoot !== nextRoot) {
      timelineBoundScrollRoot.removeEventListener("scroll", onTimelineWindowScroll);
      timelineBoundScrollRoot = null;
    }

    const bindWindowFallback =
      !(nextRoot instanceof HTMLElement) || isDocumentLikeScrollRoot(nextRoot);

    if (!bindWindowFallback && nextRoot instanceof HTMLElement && timelineBoundScrollRoot !== nextRoot) {
      nextRoot.addEventListener("scroll", onTimelineWindowScroll, { passive: true });
      timelineBoundScrollRoot = nextRoot;
    } else if (bindWindowFallback && timelineBoundScrollRoot) {
      timelineBoundScrollRoot.removeEventListener("scroll", onTimelineWindowScroll);
      timelineBoundScrollRoot = null;
    }

    if (bindWindowFallback && !timelineWindowScrollBound) {
      window.addEventListener("scroll", onTimelineWindowScroll, { passive: true });
      timelineWindowScrollBound = true;
    } else if (!bindWindowFallback && timelineWindowScrollBound) {
      window.removeEventListener("scroll", onTimelineWindowScroll);
      timelineWindowScrollBound = false;
    }

    timelineScrollListenerAdded = timelineWindowScrollBound || timelineBoundScrollRoot instanceof HTMLElement;
    return;
  }

  if (!timelineScrollListenerAdded) {
    if (timelineBoundScrollRoot) {
      timelineBoundScrollRoot.removeEventListener("scroll", onTimelineWindowScroll);
      timelineBoundScrollRoot = null;
    }
    if (timelineWindowScrollBound) {
      window.removeEventListener("scroll", onTimelineWindowScroll);
      timelineWindowScrollBound = false;
    }
    timelineScrollListenerAdded = false;
    return;
  }

  if (timelineWindowScrollBound) {
    window.removeEventListener("scroll", onTimelineWindowScroll);
    timelineWindowScrollBound = false;
  }
  if (timelineBoundScrollRoot) {
    timelineBoundScrollRoot.removeEventListener("scroll", onTimelineWindowScroll);
    timelineBoundScrollRoot = null;
  }
  timelineScrollListenerAdded = false;
  timelineScrollTicking = false;
};

const destroyTimeline = () => {
  cancelTimelineProgrammaticJump();
  clearTimelineJumpUserIntentListeners();
  clearTimelineJumpResolveTimer();
  clearTimelineJumpScrollTimer();
  clearTimelineRefreshTimer();
  if (timelineHintTimer) {
    clearTimeout(timelineHintTimer);
    timelineHintTimer = null;
  }
  if (timelineHighlightTimer) {
    clearTimeout(timelineHighlightTimer);
    timelineHighlightTimer = null;
  }

  document
    .querySelectorAll(".chatgpt-toolkit-timeline-target")
    .forEach((node) => node.classList.remove("chatgpt-toolkit-timeline-target"));

  const timeline = document.getElementById(TIMELINE_ID);
  if (timeline instanceof HTMLElement) {
    timeline.remove();
  }

  setTimelineScrollListenerEnabled(false);
  timelineState.items = [];
  timelineState.allItems = [];
  timelineState.sourceNodes = [];
  timelineState.sourceSignature = "";
  timelineState.totalUserCount = 0;
  timelineState.activeIndex = -1;
  timelineState.hoverIndex = -1;
  timelineState.signature = "";
  timelineState.contentHeight = 0;
  timelineState.rendered = false;
  timelineState.refreshPending = false;
  timelineState.sourceCheckAt = 0;
};

const updateTimelineCount = (currentNodeOrder, totalCount) => {
  const elements = getTimelineElements();
  const count = elements?.count;
  if (!(count instanceof HTMLElement)) {
    return;
  }
  const current = Number.isFinite(currentNodeOrder) ? Math.max(0, Math.trunc(currentNodeOrder)) : 0;
  const total = Number.isFinite(totalCount) ? Math.max(0, Math.trunc(totalCount)) : 0;
  const retry = timelineState.rendered
    ? document.querySelector(`#${TIMELINE_ID} [data-action="timeline-index-retry"]`)
    : null;

  if (timelineState.countPending) {
    // A page fragment is not a full-history denominator while completion runs.
    count.textContent = t("timeline.countLoading");
    count.dataset.state = "loading";
    count.title = t("timeline.countLoadingTitle");
    count.setAttribute("aria-label", t("timeline.countLoadingTitle"));
    if (retry instanceof HTMLElement) {
      retry.hidden = true;
    }
    return;
  }

  count.textContent = timelineState.countPartial
    ? t("timeline.countLoaded", { count: total }) : `${current}/${total}`;
  count.dataset.state = timelineState.indexBlocked
    ? "blocked"
    : timelineState.countStale
      ? "stale"
      : timelineState.countPartial
        ? "partial"
        : "complete";
  const reasonKey = timelineState.indexBlocked
    ? "timeline.indexUnavailable"
    : timelineState.countPartial
      ? "timeline.partialCount"
      : timelineState.countStale
        ? "timeline.indexStale"
        : "timeline.fullCount";
  const updatedAt = timelineState.indexUpdatedAt
    ? new Date(timelineState.indexUpdatedAt).toLocaleString()
    : "";
  count.title = updatedAt
    ? `${t(reasonKey)} ${t("timeline.indexUpdatedAt", { time: updatedAt })}`
    : t(reasonKey);
  count.setAttribute("aria-label", timelineState.countPartial
    ? `${count.textContent}. ${t(reasonKey)}` : t("timeline.countAria", { current, total }));

  if (retry instanceof HTMLElement) {
    retry.hidden = !(timelineState.indexBlocked || timelineState.countStale || timelineState.countPartial);
  }
};

const updateTimelineToggleButton = () => {
  const button = document.querySelector(`#${TOOLKIT_ID} [data-action="timeline-toggle"]`);
  if (!(button instanceof HTMLButtonElement)) {
    return;
  }
  if (timelineState.visible) {
    button.textContent = t("toolbar.timelineHide");
    button.setAttribute("aria-label", t("toolbar.timelineHide"));
  } else {
    button.textContent = t("toolbar.timelineShow");
    button.setAttribute("aria-label", t("toolbar.timelineShow"));
  }
};

const refreshTimelineLocalization = () => {
  const timeline = document.getElementById(TIMELINE_ID);
  if (!(timeline instanceof HTMLElement)) {
    updateTimelineToggleButton();
    return;
  }

  timeline.setAttribute("aria-label", t("timeline.ariaLabel"));

  const title = timeline.querySelector(".chatgpt-toolkit-timeline-title");
  if (title instanceof HTMLElement) {
    title.textContent = t("timeline.title");
  }

  updateTimelineToggleButton();

  const currentItem = timelineState.items[timelineState.activeIndex];
  updateTimelineCount(currentItem?.order || 0, timelineState.totalUserCount);

  const nodes = timeline.querySelectorAll(".chatgpt-toolkit-timeline-node");
  nodes.forEach((node) => {
    if (!(node instanceof HTMLElement)) {
      return;
    }
    const index = Number(node.dataset.timelineIndex);
    if (Number.isNaN(index)) {
      return;
    }
    const item = timelineState.items[index];
    node.setAttribute("aria-label", t("timeline.jumpAria", { index: item?.order || index + 1 }));
  });

  hideTimelinePreview();
  hideTimelineHint();
};

const setTimelineVisibility = (visible, options = {}) => {
  const { persist = true } = options;
  timelineState.visible = !!visible;
  if (persist) {
    saveTimelineVisibility(timelineState.visible);
  }
  updateTimelineToggleButton();

  const timeline = document.getElementById(TIMELINE_ID);
  if (timeline instanceof HTMLElement) {
    timeline.classList.toggle("is-hidden", !timelineState.visible);
  }

  if (!timelineState.visible) {
    destroyTimeline();
    return;
  }

  renderTimeline();
};

const toggleTimelineVisibility = () => {
  setTimelineVisibility(!timelineState.visible, { persist: true });
};

const ensureTimeline = () => {
  if (!timelineState.visible) {
    return null;
  }

  const existingTimeline = document.getElementById(TIMELINE_ID);
  if (existingTimeline) {
    const existingTrack = existingTimeline.querySelector(`#${TIMELINE_TRACK_ID}`);
    ensureTimelineTrackContent(existingTrack);
    const existingCount = existingTimeline.querySelector(`#${TIMELINE_COUNT_ID}`);
    if (!(existingCount instanceof HTMLElement)) {
      const panel = existingTimeline.querySelector(".chatgpt-toolkit-timeline-panel");
      if (panel instanceof HTMLElement) {
        let header = panel.querySelector(".chatgpt-toolkit-timeline-header");
        if (!(header instanceof HTMLElement)) {
          header = document.createElement("div");
          header.className = "chatgpt-toolkit-timeline-header";
          const existingTitle = panel.querySelector(".chatgpt-toolkit-timeline-title");
          if (existingTitle instanceof HTMLElement) {
            header.appendChild(existingTitle);
          } else {
            const title = document.createElement("span");
            title.className = "chatgpt-toolkit-timeline-title";
            title.textContent = t("timeline.title");
            header.appendChild(title);
          }
          panel.prepend(header);
        }
        const count = document.createElement("span");
        count.id = TIMELINE_COUNT_ID;
        count.className = "chatgpt-toolkit-timeline-count";
        count.textContent = "0/0";
        header.appendChild(count);
      }
    }
    existingTimeline.setAttribute("aria-label", t("timeline.ariaLabel"));
    const existingHeader = existingTimeline.querySelector(".chatgpt-toolkit-timeline-header");
    if (existingHeader instanceof HTMLElement && !existingHeader.querySelector('[data-action="timeline-index-retry"]')) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "chatgpt-toolkit-timeline-retry";
      retry.dataset.action = "timeline-index-retry";
      retry.hidden = true;
      retry.textContent = "↻";
      retry.setAttribute("aria-label", t("timeline.retryIndex"));
      retry.title = t("timeline.retryIndex");
      existingHeader.appendChild(retry);
    }
    existingTimeline.classList.toggle("is-hidden", !timelineState.visible);
    enableTimelineDrag(existingTimeline);
    updateTimelinePosition();
    setTimelineScrollListenerEnabled(true);
    return existingTimeline;
  }

  if (!document.body) {
    return null;
  }

  const timeline = document.createElement("section");
  timeline.id = TIMELINE_ID;
  timeline.className = "chatgpt-toolkit-timeline";
  if (!timelineState.visible) {
    timeline.classList.add("is-hidden");
  }
  timeline.setAttribute("aria-label", t("timeline.ariaLabel"));
  timeline.innerHTML = `
    <div class="chatgpt-toolkit-timeline-panel">
      <div class="chatgpt-toolkit-timeline-header">
        <span class="chatgpt-toolkit-timeline-title">${t("timeline.title")}</span>
        <span id="${TIMELINE_COUNT_ID}" class="chatgpt-toolkit-timeline-count">0/0</span>
        <button type="button" class="chatgpt-toolkit-timeline-retry" data-action="timeline-index-retry" hidden aria-label="${t("timeline.retryIndex")}" title="${t("timeline.retryIndex")}">↻</button>
      </div>
      <div id="${TIMELINE_TRACK_ID}" class="chatgpt-toolkit-timeline-track">
        <div class="${TIMELINE_CONTENT_CLASS}"></div>
      </div>
    </div>
    <div id="${TIMELINE_PREVIEW_ID}" class="chatgpt-toolkit-timeline-preview"></div>
    <div id="${TIMELINE_HINT_ID}" class="chatgpt-toolkit-timeline-hint"></div>
  `;

  timeline.addEventListener("wheel", handleTimelineWheel, { passive: false });
  timeline.addEventListener("click", handleTimelineClick);
  timeline.addEventListener("mousemove", handleTimelineMouseMove);
  timeline.addEventListener("mouseleave", handleTimelineMouseLeave);

  setTimelineScrollListenerEnabled(true);
  document.body.appendChild(timeline);
  enableTimelineDrag(timeline);
  updateTimelinePosition();
  syncToolkitTheme();
  return timeline;
};

const renderTimeline = () => {
  updateTimelineToggleButton();
  if (document.hidden || document.visibilityState === "hidden") {
    markTimelineRefreshPending();
    setTimelineScrollListenerEnabled(false);
    return;
  }
  if (!timelineState.visible) {
    destroyTimeline();
    return;
  }

  const conversationChanged = ensureConversationState();
  if (conversationChanged) {
    clearTimelineJumpResolveTimer();
    clearTimelineJumpScrollTimer();
    timelineState.items = [];
    timelineState.allItems = [];
    timelineState.activeIndex = -1;
    timelineState.sourceCheckAt = 0;
    updateTimelineCount(0, 0);
    hideTimelinePreview();
    hideTimelineHint();
    scheduleTimelineRefresh();
    return;
  }
  if (isTimelineInteractionLocked()) {
    markTimelineRefreshPending();
    return;
  }
  timelineState.refreshPending = false;
  // Mark rendering in progress to prevent MutationObserver loops
  window.__toolkitIsRendering = true;
  try {
  const timeline = ensureTimeline();
  if (!timeline) {
    return;
  }
  timeline.classList.toggle("is-hidden", !timelineState.visible);
  if (!timelineState.visible) {
    destroyTimeline();
    return;
  }

  const elements = getTimelineElements();
  const track = elements?.track;
  const content = elements?.content || ensureTimelineTrackContent(track);
  if (!(track instanceof HTMLElement) || !(content instanceof HTMLElement)) {
    return;
  }
  if (track.clientHeight <= 0) {
    scheduleTimelineRefresh();
    return;
  }

  const previousScrollTop = track.scrollTop;
  const previousMaxScroll = Math.max(0, track.scrollHeight - track.clientHeight);
  const previousItems = timelineState.items;
  const previousActiveKey = previousItems[timelineState.activeIndex]?.key || null;
  const previousHoverKey = previousItems[timelineState.hoverIndex]?.key || null;
  const sourceNodes = getTimelineSourceNodes();
  const sourceSignature = buildTimelineSourceSignature(sourceNodes);
  const sourceStable = timelineState.rendered && isSameTimelineSource(sourceNodes, sourceSignature);

  const timelineData = sourceStable
    ? null
    : buildTimelineItemsFromSourceNodes(sourceNodes);
  const nextItems = sourceStable ? timelineState.items : timelineData.items;
  const nextAllItems = sourceStable ? timelineState.allItems : timelineData.allItems;
  const totalUserCount = sourceStable ? sourceNodes.length : timelineData.totalUserCount;
  const nextSignature = sourceStable ? timelineState.signature : buildTimelineSignature(nextItems);
  const contentHeight = calculateTimelineContentHeight(track.clientHeight, nextItems.length);
  content.style.height = `${contentHeight}px`;
  const shouldRebuild =
    !timelineState.rendered ||
    !sourceStable ||
    timelineState.signature !== nextSignature ||
    timelineState.contentHeight !== contentHeight;

  if (shouldRebuild) {
    syncTimelineNodeButtons(content, nextItems, contentHeight);

    const nextMaxScroll = Math.max(0, contentHeight - track.clientHeight);
    if (nextMaxScroll > 0) {
      if (previousMaxScroll > 0) {
        const scrollRatio = previousScrollTop / previousMaxScroll;
        track.scrollTop = clampTimelineValue(scrollRatio * nextMaxScroll, 0, nextMaxScroll);
      } else {
        track.scrollTop = nextMaxScroll;
      }
    } else {
      track.scrollTop = 0;
    }
  }

  timelineState.items = nextItems;
  timelineState.allItems = nextAllItems;
  timelineState.sourceNodes = sourceNodes;
  timelineState.sourceSignature = sourceSignature;
  timelineState.totalUserCount = totalUserCount;
  timelineState.signature = nextSignature;
  timelineState.contentHeight = contentHeight;
  timelineState.rendered = true;
  refreshTimelineItemViewportCache(timelineState.items);

  if (timelineState.items.length === 0) {
    timelineState.activeIndex = -1;
    track.scrollTop = 0;
    updateTimelineCount(0, timelineState.totalUserCount);
    hideTimelinePreview();
    return;
  }

  let nextActiveIndex = previousActiveKey
    ? timelineState.items.findIndex((item) => item.key === previousActiveKey)
    : -1;
  if (nextActiveIndex < 0) {
    nextActiveIndex = timelineState.items.length - 1;
  }
  setTimelineActiveIndex(nextActiveIndex);
  syncTimelineActiveFromViewport();

  if (previousHoverKey) {
    const nextHoverIndex = timelineState.items.findIndex((item) => item.key === previousHoverKey);
    if (nextHoverIndex >= 0) {
      showTimelinePreview(nextHoverIndex);
    } else {
      hideTimelinePreview();
    }
  }
  } finally {
    window.__toolkitIsRendering = false;
  }
};

const scheduleTimelineRefresh = () => {
  if (document.hidden || document.visibilityState === "hidden") {
    clearTimelineRefreshTimer();
    markTimelineRefreshPending();
    return;
  }
  if (!timelineState.visible) {
    clearTimelineRefreshTimer();
    return;
  }
  if (isTimelineInteractionLocked()) {
    markTimelineRefreshPending();
    return;
  }
  if (timelineRefreshTimer) {
    return;
  }
  timelineRefreshTimer = setTimeout(() => {
    timelineRefreshTimer = null;
    if (isTimelineInteractionLocked()) {
      markTimelineRefreshPending();
      return;
    }
    renderTimeline();
  }, 120);
};
