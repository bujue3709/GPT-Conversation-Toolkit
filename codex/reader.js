// Runs in Toolkit's isolated world. The export tab receives normalized messages
// and file bytes, never credentials, signed download URLs or raw API metadata.
const codexReader = (() => {
  const route = () => normalizeStrictConversationId(location.pathname.match(/\/c\/([^/]+)/)?.[1]);
  const jobs = new Map();
  async function open(container) {
    const id = route(),
      status = container.querySelector('[role="status"]');
    if (!id) {
      status.textContent = "Open a saved chat first.";
      return;
    }
    const nonce = crypto.randomUUID();
    jobs.set(nonce, id);
    setTimeout(() => jobs.delete(nonce), 60000);
    try {
      if (!(await chrome.runtime.sendMessage({ type: "codex-start", nonce }))) throw Error();
      status.textContent = "Export open in a new tab. Keep this chat open.";
    } catch {
      status.textContent = "Refresh this ChatGPT tab and try again.";
    }
  }
  function verifyId(data, id) {
    const returned = data.conversation_id || data.conversation?.id || data.id;
    if (returned && returned !== id) throw Error("The returned chat ID differs. Refresh the chat.");
  }
  const hash = async (value) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
  function collect(response, id) {
    const { data, completeness } = response;
    verifyId(data, id);
    if (!completeness?.complete) throw Error("Toolkit could not confirm the start of the chat.");
    const map = getApiMapping(data),
      warnings = [];
    const tip = resolveApiCurrentNodeId(data, map, warnings);
    const path = buildActiveApiNodePath(map, tip, warnings);
    if (!path.length || warnings.length || path[0].parent) throw Error("Incomplete message chain.");
    const activeIds = new Set(path.map((n) => n.id || n.message?.id));
    const messages = [],
      alternatives = [],
      assets = [],
      sources = [],
      lookup = new Map();
    const exported = new Set();
    function record(node, offPath) {
      if (node?.message?.metadata?.is_visually_hidden_from_conversation) return;
      const raw = normalizeApiMessage(node, 0, "");
      if (!raw || !raw.id || (!raw.text && !raw.images.length && !raw.attachments.length)) return;
      if (exported.has(raw.id)) throw Error("Duplicate message ID.");
      exported.add(raw.id);
      const list = offPath ? alternatives : messages;
      const m = {
        index: list.length + 1,
        id: raw.id,
        role: raw.role,
        text: raw.text,
        time: raw.createTime,
        refs: [],
      };
      list.push(m);
      const add = (source, name, mime, image) => {
        source = String(source || "").replace(/^(sediment|file-service):\/\//i, "");
        const key = source.startsWith("sandbox:") ? raw.id + "|" + source : source;
        let i = key ? lookup.get(key) : undefined;
        if (i === undefined) {
          i = assets.length;
          if (key) lookup.set(key, i);
          const supported =
            /^file[-_][A-Za-z0-9_-]+$/.test(source) ||
            (/^sandbox:\/mnt\/data\/[^?#\x00-\x1f]+$/.test(source) &&
              !source.includes("..") &&
              raw.role === "assistant");
          assets.push({ index: i + 1, name: "", mime: "", image: false, supported });
          sources.push({ source, messageId: raw.id });
        }
        const item = assets[i];
        if (name && (!item.name || item.name === "Image")) item.name = String(name).slice(0, 256);
        if (mime) item.mime = String(mime).slice(0, 100);
        item.image ||= image || /^image\//.test(mime || "");
        if (!m.refs.includes(i + 1)) m.refs.push(i + 1);
      };
      for (const a of raw.attachments) add(a.id, a.name, a.mimeType, false);
      for (const a of raw.images) add(a.source, a.name, "", true);
      if (raw.role === "assistant")
        for (const match of raw.text.matchAll(/\]\(<?(sandbox:\/mnt\/data\/[^)>\n]+)>?\)/g)) {
          let source = match[1];
          try {
            source = decodeURIComponent(source);
          } catch {}
          add(source, source.split("/").pop(), "", false);
        }
    }
    for (const n of path) record(n, false);
    if (!response.paginated)
      for (const n of Object.values(map)) {
        if (!activeIds.has(n.id || n.message?.id)) record(n, true);
      }
    const nodeById = new Map(Object.values(map).map((n) => [n.id || n.message?.id, n]));
    for (const m of [...messages, ...alternatives]) {
      let parent = nodeById.get(m.id)?.parent;
      const seen = new Set();
      while (parent && !exported.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        parent = nodeById.get(parent)?.parent;
      }
      m.parentId = exported.has(parent) ? parent : null;
    }
    if (!messages.length) throw Error("No exportable messages.");
    const doc = {
      conversationId: id,
      title: resolveConversationTitleFromApi(data) || document.title || "ChatGPT",
      url: location.origin + location.pathname,
      exportedAt: new Date().toISOString(),
      messages,
      alternatives,
      assets,
      branchCoverage: response.paginated
        ? "active path only"
        : "visible messages returned in the conversation tree",
      messageCount: messages.length,
      turns: messages.filter((m) => m.role === "user").length,
    };
    return { doc, sources };
  }

  // Resolve only IDs from the selected chat. No requests to links embedded in prose.
  async function fileResponse(ref, chat, signal) {
    const sandbox = ref.source.startsWith("sandbox:");
    const url = new URL(
      sandbox
        ? "/backend-api/conversation/" + encodeURIComponent(chat) + "/interpreter/download"
        : "/backend-api/files/download/" + encodeURIComponent(ref.source),
      location.origin,
    );
    if (sandbox) {
      url.searchParams.set("message_id", ref.messageId);
      url.searchParams.set("sandbox_path", ref.source.slice(8));
    }
    const check = (r) => {
      if (r.headers.get("cf-mitigated") === "challenge")
        throw Object.assign(Error("Verification required"), { stop: true });
      if (!r.ok)
        throw Object.assign(Error("HTTP " + r.status), {
          stop: [401, 403, 429].includes(r.status),
          delay:
            r.status === 429
              ? parseExportApiRetryAfterMs(r.headers.get("retry-after")) || 30000
              : 0,
        });
      return r;
    };
    const local = async (u) => {
      const headers = await getAuthenticatedExportApiHeaders(u.href);
      return check(
        await fetch(u, {
          headers,
          signal,
          credentials: "include",
          redirect: "error",
          cache: "no-store",
        }),
      );
    };
    const first = await local(url);
    if (!(first.headers.get("content-type") || "").includes("application/json")) return first;
    const data = await first.json();
    if (!data.download_url) throw Error("Download link unavailable");
    const target = new URL(data.download_url, location.origin);
    if (target.protocol !== "https:" || target.username || target.password)
      throw Error("Unsupported file host");
    if (
      target.origin === location.origin &&
      /^\/backend-api\/(?:files\/|estuary\/content|conversation\/[^/]+\/interpreter\/download)/.test(
        target.pathname,
      )
    )
      return local(target);
    if (
      !/(^|\.)(oaiusercontent\.com|openai\.com|blob\.core\.windows\.net|chatgpt\.com)$/.test(
        target.hostname,
      )
    )
      throw Error("Unsupported file host");
    return check(
      await fetch(target, {
        signal,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      }),
    );
  }
  const b64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 16384)
      s += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(s);
  };
  async function transfer(ref, asset, id, signal, send) {
    for (let attempt = 0; ; attempt++) {
      try {
        const limit = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
        const r = await fileResponse(ref, id, limit);
        const mime = (r.headers.get("content-type") || "").split(";")[0].toLowerCase();
        if (
          !r.body ||
          /text\/html/.test(mime) ||
          (asset.image && !/^(image\/|application\/octet-stream)/.test(mime))
        )
          throw Error("Unexpected file response");
        const reader = r.body.getReader();
        let size = 0,
          used = 0,
          buffer = new Uint8Array(512 * 1024);
        const flush = async () => {
          if (used) await send({ kind: "bytes", data: b64(buffer.subarray(0, used)) });
          used = 0;
        };
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 1024 ** 3) throw Error("Single file exceeds 1 GiB");
            for (let i = 0; i < value.length;) {
              const n = Math.min(buffer.length - used, value.length - i);
              buffer.set(value.subarray(i, i + n), used);
              used += n;
              i += n;
              if (used === buffer.length) await flush();
            }
          }
          await flush();
          if (!size) throw Error("Empty file");
          return { size, mime };
        } finally {
          reader.cancel().catch(() => {});
        }
      } catch (e) {
        if (!e.delay || e.delay >= 600000 || attempt >= 2) throw e;
        const ms = Math.max(e.delay, 30000 * 2 ** attempt) + 1500;
        await send({
          kind: "progress",
          text: "File request paused for " + Math.ceil(ms / 1000) + "s.",
        });
        await pauseExportRead(ms, signal);
      }
    }
  }
  chrome.runtime.onConnect.addListener((port) => {
    const nonce = port.name,
      id = jobs.get(nonce);
    if (
      !id ||
      port.sender?.id !== chrome.runtime.id ||
      port.sender.url?.split("#")[0] !== chrome.runtime.getURL("codex/export.html")
    )
      return;
    jobs.delete(nonce);
    const ctrl = new AbortController(),
      signal = ctrl.signal;
    let snapshot,
      blocked = "",
      ack,
      busy = false;
    const report = (text) => {
      if (!signal.aborted) port.postMessage({ kind: "progress", text });
    };
    const send = async (message) => {
      if (message.kind !== "bytes") {
        report(message.text);
        return;
      }
      signal.throwIfAborted();
      await new Promise((resolve, reject) => {
        ack = { resolve, reject };
        port.postMessage(message);
      });
    };
    const guard = () => {
      signal.throwIfAborted();
      if (route() !== id) throw Error("The source chat changed. Reopen that conversation.");
    };
    port.onDisconnect.addListener(() => {
      ctrl.abort();
      ack?.reject(Error("Closed"));
      snapshot = null;
    });
    port.onMessage.addListener(async (msg) => {
      if (msg.action === "ack") {
        ack?.resolve();
        ack = null;
        return;
      }
      if (busy) return;
      busy = true;
      try {
        guard();
        if (msg.action === "read") {
          snapshot = null;
          blocked = "";
          const read = async (pass) => {
            const response = await fetchConversationByIdCandidates([id], {
              skipCaptured: true,
              signal,
              onExportProgress: (s) => report("Read " + pass + " of 2 · " + s),
            });
            guard();
            return collect(response, id);
          };
          snapshot = await read(1);
          const fingerprint = async (d) =>
            hash(JSON.stringify([d.messages, d.alternatives, d.assets]));
          const a = await fingerprint(snapshot.doc);
          report("Verifying " + snapshot.doc.messageCount + " messages against a fresh read…");
          await pauseExportRead(2500, signal);
          guard();
          const check = await read(2);
          if (a !== (await fingerprint(check.doc)))
            throw Error("The two reads differ. Wait for the chat to finish and retry.");
          snapshot = check;
          snapshot.doc.verification = a;
          await Promise.all(
            snapshot.doc.assets.map(async (item, i) => {
              const s = snapshot.sources[i];
              item.key = await hash(
                JSON.stringify([id, s.source, s.source.startsWith("sandbox:") ? s.messageId : ""]),
              );
            }),
          );
          const bytes = new TextEncoder().encode(JSON.stringify(snapshot.doc));
          for (let i = 0; i < bytes.length; i += 524288)
            await send({ kind: "bytes", data: b64(bytes.subarray(i, i + 524288)) });
          port.postMessage({ kind: "result", size: bytes.length });
        } else if (msg.action === "file" && snapshot?.doc.assets[msg.i]?.supported) {
          if (blocked) {
            port.postMessage({ kind: "result", failed: blocked, stop: true });
            return;
          }
          try {
            const info = await transfer(
              snapshot.sources[msg.i],
              snapshot.doc.assets[msg.i],
              id,
              signal,
              send,
            );
            guard();
            port.postMessage({ kind: "result", ...info });
          } catch (e) {
            if (e.stop) blocked = e.message;
            if (!signal.aborted)
              port.postMessage({
                kind: "result",
                failed:
                  e.name === "TimeoutError"
                    ? "Timed out"
                    : e.stop ||
                        /^(HTTP |Empty file|Single file|Unsupported file|Unexpected file|Download link)/.test(
                          e.message,
                        )
                      ? e.message
                      : "File unavailable",
                stop: !!blocked,
              });
          }
        } else throw Error("Invalid export step.");
      } catch (e) {
        if (!signal.aborted)
          port.postMessage({ kind: "error", text: e.code ? getExportApiErrorText(e) : e.message });
      } finally {
        busy = false;
      }
    });
  });
  return { open, collect, transfer, fileResponse };
})();
