const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  vm = require("node:vm"),
  path = require("node:path"),
  fflate = require("fflate");
const src = (f) => fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");
const pack = vm.runInNewContext(src("codex/package.js") + "\nCodexPack", {
  Blob,
  fflate,
  Uint8Array,
  DataView,
});
const sample = () => ({
  conversationId: "demo-chat",
  title: "Demo",
  url: "https://chatgpt.com/c/demo-chat",
  messages: [
    { index: 1, role: "user", text: "Test message 📌", refs: [1, 2] },
    { index: 2, role: "assistant", text: "Reply\n\n```\nhello\n```", refs: [] },
  ],
  messageCount: 2,
  turns: 1,
  alternatives: [],
  assets: [
    { index: 1, name: "../../test?.zip", key: "k", size: 3, path: "files/0001-test.zip" },
    { index: 2, name: "not included", reason: "HTTP 401" },
  ],
});
const unpack = async (blob) => fflate.unzipSync(new Uint8Array(await blob.arrayBuffer()));
const write = (d, get) => pack.write(d, get, new AbortController().signal, () => {});
test("Codex ZIP verifies entries, text, missing records and attachment bytes", async () => {
  const d = sample(),
    z = await unpack(await write(d, () => new Blob(["foo"])));
  assert.equal(fflate.strFromU8(z[d.assets[0].path]), "foo");
  assert.equal(JSON.parse(fflate.strFromU8(z["Manifest.json"])).counts.missing, 1);
  assert.match(fflate.strFromU8(z["References.md"]), /HTTP 401/);
  assert.ok(fflate.strFromU8(z["Conversation.md"]).includes(d.messages[1].text));
  assert.ok(!fflate.strFromU8(z["Conversation.json"]).includes('"key"'));
  assert.match(fflate.strFromU8(z["Review-active-0001.md"]), /📌/);
  assert.equal(Object.keys(z)[0], "START_HERE.md");
  assert.doesNotMatch(pack.path({ index: 3, name: "../hi.command" }), /\.command$/);
});
test("The ZIP asks for a full project review and contains no shortcut recap", () => {
  const d = sample(),
    out = pack.documents(d),
    guide = out["START_HERE.md"];
  assert.match(guide, /Continue this conversation in Codex/);
  assert.match(guide, /read-only review/);
  assert.match(guide, /messages 1–2/);
  assert.match(guide, /current project/);
  assert.match(guide, /first unread section/);
  assert.match(guide, /coverage line/);
  assert.ok(!guide.includes(d.messages[1].text));
  assert.ok(!guide.includes(d.messages[0].text));
  assert.equal(out["Review-active-0001.md"], out["Conversation.md"]);
  d.messages.pop();
  d.messageCount = 1;
  assert.match(pack.documents(d)["REVIEW_INDEX.md"], /message 1/);
});
test("Review sections preserve Unicode, message boundaries, alternatives and file-only entries", async () => {
  const d = sample();
  d.messages[0].text = "";
  d.messages[1].text = "A" + "📌".repeat(23000) + "END";
  d.alternatives = [
    {
      id: "id3",
      index: 1,
      parentId: "id1",
      text: "alternate response",
      refs: [],
      role: "assistant",
    },
  ];
  const z = await unpack(await write(d, () => new Blob(["foo"])));
  const read = (name) => fflate.strFromU8(z[name]);
  const sections = JSON.parse(read("Manifest.json")).review.sections;
  assert.equal(Object.keys(z)[1], "REVIEW_INDEX.md");
  assert.ok(sections.length > 3);
  for (const p of sections) {
    assert.ok(read("REVIEW_INDEX.md").includes(p.file));
    assert.ok(read(p.file).length <= 18000);
    assert.ok(!read(p.file).includes("�"));
  }
  const active = sections.filter((p) => p.file.startsWith("Review-active"));
  assert.equal(active.map((p) => read(p.file)).join(""), read("Conversation.md"));
  assert.equal(active[0].first, 1);
  assert.equal(active.at(-1).last, 2);
  assert.ok(active.some((p) => p.continued && p.first === 2));
  assert.equal(read(sections.at(-1).file), read("Alternatives.md"));
});
test("Indexed text stays in order across many short messages and turns", () => {
  const d = sample();
  d.messages = Array.from({ length: 1201 }, (_, i) => ({
    index: i + 1,
    role: i % 2 ? "assistant" : "user",
    text: "Keep " + i,
    refs: [],
  }));
  d.turns = 601;
  d.messageCount = 1201;
  const files = pack.documents(d);
  const sections = JSON.parse(files["Manifest.json"]).review.sections;
  assert.equal(sections.map((p) => files[p.file]).join(""), files["Conversation.md"]);
  let end = 0;
  for (const p of sections) {
    assert.equal(p.first, end + 1);
    end = p.last;
  }
  assert.equal(end, 1201);
});
test("Codex ZIP handles a 65 MiB binary and checks its directory", async () => {
  const blob = new Blob(Array(65).fill(new Uint8Array(1024 ** 2)));
  const d = sample();
  d.assets[0].size = blob.size;
  const z = await write(d, () => blob);
  assert(z.size > 65 * 1024 ** 2);
  const entries = await unpack(z);
  assert.equal(entries[d.assets[0].path].length, blob.size);
});
test("Codex ZIP rejects missing previously staged bytes and inconsistent counts", async () => {
  const d = sample();
  await assert.rejects(
    write(d, () => new Blob(["wrong"])),
    /changed/,
  );
  d.messageCount = 1;
  assert.throws(() => pack.documents(d), /verification|count/);
});
function reader() {
  const c = vm.createContext({
    URL,
    AbortController,
    AbortSignal,
    Blob,
    crypto,
    Response,
    TextEncoder,
    Uint8Array,
    btoa,
    window: { location: { origin: "https://chatgpt.com" } },
    location: { pathname: "/c/demo-chat", origin: "https://chatgpt.com" },
    chrome: { runtime: { onConnect: { addListener() {} } } },
    normalizeStrictConversationId: (s) => s,
    getAuthenticatedExportApiHeaders: async () => ({ Authorization: "mock" }),
    document: { title: "demo" },
  });
  const readerSource = src("codex/reader.js");
  const api = vm.runInContext(
    ["features/export-images.js", "features/export-normalizer.js"].map(src).join("\n") +
      readerSource +
      "\ncodexReader",
    c,
  );
  const fixture = {
    data: {
      conversation_id: "demo-chat",
      current_node: "b",
      mapping: {
        a: {
          id: "a",
          message: {
            id: "a",
            author: { role: "user" },
            content: { parts: ["hello"] },
            metadata: { attachments: [{ id: "file_123", name: "sample.zip" }] },
          },
        },
        b: {
          id: "b",
          parent: "a",
          message: {
            id: "b",
            author: { role: "assistant" },
            content: { parts: ["[report](sandbox:/mnt/data/report.pdf)"] },
          },
        },
        c: {
          id: "c",
          parent: "a",
          message: { id: "c", author: { role: "assistant" }, content: { parts: ["alternate"] } },
        },
        h: {
          id: "h",
          parent: "a",
          message: {
            id: "h",
            author: { role: "assistant" },
            content: { parts: ["hidden"] },
            metadata: { is_visually_hidden_from_conversation: true },
          },
        },
      },
    },
    completeness: { complete: true },
  };
  return { api, c, fixture };
}
test("Codex reader separates alternatives, skips hidden nodes and binds references to messages", async () => {
  const { api, fixture } = reader();
  const { doc, sources } = api.collect(fixture, "demo-chat");
  assert.equal(doc.messages.length, 2);
  assert.equal(doc.alternatives.length, 1);
  assert.equal(doc.alternatives[0].parentId, "a");
  assert.equal(sources[1].messageId, "b");
  assert.equal(doc.assets.length, 2);
  assert.ok(doc.assets.every((a) => a.supported));
  assert.ok(pack.documents(doc)["Alternatives.md"].includes("alternate"));
  assert.throws(() => api.collect(fixture, "wrong-chat"), /ID differs/);
  fixture.completeness.complete = false;
  assert.throws(() => api.collect(fixture, "demo-chat"), /confirm/);
});
test("Codex reader refuses arbitrary external links, stops on denial and never sends credentials to file CDN", async () => {
  const { api, c } = reader();
  let calls = 0;
  c.fetch = async () => {
    calls++;
    return new Response(null, { status: 401 });
  };
  const ref = { source: "file_123" },
    signal = new AbortController().signal;
  await assert.rejects(
    api.fileResponse(ref, "demo-chat", signal),
    (e) => e.stop && e.message === "HTTP 401",
  );
  assert.equal(calls, 1);
  c.fetch = async () => Response.json({ download_url: "https://example.org/report.zip" });
  await assert.rejects(api.fileResponse(ref, "demo-chat", signal), /Unsupported/);
  const bytes = new Uint8Array(540000).fill(42);
  c.fetch = async (url, opt) => {
    if (new URL(url).origin === "https://chatgpt.com")
      return Response.json({ download_url: "https://files.oaiusercontent.com/test" });
    assert.equal(opt.credentials, "omit");
    assert.equal(opt.headers, undefined);
    return new Response(bytes);
  };
  const pieces = [];
  await api.transfer(ref, {}, "demo-chat", signal, async (r) =>
    pieces.push(Buffer.from(r.data, "base64")),
  );
  assert.equal(pieces.length, 2);
  assert.deepEqual(Buffer.concat(pieces), Buffer.from(bytes));
});

test("Codex request contains only a constrained file reference and a read-only task", () => {
  const handoff = vm.runInNewContext(src("codex/handoff.js") + "\nCodexHandoff");
  const name = "CONTINUE_Demo-chat-001.zip";
  const request = handoff.request(name);
  assert.match(request, /~\/Downloads\/CONTINUE_Demo-chat-001\.zip/);
  assert.match(request, /Read every section/);
  assert.match(request, /REVIEW_INDEX/);
  assert.doesNotMatch(request, /review\.py|\/Documents\//);
  assert.match(request, /current project files/);
  assert.match(request, /first unread section/);
  assert.doesNotMatch(handoff.request(name, true), /Downloads/);
  for (const input of [
    "CONTINUE_../bad.zip",
    "CONTINUE_$(bad).zip",
    "CONTINUE_a\nB.zip",
    "other.zip",
  ])
    assert.throws(() => handoff.request(input), /Unexpected/);
});

test(
  "toolbar to archive and clipboard through a simulated Chrome port, including a denied file",
  { timeout: 8000 },
  async () => {
    const { fixture } = reader();
    const origin = "chrome-extension://abc/";
    const status = {};
    let connect,
      nonce,
      clicked = false,
      resolveZip,
      reads = 0;
    const output = new Promise((resolve) => {
      resolveZip = resolve;
    });
    const chat = vm.createContext({
      Blob,
      URL,
      crypto,
      Response,
      AbortSignal,
      AbortController,
      TextEncoder,
      Uint8Array,
      btoa,
      chrome: {
        runtime: {
          id: "abc",
          getURL: (n) => origin + n,
          onConnect: { addListener: (f) => (connect = f) },
          sendMessage: async (m) => {
            nonce = m.nonce;
            return true;
          },
        },
      },
      location: { pathname: "/c/demo-chat", origin: "https://chatgpt.com" },
      window: { location: { origin: "https://chatgpt.com" } },
      normalizeStrictConversationId: (s) => s,
      document: { title: "test" },
      setTimeout: () => {},
      getAuthenticatedExportApiHeaders: async () => ({}),
      pauseExportRead: async () => {},
      fetchConversationByIdCandidates: async () => {
        reads++;
        return fixture;
      },
      fetch: async (u) =>
        String(u).includes("interpreter")
          ? new Response(null, { status: 401 })
          : String(u).includes("backend-api")
            ? Response.json({ download_url: "https://files.oaiusercontent.com/demo" })
            : new Response("test file"),
    });
    vm.runInContext(
      ["features/export-images.js", "features/export-normalizer.js", "codex/reader.js"]
        .map(src)
        .join("\n") + "\nthis.reader=codexReader;",
      chat,
    );
    await chat.reader.open({ querySelector: () => status });
    let fromRunner, fromChat;
    const port = {
      onMessage: { addListener: (f) => (fromChat = f) },
      onDisconnect: { addListener() {} },
      postMessage: (m) => queueMicrotask(() => fromRunner(m)),
    };
    connect({
      sender: { url: origin + "codex/export.html#25/" + nonce, id: "abc" },
      name: nonce,
      postMessage: (m) => queueMicrotask(() => fromChat(m)),
      onMessage: { addListener: (f) => (fromRunner = f) },
      onDisconnect: { addListener() {} },
    });
    const els = {},
      copied = [];
    const element = () => ({
      appendChild() {},
      replaceChildren() {},
      removeAttribute() {},
      click() {
        clicked = true;
      },
      focus() {},
      select() {
        this.selected = true;
      },
    });
    const ui = vm.createContext({
      fflate,
      Blob,
      Uint8Array,
      DataView,
      crypto,
      AbortController,
      atob,
      navigator: { clipboard: { writeText: async (value) => copied.push(value) } },
      URL: {
        createObjectURL: (b) => {
          resolveZip(b);
          return "blob:test";
        },
      },
      location: { hash: "#25/" + nonce },
      chrome: { tabs: { connect: () => port } },
      window: {},
      document: { getElementById: (id) => (els[id] ??= element()), createElement: element },
    });
    vm.runInContext(
      src("codex/package.js") + "\n" + src("codex/handoff.js") + "\n" + src("codex/export.js"),
      ui,
    );
    const z = await unpack(await output);
    assert.equal(reads, 2);
    assert.ok(clicked);
    assert.match(els.download.download, /^CONTINUE_.*\.zip$/);
    const m = JSON.parse(fflate.strFromU8(z["Manifest.json"]));
    assert.equal(m.counts.files, 1);
    assert.equal(m.counts.missing, 1);
    assert.equal(fflate.strFromU8(z[m.assets[0].path]), "test file");
    assert.equal(m.assets[1].reason, "HTTP 401");
    assert.equal(els.handoff.hidden, false);
    await els.clear.onclick();
    assert.match(els.clear.textContent, /Could not clear/);
    assert.equal(copied.length, 0);
    await els.copyReview.onclick();
    assert.equal(copied.length, 1);
    assert.ok(copied[0].includes("~/Downloads/" + els.download.download));
    assert.equal(copied[0], els.requestText.value);
    assert.ok(!copied[0].includes("test file"));
    vm.runInContext('showReview("CONTINUE_demo.zip",true)', ui);
    await els.copyReview.onclick();
    assert.match(copied[1], /attached ZIP/);
    assert.doesNotMatch(copied[1], /Downloads/);
    ui.navigator.clipboard.writeText = async () => {
      throw Error("Denied");
    };
    await els.copyReview.onclick();
    assert.ok(els.preview.open && els.requestText.selected);
    vm.runInContext("setRunning(true)", ui);
    assert.equal(els.handoff.hidden, true);
  },
);

test("saved ZIP picker uses only the filename and clears stale requests", async () => {
  const els = {},
    copied = [];
  const ui = vm.createContext({
    document: { getElementById: (id) => (els[id] ??= {}) },
    navigator: { clipboard: { writeText: async (value) => copied.push(value) } },
  });
  vm.runInContext(src("codex/handoff.js") + "\n" + src("codex/saved.js"), ui);
  els.archive.files = [{ name: "CONTINUE_Demo-chat-001.zip" }];
  els.archive.onchange();
  await els.copyReview.onclick();
  assert.equal(copied.length, 1);
  assert.match(copied[0], /Downloads\/CONTINUE_Demo-chat-001\.zip/);
  els.custom.checked = true;
  els.custom.onchange();
  assert.match(els.requestText.value, /attached ZIP/);
  els.archive.files = [{ name: "bad file.zip" }];
  els.archive.onchange();
  assert.ok(els.handoff.hidden && !els.problem.hidden);
  await els.copyReview.onclick();
  assert.equal(copied.length, 1);
  for (const id of Object.keys(els)) assert.ok(src("codex/saved.html").includes('id="' + id + '"'));
});
