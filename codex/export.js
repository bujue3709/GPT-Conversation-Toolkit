"use strict";
const $ = (id) => document.getElementById(id);
const showReview = CodexHandoff.bind(document);
const statusLine = (s) => {
  $("status").textContent = s;
};
const [tab, nonce] = location.hash.slice(1).split("/");
let db,
  port,
  data,
  ctrl,
  pending,
  folder,
  url,
  current,
  running = false,
  staging = false;
const blobs = new Map();
const day = 86400000;
const database = () =>
  new Promise((ok, fail) => {
    const request = indexedDB.open("codex-export-v1", 1);
    request.onupgradeneeded = () => {
      for (const key of ["files", "folders"]) request.result.createObjectStore(key);
    };
    request.onerror = () => fail(request.error);
    request.onsuccess = () => ok(request.result);
  });
function store(table, mode, fn) {
  return new Promise((ok, fail) => {
    if (!db) return fail(Error("Local storage unavailable"));
    const tx = db.transaction(table, mode),
      r = fn(tx.objectStore(table));
    tx.oncomplete = () => ok(r?.result);
    tx.onabort = () => fail(tx.error || Error("Storage failed"));
  });
}
const get = (table, key) => store(table, "readonly", (s) => s.get(key));
const put = (table, key, value) => store(table, "readwrite", (s) => s.put(value, key));
const purge = (all) =>
  store("files", "readwrite", (s) => {
    if (all) return s.clear();
    const r = s.openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (c) {
        if (c.value.expires < Date.now()) c.delete();
        c.continue();
      }
    };
  });
function receive(msg) {
  if (!pending) return;
  if (msg.kind === "progress") {
    statusLine(msg.text);
    return;
  }
  if (msg.kind === "bytes") {
    const raw = atob(msg.data),
      buffer = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buffer[i] = raw.charCodeAt(i);
    pending.chunks.push(buffer);
    if (pending.chunks.length >= 12) pending.chunks = [new Blob(pending.chunks)];
    port.postMessage({ action: "ack" });
    return;
  }
  const p = pending;
  pending = null;
  if (msg.kind === "error") {
    p.reject(Error(msg.text));
    return;
  }
  if (msg.failed) {
    p.resolve(msg);
    return;
  }
  const blob = new Blob(p.chunks, { type: msg.mime || "application/octet-stream" });
  if (!msg.size || blob.size !== msg.size) {
    p.reject(Error("The transfer was interrupted."));
    return;
  }
  p.resolve({ blob });
}
function request(action, i) {
  return new Promise((resolve, reject) => {
    if (!port || pending) return reject(Error("Reopen the export from the original chat."));
    pending = { resolve, reject, chunks: [] };
    port.postMessage({ action, i });
  });
}
function stats(source = data) {
  if (!data) return;
  const n = CodexPack.describe(source);
  $("counts").hidden = false;
  for (const k of ["turns", "messages"]) $(k).textContent = n[k].toLocaleString();
  $("saved").textContent = n.files;
  $("unavailable").textContent = staging ? "…" : n.missing;
}
function setRunning(b) {
  running = b;
  if (b) $("handoff").hidden = true;
  $("stop").hidden = !b;
  $("clear").disabled = b;
  $("retry").hidden = b;
  $("rebuild").disabled = true;
  $("match").disabled = b;
  $("text").disabled = b;
  $("bar").hidden = !b;
}
function showFolder() {
  $("choose").disabled = !data || !window.showDirectoryPicker || !db;
  $("folder").textContent = folder ? folder.name : "Chrome downloads";
  $("forget").hidden = !folder;
}
$("choose").onclick = async () => {
  try {
    const target = await showDirectoryPicker({ mode: "readwrite", id: "codex-export" });
    if ((await target.requestPermission({ mode: "readwrite" })) !== "granted") throw Error();
    await put("folders", data.conversationId, target);
    folder = target;
    showFolder();
    $("destination").textContent =
      "Selected for this chat. Only new ZIP files will be written here.";
    if (current && !running && !$("download").hidden) await save(current);
  } catch (e) {
    if (e.name !== "AbortError")
      $("destination").textContent =
        "Folder unavailable. Use Chrome downloads or select a different folder.";
  }
};
$("forget").onclick = async () => {
  try {
    await store("folders", "readwrite", (s) => s.delete(data.conversationId));
    folder = null;
    showFolder();
    $("destination").textContent = "Future exports of this chat will use Chrome downloads.";
  } catch {
    $("destination").textContent = "Could not forget the saved folder. Try again.";
  }
};
$("clear").onclick = async () => {
  try {
    await purge(true);
    $("clear").textContent = "Cache cleared";
  } catch {
    $("clear").textContent = "Could not clear cached files. Try again.";
  }
};
function present(blob, filename) {
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(blob);
  const a = $("download");
  a.href = url;
  a.download = filename;
  a.hidden = false;
  a.textContent = "Download ZIP";
}
async function save({ blob, filename }) {
  $("handoff").hidden = true;
  present(blob, filename);
  if (folder) {
    try {
      if ((await folder.queryPermission({ mode: "readwrite" })) !== "granted") throw Error();
      const handle = await folder.getFileHandle(filename, { create: true });
      if ((await handle.getFile()).size) throw Error();
      const writer = await handle.createWritable();
      try {
        await writer.write(blob);
        await writer.close();
      } catch (e) {
        await writer.abort().catch(() => {});
        throw e;
      }
      if ((await handle.getFile()).size !== blob.size) throw Error();
      showReview(filename, true);
      return "Saved to " + folder.name;
    } catch {
      $("destination").textContent =
        "Folder permission or write failed. Please choose a folder again. Using Chrome downloads.";
    }
  }
  $("download").click();
  showReview(filename, false);
  return "Sent to Chrome downloads";
}
function assign(a, b, origin) {
  a.size = b.size;
  a.type = b.type;
  a.origin = origin;
  a.path = CodexPack.path(a);
  delete a.reason;
  blobs.set(a.key, b);
}
function picker(batch, target) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = batch;
  input.onchange = () => {
    const chosen = Array.from(input.files);
    const open = data.assets.filter((a) => !a.path);
    const matches = [];
    if (batch) {
      for (const a of open) {
        const same = chosen.filter((f) => f.name === a.name);
        if (same.length === 1 && open.filter((b) => b.name === a.name).length === 1)
          matches.push([a, same[0]]);
      }
    } else if (chosen[0]) matches.push([target, chosen[0]]);
    if (!matches.length) {
      $("reason").textContent =
        "No unique filename matches. Choose a file beside an individual reference.";
      return;
    }
    if (
      !confirm(
        "Include " +
          matches.length +
          " selected file(s) in the ZIP? Check the originals. Names alone do not verify content.\n" +
          matches
            .slice(0, 6)
            .map(([a, f]) => "File " + a.index + " ← " + f.name)
            .join("\n"),
      )
    )
      return;
    for (const [a, f] of matches) {
      a.name = f.name;
      assign(a, f, "selected locally");
    }
    stats();
    missing();
    $("files").hidden = false;
    $("rebuild").disabled = false;
    $("handoff").hidden = true;
    $("download").hidden = true;
    $("phase").textContent = "Local files selected";
    statusLine("Choose Rebuild ZIP to include these files.");
  };
  input.click();
}
function missing() {
  const items = data.assets.filter((a) => !a.path);
  $("files").hidden = !items.length;
  $("reason").textContent =
    items.length + " references unavailable. File access is separate from chat access.";
  $("missing").replaceChildren();
  for (const a of items) {
    const li = document.createElement("li"),
      b = document.createElement("button");
    li.value = a.index;
    li.textContent = (a.name || "Unnamed attachment") + " · " + (a.reason || "Unresolved");
    b.textContent = "Choose file";
    b.onclick = () => picker(false, a);
    li.appendChild(b);
    $("missing").appendChild(li);
  }
}
$("match").onclick = () => picker(true);
async function build(textOnly = false) {
  setRunning(true);
  $("files").hidden = true;
  $("download").hidden = true;
  $("phase").textContent = "Checking ZIP contents";
  $("bar").removeAttribute("value");
  const pack = textOnly
    ? {
        ...data,
        assets: data.assets.map(({ path, size, origin, ...a }) => ({ ...a, reason: "Text only" })),
      }
    : data;
  const zip = await CodexPack.write(pack, (a) => blobs.get(a.key), ctrl.signal, statusLine);
  ctrl.signal.throwIfAborted();
  const filename =
    "CONTINUE_" +
    (CodexPack.clean(data.title) || "ChatGPT") +
    "-" +
    (textOnly ? "text-" : "") +
    "Codex-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    crypto.randomUUID().slice(0, 6) +
    ".zip";
  current = { blob: zip, filename };
  $("stop").hidden = true;
  const saved = await save(current),
    n = CodexPack.describe(pack);
  $("phase").textContent = textOnly
    ? "Text package ready"
    : n.missing
      ? "Transcript verified · files missing"
      : "Export verified";
  statusLine(
    saved +
      " · " +
      (zip.size / 1048576).toFixed(1) +
      " MiB · " +
      n.alternativeMessages +
      " alternate messages. " +
      (n.missing
        ? n.missing + " file references without originals."
        : "All listed files included."),
  );
  $("note").textContent =
    "Use Copy for Codex below to request a full conversation review and a read-only project check. Large chats may take multiple context windows and use significant quota.";
  setRunning(false);
  stats(pack);
  missing();
  $("retry").hidden = true;
  $("text").hidden = textOnly || !n.files;
  if (!textOnly && !n.missing && db)
    await store("files", "readwrite", (s) => {
      for (const a of data.assets) s.delete(a.key);
    }).catch(() => {});
}
function failed(e) {
  setRunning(false);
  staging = false;
  $("phase").textContent = ctrl?.signal.aborted ? "Export cancelled" : "Export interrupted";
  statusLine(
    ctrl?.signal.aborted ? "Start again from ChatGPT to reuse completed downloads." : e.message,
  );
  $("retry").hidden = !port;
  if (data) {
    $("text").hidden = false;
    stats();
  }
}
$("rebuild").onclick = () => {
  ctrl = new AbortController();
  build().catch(failed);
};
$("text").onclick = () => {
  ctrl = new AbortController();
  build(true).catch(failed);
};
$("stop").onclick = () => {
  ctrl.abort();
  port?.disconnect();
  port = null;
  pending?.reject(Error("Cancelled"));
  pending = null;
};
async function run() {
  setRunning(true);
  ctrl = new AbortController();
  showFolder();
  if (!data) {
    $("phase").textContent = "Reading the conversation";
    const result = await request("read");
    data = JSON.parse(await result.blob.text());
    $("title").textContent = data.title;
    document.title = data.title + " · Codex export";
    folder = await get("folders", data.conversationId).catch(() => null);
    showFolder();
  }
  staging = true;
  stats();
  $("phase").textContent = "Collecting files";
  let blocked = "",
    reused = 0;
  $("bar").max = data.assets.length || 1;
  for (const [i, a] of data.assets.entries()) {
    ctrl.signal.throwIfAborted();
    $("bar").value = i;
    statusLine("File " + (i + 1) + " of " + data.assets.length + " · " + reused + " reused");
    const hit = await get("files", a.key).catch(() => null);
    if (hit && hit.expires > Date.now() && hit.blob?.size) {
      assign(a, hit.blob, "resumed");
      reused++;
    } else if (!a.supported) a.reason = "Local copy required";
    else if (blocked) a.reason = "Skipped after " + blocked;
    else {
      const r = await request("file", i);
      if (r.failed) {
        a.reason = r.failed;
        if (r.stop) blocked = r.failed;
      } else {
        assign(a, r.blob, "ChatGPT");
        await put("files", a.key, { blob: r.blob, expires: Date.now() + day }).catch(() => {
          $("note").textContent =
            "Local resume storage is unavailable. Keep both tabs open until the export finishes.";
        });
      }
    }
    stats();
  }
  staging = false;
  await build();
}
$("retry").onclick = () => {
  data = null;
  blobs.clear();
  current = null;
  $("files").hidden = true;
  $("download").hidden = true;
  run().catch(failed);
};
async function start() {
  if (!/^\d+$/.test(tab) || !nonce) throw Error("Click Export to Codex on the ChatGPT page.");
  port = chrome.tabs.connect(Number(tab), { name: nonce, frameId: 0 });
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
    pending?.reject(Error("Return to the chat and click Export to Codex again."));
    pending = null;
  });
  db = await database().catch(() => null);
  if (db) await purge(false).catch(() => {});
  if (!port) throw Error("Refresh the ChatGPT tab and click Export to Codex again.");
  await run();
}
start().catch(failed);
