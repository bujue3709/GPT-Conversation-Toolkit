const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const EXTENSION_ID = "ijafojbmdmlbljncnobbkdbloicgmijf";

const loadEdgeFactory = () => {
  const context = {
    console,
    crypto: globalThis.crypto,
    TextEncoder,
    URL,
    URLSearchParams,
    Response,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(read("core/edgefactory.js"), context);
  return context.EdgeFactory;
};

const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const baseAcpTools = [
  { name: "acp_get_now", description: "now", inputSchema: { type: "object", properties: {} } },
  { name: "acp_list_decisions", description: "decisions", inputSchema: { type: "object", properties: {} } },
  { name: "acp_list_work", description: "work", inputSchema: { type: "object", properties: {} } },
  { name: "get_approval", description: "approval", inputSchema: { type: "object", properties: { request_id: { type: "string" }, proposal_revision: { type: "string" } } } },
  {
    name: "acp_capture_thought",
    description: "capture",
    inputSchema: {
      type: "object",
      required: ["text"],
      properties: {
        text: { type: "string" },
        sensitivity: { type: "string", enum: ["Normal", "Private", "Secret blocked"] },
        clientCaptureId: { type: "string" },
        source: { type: "object", properties: { channel: { type: "string" }, url: { type: "string" }, conversationId: { type: "string" }, messageId: { type: "string" }, receiptDigest: { type: "string" } } },
      },
    },
  },
];

const legacyCaptureTools = baseAcpTools.map((tool) =>
  tool.name === "acp_capture_thought"
    ? {
        ...tool,
        inputSchema: {
          type: "object",
          required: ["text"],
          properties: { text: { type: "string" }, sensitivity: { type: "string" } },
        },
      }
    : tool,
);

function createHarness({ acpTools = baseAcpTools, vaultHasRead = false } = {}) {
  const local = new Map();
  const secure = new Map();
  const calls = [];
  const state = {
    acpTools: acpTools.slice(),
    vaultHasRead,
    rejectAccessOnce: false,
    tokenCounter: 0,
    refreshCalls: 0,
    captureCalls: [],
  };
  const storageLocal = {
    local: {
      async get(key) {
        if (typeof key === "string") return { [key]: local.get(key) };
        const output = {};
        for (const entry of key || []) output[entry] = local.get(entry);
        return output;
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) local.set(key, JSON.parse(JSON.stringify(value)));
      },
    },
  };
  const identity = {
    getRedirectURL(suffix = "") {
      return `https://${EXTENSION_ID}.chromiumapp.org/${suffix}`;
    },
    async launchWebAuthFlow({ url }) {
      const parsed = new URL(url);
      calls.push({ type: "authorize", url: parsed });
      assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
      assert.ok(parsed.searchParams.get("code_challenge"));
      assert.ok(parsed.searchParams.get("state"));
      const redirect = parsed.searchParams.get("redirect_uri");
      return `${redirect}?code=fixture-code&state=${encodeURIComponent(parsed.searchParams.get("state"))}`;
    },
  };
  const secureStore = {
    async get(key) {
      return secure.get(key) ?? null;
    },
    async set(key, value) {
      secure.set(key, JSON.parse(JSON.stringify(value)));
    },
    async delete(key) {
      secure.delete(key);
    },
  };

  const metadata = (service) => {
    const base = service === "acp" ? "https://approval-mcp-acp-staging.thinking.systems" : "https://node.thinking.systems";
    const resource = `${base}/mcp`;
    return {
      prm: { resource, authorization_servers: [base], scopes_supported: service === "acp" ? ["approval:create", "approval:read"] : ["vault:read"] },
      as: {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
      },
      base,
      resource,
    };
  };

  const fetchImpl = async (url, options = {}) => {
    const href = String(url);
    calls.push({ type: "fetch", url: href, method: options.method || "GET" });
    for (const service of ["acp", "vault"]) {
      const meta = metadata(service);
      if (href === `${meta.base}/.well-known/oauth-protected-resource/mcp`) {
        return jsonResponse(meta.prm);
      }
      if (href === `${meta.base}/.well-known/oauth-authorization-server`) {
        return jsonResponse(meta.as);
      }
      if (href === `${meta.base}/oauth/register`) {
        assert.equal(options.method, "POST");
        const registration = JSON.parse(options.body);
        assert.equal(registration.token_endpoint_auth_method, "none");
        assert.equal(registration.redirect_uris[0], `https://${EXTENSION_ID}.chromiumapp.org/oauth/callback`);
        return jsonResponse({ client_id: `${service}-client-123` }, 201);
      }
      if (href === `${meta.base}/oauth/token`) {
        const body = new URLSearchParams(options.body);
        if (body.get("grant_type") === "refresh_token") {
          state.refreshCalls += 1;
          assert.equal(body.get("refresh_token"), "fixture-refresh-token");
        } else {
          assert.equal(body.get("grant_type"), "authorization_code");
          assert.equal(body.get("code"), "fixture-code");
          assert.ok(body.get("code_verifier"));
          assert.equal(body.get("resource"), meta.resource);
        }
        state.tokenCounter += 1;
        return jsonResponse({
          access_token: `secret-access-${service}-${state.tokenCounter}`,
          refresh_token: "fixture-refresh-token",
          expires_in: 300,
          token_type: "Bearer",
        });
      }
      if (href === meta.resource) {
        if (state.rejectAccessOnce) {
          state.rejectAccessOnce = false;
          return new Response("expired", { status: 401 });
        }
        const authorization = options.headers?.Authorization || options.headers?.authorization || "";
        if (!authorization.startsWith("Bearer secret-access-")) return new Response("unauthorized", { status: 401 });
        const message = JSON.parse(options.body);
        const id = message.id;
        if (message.method === "initialize") {
          return jsonResponse({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-03-26", serverInfo: { name: service, version: "1" } } });
        }
        if (message.method === "tools/list") {
          const tools = service === "acp" ? state.acpTools : vaultHasRead
            ? [
                { name: "vault_read", description: "read", inputSchema: { type: "object", properties: { path: { type: "string" } } }, annotations: { readOnlyHint: true } },
                { name: "vault_write", description: "write", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
              ]
            : [];
          return jsonResponse({ jsonrpc: "2.0", id, result: { tools } });
        }
        if (message.method === "tools/call") {
          const { name, arguments: args } = message.params || {};
          if (service === "acp" && name === "acp_get_now") {
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, structuredContent: { ok: true, authority_effect: "NONE", data: { focus: { id: "p1", name: "Focus", status: "Focused" }, remaining_hours: 6 } } } });
          }
          if (service === "acp" && name === "acp_list_decisions") {
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, structuredContent: { ok: true, authority_effect: "NONE", data: [{ id: "d1", title: "Decision", priority_rank: 1, ordering_reasons: ["Reason"] }] } } });
          }
          if (service === "acp" && name === "acp_list_work") {
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, structuredContent: { ok: true, authority_effect: "NONE", data: [{ project_id: "p1", name: "Focus", status: "Focused", direct_minutes: 10 }] } } });
          }
          if (service === "acp" && name === "get_approval") {
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, content: [{ type: "text", text: JSON.stringify({ ok: true, request: { request_id: args.request_id, proposal_revision: args.proposal_revision }, receipt: { choice: "approve" } }) }] } });
          }
          if (service === "acp" && name === "acp_capture_thought") {
            state.captureCalls.push(args);
            if (args.text === "conflict") {
              return jsonResponse({ jsonrpc: "2.0", id, result: { isError: true, structuredContent: { ok: false, error: "IDEMPOTENCY_CONFLICT", authority_effect: "NONE" } } });
            }
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, structuredContent: { ok: true, authority_effect: "NONE", data: { id: `capture-${state.captureCalls.length}`, status: "inbox", idempotentReplay: false, clientCaptureId: args.clientCaptureId, source: args.source || {} } } } });
          }
          if (service === "vault" && name === "vault_read") {
            return jsonResponse({ jsonrpc: "2.0", id, result: { isError: false, structuredContent: { ok: true, authority_effect: "NONE", data: { path: args.path, excerpt: "fixture" } } } });
          }
        }
        return jsonResponse({ jsonrpc: "2.0", id, error: { code: -32601, message: "not found" } });
      }
    }
    throw new Error(`Unhandled fake fetch: ${href}`);
  };

  const EdgeFactory = loadEdgeFactory();
  const factory = EdgeFactory.create({
    chromeApi: { storage: storageLocal, identity },
    fetchImpl,
    secureStore,
    now: () => 1767225600000,
  });
  return { factory, local, secure, calls, state };
}

test("background rejects EdgeFactory messages sent by content scripts", () => {
  let listener = null;
  const chrome = {
    runtime: {
      id: EXTENSION_ID,
      getURL: (suffix) => `chrome-extension://${EXTENSION_ID}/${suffix}`,
      onMessage: { addListener: (fn) => { listener = fn; } },
    },
    action: { onClicked: { addListener: () => {} } },
    storage: { local: { async get() { return {}; }, async set() {} } },
    identity: { getRedirectURL: (suffix) => `https://${EXTENSION_ID}.chromiumapp.org/${suffix}` },
  };
  const context = { console, chrome, URL, TextEncoder, crypto: globalThis.crypto, Date, Math, JSON, Promise, setTimeout, clearTimeout };
  context.importScripts = () => vm.runInNewContext(read("core/edgefactory.js"), context);
  vm.runInNewContext(read("core/background.js"), context);
  assert.equal(typeof listener, "function");
  let response = null;
  const handled = listener(
    { type: "toolkit-edgefactory-status" },
    { id: EXTENSION_ID, tab: { id: 7 }, url: "https://chatgpt.com/c/x" },
    (value) => { response = value; },
  );
  assert.equal(handled, false);
  assert.equal(response.ok, false);
  assert.equal(response.code, "FORBIDDEN_SENDER");
});

test("manifest pins a stable extension id and keeps MCP permissions narrow", () => {
  const manifest = JSON.parse(read("manifest.json"));
  assert.ok(manifest.key);
  const der = Buffer.from(manifest.key, "base64");
  const hash = crypto.createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = [...hash].map((char) => String.fromCharCode(97 + parseInt(char, 16))).join("");
  assert.equal(id, EXTENSION_ID);
  assert.equal(manifest.permissions.includes("identity"), true);
  assert.equal(manifest.permissions.includes("sidePanel"), true);
  assert.equal(manifest.permissions.includes("tabs"), false);
  assert.deepEqual(manifest.optional_host_permissions.sort(), [
    "https://approval-mcp-acp-staging.thinking.systems/*",
    "https://node.thinking.systems/*",
  ]);
});

test("OAuth PKCE connect keeps tokens in secure store, never local storage or status", async () => {
  const { factory, local, secure, calls } = createHarness();
  const result = await factory.connect("acp");
  assert.equal(result.ok, true);
  assert.equal(result.connected, true);
  assert.equal(result.clientId, "vZzGG1jFQQBsPj00");
  assert.equal(result.tools.some((tool) => tool.name === "acp_get_now"), true);
  assert.ok(calls.some((entry) => entry.type === "authorize"));
  assert.equal(calls.some((entry) => entry.type === "fetch" && String(entry.url).endsWith("/oauth/register")), false);
  const status = await factory.statusAll();
  assert.equal(status.services.acp.connected, true);
  assert.equal(JSON.stringify(status).includes("secret-access"), false);
  assert.equal(JSON.stringify(status).includes("fixture-refresh-token"), false);
  assert.equal([...local.values()].some((value) => JSON.stringify(value).includes("secret-access")), false);
  assert.equal([...local.values()].some((value) => JSON.stringify(value).includes("fixture-refresh-token")), false);
  const stored = secure.get("auth:acp");
  assert.equal(stored.tokens.access_token.startsWith("secret-access-acp-"), true);
  assert.equal(stored.tokens.refresh_token, "fixture-refresh-token");
});

test("vault uses dynamic client registration with the pinned redirect URI", async () => {
  const { factory, calls } = createHarness({ vaultHasRead: false });
  const result = await factory.connect("vault");
  assert.equal(result.ok, true);
  assert.equal(result.clientId, "vault-client-123");
  assert.equal(calls.some((entry) => entry.type === "fetch" && String(entry.url).endsWith("/oauth/register")), true);
});

test("Attention reads only required ACP tools and emits an authority_effect NONE projection", async () => {
  const { factory, state } = createHarness();
  await factory.connect("acp");
  const result = await factory.getAttention();
  assert.equal(result.ok, true);
  assert.equal(result.projection.authority_effect, "NONE");
  assert.equal(result.projection.execution_enabled, false);
  assert.equal(result.projection.data.now.focus.name, "Focus");
  assert.equal(result.projection.data.decisions[0].title, "Decision");
  assert.equal(result.projection.data.work[0].direct_minutes, 10);
  assert.equal(state.captureCalls.length, 0);

  const missing = createHarness({ acpTools: baseAcpTools.filter((tool) => tool.name !== "acp_list_work") });
  await missing.factory.connect("acp");
  const failed = await missing.factory.getAttention();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "TOOLS_UNAVAILABLE");
  assert.deepEqual(Array.from(failed.missing), ["acp_list_work"]);
});

test("Approval lookup is exact, read-only, and returns a canonical deep link", async () => {
  const { factory } = createHarness();
  await factory.connect("acp");
  const result = await factory.getApproval({ requestId: "approval:1", proposalRevision: "rev:1" });
  assert.equal(result.ok, true);
  assert.equal(result.projection.authority_effect, "NONE");
  assert.equal(result.projection.data.request.request_id, "approval:1");
  assert.equal(
    result.deepLink,
    "https://approval-inbox-acp-staging.thinking.systems/inbox/v1?request_id=approval%3A1&proposal_revision=rev%3A1",
  );
  const invalid = await factory.getApproval({ requestId: "", proposalRevision: "rev:1" });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, "INVALID_ARGUMENT");
});

test("Capture is local-draft only until the server advertises the provenance contract", async () => {
  const { factory, local, state } = createHarness({ acpTools: legacyCaptureTools });
  await factory.connect("acp");
  const result = await factory.captureThought({ text: "raw text ", sensitivity: "Normal", source: { channel: "chatgpt-sidepanel" } });
  assert.equal(result.ok, true);
  assert.equal(result.stored, "local-draft");
  assert.equal(result.reason, "CAPTURE_CONTRACT_UNAVAILABLE");
  assert.equal(state.captureCalls.length, 0);
  const drafts = await factory.listDrafts();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].text, "raw text ");
  assert.ok([...local.values()].some((value) => JSON.stringify(value).includes("raw text")));
  const deleted = await factory.handleMessage({ type: "toolkit-edgefactory-capture-delete", id: drafts[0].id });
  assert.equal(deleted.ok, true);
  assert.equal((await factory.listDrafts()).length, 0);
});

test("Capture sends provenance/idempotency when advertised and preserves drafts on errors", async () => {
  const { factory, state } = createHarness();
  await factory.connect("acp");
  const source = {
    channel: "chatgpt-sidepanel",
    url: "https://chatgpt.com/c/conv-1",
    conversationId: "conv-1",
    messageId: "assistant-1",
    receiptDigest: "sha256:digest",
  };
  const result = await factory.captureThought({ text: "  raw capture\n", sensitivity: "Private", source });
  assert.equal(result.ok, true);
  assert.equal(result.stored, "canonical");
  assert.equal(result.data.id, "capture-1");
  assert.equal(result.projection.authority_effect, "NONE");
  assert.equal(state.captureCalls.length, 1);
  assert.equal(state.captureCalls[0].text, "  raw capture\n");
  assert.equal(state.captureCalls[0].source.conversationId, "conv-1");
  assert.ok(state.captureCalls[0].clientCaptureId);
  assert.equal((await factory.listDrafts()).length, 0);

  const conflict = await factory.captureThought({ text: "conflict", sensitivity: "Normal" });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "IDEMPOTENCY_CONFLICT");
  assert.equal(conflict.draftStored, true);
  const drafts = await factory.listDrafts();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].text, "conflict");
});

test("MCP 401 triggers refresh and retry; vault tools must be advertised read-only", async () => {
  const noVault = createHarness({ vaultHasRead: false });
  await noVault.factory.connect("vault");
  const unknown = await noVault.factory.vaultRead({ args: { path: "x.md" } });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "VAULT_READ_UNKNOWN");

  const withVault = createHarness({ vaultHasRead: true });
  await withVault.factory.connect("vault");
  const missingTool = await withVault.factory.vaultRead({ args: { path: "x.md" } });
  assert.equal(missingTool.ok, false);
  assert.equal(missingTool.code, "TOOL_REQUIRED");
  const writeTool = await withVault.factory.vaultRead({ tool: "vault_write", args: {} });
  assert.equal(writeTool.ok, false);
  assert.equal(writeTool.code, "VAULT_READ_UNKNOWN");
  withVault.state.rejectAccessOnce = true;
  const read = await withVault.factory.vaultRead({ tool: "vault_read", args: { path: "x.md" } });
  assert.equal(read.ok, true);
  assert.equal(read.projection.source, "live-vault-read");
  assert.equal(read.projection.authority_effect, "NONE");
  assert.equal(read.projection.data.path, "x.md");
  assert.equal(read.projection.tool, "vault_read");
  assert.equal(withVault.state.refreshCalls, 1);
});

test("Bundled knowledge snapshot is pinned, authority NONE, and resolves exact revisions", () => {
  const knowledge = vm.runInNewContext(`${read("sidepanel/edgefactory-knowledge.js")}\n;EdgeFactoryKnowledge`, {});
  assert.equal(knowledge.index.authority_effect, "NONE");
  assert.equal(knowledge.index.snapshot.repository, "ntwrkfx/knowledge");
  assert.match(knowledge.index.snapshot.revision, /^[0-9a-f]{40}$/);
  assert.equal(knowledge.records.length, 9);
  assert.ok(knowledge.records.every((record) => record.authority_effect === "NONE"));
  assert.ok(knowledge.records.every((record) => /^[0-9a-f]{40}$/.test(record.source_revision)));
  const record = knowledge.resolve("continuous-work.agent-governance.v1");
  assert.equal(record.source_repository, "ntwrkfx/continuous-work");
  assert.equal(
    knowledge.sourceUrl(record),
    "https://github.com/ntwrkfx/continuous-work/blob/95a126bd0863ab51882ea234e0ee2c6fdb384952/contracts/agent-governance/FOUNDATIONAL-AGENT-GOVERNANCE-v1.md",
  );
  assert.equal(knowledge.search("Harness").length, 1);
});
