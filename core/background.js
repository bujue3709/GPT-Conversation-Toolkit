async function openToolkitSettings(tab) {
  if (!tab.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url)) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "toolkit-open-settings" });
  } catch {
    // Tabs opened before installation or extension reload need a refresh.
    await chrome.action.setBadgeText({ tabId: tab.id, text: "↻" });
  }
}

chrome.action.onClicked.addListener(openToolkitSettings);
