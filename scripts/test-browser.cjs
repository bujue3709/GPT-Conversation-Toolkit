const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const fflate = require("fflate");
const { crc32 } = require("node:zlib");
const root = path.join(__dirname, "..");
const output = path.join(root, "output", "browser");
fs.mkdirSync(output, { recursive: true });
const pngChunk = (type, data) => {
  const head = Buffer.alloc(8),
    tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  head.write(type, 4);
  tail.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
  return Buffer.concat([head, data, tail]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(160);
ihdr.writeUInt32BE(100, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const pixels = Buffer.alloc(100 * (1 + 160 * 3));
for (let y = 0; y < 100; y++)
  for (let x = 0; x < 160; x++) {
    const o = y * 481 + 1 + x * 3;
    pixels[o] = 220;
    pixels[o + 1] = 35;
    pixels[o + 2] = 60;
  }
const imageBytes = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk("IHDR", ihdr),
  pngChunk("IDAT", Buffer.from(fflate.zlibSync(pixels))),
  pngChunk("IEND", Buffer.alloc(0)),
]);
const imagePart = (id) => ({
  content_type: "image_asset_pointer",
  asset_pointer: `sediment://${id}`,
});
const fixtureMessages = [
  {
    id: "user-1",
    author: { role: "user" },
    content: {
      parts: ["Please inspect this image.", imagePart("file-upload")],
    },
  },
  {
    id: "tool-1",
    author: { role: "tool" },
    content: { content_type: "execution_output", parts: ["hidden tool text"] },
    metadata: {
      aggregate_result: {
        messages: [
          { message_type: "image", image_url: "sediment://file-generated" },
        ],
      },
    },
  },
  {
    id: "assistant-1",
    author: { role: "assistant" },
    content: {
      parts: [
        "Here is the result.",
        imagePart("file-generated"),
        "After the image.",
      ],
    },
  },
  {
    id: "user-2",
    author: { role: "user" },
    content: { parts: ["Second turn"] },
  },
  {
    id: "assistant-2",
    author: { role: "assistant" },
    content: {
      parts: [
        "Second answer with **bold**, a formula $x^2$ and a code block.\n\n```js\nconsole.log(1);\n```",
      ],
    },
  },
];
const conversation = {
  conversation_id: "synthetic-fixture",
  title: "Image export fixture",
  current_node: "assistant-2",
  mapping: Object.fromEntries(
    fixtureMessages.map((message, index) => [
      message.id,
      {
        id: message.id,
        parent: fixtureMessages[index - 1]?.id || null,
        children: [fixtureMessages[index + 1]?.id].filter(Boolean),
        message,
      },
    ]),
  ),
};

(async () => {
  const context = await chromium.launchPersistentContext("", {
    channel:
      process.env.TOOLKIT_BROWSER ||
      (process.platform === "win32" ? "msedge" : "chromium"),
    headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
    acceptDownloads: true,
  });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const worlds = [];
    cdp.on("Runtime.executionContextCreated", ({ context }) =>
      worlds.push(context),
    );
    await cdp.send("Runtime.enable");
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const imageRequests = [];
    let failImage = false;
    await context.route("https://fixture-images.example/**", (route) => {
      imageRequests.push(route.request().url());
      assert(!route.request().headers().authorization);
      return route.fulfill({
        status: failImage ? 404 : 200,
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: imageBytes,
      });
    });
    await page.route("https://chatgpt.com/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/auth/session")
        return route.fulfill({
          json: { accessToken: "synthetic-fixture-token-not-real-123456789" },
        });
      if (url.pathname.startsWith("/backend-api/files/download/"))
        return route.fulfill({
          json: {
            download_url: `https://fixture-images.example/${url.pathname.split("/").at(-1)}.png?fixture-signature=not-real`,
          },
        });
      if (url.pathname.startsWith("/backend-api/conversation/"))
        return route.fulfill({ json: conversation });
      if (url.pathname.startsWith("/backend-api/"))
        return route.fulfill({ json: { items: [] } });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><title>Toolkit synthetic fixture</title></head><body><main id='main'>${fixtureMessages
          .filter((m) => m.author.role !== "tool")
          .map(
            (m) =>
              `<article data-message-id='${m.id}' data-message-author-role='${m.author.role}'><div class='markdown'><p>${m.id} fixture text</p>${m.id === "user-1" ? "<img src='https://fixture-images.example/dom.png' alt='Fixture image'>" : ""}</div></article>`,
          )
          .join("")}</main></body></html>`,
      });
    });
    await page.goto("https://chatgpt.com/c/synthetic-fixture");
    await page.locator("#chatgpt-conversation-toolkit").waitFor();
    const toolbar = page.locator("#chatgpt-conversation-toolkit");
    const icon = page.locator("#chatgpt-conversation-toolkit-minimized");
    const hideIcon = page.locator("#toolkit-setting-hideToolbarIcon");
    const saveSettings = page.locator(".chatgpt-toolkit-settings-save");
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const clickAction = () => worker.evaluate(async () => {
      if (!chrome.action.onClicked.hasListener(openToolkitPanel))
        throw new Error("Extension action is not registered");
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await openToolkitPanel(tab);
    });
    const checkAccent = async (button, label = button) => {
      const background = () => button.evaluate(el => getComputedStyle(el).backgroundColor);
      const settle = () => button.evaluate(async el => {
        getComputedStyle(el).backgroundColor;
        await Promise.all(el.getAnimations().map(animation => animation.finished));
      });
      await page.mouse.move(1, 1);
      await button.waitFor();
      await settle();
      assert.equal(await background(), "rgb(16, 163, 127)", button.toString());
      await button.hover();
      await settle();
      assert.equal(await background(), "rgb(8, 118, 92)", button.toString());
      assert.equal(await label.evaluate(el => getComputedStyle(el).color), "rgb(255, 255, 255)");
    };
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await page.locator(`#chatgpt-conversation-toolkit[data-toolkit-theme="${theme}"]`).waitFor();
      await checkAccent(toolbar.locator('[data-action="export"]'));
      await checkAccent(toolbar.locator('[data-action="search"]'));
      await toolbar.locator('[data-action="settings"]').click();
      await checkAccent(saveSettings);
      await saveSettings.screenshot({ path: path.join(output, `save-hover-${theme}.png`) });
      await page.locator('button[data-settings-action="close"]').click();
      await toolbar.locator('[data-action="prompt-library"]').click();
      await checkAccent(page.locator('[data-prompt-action="add"]'));
      await checkAccent(page.locator('[data-prompt-action="export"]'));
      await page.locator('button[data-prompt-action="close"]').click();
      await toolbar.locator('[data-action="minimize"]').click();
      await checkAccent(icon, icon.locator(".chatgpt-toolkit-minimized-mark"));
      await page.mouse.move(1, 1);
      await icon.screenshot({ path: path.join(output, `icon-${theme}.png`) });
      await icon.click();
    }
    {
      // A real toolbar click opens the extension page. Simulate one denied file
      // and verify that the transcript survives without another file request.
      const assetPattern = "https://chatgpt.com/backend-api/files/download/**";
      let assetAttempts = 0;
      const denyFile = route => {
        assetAttempts++;
        return route.fulfill({ status: 403, body: "" });
      };
      await page.route(assetPattern, denyFile);
      const exportTab = context.waitForEvent("page");
      await toolbar.locator('[data-action="codex-export"]').click();
      const review = await exportTab;
      review.on("pageerror", error => errors.push(error.message));
      const download = await review.waitForEvent("download", { timeout: 20000 });
      const archive = fflate.unzipSync(fs.readFileSync(await download.path()));
      const readEntry = name => fflate.strFromU8(archive[name]);
      const details = JSON.parse(readEntry("Manifest.json"));
      assert.equal(assetAttempts, 1);
      // The visible tool image has a message of its own, without hidden tool text.
      assert.equal(details.counts.messages, fixtureMessages.length);
      assert.equal(details.counts.turns, 2);
      assert.ok(!readEntry("Conversation.json").includes("hidden tool text"));
      assert.equal(details.matchedReads, 2);
      assert.equal(details.assets[0].reason, "HTTP 403");
      assert.equal(details.assets[1].reason, "Skipped after HTTP 403");
      assert.equal(details.review.sections.map(s => readEntry(s.file)).join(""), readEntry("Conversation.md"));
      await review.locator("#copyReview").waitFor();
      const request = await review.locator("#requestText").inputValue();
      assert.ok(request.includes(download.suggestedFilename()));
      assert.ok(!request.includes("Please inspect this image."));
      await review.close();
      await page.unroute(assetPattern, denyFile);
      await page.bringToFront();
    }
    const project = toolbar.locator("a.chatgpt-toolkit-cta-btn");
    const language = page.locator("#chatgpt-toolkit-settings-modal #chatgpt-toolkit-language-select");
    assert.equal(await toolbar.locator(".chatgpt-toolkit-header + [role=status] + .chatgpt-toolkit-actions").count(), 1);
    assert.equal(await toolbar.locator("select, .chatgpt-toolkit-subtitle").count(), 0);
    assert.equal(await project.count(), 1);
    const repo = "https://github.com/bujue3709/GPT-Conversation-Toolkit";
    await context.route(repo, route => route.fulfill({ body: "Project home" }));
    for (const [locale, theme] of [["en", "light"], ["zh-CN", "dark"]]) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await toolbar.locator('[data-action="settings"]').click();
      await hideIcon.check();
      await language.selectOption(locale);
      assert.equal(await hideIcon.isChecked(), true);
      await language.screenshot({ path: path.join(output, `language-${locale}.png`) });
      await page.locator('button[data-settings-action="close"]').click();
      const track = project.locator(".chatgpt-toolkit-cta-track");
      const lines = await track.locator("span").allTextContents();
      assert.equal(lines[0], lines[2]);
      assert.notEqual(lines[0], lines[1]);
      for (const index of [0, 1]) {
        const offset = await track.evaluate((el, i) => {
          const [animation] = el.getAnimations();
          animation.pause();
          animation.currentTime = i * animation.effect.getTiming().duration / 2;
          return el.children[i].getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top;
        }, index);
        assert.ok(Math.abs(offset) < 1);
        await toolbar.screenshot({ path: path.join(output, `panel-${locale}-${index}.png`) });
      }
    }
    const opened = context.waitForEvent("page");
    await project.click();
    const projectPage = await opened;
    await projectPage.waitForURL(repo);
    await projectPage.close();
    await context.unroute(repo);
    await toolbar.locator('[data-action="settings"]').click();
    await language.selectOption("auto");
    await page.locator('button[data-settings-action="close"]').click();
    // Simulate page styles that strip native checkbox rendering.
    await page.addStyleTag({ content: 'input[type=checkbox] { appearance: none; width: 0; height: 0; margin: 0; }' });
    await toolbar.locator('[data-action="settings"]').click();
    await hideIcon.waitFor();
    assert.equal(await hideIcon.evaluate(el => getComputedStyle(el).appearance), "auto");
    assert.ok((await hideIcon.boundingBox()).width >= 16);
    await hideIcon.locator("..").screenshot({ path: path.join(output, "unchecked.png") });
    assert.equal(await hideIcon.isChecked(), false);
    await hideIcon.check();
    await hideIcon.locator("..").screenshot({ path: path.join(output, "checked.png") });
    await saveSettings.click();
    await toolbar.waitFor({ state: "hidden" });
    assert.equal(await icon.isVisible(), false);
    worlds.length = 0;
    await page.reload();
    await toolbar.waitFor({ state: "attached" });
    assert.equal(await toolbar.isVisible(), false);
    assert.equal(await icon.isVisible(), false);
    await clickAction();
    await toolbar.waitFor();
    assert.equal(await hideIcon.isVisible(), false);
    await toolbar.locator('[data-action="minimize"]').click();
    assert.equal(await icon.isVisible(), false);
    await clickAction();
    await toolbar.locator('[data-action="settings"]').click();
    assert.equal(await hideIcon.isChecked(), true);
    await hideIcon.uncheck();
    await saveSettings.click();
    await icon.click();
    await toolbar.waitFor();
    const world = worlds.find((w) =>
      w.origin?.startsWith("chrome-extension://"),
    );
    assert(world, "Extension isolated world must be present");
    const extension = async (fn, ...args) => {
      const response = await cdp.send("Runtime.evaluate", {
        contextId: world.id,
        expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (response.exceptionDetails)
        throw new Error(
          response.exceptionDetails.exception?.description ||
            response.exceptionDetails.text,
        );
      return response.result.value;
    };
    await extension(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        configurable: true,
        value: () => { throw new Error("Save picker must not be invoked"); },
      });
    });
    // Browser DOM equivalence and resource-load regression, in the real content-script world.
    const reading = await extension(async () => {
      let clones = 0;
      const oldClone = Node.prototype.cloneNode;
      Node.prototype.cloneNode = function (...args) {
        clones++;
        return oldClone.apply(this, args);
      };
      const node = document.querySelector("article");
      const before = node.outerHTML;
      for (let i = 0; i < 1000; i++) getElementReadableText(node);
      const cases = [
        "before<button>omit<span>nested</span></button>after",
        "<script>omit</script><style>omit</style>keep",
        '<span aria-hidden="true">omit</span><b>keep</b>',
        "<svg><text>svg</text></svg><template>omit</template>keep",
      ];
      const texts = cases.map((html) => {
        const el = document.createElement("div");
        el.innerHTML = html;
        return getElementReadableText(el);
      });
      Node.prototype.cloneNode = oldClone;
      return { clones, texts, unchanged: before === node.outerHTML };
    });
    assert.equal(reading.clones, 0);
    assert(reading.unchanged);
    assert.deepEqual(reading.texts, ["beforeafter", "keep", "keep", "svgkeep"]);
    // Exercise both real cross-world message bridges, including origin checks.
    await page.evaluate(async () => {
      await (await fetch("/backend-api/conversation/synthetic-fixture")).json();
    });
    const bridgeRegression = await extension(async () => {
      let captured;
      for (let i = 0; i < 30; i++) {
        captured = getCapturedConversationApiResponse(["synthetic-fixture"]);
        if (captured) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const virtualizer = await requestVirtualizerScrollToIndex([0]);
      return { captured: captured?.conversationId || "", virtualizer: virtualizer.reason };
    });
    assert.equal(bridgeRegression.captured, "synthetic-fixture");
    assert.equal(bridgeRegression.virtualizer, "virtualizer_api_not_found");
    // Native Range highlights must not replace text nodes owned by React.
    const highlightRegression = await extension(() => {
      const container = document.querySelector("article .markdown p");
      const original = container.firstChild;
      const before = container.innerHTML;
      const mutations = new MutationObserver(() => {});
      mutations.observe(container, { subtree: true, childList: true, characterData: true });
      clearTextHighlights();
      injectTextHighlights(container, "fixture");
      const ranges = CSS.highlights.get(SEARCH_HIGHLIGHT_NAME)?.size || 0;
      const unchanged = container.innerHTML === before && container.firstChild === original;
      const records = mutations.takeRecords().length;
      mutations.disconnect();
      // Simulate React's next streamed update against its original node.
      container.removeChild(original);
      container.appendChild(original);
      original.textContent += " streamed update";
      clearTextHighlights();
      injectTextHighlights(container, "streamed");
      const refreshed = CSS.highlights.get(SEARCH_HIGHLIGHT_NAME)?.size || 0;
      original.textContent = original.textContent.replace(" streamed update", "");
      clearTextHighlights();
      return { ranges, unchanged, records, refreshed };
    });
    assert.deepEqual(highlightRegression, { ranges: 1, unchanged: true, records: 0, refreshed: 1 });
    await page.locator('[data-action="export"]').click();
    await page.locator("[data-export-selection-export-button]").waitFor();
    await checkAccent(page.locator("[data-export-selection-export-button]"));
    await page.mouse.move(1, 1);
    await page.locator(".chatgpt-toolkit-export-panel").screenshot({ path: path.join(output, "export-dialog.png") });
    // Images present: default export still downloads the selected standalone format.
    for (const format of ["md", "json", "txt"]) {
      await page.locator('[data-export-selection-field="format"]').selectOption(format);
      assert.equal(await page.locator('[data-export-selection-field="images"]').inputValue(), "false");
      const plainPromise = page.waitForEvent("download");
      await page.locator("[data-export-selection-export-button]").click();
      const plain = await plainPromise;
      assert(plain.suggestedFilename().endsWith("." + format));
      await plain.saveAs(path.join(output, "text-only." + format));
      await page.waitForFunction(() => !document.querySelector("#chatgpt-toolkit-export-selection-modal")?.classList.contains("is-visible"));
      await page.locator('[data-action="export"]').click();
      await page.locator("[data-export-selection-export-button]").waitFor();
    }
    await page
      .locator('[data-export-selection-field="format"]')
      .selectOption("png");
    assert.equal(await page.locator('[data-export-selection-field="images"]').inputValue(), "false");
    assert.equal(
      await extension(() => exportSelectionState.includeImages),
      false,
    );
    await page.locator('[data-export-selection-field="images"]').selectOption("true");
    const downloadPromise = page.waitForEvent("download");
    await page.locator("[data-export-selection-export-button]").click();
    const download = await downloadPromise;
    const archivePath = path.join(output, "image-export.zip");
    await download.saveAs(archivePath);
    await page.waitForFunction(
      () =>
        !document
          .querySelector("#chatgpt-toolkit-export-selection-modal")
          ?.classList.contains("is-visible"),
    );
    const files = fflate.unzipSync(fs.readFileSync(archivePath));
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]).toString());
    assert.equal(manifest.uniqueImageCount, 2);
    assert.equal(manifest.imageCount, 3);
    assert.equal(manifest.completeness, "complete");
    assert.deepEqual(Buffer.from(files["images/image-0001.png"]), imageBytes);
    assert.deepEqual(Buffer.from(files["images/image-0002.png"]), imageBytes);
    assert(!files["conversation.md"] && !files["conversation.json"] && !files["conversation.txt"]);
    for (const format of ["md", "json", "txt"]) {
      const promise = page.waitForEvent("download");
      await extension(async (format) => {
        const prepared = await prepareConversationExportPayload({ updateStatus: false });
        await exportMessages({ preparedExport: prepared, format, includeImages: true });
      }, format);
      const result = await promise;
      const destination = path.join(output, format + "-images.zip");
      await result.saveAs(destination);
      const archive = fflate.unzipSync(fs.readFileSync(destination));
      assert(archive["conversation." + format]);
      for (const other of ["md", "json", "txt"].filter(value => value !== format)) assert(!archive["conversation." + other]);
      assert(!Object.keys(archive).some(name => name.startsWith("pages/")));
      const text = Buffer.from(archive["conversation." + format]).toString();
      assert(!text.includes("fixture-signature"));
      assert(!text.includes("hidden tool text"));
      if (format === "md") assert.match(text, /images\/image-0001.png/);
    }
    const pngName = Object.keys(files).find((name) =>
      name.startsWith("pages/"),
    );
    assert(pngName);
    const renderedPath = path.join(output, "image-export-page.png");
    fs.writeFileSync(renderedPath, files[pngName]);
    const checkPage = await context.newPage();
    const redPixels = await checkPage.evaluate(async (base64) => {
      const blob = await (
        await fetch(`data:image/png;base64,${base64}`)
      ).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i] > 180 && data[i + 1] < 70 && data[i + 2] < 100) count++;
      bitmap.close();
      canvas.width = canvas.height = 0;
      return count;
    }, Buffer.from(files[pngName]).toString("base64"));
    assert(redPixels > 10000, "PNG must contain actual image pixels");
    await checkPage.close();
    const released = await extension(async () => ({
      prepared: exportSelectionState.preparedExport,
      turns: exportSelectionState.turns.length,
      temporaryDirectories: await (async () => {
        const root = await navigator.storage.getDirectory();
        let n = 0;
        for await (const [name] of root.entries())
          if (name.startsWith("chatgpt-toolkit-export-")) n++;
        return n;
      })(),
    }));
    assert.equal(released.prepared, null);
    assert.equal(released.turns, 0);
    assert.equal(released.temporaryDirectories, 0);
    // Selection must exclude uploaded user images while retaining generated output.
    const selected = await extension(async () => {
      const p = await prepareConversationExportPayload({ updateStatus: false });
      return applyExportSelection(p.payload, {
        scope: "selected",
        selectedTurnIds: ["turn-1"],
        roleFilter: "assistant",
      }).messages.map((m) => ({ role: m.role, images: m.images?.length || 0 }));
    });
    assert(selected.every((m) => m.role === "assistant"));
    assert.equal(
      selected.reduce((n, m) => n + m.images, 0),
      2,
    );
    // Failed images produce an honest partial archive; text still exports.
    failImage = true;
    const partialDownloadPromise = page.waitForEvent("download");
    const pending = extension(async () => {
      const p = await prepareConversationExportPayload({ updateStatus: false });
      return Boolean(
        await exportMessages({
          preparedExport: p,
          format: "md",
          includeImages: true,
        }),
      );
    });
    const partialDownload = await partialDownloadPromise;
    const partialPath = path.join(output, "partial-export.zip");
    await partialDownload.saveAs(partialPath);
    await pending;
    const partialFiles = fflate.unzipSync(fs.readFileSync(partialPath));
    assert.equal(
      JSON.parse(Buffer.from(partialFiles["manifest.json"]).toString())
        .failedImageCount,
      3,
    );
    assert.match(
      Buffer.from(partialFiles["conversation.md"]).toString(),
      /Image unavailable/,
    );
    failImage = false;
    const compatibility = await extension(async () => {
      await performSearch("Second");
      await new Promise((resolve) => setTimeout(resolve, 250));
      const searchMatches = state.searchMatches.length;
      state.keepLatest = 1;
      const collapsed = collapseOldMessages({
        rememberState: false,
        updateStatus: false,
      });
      const fallback = collectMessagesFromDomFallback({});
      const collapsedImageCount = fallback.messages.reduce(
        (sum, m) => sum + (m.images?.length || 0),
        0,
      );
      restoreMessages({ clearRemembered: false, updateStatus: false });
      const restored = !state.isCollapsed && state.collapsedNodes.length === 0;
      setTimelineVisibility(true, { persist: false });
      renderTimeline();
      const timelineVisible =
        Boolean(document.getElementById(TIMELINE_ID)) && timelineState.visible;
      setTimelineVisibility(false, { persist: false });
      await savePromptItems([
        normalizePromptItem({
          id: "synthetic-prompt",
          title: "Fixture prompt",
          content: "Synthetic prompt body",
          category: "Test",
        }),
      ]);
      promptState.loaded = false;
      await ensurePromptLibraryLoaded();
      const promptRoundTrip =
        extractPromptItems(buildPromptStoragePayload(promptState.items))[0]
          ?.content === "Synthetic prompt body";
      return {
        searchMatches,
        collapsed,
        collapsedImageCount,
        restored,
        timelineVisible,
        promptRoundTrip,
      };
    });
    assert(compatibility.searchMatches > 0);
    assert(compatibility.collapsed);
    assert.equal(compatibility.collapsedImageCount, 1);
    assert(compatibility.restored);
    assert(compatibility.timelineVisible);
    assert(compatibility.promptRoundTrip);
    const timelineRegression = await extension(async () => {
      await loadConversationIndex();
      getMessageNodes({forceRefresh:true});
      const before = getTimelineSourceNodes().length;
      const extra = document.createElement("article");
      extra.setAttribute("data-message-id", "user-new");
      extra.setAttribute("data-message-author-role", "user");
      extra.innerHTML = '<img alt="image-only user turn" src="https://fixture-images.example/new.png">';
      document.querySelector("main").append(extra);
      getMessageNodes({forceRefresh:true});
      const after = getTimelineSourceNodes().length;
      const exact = resolveMessageDomNode({messageId:"user-new",role:"user"});
      extra.remove();
      getMessageNodes({forceRefresh:true});
      const afterUnmount = getTimelineSourceNodes().length;
      document.querySelector("main").append(extra);
      extra.setAttribute("data-message-id", "recycled-other");
      const recycledRejected = !isDomNodeLikelyJumpTarget(extra, {messageId:"user-new",role:"user",index:1,text:"same text"}, {allowWeak:false});
      const missingRejected = resolveMessageDomNode({messageId:"not-present",role:"user",text:"user-1 fixture text"}) === null;
      const items = Array.from({length:5000}, (_,i) => ({messageId:i===0?"user-1":"missing-"+i, source:{messageId:"missing-"+i}}));
      let scans = 0;
      const metrics = getTimelineViewportMetrics();
      const originalQuery = document.querySelectorAll;
      document.querySelectorAll = function(...args) { scans++; return originalQuery.apply(this,args); };
      const start = performance.now();
      refreshTimelineItemViewportCache(items, metrics);
      const measureMs = performance.now()-start;
      document.querySelectorAll = originalQuery;
      extra.remove();
      getMessageNodes({forceRefresh:true});
      let passiveRequests = 0;
      const originalFetch = window.fetch;
      window.fetch = (...args) => { passiveRequests++; return originalFetch(...args); };
      scheduleConversationIndexRefresh();
      await new Promise(resolve => setTimeout(resolve,450));
      window.fetch = originalFetch;
      return {before,after,afterUnmount,exact:exact===extra,recycledRejected,missingRejected,scans,measureMs,passiveRequests};
    });
    assert.equal(timelineRegression.before,2);
    assert.equal(timelineRegression.after,3);
    assert.equal(timelineRegression.afterUnmount,3);
    assert(timelineRegression.exact && timelineRegression.recycledRejected && timelineRegression.missingRejected);
    assert.equal(timelineRegression.scans,1);
    assert.equal(timelineRegression.passiveRequests,0);
    // Cancel a real export while its image fetch is pending; no download occurs.
    let releaseImage, imageStarted;
    const started = new Promise((resolve) => (imageStarted = resolve));
    const held = new Promise((resolve) => (releaseImage = resolve));
    await context.route(
      "https://fixture-images.example/slow.png",
      async (route) => {
        imageStarted();
        await held;
        await route
          .fulfill({
            contentType: "image/png",
            headers: { "access-control-allow-origin": "*" },
            body: imageBytes,
          })
          .catch(() => {});
      },
    );
    await page.locator('[data-action="export"]').click();
    await page.locator("[data-export-selection-export-button]").waitFor();
    const cancelled = extension(async () => {
      const image = makeExportImage("https://fixture-images.example/slow.png");
      const options = {
        preparedExport: {
          payload: {
            messages: [
              {
                index: 1,
                role: "assistant",
                text: "cancel fixture",
                images: [image],
              },
            ],
          },
        },
        format: "md",
        includeImages: true,
      };
      exportSelectionState.preparedExport = options.preparedExport;
      exportSelectionState.format = options.format;
      exportSelectionState.includeImages = true;
      await handleExportSelectionAction("export");
      return null;
    });
    await started;
    assert(await page.locator("[data-export-selection-export-button]").isDisabled());
    assert((await page.locator("[data-export-selection-progress]").innerText()).includes("1"));
    await page.waitForFunction(() => document.querySelector("[data-export-selection-elapsed]")?.textContent.includes("1"));
    await page.locator(".chatgpt-toolkit-export-panel").screenshot({ path: path.join(output, "export-progress.png") });
    await page.locator('[data-export-selection-action="close"]').last().click();
    releaseImage();
    assert.equal(await cancelled, null);
    assert.equal(await extension(() => exportInProgress), false);
    // Repeated exports exercise the real browser download path.
    let repeatedDownloads = 0;
    const countDownload = () => { repeatedDownloads++; };
    page.on("download", countDownload);
    await cdp.send("HeapProfiler.collectGarbage");
    const heapBefore = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    const repeated = await extension(async () => {
      for (let i = 0; i < 10; i++) {
        const prepared = await prepareConversationExportPayload({
          updateStatus: false,
        });
        const result = await exportMessages({
          preparedExport: prepared,
          format: "png",
          includeImages: true,
        });
        if (!result) throw new Error("Repeated export failed");
      }
      const root = await navigator.storage.getDirectory();
      let temporaryDirectories = 0;
      for await (const [name] of root.entries())
        if (name.startsWith("chatgpt-toolkit-export-")) temporaryDirectories++;
      return { temporaryDirectories };
    });
    await cdp.send("HeapProfiler.collectGarbage");
    const heapAfter = (await cdp.send("Runtime.getHeapUsage")).usedSize;
    await new Promise(resolve => setTimeout(resolve, 1200));
    page.off("download", countDownload);
    assert.equal(repeatedDownloads, 10);
    repeated.downloads = repeatedDownloads;
    assert.equal(repeated.temporaryDirectories, 0);
    assert(
      heapAfter - heapBefore < 8 * 1024 * 1024,
      "Repeated exports must not retain job buffers",
    );
    // Text-only multi-page PNG must appear as one ZIP in the download manager.
    const pngPackagePromise = page.waitForEvent("download");
    pngPackagePromise.catch(() => {});
    await extension(async () => {
      await exportConversationPng({ title: "Long PNG", messages: [{ role: "assistant", text: "```text\n" + "line of text\n".repeat(1400) + "```" }] });
    });
    const pngPackage = await pngPackagePromise;
    assert(pngPackage.suggestedFilename().endsWith(".zip"));
    const pngPackagePath = path.join(output, "text-only-pages.zip");
    await pngPackage.saveAs(pngPackagePath);
    const pngPages = fflate.unzipSync(fs.readFileSync(pngPackagePath));
    assert(Object.keys(pngPages).length > 1);
    assert(Object.keys(pngPages).every((name) => name.endsWith(".png")));

    // Invoke history in MAIN, then replace <main> after the route commits.
    await page.locator('[data-action="export"]').click();
    await page.locator("[data-export-selection-export-button]").waitFor();
    await extension(() => {
      window.__reviewRouteEvents = 0;
      window.__reviewRootRebound = false;
      window.addEventListener("__chatgptConversationToolkitRouteChange", () => { window.__reviewRouteEvents++; });
      const observer = new MutationObserver(() => {});
      const original = MutationObserver.prototype.observe;
      MutationObserver.prototype.observe = function (target, options) {
        if (target?.id === "review-replaced-main") window.__reviewRootRebound = true;
        return original.call(this, target, options);
      };
      window.__reviewRestoreObserver = () => { MutationObserver.prototype.observe = original; observer.disconnect(); };
    });
    await page.evaluate(() => {
      history.pushState({}, "", "/c/route-fixture");
      setTimeout(() => {
        const main = document.querySelector("main");
        const next = main.cloneNode(true);
        next.id = "review-replaced-main";
        next.dataset.conversationId = "stale-project-id";
        main.replaceWith(next);
      }, 80);
    });
    await page.waitForFunction(() => !document.querySelector("#chatgpt-toolkit-export-selection-modal")?.classList.contains("is-visible"));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const routeRegression = await extension(() => ({
      events: window.__reviewRouteEvents,
      rebound: window.__reviewRootRebound,
      candidates: getStrictConversationIdCandidates(),
      closed: !exportSelectionState.isOpen,
    }));
    assert(routeRegression.events > 0);
    assert.equal(routeRegression.rebound, true);
    assert.deepEqual(routeRegression.candidates, ["route-fixture"]);
    assert.equal(routeRegression.closed, true);
    await page.evaluate(() => history.replaceState({}, "", "/c/synthetic-fixture"));
    await extension(() => window.__reviewRestoreObserver());

    // First screen contains only 3 of 47 questions. Exercise actual MAIN capture,
    // API fallback and the timeline together, with the older page held in flight.
    const historyMessages = Array.from({ length: 94 }, (_, i) => ({
      id: `history-${i + 1}`,
      author: { role: i % 2 === 0 ? "user" : "assistant" },
      content: { parts: [`history message ${i + 1}`] },
    }));
    const fragment = {
      conversation_id: "long-history-fixture", current_node: "history-94",
      pageInfo: { hasPreviousPage: true, startCursor: "history-older" },
      mapping: Object.fromEntries(historyMessages.slice(-6).map((message, i, tail) => [message.id, {
        id: message.id, parent: tail[i - 1]?.id || null, message,
      }])),
    };
    let releaseHistory, historyStarted, historyRequests = 0, failHistory = false;
    const olderStarted = new Promise((resolve) => { historyStarted = resolve; });
    const olderHeld = new Promise((resolve) => { releaseHistory = resolve; });
    await page.route("https://chatgpt.com/backend-api/**", async (route) => {
      const url = new URL(route.request().url());
      if (!url.pathname.includes("long-history-fixture")) return route.fallback();
      historyRequests++;
      if (failHistory) return route.fulfill({ status: 403, json: { error: "fixture access denied" } });
      if (url.pathname === "/backend-api/conversation/long-history-fixture") return route.fulfill({ json: fragment });
      if (url.pathname.endsWith("/messages")) {
        assert.equal(url.searchParams.get("before"), "history-older");
        historyStarted();
        await olderHeld;
        return route.fulfill({ json: { messages: historyMessages.slice(0, -6), pageInfo: { hasPreviousPage: false } } });
      }
      return route.fulfill({ json: { messages: historyMessages.slice(-6), pageInfo: fragment.pageInfo } });
    });
    await page.evaluate(async () => {
      await fetch("/backend-api/conversation/long-history-fixture");
    });
    // Wait for the real postMessage capture to reach the isolated cache.
    await assert.doesNotReject(async () => {
      const deadline = Date.now() + 5000;
      while (!await extension(() => Boolean(getCapturedConversationApiResponse(["long-history-fixture"])))) {
        if (Date.now() > deadline) throw new Error("Long-history capture did not arrive");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    await page.evaluate(() => {
      history.pushState({}, "", "/c/long-history-fixture");
      document.querySelector("main").innerHTML = [89, 91, 93].map((id) =>
        `<article data-message-id="history-${id}" data-message-author-role="user"><p>history message ${id}</p></article>`).join("");
    });
    await extension(() => setTimelineVisibility(true, { persist: false }));
    await Promise.race([olderStarted, new Promise((_, reject) => setTimeout(() => reject(new Error("Full-history pagination never started")), 10000))]);
    const initialHistory = await extension(() => {
      const captured = getCapturedConversationApiResponse(["long-history-fixture"]);
      mergeIndexFromCapturedResponse(captured);
      getTimelineSourceNodes();
      updateTimelineCount(3, 3);
      return {
        pending: timelineState.countPending,
        text: getTimelineElements().count.textContent,
        inFlight: isConversationIndexRefreshing(),
      };
    });
    assert.equal(initialHistory.pending, true);
    assert.equal(initialHistory.inFlight, true);
    assert(!initialHistory.text.includes("3/3"));
    releaseHistory();
    const longHistoryRegression = await extension(async () => {
      await loadConversationIndex();
      const sources = getTimelineSourceNodes();
      updateTimelineCount(47, sources.length);
      const complete = conversationIndexState.completeness.complete;
      // A late page fragment cannot undo the finished full-history read.
      mergeIndexFromCapturedResponse(getCapturedConversationApiResponse(["long-history-fixture"]));
      return {
        firstScreen: 3, turns: getTimelineSourceNodes().length,
        firstId: sources[0].messageId, lastId: sources.at(-1).messageId,
        complete, pending: timelineState.countPending,
        text: getTimelineElements().count.textContent,
      };
    });
    assert.equal(longHistoryRegression.turns, 47);
    assert.equal(longHistoryRegression.firstId, "history-1");
    assert.equal(longHistoryRegression.lastId, "history-93");
    assert.equal(longHistoryRegression.complete, true);
    assert.equal(longHistoryRegression.pending, false);
    assert.equal(longHistoryRegression.text, "47/47");
    const completedRequests = historyRequests;
    await extension(async () => { for (let i = 0; i < 10; i++) await loadConversationIndex(); });
    assert.equal(historyRequests, completedRequests, "Settled history must not poll the server");
    longHistoryRegression.requests = historyRequests;
    failHistory = true;
    const failedHistory = await extension(async () => {
      invalidateConversationIndex();
      mergeIndexFromCapturedResponse(getCapturedConversationApiResponse(["long-history-fixture"]));
      let failed = false;
      try { await loadConversationIndex(); } catch { failed = true; }
      const sources = getTimelineSourceNodes();
      updateTimelineCount(3, sources.length);
      for (let i = 0; i < 10; i++) await loadConversationIndex();
      return {
        failed, turns: sources.length, pending: timelineState.countPending,
        partial: timelineState.countPartial,
        labelCorrect: getTimelineElements().count.textContent === t("timeline.countLoaded", { count: 3 }),
      };
    });
    assert.equal(failedHistory.failed, true);
    assert.equal(failedHistory.turns, 3);
    assert.equal(failedHistory.pending, false);
    assert.equal(failedHistory.partial, true);
    assert.equal(failedHistory.labelCorrect, true);
    failHistory = false;
    const retryHistory = await extension(async () => {
      await loadConversationIndex({ force: true });
      return { turns: getTimelineSourceNodes().length, complete: conversationIndexState.completeness.complete };
    });
    assert.deepEqual(retryHistory, { turns: 47, complete: true });
    longHistoryRegression.failedRead = failedHistory;
    longHistoryRegression.explicitRetry = retryHistory;
    assert.equal(errors.length, 0, errors.join("\n"));
    const result = {
      browser: context.browser().version(),
      realExtensionLoaded: true,
      textReader: reading,
      highlightRegression,
      bridgeRegression,
      routeRegression,
      longHistoryRegression,
      textOnlyPngPages: Object.keys(pngPages).length,
      imageCount: manifest.imageCount,
      uniqueImages: manifest.uniqueImageCount,
      pngRedPixels: redPixels,
      released,
      partialFailureReported: true,
      cancellationPassed: true,
      compatibility,
      timelineRegression,
      repeated: { ...repeated, heapBefore, heapAfter },
      errors,
    };
    fs.writeFileSync(
      path.join(output, "results.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  } finally {
    await context.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
