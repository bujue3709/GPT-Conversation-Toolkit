/*
 * ChatGPT Conversation Toolkit - Internationalization
 */
const DEFAULT_TOOLKIT_LANGUAGE = "en";
const TOOLKIT_LANGUAGE_AUTO = "auto";
const TOOLKIT_SUPPORTED_LANGUAGES = ["en"];

const i18nState = {
  preference: TOOLKIT_LANGUAGE_AUTO,
  detected: DEFAULT_TOOLKIT_LANGUAGE,
  locale: DEFAULT_TOOLKIT_LANGUAGE,
};

const I18N_MESSAGES = {
  en: {
    "exportImages.estimate": "Image stage: roughly {seconds}s remaining, estimated from completed downloads; may change with network speed. PNG rendering and packaging follow.",
    "exportImages.estimating": "Estimating remaining image-download time…",
    "exportImages.blocked": "Image requests stopped (HTTP {status} / verification or rate limit). Retry later after checking ChatGPT access.",
    "exportImages.running": "Exporting…",
    "exportImages.elapsed": "Elapsed: {seconds}s. Images download sequentially (up to 30s each); cancel to stop.",
    "exportImages.label": "Images in selected messages",
    "exportImages.textOnly": "Don't package these images (keep selected format)",
    "exportImages.include": "Package these images (ZIP with chat export, images and manifest)",
    "exportImages.progress": "Saving image {current} / {total}…",
    "exportImages.done": "Archive saved with {count} images.",
    "exportImages.partial": "Archive saved: {count} images, {failed} unavailable, {previews} PNG previews unavailable. See manifest.json.",
    "exportImages.cancelled": "Export cancelled.",
    "exportImages.memoryLimit": "This browser's download buffer is limited to 64 MiB. Export fewer turns and download in smaller batches.",
    "language.label": "Language",
    "language.auto": "Browser default",
    "language.autoWithLocale": "Browser default ({language})",
    "language.english": "English",

    "toolbar.title": "ChatGPT Toolkit",
    "toolbar.minimize": "Hide",
    "toolbar.minimizeAria": "Hide toolkit",
    "toolbar.expandAria": "Open ChatGPT Toolkit",
    "toolbar.collapse": "Optimize Long Conversation",
    "toolbar.restore": "Restore Hidden Messages",
    "toolbar.export": "Export",
    "toolbar.promptLibrary": "Prompt Library",
    "toolbar.timelineShow": "Show Timeline",
    "toolbar.timelineHide": "Hide Timeline",
    "toolbar.settings": "Settings",
    "toolbar.searchPlaceholder": "Search messages...",
    "toolbar.search": "Search",
    "toolbar.searchTitle": "Search",
    "toolbar.searchPrev": "Prev",
    "toolbar.searchPrevTitle": "Previous match",
    "toolbar.searchNext": "Next",
    "toolbar.searchNextTitle": "Next match",
    "toolbar.ready": "Ready.",
    "toolbar.tip": "Tip: optimization hides older messages, but export still includes them.",
    "toolbar.collapseMemoryBadge": "Auto-optimize enabled",
    "toolbar.collapseMemoryHint": "This conversation will auto-optimize when reopened.",
    "toolbar.starProject": "Like it? Star the project ✨",
    "toolbar.projectAria": "Open the project on GitHub",
    "toolbar.feedback": "I have an optimization idea to share!",

    "status.collapseNoNeed": "There are not enough messages to optimize.",
    "status.collapseDone": "Optimized: hid {count} older messages.",
    "status.restoreNone": "There are no hidden messages to restore.",
    "status.restoreDone": "All hidden messages have been restored.",
    "status.restoreMemoryCleared": "Auto-optimization is disabled for this conversation.",
    "status.restoreDoneMemoryCleared": "Hidden messages restored. Auto-optimization is disabled for this conversation.",
    "status.exportStarted": "Export started. Check your downloads.",
    "status.exportAlreadyRunning": "Export is already running.",
    "status.exportPreparing": "Preparing export...",
    "status.exportApiLoading": "Loading conversation data...",
    "status.exportApiDone": "Exported {count} messages from conversation data.",
    "status.exportFallback": "Conversation data unavailable. Falling back to loaded messages...",
    "status.exportFallbackDone": "Exported {count} loaded/cached messages. The file may be partial.",
    "status.exportFailed": "Export failed: {reason}",
    "status.exportEmptySelection": "Select at least one exportable message.",
    "status.exportSelectionReady": "Loaded {count} conversation turns for export.",
    "status.exportNeedsConsent": "Full conversation data is unavailable. Choose whether to export only the loaded part.",
    "status.exportCacheUsed": "Conversation data unavailable; using the previously loaded full history.",
    "status.exportCacheDone": "Exported {count} messages from the cached full history.",
    "export.partialNotice": "Note: this export may not contain the complete conversation history. Some messages or images are missing.",
    "status.pngGenerating": "Generating long image…",
    "status.pngGeneratingPage": "Generating image {current}/{total}…",
    "status.pngDone": "Long image export complete.",
    "status.pngDoneMultiple": "Long image export complete. The content was automatically split into {count} images.",
    "status.pngFallbackDone": "Long image export complete using the currently available loaded/cached messages.",
    "status.pngFallbackDoneMultiple": "Long image export complete using the currently available loaded/cached messages. The content was automatically split into {count} images.",
    "status.pngDataFailed": "Long image export failed (data retrieval): {reason}",
    "status.pngRenderFailed": "Long image export failed (image rendering): {reason}",
    "status.pngContentTooLarge": "Long image export failed (content too large): {reason}",
    "status.pngUnknownFailed": "Long image export failed (unknown error): {reason}",
    "status.searchRestoreFirst": "Restore hidden messages before using search.",
    "status.searchNoMatch": "No matches found.",
    "status.searchNeedLoadMore": "No matches in loaded messages. Scroll up to load more history, then search again.",
    "status.searchScanning": "Scanning loaded messages... {done}/{total}",
    "status.searchApiLoading": "Loading full conversation search index...",
    "status.searchApiScanning": "Scanning full conversation... {done}/{total}",
    "status.searchApiDone": "Full conversation search found {count} matches.",
    "status.searchApiFallback": "Full conversation search is unavailable. Searching loaded messages only.",
    "status.searchApiStale": "Searching the cached full history captured at {time}.",
    "status.searchJumping": "Locating message...",
    "status.searchJumpDone": "Message located.",
    "status.searchJumpFailed": "Could not locate the message: {reason}",
    "status.searchMatchNotLoaded": "This match is cached but not currently rendered. Scroll nearby to load it, then search again.",
    "status.promptCopyMissing": "Copy failed: prompt not found.",
    "status.promptCopyBlocked": "Copy failed: clipboard access is not available.",
    "status.promptCopyDone": "Copied prompt: {title}",
    "status.promptAddEmpty": "Add failed: prompt content cannot be empty.",
    "status.promptAddDone": "Prompt added.",
    "status.promptDeleteDone": "Prompt deleted.",
    "status.promptExportDone": "Prompt library exported as JSON.",
    "status.promptImportEmpty": "Import failed: the JSON file has no usable prompts.",
    "status.promptImportNoNew": "Import complete: nothing new was added.",
    "status.promptImportDone": "Import complete: added {count} prompts.",
    "status.promptImportInvalid": "Import failed: invalid JSON format.",
    "status.latexCopyDone": "LaTeX copied.",
    "status.latexCopyMissing": "Copy failed: no LaTeX source found.",
    "status.latexCopyBlocked": "Copy failed: clipboard access is not available.",

    "search.noMatch": "No matches",

    "latex.copy": "Copy LaTeX",
    "latex.copyAria": "Copy this formula as LaTeX",

    "timeline.title": "Timeline",
    "timeline.ariaLabel": "Conversation timeline",
    "timeline.hintNoMore": "No more messages.",
    "timeline.hintRestore": "Restore hidden messages first.",
    "timeline.hintLocating": "Locating message...",
    "timeline.hintJumping": "Locating message...",
    "timeline.hintMessageNotLoaded": "Message is not currently rendered. Scroll nearby to load it.",
    "timeline.partialCount": "Full history could not be loaded. This is the number of loaded questions; retry to complete the timeline.",
    "timeline.countLoaded": "{count} loaded",
    "timeline.countLoading": "loading…",
    "timeline.countLoadingTitle": "Reading the full conversation history; the count appears once it is available.",
    "timeline.fullCount": "User turns in the current conversation branch (assistant replies are not counted).",
    "timeline.indexStale": "Showing the last complete history; refreshing it failed.",
    "timeline.indexUnavailable": "Full conversation history is unavailable right now.",
    "timeline.indexUpdatedAt": "Last updated: {time}",
    "timeline.retryIndex": "Retry loading full history",
    "timeline.hintLoadingTarget": "Loading target message… ({index}/{total})",
    "timeline.hintAttempt": "attempt {attempt}",
    "timeline.hintCancel": "Cancel",
    "timeline.hintTargetFailed": "Could not locate the message. The full timeline is kept.",
    "timeline.retryJump": "Try again",
    "timeline.countAria": "Current node {current}, total user messages {total}",
    "timeline.jumpAria": "Jump to user message {index}",
    "timeline.previewFallback": "User message {index}",

    "exportSelection.title": "Export Conversation",
    "exportSelection.ariaLabel": "Select conversation content to export",
    "exportSelection.close": "Close",
    "exportSelection.cancel": "Cancel",
    "exportSelection.export": "Export",
    "exportSelection.retry": "Retry",
    "exportSelection.loading": "Loading the full conversation…",
    "exportSelection.partialWarning": "Full conversation data is unavailable. Only loaded or cached messages can be selected.",
    "exportSelection.scopeLabel": "Export scope",
    "exportSelection.scopeAll": "All conversation turns",
    "exportSelection.scopeSelected": "Selected turns",
    "exportSelection.roleLabel": "Content",
    "exportSelection.roleAll": "User questions + GPT answers",
    "exportSelection.roleAssistant": "GPT answers only",
    "exportSelection.formatLabel": "File format",
    "exportSelection.selectAll": "Select all",
    "exportSelection.invert": "Invert",
    "exportSelection.clear": "Clear",
    "exportSelection.selectedCount": "Selected {selected} of {total} turns",
    "exportSelection.resultCount": "{turns} turns · {messages} messages",
    "exportSelection.turn": "Turn {index}",
    "exportSelection.userLabel": "User: ",
    "exportSelection.assistantLabel": "GPT: ",
    "exportSelection.emptyPreview": "No text content",
    "exportSelection.turnListAria": "Conversation turns",
    "exportSelection.prevPage": "Previous",
    "exportSelection.nextPage": "Next",
    "exportSelection.page": "Page {current} / {total}",
    "exportSelection.cacheNotice": "Using cached full history, last updated {time} ({completeness}).",
    "exportSelection.completeLabel": "complete",
    "exportSelection.partialLabel": "partial",
    "exportSelection.unknownTime": "unknown time",
    "exportSelection.partialChoice": "You can export only the currently loaded page, or retry reading the conversation.",
    "exportSelection.exportLoadedHint": "Only messages currently loaded on the page are included; unmounted history and its images are omitted.",
    "exportSelection.exportLoaded": "Export loaded part",
    "exportSelection.retryLoad": "Retry loading",
    "exportSelection.accessDetail": "Request: {category} · {path} · HTTP {status} · {duration} ms",
    "exportAccess.categorySession": "session endpoint",
    "exportAccess.categoryConversation": "conversation endpoint",
    "exportAccess.blocked": "Access to conversation data was blocked (HTTP {status}). Automatic retries have stopped.",
    "exportAccess.challenge": "The service returned a verification challenge (HTTP {status}). Automatic retries have stopped.",
    "exportAccess.unauthorized": "The session is not authorized (HTTP {status}). Sign in again, then retry.",
    "exportAccess.rateLimited": "Rate limited. Please wait {seconds}s before retrying.",
    "exportAccess.session": "Could not read the login session.",
    "exportAccess.sessionTimeout": "Reading the login session timed out.",
    "exportAccess.timeout": "The conversation request timed out.",
    "exportAccess.network": "Network error while reading conversation data.",
    "exportAccess.incomplete": "The returned conversation is incomplete.",
    "exportAccess.invalidResponse": "The conversation response could not be parsed.",
    "exportAccess.paginationStalled": "Pagination stopped making progress.",
    "exportAccess.noConversationId": "No valid conversation id is available.",
    "exportAccess.authRequired": "ChatGPT did not accept this request as signed in. Reload the page or sign in again.",
    "exportAccess.cancelled": "Export cancelled.",
    "png.watermark": "Exported by {project}",

    "prompt.untitled": "Untitled Prompt",
    "prompt.uncategorized": "Uncategorized",
    "prompt.toastCopyDone": "Copied",
    "prompt.toastCopyFailed": "Copy failed",
    "prompt.title": "Prompt Library",
    "prompt.modalAria": "Prompt library",
    "prompt.close": "Close",
    "prompt.searchPlaceholder": "Search title / content / category",
    "prompt.allCategories": "All categories",
    "prompt.sortUpdatedDesc": "Recently updated",
    "prompt.sortUpdatedAsc": "Oldest updated",
    "prompt.sortTitleAsc": "Title A-Z",
    "prompt.sortTitleDesc": "Title Z-A",
    "prompt.sortCategoryAsc": "Category",
    "prompt.empty": "No prompts available yet.",
    "prompt.titlePlaceholder": "Title (optional)",
    "prompt.categoryPlaceholder": "Category (optional)",
    "prompt.contentPlaceholder": "Enter prompt content",
    "prompt.add": "Add Prompt",
    "prompt.count": "{visible} / {total}",
    "prompt.importJson": "Import JSON",
    "prompt.exportJson": "Export JSON",
    "prompt.delete": "Delete",
    "prompt.itemMetaWithTime": "{category} · {time} · Click to copy",
    "prompt.itemMetaNoTime": "{category} · Click to copy",
    "prompt.deleteConfirm": "Delete prompt “{title}”?",

    "folder.defaultName": "New Folder {index}",
    "folder.managerLabel": "Folders",
    "folder.managerLoading": "Loading {count}",
    "folder.managerLoaded": "Loaded {count}",
    "folder.managerLoadFailed": "Partial {count}",
    "folder.ungrouped": "Ungrouped",
    "folder.create": "New",
    "folder.loadAll": "Load all",
    "folder.cancelLoad": "Cancel",
    "folder.retryLoad": "Retry",
    "folder.menuRename": "Rename",
    "folder.menuDelete": "Delete",
    "folder.menuOpenAria": "Open folder menu",
    "folder.emptyHint": "Drop conversations here",
    "folder.createPrompt": "Enter a folder name",
    "folder.renamePrompt": "Rename folder",
    "folder.deleteConfirm": "Delete folder “{name}”? Conversations inside it will move back to Ungrouped.",

    "settings.title": "Configuration Settings",
    "settings.hideIcon": "Hide the floating GPT button",
    "settings.hideIconHint": "To open the control panel on ChatGPT, click ChatGPT Conversation Toolkit in your browser’s Extensions menu.",
    "settings.close": "Close",
    "settings.save": "Save",
    "settings.saved": "Settings saved.",
    "settings.keepLatest.label": "Keep Latest Messages",
    "settings.keepLatest.desc": "Number of most recent messages to keep visible during collapse.",
    "settings.autoReoptimizeBuffer.label": "Auto Re-optimize Buffer",
    "settings.autoReoptimizeBuffer.desc": "Trigger auto collapse after this many new messages.",
    "settings.timelineVisibleNodeCapacity.label": "Timeline Visible Capacity",
    "settings.timelineVisibleNodeCapacity.desc": "The number of nodes visible in the timeline track.",
    "settings.timelineMaxNodes.label": "Timeline Max Nodes",
    "settings.timelineMaxNodes.desc": "Maximum number of messages sampled in the timeline.",
    "settings.collapseMemoryRetentionDays.label": "Memory Retention Days",
    "settings.collapseMemoryRetentionDays.desc": "How many days to remember auto-optimization per conversation.",
    "settings.exportFormat.label": "Chat Export Format",
    "settings.exportFormat.desc": "Choose the file format used by the export button.",
    "settings.exportFormat.json": ".json",
    "settings.exportFormat.txt": ".txt",
    "settings.exportFormat.md": ".md",
    "settings.exportFormat.png": ".png long image",
    "settings.exportRole.label": "Default Export Content",
    "settings.exportRole.desc": "Choose whether exports include both sides or only GPT answers.",
    "settings.exportRole.all": "User questions + GPT answers",
    "settings.exportRole.assistant": "GPT answers only",
    "settings.latexCopyFormat.label": "Formula Copy Format",
    "settings.latexCopyFormat.desc": "Choose the wrapper added when copying a rendered formula. Markdown display is recommended for Obsidian.",
    "settings.latexCopyFormat.raw": "Raw LaTeX source (default)",
    "settings.latexCopyFormat.markdownInline": "Markdown inline ($...$)",
    "settings.latexCopyFormat.markdownBlock": "Markdown display ($$...$$)",
    "settings.latexCopyFormat.latexInline": "LaTeX inline (\\(...\\))",
    "settings.latexCopyFormat.latexDisplay": "LaTeX display (\\[...\\])",
  },
};

const normalizeToolkitLanguage = (value) => {
  const nextValue = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!nextValue) {
    return null;
  }
  if (nextValue.startsWith("en")) {
    return "en";
  }
  return null;
};

const getLanguageDisplayName = () => t("language.english");

const detectToolkitLanguageFromBrowser = () => {
  const candidates = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : [navigator.language];

  for (const candidate of candidates) {
    const normalized = normalizeToolkitLanguage(candidate);
    if (normalized && TOOLKIT_SUPPORTED_LANGUAGES.includes(normalized)) {
      return normalized;
    }
  }

  return DEFAULT_TOOLKIT_LANGUAGE;
};

const loadLanguagePreference = () => {
  try {
    const stored = localStorage.getItem(LANGUAGE_PREFERENCE_KEY);
    if (!stored) {
      return TOOLKIT_LANGUAGE_AUTO;
    }
    if (stored === TOOLKIT_LANGUAGE_AUTO) {
      return TOOLKIT_LANGUAGE_AUTO;
    }
    return normalizeToolkitLanguage(stored) || TOOLKIT_LANGUAGE_AUTO;
  } catch (error) {
    return TOOLKIT_LANGUAGE_AUTO;
  }
};

const saveLanguagePreference = (preference) => {
  try {
    localStorage.setItem(LANGUAGE_PREFERENCE_KEY, preference);
  } catch (error) {
    // Ignore storage write failures.
  }
};

const getCurrentLanguage = () => i18nState.locale;
const getLanguagePreference = () => i18nState.preference;

const formatMessageTemplate = (template, params = {}) =>
  template.replace(/\{(\w+)\}/g, (matched, key) => {
    const value = params[key];
    return value === null || value === undefined ? matched : String(value);
  });

const t = (key, params = {}) => {
  const locale = getCurrentLanguage();
  const localized =
    I18N_MESSAGES[locale]?.[key] ||
    I18N_MESSAGES[DEFAULT_TOOLKIT_LANGUAGE]?.[key] ||
    key;
  return formatMessageTemplate(localized, params);
};

const getLanguageMenuLabel = (preference) => {
  if (preference === TOOLKIT_LANGUAGE_AUTO) {
    return t("language.autoWithLocale", {
      language: getLanguageDisplayName(i18nState.detected),
    });
  }

  return getLanguageDisplayName(preference);
};

const refreshLocalizedUi = () => {
  if (typeof refreshToolbarLocalization === "function") {
    refreshToolbarLocalization();
  }
  if (typeof refreshTimelineLocalization === "function") {
    refreshTimelineLocalization();
  }
  if (typeof refreshPromptLocalization === "function") {
    refreshPromptLocalization();
  }
  if (typeof refreshFolderLocalization === "function") {
    refreshFolderLocalization();
  }
  if (typeof refreshLatexCopyLocalization === "function") {
    refreshLatexCopyLocalization();
  }
  if (typeof refreshSettingsLocalization === "function") {
    refreshSettingsLocalization();
  }
  if (typeof refreshExportSelectionLocalization === "function") {
    refreshExportSelectionLocalization();
  }
};

const setLanguagePreference = (preference, options = {}) => {
  const { persist = true, refresh = true } = options;
  const normalizedPreference =
    preference === TOOLKIT_LANGUAGE_AUTO
      ? TOOLKIT_LANGUAGE_AUTO
      : normalizeToolkitLanguage(preference) || DEFAULT_TOOLKIT_LANGUAGE;

  i18nState.preference = normalizedPreference;
  i18nState.detected = detectToolkitLanguageFromBrowser();
  i18nState.locale =
    normalizedPreference === TOOLKIT_LANGUAGE_AUTO ? i18nState.detected : normalizedPreference;

  if (persist) {
    saveLanguagePreference(normalizedPreference);
  }

  if (refresh) {
    refreshLocalizedUi();
  }
};

const initI18n = () => {
  setLanguagePreference(loadLanguagePreference(), {
    persist: false,
    refresh: false,
  });
};

// Use this only in HTML templates. Text nodes and attributes set through DOM
// properties should keep using t() so users see the original characters.
const tHtml = (key, params) => String(t(key, params)).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
