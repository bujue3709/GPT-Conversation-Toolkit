importScripts(chrome.runtime.getURL("core/edgefactory.js"));

const edgeFactory = EdgeFactory.create();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (typeof message?.type === "string" && message.type.startsWith("toolkit-edgefactory-")) {
    const sidepanelPrefix = chrome.runtime.getURL("sidepanel/");
    const fromSidepanel =
      sender?.id === chrome.runtime.id &&
      typeof sender?.url === "string" &&
      sender.url.startsWith(sidepanelPrefix);
    if (!fromSidepanel) {
      sendResponse({
        ok: false,
        code: "FORBIDDEN_SENDER",
        message: "EdgeFactory messages are accepted only from extension pages.",
      });
      return false;
    }
    edgeFactory
      .handleMessage(message)
      .then((response) => sendResponse(response))
      .catch((error) =>
        sendResponse({
          ok: false,
          code: error?.code || "EDGEFACTORY_ERROR",
          message: error?.message || String(error),
        }),
      );
    return true;
  }
  return false;
});

async function openToolkitPanel(tab) {
  if (!tab.id || !/^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(tab.url)) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "toolkit-open-panel" });
  } catch {
    // Tabs opened before installation or extension reload need a refresh.
    await chrome.action.setBadgeText({ tabId: tab.id, text: "↻" });
  }
}

async function handleActionClick(tab) {
  if (chrome.sidePanel?.open && tab?.id) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
      return;
    } catch (error) {
      // sidePanel.open may be refused outside a real user gesture or on older Chromium.
    }
  }
  await openToolkitPanel(tab);
}

chrome.action.onClicked.addListener(handleActionClick);
