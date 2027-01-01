/*
 * EdgeFactory integration adapter (background service worker only).
 *
 * OAuth client registration, PKCE tokens and MCP calls stay in this module.
 * Tokens/client secrets are persisted in extension-origin IndexedDB, never in
 * chrome.storage.local (which content scripts can read). The side panel only
 * receives read-only projections and non-secret status.
 */
(function (global) {
  const SERVICES = Object.freeze({
    acp: Object.freeze({
      id: "acp",
      label: "ACP / Approval Inbox MCP",
      mcpUrl: "https://approval-mcp-acp-staging.thinking.systems/mcp",
      resource: "https://approval-mcp-acp-staging.thinking.systems/mcp",
      scopes: ["approval:create", "approval:read"],
      approvalInboxUrl: "https://approval-inbox-acp-staging.thinking.systems",
      // Public DCR client bound to the pinned extension redirect URI; this
      // keeps the ACP client admission allowlist stable across profiles.
      defaultClientId: "vZzGG1jFQQBsPj00",
      defaultRedirectUri: "https://ijafojbmdmlbljncnobbkdbloicgmijf.chromiumapp.org/oauth/callback",
      hostOrigins: ["https://approval-mcp-acp-staging.thinking.systems/*"],
      allowedTools: [
        "acp_get_now",
        "acp_list_decisions",
        "acp_list_work",
        "acp_get_project_attention",
        "acp_capture_thought",
        "get_approval",
      ],
    }),
    vault: Object.freeze({
      id: "vault",
      label: "Document Vault MCP",
      mcpUrl: "https://node.thinking.systems/mcp",
      resource: "https://node.thinking.systems/mcp",
      scopes: ["vault:read"],
      hostOrigins: ["https://node.thinking.systems/*"],
      allowedTools: [],
    }),
  });

  const REQUIRED_ATTENTION_TOOLS = ["acp_get_now", "acp_list_decisions", "acp_list_work"];
  const CAPTURE_TOOL = "acp_capture_thought";
  const APPROVAL_TOOL = "get_approval";
  const VAULT_TOOL = "vault:read";
  const MCP_PROTOCOL_VERSION = "2025-03-26";
  const CAPTURE_DRAFTS_KEY = "toolkit.edgefactory.captureDrafts.v1";
  const SECURE_DB_NAME = "toolkit-edgefactory";
  const SECURE_STORE_NAME = "state";
  const SOURCE_LIMITS = Object.freeze({
    channel: 128,
    url: 2048,
    conversationId: 256,
    messageId: 256,
    receiptDigest: 128,
  });
  const SOURCE_KEYS = Object.keys(SOURCE_LIMITS);
  const SENSITIVITY_VALUES = ["Normal", "Private", "Secret blocked"];

  const fail = (code, message, extra = {}) => ({
    ok: false,
    code,
    message: message || code,
    ...extra,
  });

  const error = (code, message) => {
    const value = new Error(message || code);
    value.code = code;
    return value;
  };

  const isControlFreeString = (value, maxLength) =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    !/[\u0000-\u001f\u007f]/.test(value);

  const base64url = (bytes) => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let output = "";
    for (let index = 0; index < bytes.length; index += 3) {
      const a = bytes[index];
      const b = index + 1 < bytes.length ? bytes[index + 1] : 0;
      const c = index + 2 < bytes.length ? bytes[index + 2] : 0;
      output += alphabet[a >> 2];
      output += alphabet[((a & 3) << 4) | (b >> 4)];
      if (index + 1 < bytes.length) output += alphabet[((b & 15) << 2) | (c >> 6)];
      if (index + 2 < bytes.length) output += alphabet[c & 63];
    }
    return output;
  };

  const randomToken = (byteLength = 32) => {
    const bytes = new Uint8Array(byteLength);
    crypto.getRandomValues(bytes);
    return base64url(bytes);
  };

  const uuid = () => {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `${randomToken(16)}-${Date.now().toString(36)}`;
  };

  const sha256Base64Url = async (text) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return base64url(new Uint8Array(digest));
  };

  const createIdbStore = () => {
    let opening = null;
    const open = () => {
      if (!opening) {
        opening = new Promise((resolve, reject) => {
          const request = indexedDB.open(SECURE_DB_NAME, 1);
          request.onupgradeneeded = () => {
            if (!request.result.objectStoreNames.contains(SECURE_STORE_NAME)) {
              request.result.createObjectStore(SECURE_STORE_NAME);
            }
          };
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error || error("SECURE_STORE_OPEN_FAILED"));
        });
      }
      return opening;
    };
    const transaction = async (mode, action) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(SECURE_STORE_NAME, mode);
        let result;
        try {
          result = action(tx.objectStore(SECURE_STORE_NAME));
        } catch (cause) {
          reject(cause);
          return;
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || error("SECURE_STORE_TX_FAILED"));
        tx.onabort = () => reject(tx.error || error("SECURE_STORE_TX_ABORTED"));
      });
    };
    return {
      async get(key) {
        const request = await transaction("readonly", (store) => store.get(key));
        return request && typeof request === "object" && "result" in request ? request.result ?? null : null;
      },
      async set(key, value) {
        await transaction("readwrite", (store) => store.put(value, key));
      },
      async delete(key) {
        await transaction("readwrite", (store) => store.delete(key));
      },
    };
  };

  function createEdgeFactory(options = {}) {
    const chromeApi = options.chromeApi || global.chrome;
    const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
    const now = options.now || (() => Date.now());
    const secureStore = options.secureStore || createIdbStore();
    const metadataCache = new Map();
    const toolCache = new Map();

    const storageLocalGet = async (key) => {
      if (!chromeApi?.storage?.local?.get) return null;
      const values = await chromeApi.storage.local.get(key);
      return values ? values[key] ?? null : null;
    };
    const storageLocalSet = async (values) => {
      if (!chromeApi?.storage?.local?.set) throw error("STORAGE_UNAVAILABLE");
      await chromeApi.storage.local.set(values);
    };

    const authKey = (service) => `auth:${service}`;
    const loadAuth = async (service) => {
      const value = await secureStore.get(authKey(service));
      if (!value || typeof value !== "object") return { client: null, tokens: null, protocolVersion: null };
      return {
        client: value.client || null,
        tokens: value.tokens || null,
        protocolVersion: value.protocolVersion || null,
      };
    };
    const saveAuth = async (service, auth) => {
      await secureStore.set(authKey(service), {
        client: auth.client || null,
        tokens: auth.tokens || null,
        protocolVersion: auth.protocolVersion || null,
      });
    };

    const getJson = async (url, options = {}) => {
      const response = await fetchImpl(url, {
        method: options.method || "GET",
        headers: { Accept: "application/json", ...(options.headers || {}) },
        body: options.body,
      });
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      return { response, text, payload };
    };

    const discover = async (service, { force = false } = {}) => {
      const cfg = SERVICES[service];
      if (!cfg) throw error("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      if (!force && metadataCache.has(service)) return metadataCache.get(service);
      const resource = new URL(cfg.resource);
      const prmUrl = `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname === "/" ? "" : resource.pathname}`;
      const prmResult = await getJson(prmUrl);
      if (!prmResult.response.ok || !prmResult.payload) {
        throw error("DISCOVERY_FAILED", `OAuth protected-resource discovery failed (${prmResult.response.status}).`);
      }
      const prm = prmResult.payload;
      if (prm.resource !== cfg.resource || !Array.isArray(prm.authorization_servers) || !prm.authorization_servers.length) {
        throw error("DISCOVERY_FAILED", "OAuth protected-resource metadata did not match the configured resource.");
      }
      const issuer = new URL(prm.authorization_servers[0]);
      if (issuer.protocol !== "https:") throw error("DISCOVERY_FAILED", "OAuth issuer must use HTTPS.");
      const asUrl = `${issuer.origin}/.well-known/oauth-authorization-server`;
      const asResult = await getJson(asUrl);
      if (!asResult.response.ok || !asResult.payload) {
        throw error("DISCOVERY_FAILED", `OAuth authorization-server discovery failed (${asResult.response.status}).`);
      }
      const metadata = asResult.payload;
      for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
        if (!isControlFreeString(metadata[key], 2048)) {
          throw error("DISCOVERY_FAILED", `OAuth metadata is missing ${key}.`);
        }
        if (new URL(metadata[key]).protocol !== "https:") {
          throw error("DISCOVERY_FAILED", `OAuth metadata ${key} must use HTTPS.`);
        }
      }
      const discovered = { prm, as: metadata, issuer: issuer.origin };
      metadataCache.set(service, discovered);
      return discovered;
    };

    const redirectUri = () => {
      if (!chromeApi?.identity?.getRedirectURL) throw error("IDENTITY_UNAVAILABLE", "chrome.identity is unavailable.");
      return chromeApi.identity.getRedirectURL("oauth/callback");
    };

    const ensureClient = async (service, meta, auth, { force = false } = {}) => {
      const redirect = redirectUri();
      if (!force && auth.client?.client_id && auth.client.redirect_uri === redirect) return auth.client;
      const defaultClientId = SERVICES[service]?.defaultClientId;
      if (!force && defaultClientId && redirect === SERVICES[service]?.defaultRedirectUri) {
        const client = {
          client_id: defaultClientId,
          client_secret: "",
          redirect_uri: redirect,
          token_endpoint_auth_method: "none",
        };
        await saveAuth(service, { ...auth, client });
        return client;
      }
      const payload = {
        client_name: "ChatGPT Conversation Toolkit",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      };
      const result = await getJson(meta.as.registration_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!result.response.ok || !result.payload?.client_id) {
        throw error("CLIENT_REGISTRATION_FAILED", `OAuth client registration failed (${result.response.status}).`);
      }
      const client = {
        client_id: String(result.payload.client_id),
        client_secret: result.payload.client_secret ? String(result.payload.client_secret) : "",
        redirect_uri: redirect,
        token_endpoint_auth_method: result.payload.token_endpoint_auth_method || "none",
      };
      await saveAuth(service, { ...auth, client });
      return client;
    };

    const buildAuthUrl = async (cfg, meta, client, verifier, state) => {
      const challenge = await sha256Base64Url(verifier);
      const url = new URL(meta.as.authorization_endpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", client.client_id);
      url.searchParams.set("redirect_uri", client.redirect_uri);
      url.searchParams.set("scope", cfg.scopes.join(" "));
      url.searchParams.set("state", state);
      url.searchParams.set("code_challenge", challenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("resource", cfg.resource);
      return url.toString();
    };

    const exchangeToken = async (service, meta, auth, params) => {
      const client = auth.client;
      const body = new URLSearchParams({ ...params, client_id: client.client_id });
      if (client.client_secret) body.set("client_secret", client.client_secret);
      const result = await getJson(meta.as.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      if (!result.response.ok || !result.payload?.access_token) {
        throw error("TOKEN_EXCHANGE_FAILED", `OAuth token exchange failed (${result.response.status}).`);
      }
      const expiresIn = Number(result.payload.expires_in);
      const tokens = {
        access_token: String(result.payload.access_token),
        refresh_token: result.payload.refresh_token ? String(result.payload.refresh_token) : "",
        token_type: result.payload.token_type || "Bearer",
        expires_at: Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : 0,
        scope: result.payload.scope ? String(result.payload.scope) : "",
      };
      return tokens;
    };

    const ensureAccessToken = async (service, { forceRefresh = false } = {}) => {
      const cfg = SERVICES[service];
      if (!cfg) throw error("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      const auth = await loadAuth(service);
      const tokens = auth.tokens;
      const expiresAt = Number(tokens?.expires_at) || 0;
      if (!tokens?.access_token && !tokens?.refresh_token) {
        throw error("NOT_CONNECTED", `Connect ${cfg.label} first.`);
      }
      if (!forceRefresh && tokens?.access_token && (!expiresAt || now() + 30000 < expiresAt)) {
        return { token: tokens.access_token, auth, meta: await discover(service) };
      }
      const meta = await discover(service);
      if (!auth.client?.client_id || !tokens?.refresh_token) {
        throw error("REAUTH_REQUIRED", `Connect ${cfg.label} again; no refresh token is available.`);
      }
      try {
        const refreshed = await exchangeToken(service, meta, auth, {
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          resource: cfg.resource,
        });
        const next = {
          ...auth,
          tokens: { ...refreshed, refresh_token: refreshed.refresh_token || tokens.refresh_token },
        };
        await saveAuth(service, next);
        return { token: next.tokens.access_token, auth: next, meta };
      } catch (cause) {
        await saveAuth(service, { ...auth, tokens: null, protocolVersion: null });
        if (cause?.code === "TOKEN_EXCHANGE_FAILED") {
          throw error("REAUTH_REQUIRED", `OAuth session for ${cfg.label} expired; connect again.`);
        }
        throw cause;
      }
    };

    const parseSseResult = (text, requestId) => {
      let last = null;
      for (const block of text.split(/\r?\n\r?\n/)) {
        const dataLines = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (!dataLines.length) continue;
        const raw = dataLines.join("\n");
        if (raw === "[DONE]") continue;
        let message;
        try {
          message = JSON.parse(raw);
        } catch {
          continue;
        }
        if (!message || typeof message !== "object") continue;
        if (message.id === requestId) return message;
        last = message;
      }
      return last;
    };

    const mcpHttp = async (service, method, params = {}, options = {}) => {
      const cfg = SERVICES[service];
      if (!cfg) throw error("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      const { token, auth } = await ensureAccessToken(service, { forceRefresh: Boolean(options.forceRefresh) });
      const requestId = `${now()}-${Math.random().toString(36).slice(2)}`;
      const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (method !== "initialize") headers["mcp-protocol-version"] = auth.protocolVersion || MCP_PROTOCOL_VERSION;
      const response = await fetchImpl(cfg.mcpUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
      });
      if (response.status === 401 && !options.retried) {
        return mcpHttp(service, method, params, { ...options, retried: true, forceRefresh: true });
      }
      if (response.status === 403) {
        const body = await response.text().catch(() => "");
        if (/Origin denied/i.test(body)) {
          throw error(
            "ORIGIN_DENIED",
            "The MCP server denied the extension origin. Server-side origin allowlisting and redeploy are required.",
          );
        }
        throw error("MCP_FORBIDDEN", `MCP request was forbidden (403). ${body.slice(0, 160)}`.trim());
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw error("MCP_HTTP_ERROR", `MCP request failed (${response.status}). ${body.slice(0, 160)}`.trim());
      }
      const contentType = response.headers.get("content-type") || "";
      const text = await response.text();
      let message = null;
      if (contentType.includes("text/event-stream")) {
        message = parseSseResult(text, requestId);
      } else {
        try {
          message = text ? JSON.parse(text) : null;
        } catch {
          message = null;
        }
      }
      if (!message || typeof message !== "object") {
        throw error("MCP_INVALID_RESPONSE", "MCP server returned an unreadable response.");
      }
      if (message.error) {
        throw error("MCP_RPC_ERROR", message.error.message || message.error.code || "MCP RPC error.");
      }
      return message.result || {};
    };

    const initialize = async (service, { force = false } = {}) => {
      const cfg = SERVICES[service];
      if (!cfg) throw error("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      const auth = await loadAuth(service);
      if (!force && auth.protocolVersion) return auth.protocolVersion;
      const result = await mcpHttp(
        service,
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "ChatGPT Conversation Toolkit", version: "1.4.9" },
        },
        { skipInit: true },
      );
      const protocolVersion = typeof result.protocolVersion === "string" ? result.protocolVersion : MCP_PROTOCOL_VERSION;
      const next = await loadAuth(service);
      await saveAuth(service, { ...next, protocolVersion });
      return protocolVersion;
    };

    const mcpRequest = async (service, method, params = {}) => {
      if (method !== "initialize") await initialize(service);
      return mcpHttp(service, method, params);
    };

    const listTools = async (service, { force = false } = {}) => {
      if (!force && toolCache.has(service)) return toolCache.get(service);
      const result = await mcpRequest(service, "tools/list", {});
      const tools = Array.isArray(result?.tools)
        ? result.tools.map((tool) => ({
            name: String(tool.name || ""),
            description: typeof tool.description === "string" ? tool.description : "",
            inputSchema: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : null,
            annotations: tool.annotations && typeof tool.annotations === "object" ? tool.annotations : null,
          }))
        : [];
      toolCache.set(service, tools);
      return tools;
    };

    const toolPayload = (result) => {
      if (!result || typeof result !== "object") return { payload: null, isError: true };
      let payload = result.structuredContent ?? null;
      if (!payload && Array.isArray(result.content)) {
        const text = result.content.find((part) => part?.type === "text" && typeof part.text === "string")?.text;
        if (text) {
          try {
            payload = JSON.parse(text);
          } catch {
            payload = null;
          }
        }
      }
      return { payload, isError: Boolean(result.isError || payload?.isError || payload?.ok === false) };
    };

    const callTool = async (service, name, args = {}) => {
      const cfg = SERVICES[service];
      if (!cfg) throw error("TOOL_NOT_ALLOWED", `Tool not allowed: ${name}`);
      if (service === "vault") {
        const tools = await listTools("vault");
        const selected = tools.find((tool) => tool.name === name);
        if (!selected || selected.annotations?.readOnlyHint !== true) {
          throw error("TOOL_NOT_ALLOWED", `Read-only vault tool required: ${name}`);
        }
      } else if (!cfg.allowedTools.includes(name)) {
        throw error("TOOL_NOT_ALLOWED", `Tool not allowed: ${name}`);
      }
      const result = await mcpRequest(service, "tools/call", { name, arguments: args });
      const { payload, isError } = toolPayload(result);
      if (isError) {
        throw error(payload?.error || "TOOL_ERROR", payload?.message || `MCP tool ${name} failed.`);
      }
      if (payload && typeof payload === "object" && payload.authority_effect && payload.authority_effect !== "NONE") {
        throw error("AUTHORITY_VIOLATION", `MCP tool ${name} returned unexpected authority_effect.`);
      }
      if (payload && typeof payload === "object" && payload.ok === true && Object.hasOwn(payload, "data")) {
        return payload.data;
      }
      return payload;
    };

    const projection = (kind, source, data, extra = {}) => ({
      schema: "edgefactory-projection/v1",
      kind,
      source,
      authority_effect: "NONE",
      execution_enabled: false,
      fetched_at: new Date(now()).toISOString(),
      data,
      ...extra,
    });

    const serviceStatus = async (service) => {
      const cfg = SERVICES[service];
      const auth = await loadAuth(service);
      return {
        service,
        label: cfg.label,
        mcpUrl: cfg.mcpUrl,
        resource: cfg.resource,
        scopes: cfg.scopes.slice(),
        hostOrigins: cfg.hostOrigins.slice(),
        clientId: auth.client?.client_id || "",
        redirectUri: auth.client?.redirect_uri || "",
        connected: Boolean(auth.tokens?.access_token || auth.tokens?.refresh_token),
        initialized: Boolean(auth.protocolVersion),
        expiresAt: Number(auth.tokens?.expires_at) || 0,
        tools: toolCache.has(service)
          ? toolCache.get(service).map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              annotations: tool.annotations,
            }))
          : null,
      };
    };

    const statusAll = async () => {
      const services = {};
      for (const service of Object.keys(SERVICES)) services[service] = await serviceStatus(service);
      return { ok: true, authority_effect: "NONE", services };
    };

    const connect = async (service) => {
      const cfg = SERVICES[service];
      if (!cfg) return fail("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      try {
        const auth = await loadAuth(service);
        const meta = await discover(service, { force: true });
        const client = await ensureClient(service, meta, auth);
        const verifier = randomToken(32);
        const state = randomToken(16);
        const authUrl = await buildAuthUrl(cfg, meta, client, verifier, state);
        let redirect;
        try {
          redirect = await chromeApi.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
        } catch (cause) {
          const hint =
            service === "acp"
              ? ` If this is the staging ACP endpoint, add OAuth client ID ${client.client_id} to MCP_CLIENT_IDS and redeploy the worker.`
              : " Check the OAuth consent window and try again.";
          return fail("AUTH_FAILED", `${cause?.message || "OAuth sign-in failed."}${hint}`, {
            clientId: client.client_id,
          });
        }
        if (!redirect) return fail("AUTH_CANCELLED", "OAuth sign-in was cancelled.", { clientId: client.client_id });
        let parsed;
        try {
          parsed = new URL(redirect);
        } catch {
          return fail("AUTH_REDIRECT_INVALID", "OAuth redirect URL was invalid.", { clientId: client.client_id });
        }
        if (parsed.searchParams.get("state") !== state) {
          return fail("AUTH_STATE_MISMATCH", "OAuth state did not match.", { clientId: client.client_id });
        }
        if (parsed.searchParams.get("error")) {
          return fail(
            "AUTH_DENIED",
            parsed.searchParams.get("error_description") || parsed.searchParams.get("error"),
            { clientId: client.client_id },
          );
        }
        const code = parsed.searchParams.get("code");
        if (!code) return fail("AUTH_CODE_MISSING", "OAuth redirect did not include a code.", { clientId: client.client_id });
        const tokens = await exchangeToken(service, meta, { ...auth, client }, {
          grant_type: "authorization_code",
          code,
          redirect_uri: client.redirect_uri,
          code_verifier: verifier,
          resource: cfg.resource,
        });
        await saveAuth(service, { ...auth, client, tokens, protocolVersion: null });
        toolCache.delete(service);
        await initialize(service, { force: true });
        const tools = await listTools(service, { force: true });
        return { ok: true, ...(await serviceStatus(service)), tools };
      } catch (cause) {
        return fail(cause?.code || "CONNECT_FAILED", cause?.message || String(cause));
      }
    };

    const disconnect = async (service) => {
      if (!SERVICES[service]) return fail("UNKNOWN_SERVICE", `Unknown EdgeFactory service: ${service}`);
      try {
        const auth = await loadAuth(service);
        await saveAuth(service, { ...auth, tokens: null, protocolVersion: null });
        toolCache.delete(service);
        return { ok: true, ...(await serviceStatus(service)) };
      } catch (cause) {
        return fail(cause?.code || "DISCONNECT_FAILED", cause?.message || String(cause));
      }
    };

    const getAttention = async () => {
      try {
        const tools = await listTools("acp");
        const names = new Set(tools.map((tool) => tool.name));
        const missing = REQUIRED_ATTENTION_TOOLS.filter((name) => !names.has(name));
        if (missing.length) {
          return fail("TOOLS_UNAVAILABLE", `ACP tools are not advertised by this server: ${missing.join(", ")}`, {
            missing,
            availableTools: [...names],
          });
        }
        const [nowData, decisions, work] = await Promise.all([
          callTool("acp", "acp_get_now", {}),
          callTool("acp", "acp_list_decisions", {}),
          callTool("acp", "acp_list_work", {}),
        ]);
        return {
          ok: true,
          projection: projection("attention", "acp-mcp", { now: nowData, decisions, work }, { read_only: true }),
        };
      } catch (cause) {
        return fail(cause?.code || "ATTENTION_FAILED", cause?.message || String(cause));
      }
    };

    const getApproval = async (payload = {}) => {
      try {
        const requestId = typeof payload.requestId === "string" ? payload.requestId : "";
        const proposalRevision = typeof payload.proposalRevision === "string" ? payload.proposalRevision : "";
        if (!isControlFreeString(requestId, 128) || !isControlFreeString(proposalRevision, 128)) {
          return fail("INVALID_ARGUMENT", "Provide request_id and proposal_revision (1..128 characters each).");
        }
        const tools = await listTools("acp");
        if (!tools.some((tool) => tool.name === APPROVAL_TOOL)) {
          return fail("TOOLS_UNAVAILABLE", "The ACP server does not advertise get_approval.", { missing: [APPROVAL_TOOL] });
        }
        const data = await callTool("acp", APPROVAL_TOOL, {
          request_id: requestId,
          proposal_revision: proposalRevision,
        });
        const deepLink = `${SERVICES.acp.approvalInboxUrl}/inbox/v1?${new URLSearchParams({
          request_id: requestId,
          proposal_revision: proposalRevision,
        }).toString()}`;
        return {
          ok: true,
          deepLink,
          projection: projection("approval", "acp-mcp", data, {
            request_id: requestId,
            proposal_revision: proposalRevision,
            read_only: true,
          }),
        };
      } catch (cause) {
        return fail(cause?.code || "APPROVAL_READ_FAILED", cause?.message || String(cause));
      }
    };

    const normalizeCaptureSource = (source) => {
      if (source === undefined || source === null) return {};
      if (typeof source !== "object" || Array.isArray(source)) throw error("INVALID_ARGUMENT", "Capture source must be an object.");
      for (const key of Object.keys(source)) {
        if (!SOURCE_KEYS.includes(key)) throw error("INVALID_ARGUMENT", `Unsupported capture source field: ${key}`);
      }
      const normalized = {};
      for (const key of SOURCE_KEYS) {
        const value = source[key];
        if (value === undefined) continue;
        if (!isControlFreeString(value, SOURCE_LIMITS[key])) throw error("INVALID_ARGUMENT", `Invalid capture source field: ${key}`);
        normalized[key] = value;
      }
      return normalized;
    };

    const captureContractSupported = (tools) => {
      const tool = tools.find((entry) => entry.name === CAPTURE_TOOL);
      const properties = tool?.inputSchema?.properties || {};
      return Boolean(properties.clientCaptureId && properties.source);
    };

    const loadDrafts = async () => {
      const value = await storageLocalGet(CAPTURE_DRAFTS_KEY);
      return Array.isArray(value) ? value : [];
    };
    const saveDrafts = async (drafts) => {
      await storageLocalSet({ [CAPTURE_DRAFTS_KEY]: drafts });
    };
    const upsertDraft = async (draft) => {
      const drafts = await loadDrafts();
      const index = drafts.findIndex((entry) => entry.id === draft.id);
      if (index >= 0) drafts[index] = draft;
      else drafts.push(draft);
      await saveDrafts(drafts);
      return drafts;
    };
    const removeDraft = async (id) => {
      const drafts = (await loadDrafts()).filter((entry) => entry.id !== id);
      await saveDrafts(drafts);
      return drafts;
    };

    const draftPayload = (draft) => ({
      text: draft.text,
      sensitivity: draft.sensitivity,
      source: draft.source,
      clientCaptureId: draft.id,
    });

    const captureThought = async (payload = {}) => {
      try {
        const text = typeof payload.text === "string" ? payload.text : "";
        if (!text.trim() || text.length > 4096) {
          return fail("INVALID_ARGUMENT", "Capture text must be 1..4096 characters.");
        }
        const sensitivity = payload.sensitivity === undefined ? "Normal" : payload.sensitivity;
        if (!SENSITIVITY_VALUES.includes(sensitivity)) return fail("INVALID_ARGUMENT", "Invalid sensitivity.");
        const source = normalizeCaptureSource(payload.source);
        const clientCaptureId =
          payload.clientCaptureId === undefined
            ? uuid()
            : isControlFreeString(payload.clientCaptureId, 128)
              ? payload.clientCaptureId
              : (() => {
                  throw error("INVALID_ARGUMENT", "Invalid clientCaptureId.");
                })();
        let draft = {
          id: clientCaptureId,
          text,
          sensitivity,
          source,
          status: "local-draft",
          created_at: new Date(now()).toISOString(),
        };
        const existingDraft = (await loadDrafts()).find((entry) => entry.id === clientCaptureId);
        if (existingDraft?.created_at) draft.created_at = existingDraft.created_at;
        await upsertDraft(draft);

        let tools;
        try {
          tools = await listTools("acp");
        } catch (cause) {
          return {
            ok: true,
            stored: "local-draft",
            reason: cause?.code || "OFFLINE",
            message: `${cause?.message || "ACP is unavailable."} Capture kept as an explicitly labelled local draft.`,
            draft,
          };
        }
        if (!captureContractSupported(tools)) {
          return {
            ok: true,
            stored: "local-draft",
            reason: "CAPTURE_CONTRACT_UNAVAILABLE",
            message: "ACP does not advertise clientCaptureId/source yet. Capture kept as an explicitly labelled local draft.",
            draft,
          };
        }
        try {
          const data = await callTool("acp", CAPTURE_TOOL, draftPayload(draft));
          await removeDraft(clientCaptureId);
          return {
            ok: true,
            stored: "canonical",
            data,
            projection: projection("capture", "acp-mcp", data, { client_capture_id: clientCaptureId }),
          };
        } catch (cause) {
          return {
            ok: false,
            code: cause?.code || "CAPTURE_FAILED",
            message: cause?.message || String(cause),
            draftStored: true,
            draft,
          };
        }
      } catch (cause) {
        return fail(cause?.code || "CAPTURE_FAILED", cause?.message || String(cause));
      }
    };

    const retryDraft = async (id) => {
      try {
        const draft = (await loadDrafts()).find((entry) => entry.id === id);
        if (!draft) return fail("DRAFT_NOT_FOUND", "Local draft was not found.");
        return await captureThought(draftPayload(draft));
      } catch (cause) {
        return fail(cause?.code || "CAPTURE_RETRY_FAILED", cause?.message || String(cause));
      }
    };

    const vaultRead = async (payload = {}) => {
      try {
        const tools = await listTools("vault");
        const readOnlyTools = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
        if (!readOnlyTools.length) {
          return fail("VAULT_READ_UNKNOWN", "No read-only tools were advertised by live tools/list (UNKNOWN).", {
            availableTools: tools.map((tool) => tool.name),
          });
        }
        const toolName = typeof payload.tool === "string" ? payload.tool : "";
        if (!toolName) {
          return fail("TOOL_REQUIRED", "Select an advertised read-only vault tool.", {
            tools: readOnlyTools.map((tool) => tool.name),
          });
        }
        const selected = readOnlyTools.find((tool) => tool.name === toolName);
        if (!selected) {
          return fail("VAULT_READ_UNKNOWN", "The selected vault tool is not an advertised read-only tool.", {
            availableTools: readOnlyTools.map((tool) => tool.name),
          });
        }
        const args = payload.args === undefined ? {} : payload.args;
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          return fail("INVALID_ARGUMENT", "vault arguments must be a JSON object.");
        }
        const data = await callTool("vault", toolName, args);
        return {
          ok: true,
          projection: projection("knowledge", "live-vault-read", data, { tool: toolName, read_only: true }),
        };
      } catch (cause) {
        return fail(cause?.code || "VAULT_READ_FAILED", cause?.message || String(cause));
      }
    };

    const handleMessage = async (message) => {
      const type = message?.type;
      try {
        switch (type) {
          case "toolkit-edgefactory-status":
            return await statusAll();
          case "toolkit-edgefactory-connect":
            return await connect(message.service);
          case "toolkit-edgefactory-disconnect":
            return await disconnect(message.service);
          case "toolkit-edgefactory-tools":
            try {
              const tools = await listTools(message.service, { force: Boolean(message.refresh) });
              return { ok: true, service: message.service, tools };
            } catch (cause) {
              return fail(cause?.code || "TOOLS_FAILED", cause?.message || String(cause));
            }
          case "toolkit-edgefactory-attention":
            return await getAttention();
          case "toolkit-edgefactory-approval":
            return await getApproval(message);
          case "toolkit-edgefactory-capture":
            return await captureThought(message);
          case "toolkit-edgefactory-capture-drafts":
            return { ok: true, drafts: await loadDrafts() };
          case "toolkit-edgefactory-capture-delete":
            if (!isControlFreeString(message.id, 128)) return fail("INVALID_ARGUMENT", "Draft id is required.");
            return { ok: true, drafts: await removeDraft(message.id) };
          case "toolkit-edgefactory-capture-retry":
            if (!isControlFreeString(message.id, 128)) return fail("INVALID_ARGUMENT", "Draft id is required.");
            return await retryDraft(message.id);
          case "toolkit-edgefactory-vault-read":
            return await vaultRead(message);
          default:
            return null;
        }
      } catch (cause) {
        return fail(cause?.code || "EDGEFACTORY_ERROR", cause?.message || String(cause));
      }
    };

    return {
      handleMessage,
      statusAll,
      connect,
      disconnect,
      getAttention,
      getApproval,
      captureThought,
      retryDraft,
      vaultRead,
      listTools,
      listDrafts: loadDrafts,
      captureContractSupported,
    };
  }

  global.EdgeFactory = { create: createEdgeFactory, SERVICES };
})(typeof globalThis !== "undefined" ? globalThis : self);
