async function openToolkitPanel(tab) {
  if (!tab.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url)) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "toolkit-open-panel" });
  } catch {
    // Tabs opened before installation or extension reload need a refresh.
    await chrome.action.setBadgeText({ tabId: tab.id, text: "↻" });
  }
}

chrome.action.onClicked.addListener(openToolkitPanel);

// Only the top-level Toolkit content script can start an export tab.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (
    msg?.type !== "codex-start" ||
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !sender.tab?.id ||
    !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(sender.url || "") ||
    !/^[a-f0-9-]{36}$/.test(msg.nonce)
  )
    return;
  const url = chrome.runtime.getURL("codex/export.html") + "#" + sender.tab.id + "/" + msg.nonce;
  chrome.tabs.create({ url, openerTabId: sender.tab.id }).then(
    () => reply(true),
    () => reply(false),
  );
  return true;
});
