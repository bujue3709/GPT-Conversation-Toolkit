const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const root = path.join(__dirname, "..");
const i18nSource = fs.readFileSync(path.join(root, "core", "i18n.js"), "utf8");

const sandbox = {
  navigator: { language: "en-US" },
  document: { documentElement: { lang: "en" } },
  window: { location: { href: "https://chatgpt.com/" } },
  console,
};
vm.runInNewContext(
  `${i18nSource}
globalThis.i18nTest = { I18N_MESSAGES, TOOLKIT_SUPPORTED_LANGUAGES, t, tHtml, i18nState };`,
  sandbox,
);

const messages = sandbox.i18nTest.I18N_MESSAGES;

const collectReferencedKeys = () => {
  const files = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(next);
      else if (entry.name.endsWith(".js") && !next.includes("vendor")) files.push(next);
    }
  };
  ["core", "features", "ui", "utils"].forEach(walk);
  files.push("contentScript.js");

  const keys = new Set();
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    for (const match of source.matchAll(/\bt(?:Html)?\(\s*"([a-zA-Z][\w.]*)"\s*[,)]/g)) {
      keys.add(match[1]);
    }
  }
  return [...keys].sort();
};

test("English is the only shipped locale", () => {
  assert.deepEqual(Array.from(sandbox.i18nTest.TOOLKIT_SUPPORTED_LANGUAGES), ["en"]);
  assert.deepEqual(Object.keys(messages), ["en"]);
});

test("every statically referenced translation key exists", () => {
  const keys = collectReferencedKeys();
  assert.equal(keys.length > 100, true);
  const missing = keys.filter((key) => !messages.en[key]);
  assert.deepEqual(missing, [], `unknown keys: ${missing.join(", ")}`);
});
test("HTML translations escape dynamic values while text translations stay readable", () => {
  const { t, tHtml, i18nState } = sandbox.i18nTest;
  i18nState.locale = "en";
  const value = '<img src=x onerror="x">&';
  assert(t("exportSelection.cacheNotice", { time: value }).includes(value));
  assert(!tHtml("exportSelection.cacheNotice", { time: value }).includes("<img"));
  assert(tHtml("exportSelection.cacheNotice", { time: value }).includes("&lt;img"));
});
