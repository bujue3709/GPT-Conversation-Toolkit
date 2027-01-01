const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

const createPageStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    values,
    localStorage: {
      getItem: (key) => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    },
  };
};

const createExtensionStorage = () => {
  const values = {};
  return {
    values,
    area: {
      get(keys, callback) {
        callback(Object.fromEntries(keys.map((key) => [key, values[key]])));
      },
      set(payload, callback) {
        Object.assign(values, payload);
        if (callback) callback();
      },
    },
  };
};

test("folder and collapse snapshots stay out of page localStorage and migrate legacy copies", async () => {
  const page = createPageStorage({
    "chatgpt-toolkit-folders-fallback": JSON.stringify({ version: 2, folders: [{ id: "legacy" }] }),
    "chatgpt-toolkit-collapse-memory-fallback": JSON.stringify({ version: 1, entries: { conv: { enabled: true } } }),
  });
  const extension = createExtensionStorage();
  const context = vm.createContext({
    localStorage: page.localStorage,
    chrome: { storage: { local: extension.area }, runtime: {} },
    FOLDER_STORAGE_KEY: "chatgpt-toolkit-folders-v1",
    FOLDER_LOCAL_FALLBACK_KEY: "chatgpt-toolkit-folders-fallback",
    COLLAPSE_MEMORY_STORAGE_KEY: "chatgpt-toolkit-collapse-memory-v1",
    COLLAPSE_MEMORY_LOCAL_FALLBACK_KEY: "chatgpt-toolkit-collapse-memory-fallback",
  });
  vm.runInContext(read("utils/storage.js"), context);

  await vm.runInContext("loadFolderSnapshotFromExtension()", context);
  await vm.runInContext("loadCollapseMemorySnapshotFromExtension()", context);
  assert.equal(page.values.has("chatgpt-toolkit-folders-fallback"), false);
  assert.equal(page.values.has("chatgpt-toolkit-collapse-memory-fallback"), false);
  assert.equal(extension.values["chatgpt-toolkit-folders-v1"].folders[0].id, "legacy");
  assert.equal(extension.values["chatgpt-toolkit-collapse-memory-v1"].entries.conv.enabled, true);

  vm.runInContext("saveFolderSnapshot({ version: 2, folders: [] })", context);
  vm.runInContext("saveCollapseMemorySnapshot({ version: 1, entries: {} })", context);
  assert.equal(page.values.has("chatgpt-toolkit-folders-fallback"), false);
  assert.equal(page.values.has("chatgpt-toolkit-collapse-memory-fallback"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(extension.values["chatgpt-toolkit-folders-v1"])), { version: 2, folders: [] });
});

test("prompt library writes only to extension storage and migrates legacy page data", async () => {
  const page = createPageStorage({
    "chatgpt-toolkit-prompts-fallback": JSON.stringify({ version: 1, prompts: [{ content: "legacy prompt" }] }),
  });
  const extension = createExtensionStorage();
  const context = vm.createContext({
    console,
    localStorage: page.localStorage,
    chrome: { storage: { local: extension.area }, runtime: {} },
    PROMPT_STORAGE_KEY: "chatgpt-toolkit-prompts-v1",
    PROMPT_LOCAL_FALLBACK_KEY: "chatgpt-toolkit-prompts-fallback",
    getExtensionStorageArea: () => extension.area,
  });
  vm.runInContext(read("features/prompt-library.js"), context);

  const legacy = await vm.runInContext("readPromptPayload()", context);
  assert.equal(legacy.prompts[0].content, "legacy prompt");
  assert.equal(page.values.has("chatgpt-toolkit-prompts-fallback"), false);
  assert.equal(extension.values["chatgpt-toolkit-prompts-v1"].prompts[0].content, "legacy prompt");

  await vm.runInContext('writePromptPayload({ version: 1, prompts: [{ content: "fresh" }] })', context);
  assert.equal(extension.values["chatgpt-toolkit-prompts-v1"].prompts[0].content, "fresh");
  assert.equal(page.values.has("chatgpt-toolkit-prompts-fallback"), false);
});
