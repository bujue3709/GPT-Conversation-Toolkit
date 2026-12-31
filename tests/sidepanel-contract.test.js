const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.value = "";
    this.children = [];
    this.listeners = {};
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  addEventListener(type, handler) {
    (this.listeners[type] ||= []).push(handler);
  }
  setAttribute() {}
  removeAttribute() {}
  replaceChildren(...nodes) {
    this.children = nodes;
    this.textContent = "";
  }
  appendChild(node) {
    this.children.push(node);
    return node;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  select() {}
  remove() {}
  querySelector() {
    return null;
  }
}

class FakeOption {
  constructor(text, value) {
    this.text = text;
    this.value = value;
  }
}

const createSidepanelFixture = () => {
  const elements = new Map();
  const getElement = (id) => {
    if (!elements.has(id)) elements.set(id, new FakeElement(id));
    return elements.get(id);
  };
  let activeTab = null;
  const sent = [];
  const stateResponses = new Map();
  const otherResponses = new Map();
  const document = {
    readyState: "loading",
    body: new FakeElement("body"),
    getElementById: getElement,
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
    createDocumentFragment: () => new FakeElement(),
    addEventListener: () => {},
    execCommand: () => false,
  };
  const chrome = {
    tabs: {
      query: async () => (activeTab ? [activeTab] : []),
      sendMessage: (tabId, message) => {
        sent.push({ tabId, message });
        if (message.type === "toolkit-sidepanel-jump-cancel") {
          return Promise.resolve({ ok: true });
        }
        if (message.type === "toolkit-sidepanel-state") {
          const response = stateResponses.get(tabId);
          if (response) return response;
        }
        const handler = otherResponses.get(message.type);
        if (handler) return handler(tabId, message);
        return Promise.resolve({ ok: false, code: "NO_HANDLER", message: "No test handler." });
      },
      create: async () => {},
      onActivated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
    },
  };
  const context = vm.createContext({
    console,
    document,
    chrome,
    window: { confirm: () => true },
    navigator: { clipboard: null },
    Option: FakeOption,
    setTimeout,
    clearTimeout,
    Promise,
    Date,
  });
  vm.runInContext(read("sidepanel/sidepanel.js"), context);
  const state = vm.runInContext("sidepanelState", context);
  const run = (source) => vm.runInContext(source, context);
  return {
    context,
    state,
    run,
    getElement,
    sent,
    stateResponses,
    otherResponses,
    setActiveTab: (tab) => {
      activeTab = tab;
    },
  };
};

const waitFor = async (predicate, label = "condition") => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const createBridgeFixture = () => {
  let listener = null;
  let cancelCalls = 0;
  const context = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    window: {},
    location: { href: "https://chatgpt.com/c/conv-1", origin: "https://chatgpt.com" },
    document: { title: "Fixture" },
    getStrictConversationIdCandidates: () => ["conv-1"],
    getConversationIndexIdCandidates: () => ["conv-1"],
    cancelVirtualizedJump: () => {
      cancelCalls += 1;
    },
    chrome: {
      runtime: {
        onMessage: {
          addListener: (handler) => {
            listener = handler;
          },
        },
      },
    },
  };
  vm.runInNewContext(
    `${read("features/sidepanel-bridge.js")}
globalThis.__bridgeTest = { sidepanelJumpToMessage, sidepanelMessageHandlers };`,
    context,
  );
  return {
    context,
    bridge: context.__bridgeTest,
    getListener: () => listener,
    cancelCount: () => cancelCalls,
    resetCancelCount: () => {
      cancelCalls = 0;
    },
  };
};

test("manifest keeps side panel permissions narrow without tabs", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.equal(manifest.permissions.includes("tabs"), false);
  assert.equal(manifest.permissions.includes("sidePanel"), true);
  assert.equal(manifest.permissions.includes("clipboardWrite"), true);
  assert.equal(manifest.permissions.includes("storage"), true);
  assert.equal(manifest.permissions.includes("identity"), true);
  assert.ok(manifest.key);
  assert.deepEqual(manifest.optional_host_permissions.slice().sort(), [
    "https://approval-mcp-acp-staging.thinking.systems/*",
    "https://node.thinking.systems/*",
  ]);
  assert.equal(manifest.side_panel.default_path, "sidepanel/sidepanel.html");
  assert.equal(fs.existsSync(path.join(root, manifest.side_panel.default_path)), true);
  assert.equal(manifest.content_scripts.some((entry) => entry.js.includes("features/sidepanel-bridge.js")), true);
  assert.equal(manifest.content_scripts.some((entry) => entry.js.includes("features/response-lineage.js")), true);
  const docs = read("docs/sidepanel.md");
  assert.equal(docs.includes("does not request the broader"), true);
  assert.equal(docs.includes("`tabs` permission"), true);
});

test("unreachable lineage modal UI and keys are removed", () => {
  const lineageSource = read("features/response-lineage.js");
  assert.equal(lineageSource.includes("openResponseLineageModal"), false);
  assert.equal(lineageSource.includes("responseLineageState"), false);
  assert.equal(lineageSource.includes("RESPONSE_LINEAGE_MODAL_ID"), false);
  const i18nSource = read("core/i18n.js");
  assert.equal(i18nSource.includes('"responseLineage.'), false);
  assert.equal(i18nSource.includes('"toolbar.responseLineage"'), false);
});

test("a stale conversation refresh cannot overwrite a newer tab", async () => {
  const fixture = createSidepanelFixture();
  const tabOne = { id: 101, url: "https://chatgpt.com/c/one", title: "One" };
  const tabTwo = { id: 102, url: "https://chatgpt.com/c/two", title: "Two" };
  const first = deferred();
  const second = deferred();
  fixture.stateResponses.set(101, first.promise);
  fixture.stateResponses.set(102, second.promise);
  fixture.setActiveTab(tabOne);

  const firstRefresh = fixture.run("refreshConversation({ refresh: false })");
  await waitFor(
    () => fixture.sent.some((entry) => entry.tabId === 101 && entry.message.type === "toolkit-sidepanel-state"),
    "first state request",
  );

  fixture.setActiveTab(tabTwo);
  const secondRefresh = fixture.run("refreshConversation({ refresh: false })");
  await waitFor(
    () => fixture.sent.some((entry) => entry.tabId === 102 && entry.message.type === "toolkit-sidepanel-state"),
    "second state request",
  );

  second.resolve({
    ok: true,
    snapshot: { conversationId: "two", title: "Two snapshot", messages: [], completeness: { complete: true } },
    page: { url: tabTwo.url, title: "Two page" },
  });
  await secondRefresh;
  assert.equal(fixture.state.snapshot.title, "Two snapshot");
  assert.equal(fixture.state.activeTabId, 102);
  assert.equal(
    fixture.sent.some((entry) => entry.tabId === 101 && entry.message.type === "toolkit-sidepanel-jump-cancel"),
    true,
    "switching tabs should cancel the old tab jump",
  );

  first.resolve({
    ok: true,
    snapshot: { conversationId: "one", title: "One stale", messages: [], completeness: { complete: true } },
    page: { url: tabOne.url, title: "One page" },
  });
  await firstRefresh;
  assert.equal(fixture.state.snapshot.title, "Two snapshot");
  assert.equal(fixture.state.activeTabId, 102);
  assert.equal(fixture.state.pageUrl, tabTwo.url);
});

test("stale lineage and history responses are ignored after a tab switch", async () => {
  const fixture = createSidepanelFixture();
  const tabOne = { id: 201, url: "https://chatgpt.com/c/one", title: "One" };
  const tabTwo = { id: 202, url: "https://chatgpt.com/c/two", title: "Two" };
  const lineage = deferred();
  const history = deferred();
  fixture.stateResponses.set(201, Promise.resolve({
    ok: true,
    snapshot: { conversationId: "one", title: "One", messages: [], completeness: { complete: true } },
    page: { url: tabOne.url, title: "One" },
  }));
  fixture.stateResponses.set(202, Promise.resolve({
    ok: true,
    snapshot: { conversationId: "two", title: "Two", messages: [], completeness: { complete: true } },
    page: { url: tabTwo.url, title: "Two" },
  }));
  fixture.otherResponses.set("toolkit-sidepanel-lineage-list", () => lineage.promise);
  fixture.otherResponses.set("toolkit-sidepanel-history-search", () => history.promise);
  fixture.setActiveTab(tabOne);
  await fixture.run("refreshConversation({ refresh: false })");

  const lineageLoad = fixture.run("loadLineage(false)");
  await waitFor(
    () => fixture.sent.some((entry) => entry.message.type === "toolkit-sidepanel-lineage-list"),
    "lineage request",
  );
  fixture.getElement("historyQuery").value = "old query";
  const historySearch = fixture.run("searchHistory({ preventDefault() {} })");
  await waitFor(
    () => fixture.sent.some((entry) => entry.message.type === "toolkit-sidepanel-history-search"),
    "history request",
  );
  assert.equal(fixture.state.history.query, "old query");

  fixture.setActiveTab(tabTwo);
  await fixture.run("refreshConversation({ refresh: false })");
  assert.equal(fixture.state.lineage.targets.length, 0);
  assert.equal(fixture.state.history.items.length, 0);
  assert.equal(fixture.state.history.query, "");

  lineage.resolve({ ok: true, targets: [{ messageId: "m1", order: 1, preview: "old", complete: true }], snapshotToken: 3 });
  history.resolve({ ok: true, items: [{ conversationId: "old", title: "Old" }], cursor: "" });
  await lineageLoad;
  await historySearch;
  assert.equal(fixture.state.lineage.targets.length, 0);
  assert.equal(fixture.state.history.items.length, 0);
  assert.equal(fixture.state.history.query, "");
  assert.equal(fixture.getElement("lineageStatus").textContent, "");
});

const createIndex = (messages, version = 1) => ({
  conversationId: "conv-1",
  title: "Fixture",
  status: "ready",
  version,
  loadedAt: 1,
  messages: messages.map((message, at) => ({
    index: at + 1,
    messageId: `m${at + 1}`,
    role: at % 2 ? "assistant" : "user",
    userOrder: at % 2 ? null : at / 2 + 1,
    previewText: message.slice(0, 160),
    text: message,
  })),
});

const createLoadedBridge = (index) => {
  const fixture = createBridgeFixture();
  fixture.context.getReadyConversationIndex = () => index;
  fixture.context.loadConversationIndex = async () => index;
  const call = async (type, payload = {}) =>
    JSON.parse(JSON.stringify(await fixture.bridge.sidepanelMessageHandlers[type](payload)));
  return {
    fixture,
    state: () => call("toolkit-sidepanel-state"),
    search: (payload) => call("toolkit-sidepanel-search", { conversationId: "conv-1", ...payload }),
  };
};

test("a 500 x 20 KB conversation keeps state and search responses bounded", async () => {
  // Three-byte characters and a match in every message are the largest case.
  const bridge = createLoadedBridge(createIndex(Array.from({ length: 500 }, () => "界".repeat(20000))));
  const state = await bridge.state();
  assert.equal(state.snapshot.messageCount, 500);
  assert.equal(state.snapshot.userTurnCount, 250);
  assert.equal(state.snapshot.messages.length, 120);
  assert.equal(state.snapshot.messages.some((message) => "text" in message), false);
  const search = await bridge.search({ query: "界" });
  assert.equal(search.total, 500);
  for (const response of [state, search]) {
    assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 256 * 1024);
  }
});

test("search pages cover every match once, with roles applied", async () => {
  const texts = Array.from({ length: 500 }, (_, at) => `${"x".repeat(5000)} Needle ${at}`);
  const bridge = createLoadedBridge(createIndex(texts));
  const seen = [];
  let offset = 0;
  let revision = "";
  while (offset !== null) {
    const page = await bridge.search({ query: "  nEEdle ", role: "assistant", offset, revision });
    assert.equal(page.ok, true);
    assert.equal(page.total, 250);
    page.messages.forEach((message) => {
      assert.match(message.previewText, /Needle/);
      seen.push(message.index);
    });
    offset = page.nextOffset;
    revision = page.revision;
  }
  assert.deepEqual(seen, Array.from({ length: 250 }, (_, at) => at * 2 + 2));
});

test("search refuses changed, missing and oversized requests", async () => {
  const index = createIndex(["hello"]);
  const bridge = createLoadedBridge(index);
  const { revision } = await bridge.search({});
  assert.equal((await bridge.search({ query: "absent" })).total, 0);
  assert.equal((await bridge.search({ query: ".*" })).total, 0);
  assert.equal((await bridge.search({ conversationId: "other" })).code, "DATA_CHANGED");
  assert.equal((await bridge.search({ query: "x".repeat(201) })).code, "QUERY_TOO_LONG");
  index.version += 1;
  assert.equal((await bridge.search({ revision })).code, "DATA_CHANGED");
  bridge.fixture.context.getReadyConversationIndex = () => null;
  assert.equal((await bridge.search({})).code, "NO_LOADED_DATA");
});

test("a jump by id matches with the full text from the loaded index", async () => {
  const text = `${"start ".repeat(100)}end`;
  const bridge = createLoadedBridge(createIndex(["first", text]));
  let target = null;
  bridge.fixture.context.jumpToConversationMessage = async (value) => {
    target = value;
    return { ok: true };
  };
  const result = await bridge.fixture.bridge.sidepanelJumpToMessage({ messageId: "m2", index: 2, role: "assistant" });
  assert.equal(result.ok, true);
  assert.equal(target.text, text);
  assert.equal(target.previewText, text.slice(0, 160));
});

const panelMessage = (id) => ({ index: id, messageId: `m${id}`, role: "user", userOrder: id, previewText: `preview ${id}` });

const openPanel = async (snapshot = {}) => {
  const fixture = createSidepanelFixture();
  const respond = (changes = {}) => fixture.stateResponses.set(301, Promise.resolve({
    ok: true,
    snapshot: {
      conversationId: "conv-1",
      title: "Fixture",
      completeness: { complete: true },
      messageCount: 3,
      userTurnCount: 3,
      revision: "1:1",
      messages: [panelMessage(1), panelMessage(2)],
      nextOffset: 2,
      ...snapshot,
      ...changes,
    },
  }));
  const refresh = () => fixture.run("refreshConversation({ refresh: false })");
  respond();
  fixture.setActiveTab({ id: 301, url: "https://chatgpt.com/c/conv-1", title: "Fixture" });
  await refresh();
  return {
    ...fixture,
    respond,
    refresh,
    ids: () => Array.from(fixture.state.messageView.items, (message) => message.messageId),
    searches: () => fixture.sent.filter((entry) => entry.message.type === "toolkit-sidepanel-search").map((entry) => entry.message),
    settled: () => waitFor(() => !fixture.state.messageView.loading, "message view"),
  };
};

test("show more appends the next page and an unchanged refresh keeps it", async () => {
  const panel = await openPanel();
  panel.otherResponses.set("toolkit-sidepanel-search", async () => ({
    ok: true, messages: [panelMessage(3)], total: 3, nextOffset: null, revision: "1:1",
  }));
  await panel.run("loadMessagePage(true)");
  assert.equal(panel.searches()[0].offset, 2);
  assert.equal(panel.searches()[0].revision, "1:1");
  assert.deepEqual(panel.ids(), ["m1", "m2", "m3"]);
  assert.equal(panel.getElement("showMoreMessagesButton").hidden, true);
  await panel.refresh();
  assert.deepEqual(panel.ids(), ["m1", "m2", "m3"]);
  panel.respond({ revision: "2:2" });
  await panel.refresh();
  assert.deepEqual(panel.ids(), ["m1", "m2"]);
});

test("show more restarts from the first page when the conversation changed", async () => {
  const panel = await openPanel();
  panel.otherResponses.set("toolkit-sidepanel-search", async (tabId, message) => message.revision
    ? { ok: false, code: "DATA_CHANGED", message: "changed" }
    : { ok: true, messages: [panelMessage(9)], total: 1, nextOffset: null, revision: "2:2" });
  await panel.run("loadMessagePage(true)");
  assert.deepEqual(panel.ids(), ["m9"]);
  assert.equal(panel.state.messageView.error, "");
});

test("only the latest search is shown, and clearing it cancels a late reply", async () => {
  const panel = await openPanel();
  const replies = { old: deferred(), new: deferred() };
  panel.otherResponses.set("toolkit-sidepanel-search", (tabId, message) => replies[message.query].promise);
  const type = async (query) => {
    panel.getElement("messageSearch").value = query;
    panel.run("startMessageView()");
    if (query) await waitFor(() => panel.searches().some((message) => message.query === query), query);
  };
  const reply = (id) => ({ ok: true, messages: [panelMessage(id)], total: 1, nextOffset: null, revision: "1:1" });
  await type("old");
  await type("new");
  replies.new.resolve(reply(2));
  await panel.settled();
  replies.old.resolve(reply(1));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(panel.ids(), ["m2"]);
  assert.equal(panel.getElement("messageMatchCount").textContent, "1 / 3");

  replies.old = deferred();
  await type("old");
  await type("");
  replies.old.resolve(reply(9));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(panel.ids(), ["m1", "m2"]);
});

test("a changed conversation reruns the active search and a failure is shown", async () => {
  const panel = await openPanel();
  let result = { ok: true, messages: [panelMessage(2)], total: 1, nextOffset: null, revision: "1:1" };
  panel.otherResponses.set("toolkit-sidepanel-search", async () => result);
  panel.getElement("messageSearch").value = "two";
  panel.run("startMessageView()");
  await panel.settled();
  result = { ok: false, code: "NO_LOADED_DATA", message: "Refresh first." };
  panel.respond({ revision: "2:2" });
  await panel.refresh();
  await panel.settled();
  assert.equal(panel.searches().length, 2);
  assert.match(panel.getElement("messageList").children[0].textContent, /NO_LOADED_DATA/);
});

test("side panel jump times out and cancels a hung jump", async () => {
  const fixture = createBridgeFixture();
  fixture.context.jumpToConversationMessage = () => new Promise(() => {});
  const result = await fixture.bridge.sidepanelJumpToMessage({
    messageId: "m1",
    index: 1,
    timeoutMs: 25,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "JUMP_TIMEOUT");
  assert.match(result.message, /try in page/i);
  assert.equal(fixture.cancelCount(), 1);
});

test("side panel jump cancel message cancels the in-page jump", async () => {
  const fixture = createBridgeFixture();
  const listener = fixture.getListener();
  assert.equal(typeof listener, "function");
  const response = await new Promise((resolve) => {
    const handled = listener({ type: "toolkit-sidepanel-jump-cancel" }, {}, resolve);
    assert.equal(handled, true);
  });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), { ok: true });
  assert.equal(fixture.cancelCount(), 1);
});

test("a completed side panel jump clears its timeout and does not cancel later", async () => {
  const fixture = createBridgeFixture();
  fixture.context.jumpToConversationMessage = async () => ({ ok: true, reason: "resolved" });
  const result = await fixture.bridge.sidepanelJumpToMessage({
    messageId: "m1",
    index: 1,
    timeoutMs: 30,
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, "resolved");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(fixture.cancelCount(), 0);
});

test("a cancelled jump does not start the scroll fallback", async () => {
  const fixture = createBridgeFixture();
  fixture.context.jumpToConversationMessage = async () => ({ ok: false, reason: "cancelled" });
  fixture.context.scrollToMessageIndex = () => {
    throw new Error("fallback should not run for a cancelled jump");
  };
  const result = await fixture.bridge.sidepanelJumpToMessage({
    messageId: "m1",
    index: 1,
    timeoutMs: 100,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "JUMP_CANCELLED");
});
