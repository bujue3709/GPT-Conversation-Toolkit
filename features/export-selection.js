/*
 * ChatGPT Conversation Toolkit - Selective conversation export
 */
const EXPORT_SELECTION_MODAL_ID = "chatgpt-toolkit-export-selection-modal";
const EXPORT_SELECTION_PAGE_SIZE = 50;

const exportSelectionState = {
  isOpen: false,
  loading: false,
  loadToken: 0,
  preparedExport: null,
  turns: [],
  selectedTurnIds: new Set(),
  scope: EXPORT_SCOPE_ALL,
  roleFilter: TOOLKIT_EXPORT_ROLE_ALL,
  format: TOOLKIT_EXPORT_FORMAT_JSON,
  includeImages: false,
  page: 0,
  lastSelectedTurnIndex: -1,
  error: null,
  requiresPartialConsent: false,
  consentError: null,
  cacheNotice: null,
  previousFocus: null,
  preparationController: null,
};

let exportSelectionImageProgress = null;
const setExportSelectionImageProgress = (progress) => {
  exportSelectionImageProgress = progress && { ...progress, estimateAt: Date.now(), remainingMs: progress.completed > 0 ? (Date.now() - progress.startedAt) / progress.completed * (progress.total - progress.completed) : null };
};
let exportSelectionProgressTimer = null;
let exportSelectionProgressStarted = 0;
const updateExportSelectionProgress = (message, tone = "info") => {
  const modal = getExportSelectionModal();
  if (!modal || !exportSelectionState.isOpen) return;
  const status = modal.querySelector("[data-export-selection-progress]");
  if (status && message !== undefined) {
    status.hidden = false;
    status.textContent = message;
    status.dataset.tone = tone;
  }
  const busy = exportInProgress;
  modal.setAttribute("aria-busy", String(busy));
  const button = modal.querySelector("[data-export-selection-export-button]");
  if (button) {
    button.disabled = busy || !getExportSelectionResultPreview()?.messageCount;
    button.textContent = t(busy ? "exportImages.running" : "exportSelection.export");
  }
  modal.querySelectorAll("select, input, [data-export-selection-action='select-all'], [data-export-selection-action='clear'], [data-export-selection-action='invert']").forEach(control => { control.disabled = busy; });
  if (!busy) {
    clearInterval(exportSelectionProgressTimer);
    exportSelectionProgressTimer = null;
  }
};
let exportSelectionEscapeBound = false;

const escapeExportSelectionHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const truncateExportSelectionText = (value, maxLength = 180) => {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`;
};

const formatExportSelectionTime = (value) => {
  const timestamp = Number(value) || 0;
  if (!timestamp) return t("exportSelection.unknownTime");
  try {
    return new Date(timestamp).toLocaleString();
  } catch (error) {
    return "";
  }
};

const getExportSelectionModal = () => document.getElementById(EXPORT_SELECTION_MODAL_ID);

/*
 * Shows which request failed, so a 403 can be attributed without opening
 * DevTools: endpoint category, redacted path, status and duration only.
 */
const buildExportSelectionAccessDetail = (error) => {
  if (typeof getConversationAccessStatus !== "function") return "";
  const recent = error?.status === 429 && typeof getExportApiDiagnostics === "function"
    ? getExportApiDiagnostics().reverse().find(entry => entry.status === 429 && entry.outcome === "rate-limited")
    : null;
  const access = recent || getConversationAccessStatus() || {};
  const status = Number(access.status) || Number(error?.status) || 0;
  const path = access.path || "";
  if (!status && !path) return "";
  const category = access.category === "session"
    ? t("exportAccess.categorySession")
    : t("exportAccess.categoryConversation");
  const detail = t("exportSelection.accessDetail", {
    category,
    path: path || "-",
    status: status || "-",
    duration: Number(access.durationMs) || 0,
  });
  return `<div class="chatgpt-toolkit-export-diagnostic">${escapeExportSelectionHtml(detail)}</div>`;
};

const getExportSelectionConfig = () =>
  typeof getToolkitConfig === "function"
    ? getToolkitConfig()
    : {
        exportFormat: TOOLKIT_EXPORT_FORMAT,
        exportRole: TOOLKIT_EXPORT_ROLE,
      };

const resetExportSelectionState = () => {
  const config = getExportSelectionConfig();
  exportSelectionState.loading = true;
  exportSelectionState.preparedExport = null;
  exportSelectionState.turns = [];
  exportSelectionState.selectedTurnIds = new Set();
  exportSelectionState.scope = EXPORT_SCOPE_ALL;
  exportSelectionState.roleFilter = TOOLKIT_EXPORT_ROLE_VALUES.includes(config.exportRole)
    ? config.exportRole
    : TOOLKIT_EXPORT_ROLE_ALL;
  exportSelectionState.format = TOOLKIT_EXPORT_FORMAT_VALUES.includes(config.exportFormat)
    ? config.exportFormat
    : TOOLKIT_EXPORT_FORMAT_JSON;
  exportSelectionState.page = 0;
  exportSelectionState.lastSelectedTurnIndex = -1;
  exportSelectionState.error = null;
  exportSelectionState.requiresPartialConsent = false;
  exportSelectionState.consentError = null;
  exportSelectionState.cacheNotice = null;
  exportSelectionState.includeImages = config.exportImages === true;
};

const closeExportSelectionModal = () => {
  clearInterval(exportSelectionProgressTimer);
  exportSelectionProgressTimer = null;
  cancelConversationExport();
  exportSelectionState.preparationController?.abort();
  exportSelectionState.preparationController = null;
  exportSelectionState.isOpen = false;
  exportSelectionState.loadToken += 1;
  exportSelectionState.preparedExport = null;
  exportSelectionState.turns = [];
  exportSelectionState.selectedTurnIds.clear();
  const modal = getExportSelectionModal();
  if (modal instanceof HTMLElement) {
    modal.classList.remove("is-visible");
  }
  const previousFocus = exportSelectionState.previousFocus;
  exportSelectionState.previousFocus = null;
  if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
    requestAnimationFrame(() => previousFocus.focus());
  }
};

const getExportSelectionTurnPreview = (turn, role) => {
  const entries = role === "assistant" ? turn?.assistantMessages : turn?.userMessages;
  const text = (Array.isArray(entries) ? entries : [])
    .map((entry) => entry?.message?.text || "")
    .filter(Boolean)
    .join(" ");
  return truncateExportSelectionText(text) || t("exportSelection.emptyPreview");
};

const getExportSelectionResultPreview = () => {
  const payload = exportSelectionState.preparedExport?.payload;
  if (!payload) {
    return null;
  }
  return applyExportSelection(payload, {
    scope: exportSelectionState.scope,
    selectedTurnIds: Array.from(exportSelectionState.selectedTurnIds),
    roleFilter: exportSelectionState.roleFilter,
  });
};

const getExportSelectionPageCount = () =>
  Math.max(1, Math.ceil(exportSelectionState.turns.length / EXPORT_SELECTION_PAGE_SIZE));

const clampExportSelectionPage = () => {
  exportSelectionState.page = Math.min(
    Math.max(0, exportSelectionState.page),
    getExportSelectionPageCount() - 1,
  );
};

const buildExportSelectionTurnMarkup = () => {
  clampExportSelectionPage();
  const start = exportSelectionState.page * EXPORT_SELECTION_PAGE_SIZE;
  return exportSelectionState.turns
    .slice(start, start + EXPORT_SELECTION_PAGE_SIZE)
    .map((turn) => {
      const checked = exportSelectionState.selectedTurnIds.has(turn.id);
      const userPreview = getExportSelectionTurnPreview(turn, "user");
      const assistantPreview = getExportSelectionTurnPreview(turn, "assistant");
      return `
        <label class="chatgpt-toolkit-export-turn${checked ? " is-selected" : ""}">
          <input
            type="checkbox"
            data-export-turn-checkbox="${escapeExportSelectionHtml(turn.id)}"
            ${checked ? "checked" : ""}
          />
          <span class="chatgpt-toolkit-export-turn-body">
            <strong>${tHtml("exportSelection.turn", { index: turn.order })}</strong>
            <span><b>${tHtml("exportSelection.userLabel")}</b>${escapeExportSelectionHtml(userPreview)}</span>
            <span><b>${tHtml("exportSelection.assistantLabel")}</b>${escapeExportSelectionHtml(assistantPreview)}</span>
          </span>
        </label>
      `;
    })
    .join("");
};

const renderExportSelectionModal = () => {
  const modal = getExportSelectionModal();
  if (!(modal instanceof HTMLElement)) {
    return;
  }

  if (exportSelectionState.loading) {
    modal.innerHTML = `
      <div class="chatgpt-toolkit-prompt-backdrop" data-export-selection-action="close"></div>
      <div class="chatgpt-toolkit-prompt-panel chatgpt-toolkit-export-panel" role="dialog" aria-modal="true" aria-label="${tHtml("exportSelection.ariaLabel")}">
        <div class="chatgpt-toolkit-prompt-header">
          <strong>${tHtml("exportSelection.title")}</strong>
          <button type="button" class="chatgpt-toolkit-prompt-close" data-export-selection-action="close">${tHtml("exportSelection.close")}</button>
        </div>
        <div class="chatgpt-toolkit-export-loading">${tHtml("exportSelection.loading")}</div>
      </div>
    `;
    return;
  }

  if (exportSelectionState.requiresPartialConsent) {
    const reasonText = getExportApiErrorText(exportSelectionState.consentError, t("exportSelection.partialChoice"));
    const accessDetail = buildExportSelectionAccessDetail(exportSelectionState.consentError);
    modal.innerHTML = `
      <div class="chatgpt-toolkit-prompt-backdrop" data-export-selection-action="close"></div>
      <div class="chatgpt-toolkit-prompt-panel chatgpt-toolkit-export-panel" role="dialog" aria-modal="true" aria-label="${tHtml("exportSelection.ariaLabel")}">
        <div class="chatgpt-toolkit-prompt-header">
          <strong>${tHtml("exportSelection.title")}</strong>
          <button type="button" class="chatgpt-toolkit-prompt-close" data-export-selection-action="close">${tHtml("exportSelection.close")}</button>
        </div>
        <div class="chatgpt-toolkit-export-error">${escapeExportSelectionHtml(reasonText)}</div>
        ${accessDetail}
        <div class="chatgpt-toolkit-export-warning">${tHtml("exportSelection.exportLoadedHint")}</div>
        <div class="chatgpt-toolkit-prompt-footer">
          <span></span>
          <div class="chatgpt-toolkit-prompt-footer-actions">
            <button type="button" data-export-selection-action="retry">${tHtml("exportSelection.retryLoad")}</button>
            <button type="button" class="chatgpt-toolkit-primary" data-export-selection-action="export-loaded">${tHtml("exportSelection.exportLoaded")}</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (exportSelectionState.error) {
    modal.innerHTML = `
      <div class="chatgpt-toolkit-prompt-backdrop" data-export-selection-action="close"></div>
      <div class="chatgpt-toolkit-prompt-panel chatgpt-toolkit-export-panel" role="dialog" aria-modal="true" aria-label="${tHtml("exportSelection.ariaLabel")}">
        <div class="chatgpt-toolkit-prompt-header">
          <strong>${tHtml("exportSelection.title")}</strong>
          <button type="button" class="chatgpt-toolkit-prompt-close" data-export-selection-action="close">${tHtml("exportSelection.close")}</button>
        </div>
        <div class="chatgpt-toolkit-export-error">${escapeExportSelectionHtml(getExportApiErrorText(exportSelectionState.error))}</div>
        <div class="chatgpt-toolkit-prompt-footer">
          <span></span>
          <div class="chatgpt-toolkit-prompt-footer-actions">
            <button type="button" data-export-selection-action="retry">${tHtml("exportSelection.retry")}</button>
          </div>
        </div>
      </div>
    `;
    return;
  }

  const resultPreview = getExportSelectionResultPreview();
  const isSelectedScope = exportSelectionState.scope === EXPORT_SCOPE_SELECTED;
  const pageCount = getExportSelectionPageCount();
  const selectedCount = exportSelectionState.selectedTurnIds.size;
  const messageCount = resultPreview?.messageCount || 0;
  const fallbackApiError = exportSelectionState.preparedExport?.payload?.apiError;
  const partialWarning = exportSelectionState.preparedExport?.usedFallback
    ? `<div class="chatgpt-toolkit-export-warning">
        ${tHtml("exportSelection.partialWarning")}
        ${fallbackApiError ? `<br><small>${escapeExportSelectionHtml(getExportApiErrorText(fallbackApiError))}</small>` : ""}
      </div>`
    : "";
  const cacheNotice = exportSelectionState.cacheNotice
    ? `<div class="chatgpt-toolkit-export-warning">
        ${tHtml("exportSelection.cacheNotice", {
          time: formatExportSelectionTime(exportSelectionState.cacheNotice.updatedAt),
          completeness: t(
            exportSelectionState.cacheNotice.completeness === "complete"
              ? "exportSelection.completeLabel"
              : "exportSelection.partialLabel",
          ),
        })}
      </div>`
    : "";
  const turnSection = `
    <div data-export-selection-turn-section ${isSelectedScope ? "" : "hidden"}>
      <div class="chatgpt-toolkit-export-selection-tools">
        <span data-export-selection-selected-count>${tHtml("exportSelection.selectedCount", { selected: selectedCount, total: exportSelectionState.turns.length })}</span>
        <div>
          <button type="button" data-export-selection-action="select-all">${tHtml("exportSelection.selectAll")}</button>
          <button type="button" data-export-selection-action="invert">${tHtml("exportSelection.invert")}</button>
          <button type="button" data-export-selection-action="clear">${tHtml("exportSelection.clear")}</button>
        </div>
      </div>
      <div class="chatgpt-toolkit-export-turn-list" data-export-selection-turn-list role="group" aria-label="${tHtml("exportSelection.turnListAria")}">
        ${buildExportSelectionTurnMarkup()}
      </div>
      <div class="chatgpt-toolkit-export-pagination">
        <button type="button" data-export-selection-action="prev-page" ${exportSelectionState.page <= 0 ? "disabled" : ""}>${tHtml("exportSelection.prevPage")}</button>
        <span data-export-selection-page>${tHtml("exportSelection.page", { current: exportSelectionState.page + 1, total: pageCount })}</span>
        <button type="button" data-export-selection-action="next-page" ${exportSelectionState.page >= pageCount - 1 ? "disabled" : ""}>${tHtml("exportSelection.nextPage")}</button>
      </div>
    </div>
  `;

  modal.innerHTML = `
    <div class="chatgpt-toolkit-prompt-backdrop" data-export-selection-action="close"></div>
    <div class="chatgpt-toolkit-prompt-panel chatgpt-toolkit-export-panel" role="dialog" aria-modal="true" aria-label="${tHtml("exportSelection.ariaLabel")}">
      <div class="chatgpt-toolkit-prompt-header">
        <strong>${tHtml("exportSelection.title")}</strong>
        <button type="button" class="chatgpt-toolkit-prompt-close" data-export-selection-action="close">${tHtml("exportSelection.close")}</button>
      </div>
      ${partialWarning}
      ${cacheNotice}
      <label class="chatgpt-toolkit-form-group">
        <span class="chatgpt-toolkit-form-label">${tHtml("exportImages.label")}</span>
        <select class="chatgpt-toolkit-input" data-export-selection-field="images">
          <option value="false"${!exportSelectionState.includeImages ? " selected" : ""}>${tHtml("exportImages.textOnly")}</option>
          <option value="true"${exportSelectionState.includeImages ? " selected" : ""}>${tHtml("exportImages.include")}</option>
        </select>
      </label>
      <div class="chatgpt-toolkit-export-controls">
        <label class="chatgpt-toolkit-form-group">
          <span class="chatgpt-toolkit-form-label">${tHtml("exportSelection.scopeLabel")}</span>
          <select class="chatgpt-toolkit-input" data-export-selection-field="scope">
            <option value="${EXPORT_SCOPE_ALL}"${exportSelectionState.scope === EXPORT_SCOPE_ALL ? " selected" : ""}>${tHtml("exportSelection.scopeAll")}</option>
            <option value="${EXPORT_SCOPE_SELECTED}"${isSelectedScope ? " selected" : ""}>${tHtml("exportSelection.scopeSelected")}</option>
          </select>
        </label>
        <label class="chatgpt-toolkit-form-group">
          <span class="chatgpt-toolkit-form-label">${tHtml("exportSelection.roleLabel")}</span>
          <select class="chatgpt-toolkit-input" data-export-selection-field="role">
            <option value="${TOOLKIT_EXPORT_ROLE_ALL}"${exportSelectionState.roleFilter === TOOLKIT_EXPORT_ROLE_ALL ? " selected" : ""}>${tHtml("exportSelection.roleAll")}</option>
            <option value="${TOOLKIT_EXPORT_ROLE_ASSISTANT}"${exportSelectionState.roleFilter === TOOLKIT_EXPORT_ROLE_ASSISTANT ? " selected" : ""}>${tHtml("exportSelection.roleAssistant")}</option>
          </select>
        </label>
        <label class="chatgpt-toolkit-form-group">
          <span class="chatgpt-toolkit-form-label">${tHtml("exportSelection.formatLabel")}</span>
          <select class="chatgpt-toolkit-input" data-export-selection-field="format">
            <option value="${TOOLKIT_EXPORT_FORMAT_JSON}"${exportSelectionState.format === TOOLKIT_EXPORT_FORMAT_JSON ? " selected" : ""}>.json</option>
            <option value="${TOOLKIT_EXPORT_FORMAT_TEXT}"${exportSelectionState.format === TOOLKIT_EXPORT_FORMAT_TEXT ? " selected" : ""}>.txt</option>
            <option value="${TOOLKIT_EXPORT_FORMAT_MARKDOWN}"${exportSelectionState.format === TOOLKIT_EXPORT_FORMAT_MARKDOWN ? " selected" : ""}>.md</option>
            <option value="${TOOLKIT_EXPORT_FORMAT_PNG}"${exportSelectionState.format === TOOLKIT_EXPORT_FORMAT_PNG ? " selected" : ""}>.png</option>
          </select>
        </label>
      </div>
      ${turnSection}
      <div data-export-selection-progress role="status" aria-live="polite" hidden></div>
      <div data-export-selection-elapsed></div>
      <div class="chatgpt-toolkit-prompt-footer">
        <span data-export-selection-result-count>${tHtml("exportSelection.resultCount", { turns: resultPreview?.selectedTurnCount || 0, messages: messageCount })}</span>
        <div class="chatgpt-toolkit-prompt-footer-actions">
          <button type="button" data-export-selection-action="close">${tHtml("exportSelection.cancel")}</button>
          <button type="button" data-export-selection-action="export" data-export-selection-export-button ${messageCount <= 0 ? "disabled" : ""}>${tHtml("exportSelection.export")}</button>
        </div>
      </div>
    </div>
  `;
};

const syncExportSelectionVisibleTurns = () => {
  const modal = getExportSelectionModal();
  if (!(modal instanceof HTMLElement)) {
    return;
  }
  modal.querySelectorAll("[data-export-turn-checkbox]").forEach((checkbox) => {
    if (!(checkbox instanceof HTMLInputElement)) {
      return;
    }
    const checked = exportSelectionState.selectedTurnIds.has(checkbox.dataset.exportTurnCheckbox);
    checkbox.checked = checked;
    checkbox.closest(".chatgpt-toolkit-export-turn")?.classList.toggle("is-selected", checked);
  });
};

const updateExportSelectionInteractiveUi = () => {
  const modal = getExportSelectionModal();
  if (!(modal instanceof HTMLElement) || exportSelectionState.loading || exportSelectionState.error) {
    return;
  }

  const isSelectedScope = exportSelectionState.scope === EXPORT_SCOPE_SELECTED;
  const turnSection = modal.querySelector("[data-export-selection-turn-section]");
  if (turnSection instanceof HTMLElement) {
    turnSection.hidden = !isSelectedScope;
  }

  const selectedCount = modal.querySelector("[data-export-selection-selected-count]");
  if (selectedCount instanceof HTMLElement) {
    selectedCount.textContent = t("exportSelection.selectedCount", {
      selected: exportSelectionState.selectedTurnIds.size,
      total: exportSelectionState.turns.length,
    });
  }

  const resultPreview = getExportSelectionResultPreview();
  const messageCount = resultPreview?.messageCount || 0;
  const resultCount = modal.querySelector("[data-export-selection-result-count]");
  if (resultCount instanceof HTMLElement) {
    resultCount.textContent = t("exportSelection.resultCount", {
      turns: resultPreview?.selectedTurnCount || 0,
      messages: messageCount,
    });
  }
  const exportButton = modal.querySelector("[data-export-selection-export-button]");
  if (exportButton instanceof HTMLButtonElement) {
    exportButton.disabled = exportInProgress || messageCount <= 0;
  }
  syncExportSelectionVisibleTurns();
};

const renderExportSelectionPage = () => {
  const modal = getExportSelectionModal();
  if (!(modal instanceof HTMLElement)) {
    return;
  }
  clampExportSelectionPage();
  const turnList = modal.querySelector("[data-export-selection-turn-list]");
  if (turnList instanceof HTMLElement) {
    turnList.innerHTML = buildExportSelectionTurnMarkup();
    turnList.scrollTop = 0;
  }
  const pageCount = getExportSelectionPageCount();
  const previousButton = modal.querySelector('[data-export-selection-action="prev-page"]');
  const nextButton = modal.querySelector('[data-export-selection-action="next-page"]');
  const pageLabel = modal.querySelector("[data-export-selection-page]");
  if (previousButton instanceof HTMLButtonElement) {
    previousButton.disabled = exportSelectionState.page <= 0;
  }
  if (nextButton instanceof HTMLButtonElement) {
    nextButton.disabled = exportSelectionState.page >= pageCount - 1;
  }
  if (pageLabel instanceof HTMLElement) {
    pageLabel.textContent = t("exportSelection.page", {
      current: exportSelectionState.page + 1,
      total: pageCount,
    });
  }
  updateExportSelectionInteractiveUi();
};

const setExportSelectionTurnChecked = (turnIndex, checked, extendRange = false) => {
  if (turnIndex < 0 || turnIndex >= exportSelectionState.turns.length) {
    return;
  }
  let start = turnIndex;
  let end = turnIndex;
  if (extendRange && exportSelectionState.lastSelectedTurnIndex >= 0) {
    start = Math.min(turnIndex, exportSelectionState.lastSelectedTurnIndex);
    end = Math.max(turnIndex, exportSelectionState.lastSelectedTurnIndex);
  }
  for (let index = start; index <= end; index += 1) {
    const turnId = exportSelectionState.turns[index].id;
    if (checked) {
      exportSelectionState.selectedTurnIds.add(turnId);
    } else {
      exportSelectionState.selectedTurnIds.delete(turnId);
    }
  }
  exportSelectionState.lastSelectedTurnIndex = turnIndex;
};

const loadExportSelectionData = async (options = {}) => {
  exportSelectionState.preparationController?.abort();
  const controller = new AbortController();
  exportSelectionState.preparationController = controller;
  const token = exportSelectionState.loadToken + 1;
  exportSelectionState.loadToken = token;
  exportSelectionState.loading = true;
  exportSelectionState.error = null;
  exportSelectionState.requiresPartialConsent = false;
  exportSelectionState.consentError = null;
  exportSelectionState.cacheNotice = null;
  renderExportSelectionModal();

  try {
    if (options.clearAccessBlock) {
      if (typeof clearConversationAccessBlock === "function") {
        // The retry button is an explicit user action, so it also lifts a 403 stop.
        clearConversationAccessBlock();
      }
      if (typeof getExportApiAccessToken === "function") {
        // A stale or refused login token is the other half of the 403 story.
        await getExportApiAccessToken({ forceRefresh: true }).catch(() => null);
      }
    }
    const preparedExport = await prepareConversationExportPayload({
      updateStatus: false,
      signal: controller.signal,
      allowPartial: options.allowPartial === true,
      onExportProgress: (message) => {
        if (!exportSelectionState.isOpen || token !== exportSelectionState.loadToken) return;
        const line = getExportSelectionModal()?.querySelector(".chatgpt-toolkit-export-loading");
        if (line) line.textContent = message;
      },
    });
    if (!exportSelectionState.isOpen || token !== exportSelectionState.loadToken) {
      return;
    }
    exportSelectionState.preparedExport = preparedExport;
    if (!preparedExport?.payload) {
      exportSelectionState.loading = false;
      exportSelectionState.requiresPartialConsent = true;
      exportSelectionState.consentError = preparedExport?.apiError || null;
      updateStatusByKey("status.exportNeedsConsent", "warn", {
        reason: getExportApiErrorText(exportSelectionState.consentError),
      });
      renderExportSelectionModal();
      return;
    }
    exportSelectionState.turns = groupExportMessagesIntoTurns(preparedExport.payload.messages);
    if (preparedExport.fromCache) {
      exportSelectionState.cacheNotice = {
        updatedAt: preparedExport.payload.indexUpdatedAt || 0,
        indexStatus: preparedExport.payload.indexStatus || "",
        completeness: preparedExport.payload.completeness || "complete",
      };
    }
    exportSelectionState.loading = false;
    updateStatusByKey("status.exportSelectionReady", "success", {
      count: exportSelectionState.turns.length,
    });
  } catch (error) {
    if (!exportSelectionState.isOpen || token !== exportSelectionState.loadToken) {
      return;
    }
    exportSelectionState.loading = false;
    exportSelectionState.error = normalizeExportApiError(error, "Export preparation failed.");
    updateStatusByKey("status.exportFailed", "warn", {
      reason: getExportApiErrorText(exportSelectionState.error),
    });
  }
  renderExportSelectionModal();
};

const runExportSelectionExport = async () => {
  if (exportInProgress) return;
  exportSelectionImageProgress = null;
  exportSelectionProgressStarted = Date.now();
  clearInterval(exportSelectionProgressTimer);
  exportSelectionProgressTimer = setInterval(() => {
    const elapsed = getExportSelectionModal()?.querySelector("[data-export-selection-elapsed]");
    if (elapsed) {
      const progress = exportSelectionImageProgress;
      let estimate = "";
      if (progress) {
        estimate = progress.completed > 0
          ? t("exportImages.estimate", { seconds: Math.max(1, Math.ceil((progress.remainingMs - (Date.now() - progress.estimateAt)) / 1000)) })
          : t("exportImages.estimating");
      }
      elapsed.textContent = t("exportImages.elapsed", { seconds: Math.floor((Date.now() - exportSelectionProgressStarted) / 1000) }) + " " + estimate;
    }
  }, 1000);
  const config = {
    exportFormat: exportSelectionState.format,
    exportRole: exportSelectionState.roleFilter,
    exportImages: exportSelectionState.includeImages,
  };
  if (typeof saveToolkitConfig === "function") {
    saveToolkitConfig(config);
  }
  const payload = await exportMessages({
    preparedExport: exportSelectionState.preparedExport,
    scope: exportSelectionState.scope,
    selectedTurnIds: Array.from(exportSelectionState.selectedTurnIds),
    roleFilter: exportSelectionState.roleFilter,
    format: exportSelectionState.format,
    includeImages: exportSelectionState.includeImages,
  });
  if (payload) {
    closeExportSelectionModal();
  }
};

const handleExportSelectionAction = async (action) => {
  if (action === "close") {
    closeExportSelectionModal();
    return;
  }
  if (action === "retry") {
    await loadExportSelectionData({ clearAccessBlock: true });
    return;
  }
  if (action === "export-loaded") {
    // Explicit consent: only now may the currently loaded page be exported.
    await loadExportSelectionData({ allowPartial: true });
    if (exportSelectionState.preparedExport?.payload && !exportSelectionState.error) {
      await runExportSelectionExport();
    }
    return;
  }
  if (action === "select-all") {
    exportSelectionState.selectedTurnIds = new Set(exportSelectionState.turns.map((turn) => turn.id));
  } else if (action === "clear") {
    exportSelectionState.selectedTurnIds.clear();
  } else if (action === "invert") {
    exportSelectionState.selectedTurnIds = new Set(
      exportSelectionState.turns
        .filter((turn) => !exportSelectionState.selectedTurnIds.has(turn.id))
        .map((turn) => turn.id),
    );
  } else if (action === "prev-page") {
    exportSelectionState.page -= 1;
    renderExportSelectionPage();
    return;
  } else if (action === "next-page") {
    exportSelectionState.page += 1;
    renderExportSelectionPage();
    return;
  } else if (action === "export") {
    await runExportSelectionExport();
    return;
  }
  updateExportSelectionInteractiveUi();
};

const ensureExportSelectionModal = () => {
  let modal = getExportSelectionModal();
  if (!(modal instanceof HTMLElement)) {
    modal = document.createElement("section");
    modal.id = EXPORT_SELECTION_MODAL_ID;
    modal.className = "chatgpt-toolkit-prompt-modal";
    document.body.appendChild(modal);

    modal.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.dataset.exportTurnCheckbox) {
        const turnIndex = exportSelectionState.turns.findIndex(
          (turn) => turn.id === target.dataset.exportTurnCheckbox,
        );
        setExportSelectionTurnChecked(turnIndex, target.checked, event.shiftKey);
        updateExportSelectionInteractiveUi();
        return;
      }
      const actionTarget = target instanceof Element
        ? target.closest("[data-export-selection-action]")
        : null;
      const action = actionTarget?.dataset?.exportSelectionAction;
      if (action) {
        void handleExportSelectionAction(action);
      }
    });

    modal.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) && !(target instanceof HTMLInputElement)) {
        return;
      }
      const field = target.dataset.exportSelectionField;
      if (field === "images") exportSelectionState.includeImages = target.value === "true";
      if (field === "scope") {
        exportSelectionState.scope = target.value === EXPORT_SCOPE_SELECTED
          ? EXPORT_SCOPE_SELECTED
          : EXPORT_SCOPE_ALL;
        exportSelectionState.page = 0;
        renderExportSelectionPage();
        return;
      } else if (field === "role") {
        exportSelectionState.roleFilter = target.value === TOOLKIT_EXPORT_ROLE_ASSISTANT
          ? TOOLKIT_EXPORT_ROLE_ASSISTANT
          : TOOLKIT_EXPORT_ROLE_ALL;
        updateExportSelectionInteractiveUi();
      } else if (field === "format") {
        exportSelectionState.format = TOOLKIT_EXPORT_FORMAT_VALUES.includes(target.value)
          ? target.value
          : TOOLKIT_EXPORT_FORMAT_JSON;
      }
    });
  }

  if (!exportSelectionEscapeBound) {
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && exportSelectionState.isOpen) {
        closeExportSelectionModal();
      }
    });
    exportSelectionEscapeBound = true;
  }
  return modal;
};

const refreshExportSelectionLocalization = () => {
  if (exportSelectionState.isOpen) {
    renderExportSelectionModal();
  }
};

const openExportSelectionModal = async () => {
  const modal = ensureExportSelectionModal();
  exportSelectionState.previousFocus = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  resetExportSelectionState();
  exportSelectionState.isOpen = true;
  renderExportSelectionModal();
  if (typeof syncToolkitTheme === "function") {
    syncToolkitTheme();
  }
  requestAnimationFrame(() => {
    modal.classList.add("is-visible");
    modal.querySelector("button, select")?.focus();
  });
  await loadExportSelectionData();
};

window.addEventListener("__chatgptConversationToolkitRouteChange", () => {
  if (exportSelectionState.isOpen) {
    closeExportSelectionModal();
  }
});
