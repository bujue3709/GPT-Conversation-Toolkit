const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const source = fs.readFileSync(
  path.join(__dirname, "..", "features", "conversation-api.js"),
  "utf8",
);

const jsonResponse = (data, init = {}) => ({
  ok: init.ok !== false,
  status: init.status || 200,
  headers: { get: (name) => init.headers?.[name.toLowerCase()] ?? null },
  json: async () => data,
});

const createFixture = () => {
  let now = Date.now();
  const delays = [];
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(String(url));
    throw new Error(`unexpected request ${url}`);
  };

  const sandbox = {
    fetch: (url, init) => fetchImpl(url, init),
    window: {
      location: {
        origin: "https://chatgpt.com",
        hostname: "chatgpt.com",
        href: "https://chatgpt.com/c/conv-1",
      },
      addEventListener: () => {},
    },
    document: {},
    Date: { now: () => now, parse: Date.parse },
    setTimeout: (fn, ms) => {
      if (ms === 2000 || (ms >= 30000 && ms % 1000 === 500)) {
        delays.push(ms);
        now += ms;
        return setTimeout(fn, 0);
      }
      return setTimeout(fn, ms);
    },
    clearTimeout,
    console,
    AbortController,
    URL,
    Headers,
    t: (key) => key,
    normalizeStrictConversationId: (value) =>
      typeof value === "string" && value.length >= 6 ? value : null,
    getStrictConversationIdCandidates: () => ["conv-1"],
    getCapturedConversationApiResponse: () => null,
  };

  vm.runInNewContext(
    `${source}
globalThis.apiTest = {
  fetchJsonWithTimeout,
  fetchConversationByIdCandidates,
  fetchConversationById,
  assessConversationCompleteness,
  getConversationPageInfo,
  isCompleteConversationMapping,
  isConversationAccessBlocked,
  clearConversationAccessBlock,
  getConversationApiCooldownRemainingMs,
  clearConversationApiCooldown,
  getExportApiDiagnostics,
  getExportApiErrorText,
  getConversationRequestKey,
  parseExportApiRetryAfterMs,
};`,
    sandbox,
  );

  sandbox.apiTest.requests = requests;
  sandbox.apiTest.setCaptured = (data) => {
    sandbox.getCapturedConversationApiResponse = () => data;
  };
  sandbox.apiTest.setFetch = (impl) => {
    sandbox.fetch = async (url, init) => {
      requests.push(String(url));
      return impl(url, init);
    };
  };
  return { ...sandbox.apiTest, delays };
};

const completeMapping = () => ({
  mapping: {
    m1: {
      id: "m1",
      parent: null,
      message: { id: "m1", author: { role: "user" }, content: { parts: ["hello"] } },
    },
    m2: {
      id: "m2",
      parent: "m1",
      message: { id: "m2", author: { role: "assistant" }, content: { parts: ["hi"] } },
    },
  },
  current_node: "m2",
  conversation_id: "conv-1",
});

const sessionResponse = () =>
  jsonResponse({ accessToken: "synthetic-fixture-token-not-real-123456789" });

test("retry only the interrupted page and preserve page one", async () => {
  const api = createFixture(),
    progress = [];
  let first = 0,
    older = 0;
  api.setFetch(async (url) => {
    const p = new URL(url);
    if (p.pathname === "/api/auth/session") return sessionResponse();
    if (p.pathname === "/backend-api/conversation/conv-1")
      return jsonResponse({
        ...completeMapping(),
        page_info: { has_previous_page: true, start_cursor: "first" },
      });
    if (p.pathname === "/backend-api/conversations/conv-1") {
      first++;
      return jsonResponse({
        messages: [completeMapping().mapping.m2.message],
        page_info: { has_previous_page: true, start_cursor: "A" },
      });
    }
    assert.equal(p.searchParams.get("before"), "A");
    if (++older === 1)
      return jsonResponse(null, { status: 429, ok: false, headers: { "retry-after": "75" } });
    return jsonResponse({
      messages: [completeMapping().mapping.m1.message],
      page_info: { has_previous_page: false },
    });
  });
  const r = await api.fetchConversationByIdCandidates(["conv-1"], {
    onExportProgress: (s) => progress.push(s),
  });
  assert.equal(r.pageCount, 2);
  assert.equal(r.completeness.complete, true);
  assert.equal(first, 1);
  assert.equal(older, 2);
  assert.equal(Object.values(r.data.mapping).filter((n) => n.message).length, 2);
  assert.deepEqual(api.delays, [2000, 2000, 76500]);
  assert.ok(progress.some((s) => s.includes("Resuming page 2")));
});
test("persistent rate limits stop with no alternate requests", async () => {
  const api = createFixture();
  let calls = 0;
  api.setFetch(async (url) => {
    if (url.includes("/api/auth/session")) return sessionResponse();
    calls++;
    return jsonResponse(null, { status: 429, ok: false, headers: { "retry-after": "20" } });
  });
  await assert.rejects(
    api.fetchConversationByIdCandidates(["conv-1"], { onExportProgress: () => {} }),
    (e) => e.code === "RATE_LIMITED",
  );
  assert.equal(calls, 4);
  assert.deepEqual(api.delays, [31500, 61500, 121500]);
});
test("closing dialog stops retries", async () => {
  const api = createFixture();
  let calls = 0;
  const ctrl = new AbortController();
  api.setFetch(async (url) => {
    if (url.includes("/api/auth/session")) return sessionResponse();
    calls++;
    return jsonResponse(null, { status: 429, ok: false });
  });
  await assert.rejects(
    api.fetchConversationByIdCandidates(["conv-1"], {
      signal: ctrl.signal,
      onExportProgress: (s) => {
        if (s.includes("pause")) ctrl.abort();
      },
    }),
    (e) => e.code === "CANCELLED",
  );
  assert.equal(calls, 1);
});
test("challenge on rate limit stops immediately", async () => {
  const api = createFixture();
  let calls = 0;
  api.setFetch(async (url) => {
    if (url.includes("/api/auth/session")) return sessionResponse();
    calls++;
    return jsonResponse(null, { status: 429, ok: false, headers: { "cf-mitigated": "challenge" } });
  });
  await assert.rejects(
    api.fetchConversationByIdCandidates(["conv-1"], { onExportProgress: () => {} }),
    (e) => e.code === "RATE_LIMITED",
  );
  assert.equal(calls, 1);
});
for (const disabled of [true, false])
  test("page fetch wrapping disabled = " + disabled, () => {
    const scripts = [];
    const document = {
      getElementById: () => null,
      createElement: () => ({ dataset: {} }),
      documentElement: { appendChild: (e) => scripts.push(e) },
    };
    const window = {
      location: { origin: "https://chatgpt.com", href: "https://chatgpt.com/" },
      addEventListener() {},
      navigation: {},
      fetch: async () => {},
    };
    const orig = window.fetch;
    const ctx = vm.createContext({
      window,
      document,
      localStorage: { getItem: (k) => JSON.stringify({ disableFetchCapture: disabled }) },
      chrome: { runtime: { getURL: (s) => s } },
      URL,
    });
    const run = (file) =>
      vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "features", file), "utf8"), ctx);
    run("conversation-capture-bridge.js");
    assert.equal(scripts.length, 1);
    document.currentScript = scripts[0];
    run("conversation-capture-page.js");
    assert.equal(window.fetch === orig, disabled);
  });
