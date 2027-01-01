const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "..");
const output = path.join(root, "output", "browser");
fs.mkdirSync(output, { recursive: true });

const mapping = {
  p1: {
    id: "p1",
    parent: null,
    children: ["a1"],
    message: {
      id: "p1",
      author: { role: "user" },
      content: { content_type: "text", parts: ["First prompt"] },
      status: "finished_successfully",
      end_turn: true,
      recipient: "all",
      metadata: {},
    },
  },
  a1: {
    id: "a1",
    parent: "p1",
    children: ["p2"],
    message: {
      id: "a1",
      author: { role: "assistant" },
      content: { content_type: "text", parts: ["First answer with **markdown**."] },
      status: "finished_successfully",
      end_turn: true,
      recipient: "all",
      metadata: {},
    },
  },
  p2: {
    id: "p2",
    parent: "a1",
    children: ["a2"],
    message: {
      id: "p2",
      author: { role: "user" },
      content: { content_type: "text", parts: ["Second prompt about the side panel"] },
      status: "finished_successfully",
      end_turn: true,
      recipient: "all",
      metadata: {},
    },
  },
  a2: {
    id: "a2",
    parent: "p2",
    children: [],
    message: {
      id: "a2",
      author: { role: "assistant" },
      content: { content_type: "text", parts: ["Second answer with $x^2$ and exact trailing spaces  "] },
      status: "finished_successfully",
      end_turn: true,
      recipient: "all",
      metadata: {},
    },
  },
};

const conversation = {
  conversation_id: "sidepanel-fixture",
  title: "Side panel fixture",
  current_node: "a2",
  mapping,
};

// 500 messages of 20 KB. Only messages around the target are mounted, as in a
// virtualized page.
const LARGE_COUNT = 500;
const LARGE_TARGET = 401;
const largeMapping = {};
for (let at = 1; at <= LARGE_COUNT; at += 1) {
  const tail = at === LARGE_TARGET ? " deepneedle" : " end";
  largeMapping[`large-${at}`] = {
    id: `large-${at}`,
    parent: at > 1 ? `large-${at - 1}` : null,
    children: at < LARGE_COUNT ? [`large-${at + 1}`] : [],
    message: {
      id: `large-${at}`,
      author: { role: at % 2 ? "user" : "assistant" },
      content: { content_type: "text", parts: [`Large message ${at} ${"x".repeat(20000)}${tail}`] },
      status: "finished_successfully",
      end_turn: true,
      recipient: "all",
      metadata: {},
    },
  };
}
const largeConversation = {
  conversation_id: "large-fixture",
  title: "Large fixture",
  current_node: `large-${LARGE_COUNT}`,
  mapping: largeMapping,
};

(async () => {
  const launchOptions = {
    headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
    acceptDownloads: true,
  };
  if (process.env.TOOLKIT_BROWSER_PATH) {
    launchOptions.executablePath = process.env.TOOLKIT_BROWSER_PATH;
  } else {
    launchOptions.channel = process.env.TOOLKIT_BROWSER || "chromium";
  }
  const context = await chromium.launchPersistentContext("", launchOptions);
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(`chatgpt: ${error.message}`));
    await page.route("https://chatgpt.com/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/auth/session") {
        return route.fulfill({ json: { accessToken: "synthetic-fixture-token-not-real-123456789" } });
      }
      if (url.pathname === "/backend-api/conversation/sidepanel-fixture") {
        return route.fulfill({ json: conversation });
      }
      if (url.pathname === "/backend-api/conversation/large-fixture") {
        return route.fulfill({ json: largeConversation });
      }
      if (url.pathname === "/backend-api/conversations/search") {
        return route.fulfill({
          json: {
            items: [
              {
                conversation_id: "history-fixture",
                title: "Prior work fixture",
                snippet: "Matched side panel history",
                update_time: 1798600000,
              },
            ],
            cursor: "",
          },
        });
      }
      if (url.pathname.startsWith("/backend-api/")) {
        return route.fulfill({ json: { items: [] } });
      }
      const mounted = url.pathname === "/c/large-fixture"
        ? Object.values(largeMapping).slice(LARGE_TARGET - 4, LARGE_TARGET + 3)
        : Object.values(mapping);
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><title>Side panel fixture</title><style>body{min-height:4000px}article{height:260px}</style></head><body><main id="main">${mounted
          .map(
            (node) =>
              `<article data-message-id="${node.id}" data-message-author-role="${node.message.author.role}"><div class="markdown"><p>${node.message.content.parts[0]}</p></div></article>`,
          )
          .join("")}</main></body></html>`,
      });
    });

    await page.goto("https://chatgpt.com/c/sidepanel-fixture");
    await page.locator("#chatgpt-conversation-toolkit").waitFor();
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extensionId = new URL(worker.url()).host;
    const extensionInfo = await worker.evaluate(() => ({
      sidePanelPath: chrome.runtime.getManifest().side_panel?.default_path || "",
      hasSidePanelOpen: typeof chrome.sidePanel?.open === "function",
      permissions: chrome.runtime.getManifest().permissions || [],
      redirectUri: chrome.identity?.getRedirectURL?.("oauth/callback") || "",
    }));
    assert.equal(extensionInfo.sidePanelPath, "sidepanel/sidepanel.html");
    assert.equal(extensionInfo.hasSidePanelOpen, true);
    assert.equal(extensionInfo.permissions.includes("tabs"), false);
    assert.equal(extensionInfo.permissions.includes("sidePanel"), true);
    assert.equal(extensionInfo.permissions.includes("identity"), true);
    assert.equal(extensionInfo.redirectUri, "https://ijafojbmdmlbljncnobbkdbloicgmijf.chromiumapp.org/oauth/callback");
    const sidepanel = await context.newPage();
    await sidepanel.setViewportSize({ width: 380, height: 820 });
    sidepanel.on("pageerror", (error) => errors.push(`sidepanel: ${error.message}`));
    await sidepanel.goto(`chrome-extension://${extensionId}/sidepanel/sidepanel.html`);
    await page.bringToFront();

    await sidepanel.locator("#conversationTitle").waitFor();
    await sidepanel.waitForFunction(() => document.getElementById("conversationTitle")?.textContent === "Side panel fixture");
    assert.equal(await sidepanel.locator("#conversationStatusBadge").textContent(), "Complete branch");
    assert.match(await sidepanel.locator("#conversationCounts").textContent(), /4 messages · 2 user turns/);
    assert.equal(await sidepanel.locator("#messageList .message-item").count(), 4);

    const waitForMatchCount = (text) => sidepanel.waitForFunction(
      (expected) => document.getElementById("messageMatchCount")?.textContent === expected, text);
    await sidepanel.locator("#messageSearch").fill("Second");
    await waitForMatchCount("2 / 4");
    assert.equal(await sidepanel.locator("#messageList .message-item").count(), 2);
    await sidepanel.locator("#messageSearch").fill("");
    assert.equal(await sidepanel.locator("#messageList .message-item").count(), 4);

    await sidepanel.locator("#messageList .message-item").nth(2).click();
    await sidepanel.waitForFunction(() => /Message located|Jump failed/.test(document.getElementById("footerStatus")?.textContent || ""));
    assert.equal(await sidepanel.locator("#footerStatus").textContent(), "Message located.");

    await sidepanel.locator("#exportFormat").selectOption("json");
    await sidepanel.locator("#exportRole").selectOption("assistant");
    const downloadPromise = page.waitForEvent("download");
    await sidepanel.locator("#exportButton").click();
    const download = await downloadPromise;
    assert(download.suggestedFilename().endsWith(".json"));
    await sidepanel.waitForFunction(() => /Export started/.test(document.getElementById("exportStatus")?.textContent || ""));
    assert.match(await sidepanel.locator("#exportStatus").textContent(), /2 messages/);

    await sidepanel.locator('.tab[data-panel="lineage"]').click();
    await sidepanel.waitForFunction(() => document.querySelectorAll("#lineageSelect option").length >= 2);
    assert.equal(await sidepanel.locator("#lineageSelect option").count(), 2);
    await sidepanel.locator("#copyLineageResponseButton").click();
    await sidepanel.waitForFunction(() => /Copied|failed|Cannot/.test(document.getElementById("lineageStatus")?.textContent || ""));
    const lineageStatus = await sidepanel.locator("#lineageStatus").textContent();
    assert.match(lineageStatus, /Copied \d+ characters from message/);
    assert.equal(await sidepanel.locator("#lineageReceiptWrap").isVisible(), true);
    const receipt = JSON.parse(await sidepanel.locator("#lineageReceipt").textContent());
    assert.equal(receipt.schema, "chatgpt-conversation-toolkit/response-lineage/v1");
    assert.equal(receipt.turn.messageId, "a1");
    assert.equal(receipt.parent.messageId, "p1");
    assert.equal(receipt.selectedResponse.exactText, "First answer with **markdown**.");
    assert.equal(receipt.source.kind, "conversation-api");
    await sidepanel.locator("#copyLineageReceiptButton").click();
    await sidepanel.waitForFunction(() => /receipt JSON|failed|Cannot/.test(document.getElementById("lineageStatus")?.textContent || ""));

    await sidepanel.locator('.tab[data-panel="prompts"]').click();
    await sidepanel.waitForFunction(() => /prompts available/.test(document.getElementById("promptStatus")?.textContent || ""));
    await sidepanel.locator("#promptTitle").fill("Fixture prompt");
    await sidepanel.locator("#promptCategory").fill("QA");
    await sidepanel.locator("#promptContent").fill("Prompt body from the side panel");
    await sidepanel.locator("#addPromptForm button[type=submit]").click();
    await sidepanel.waitForFunction(() => /Prompt added/.test(document.getElementById("promptStatus")?.textContent || ""));
    assert.equal(await sidepanel.locator("#promptList .prompt-item").count(), 1);
    assert.equal(await sidepanel.locator("#promptList .prompt-title").textContent(), "Fixture prompt");
    await sidepanel.locator("#promptList .prompt-actions button").first().click();
    await sidepanel.waitForFunction(() => /Copied prompt|Clipboard copy failed/.test(document.getElementById("promptStatus")?.textContent || ""));

    await sidepanel.locator('.tab[data-panel="history"]').click();
    await sidepanel.locator("#historyQuery").fill("prior work");
    await sidepanel.locator("#historySearchForm button[type=submit]").click();
    await sidepanel.waitForFunction(() => /1 results/.test(document.getElementById("historyStatus")?.textContent || ""));
    assert.equal(await sidepanel.locator("#historyList .history-title").textContent(), "Prior work fixture");
    assert.match(await sidepanel.locator("#historyList .history-snippet").textContent(), /Matched side panel history/);

    await sidepanel.locator('.tab[data-panel="edgefactory"]').click();
    await sidepanel.waitForFunction(() => /ntwrkfx\/knowledge@/.test(document.getElementById("edgeKnowledgeSnapshot")?.textContent || ""));
    assert.equal(await sidepanel.locator("#edgeVaultReadBadge").textContent(), "UNKNOWN");
    assert.equal(await sidepanel.locator("#edgeKnowledgeList .edge-item").count(), 9);
    await sidepanel.locator("#edgeKnowledgeSearch").fill("Harness");
    assert.equal(await sidepanel.locator("#edgeKnowledgeList .edge-item").count(), 1);
    await sidepanel.locator("#edgeKnowledgeList .edge-item").first().click();
    assert.match(await sidepanel.locator("#edgeKnowledgeDetail").textContent(), /repo\.harness\.agent-governance/);
    assert.match(await sidepanel.locator("#edgeKnowledgeDetail").textContent(), /36bcbdc291e2/);
    await sidepanel.locator("#edgeKnowledgeSearch").fill("");
    await sidepanel.waitForFunction(() => document.querySelectorAll("#edgeKnowledgeList .edge-item").length === 9);

    await sidepanel.locator("#edgeCaptureText").fill("Local draft fixture");
    await sidepanel.locator("#edgeCaptureSubmitButton").click();
    await sidepanel.waitForFunction(() => /local draft/i.test(document.getElementById("edgeCaptureStatus")?.textContent || ""));
    assert.equal(await sidepanel.locator("#edgeCaptureDrafts .edge-item").count(), 1);
    assert.match(await sidepanel.locator("#edgeCaptureDrafts").textContent(), /Local draft fixture/);
    await sidepanel.locator("#edgeCaptureDrafts .edge-item button").last().click();
    await sidepanel.waitForFunction(() => document.querySelectorAll("#edgeCaptureDrafts .edge-item").length === 0);

    await sidepanel.locator('.tab[data-panel="conversation"]').click();
    await page.goto("https://chatgpt.com/c/large-fixture");
    await waitForMatchCount("500 messages");
    assert.equal(await sidepanel.locator("#messageList .message-item").count(), 120);
    await sidepanel.locator("#showMoreMessagesButton").click();
    await sidepanel.waitForFunction(() => document.querySelectorAll("#messageList .message-item").length === 240);
    const stateBytes = await sidepanel.evaluate(async () => {
      const tab = await getActiveTab();
      const state = await sendToTab(tab.id, "toolkit-sidepanel-state");
      return new TextEncoder().encode(JSON.stringify(state)).length;
    });
    assert.ok(stateBytes <= 256 * 1024, `state response is ${stateBytes} bytes`);
    await sidepanel.locator("#messageSearch").fill("deepneedle");
    await waitForMatchCount("1 / 500");
    assert.match(await sidepanel.locator("#messageList .message-preview").textContent(), /deepneedle/);
    await sidepanel.locator("#messageList .message-item").click();
    await sidepanel.waitForFunction(() => /Message located|Jump failed/.test(document.getElementById("footerStatus")?.textContent || ""));
    assert.equal(await sidepanel.locator("#footerStatus").textContent(), "Message located.");

    await sidepanel.screenshot({ path: path.join(output, "sidepanel.png"), fullPage: true });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({
      ok: true,
      stateBytes,
      extensionId,
      sidepanelUrl: sidepanel.url(),
      checked: [
        "active ChatGPT conversation loads in side panel",
        "message filter and jump",
        "quick assistant JSON export",
        "lineage list, exact response receipt, clipboard actions",
        "prompt list, add, copy",
        "history search result",
        "EdgeFactory knowledge snapshot and local capture draft flow",
        "large conversation paging, bounded state, deep search and jump",
      ],
      errors,
    }));
  } finally {
    await context.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
