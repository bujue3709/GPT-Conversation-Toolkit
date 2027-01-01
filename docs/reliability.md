# Long-conversation and export regression notes

## Why these changes were made

These changes came from several everyday issues: Edge sometimes closed all windows, and investigation showed high memory use and heavy extension resource activity. Chat exports were missing images and showed no progress while waiting. Real-device testing also encountered conversation API 403 responses, and the timeline lost previously captured full history when the page mounted only a small subset of messages.

The resource amplification and functional defects inside the extension are reproducible; examples include cloning image nodes during text extraction, losing text/image ordering in cached exports, and continuing pagination after cancellation. These observations do not prove that every Edge crash or ChatGPT send failure was caused by the extension.

## Current behavior

- **History:** The timeline, search, and export share one index. The extension loads full history from its own isolated API requests; when more history pages exist it continues loading them. While completion is in progress it shows "loading…", and once complete it shows the current position and total. If 47 questions are already indexed and the page mounts only 6, the full index is not reduced to 6.
- **Update ordering:** A stale cache triggers one automatic completion attempt; after failure, the data and its update time are retained, the UI shows "loaded N", and a retry is offered without looping requests. Switching branches does not append the tail of the old branch.
- **Conversation switching:** The conversation ID from the URL is preferred, avoiding IDs read from stale nodes during React updates. Navigation closes the export modal and rebinds the message area after the page renders; late results from an old route are not written into the new conversation.
- **Read failures:** The extension first requests the normal conversation endpoint for the current site, then tries pagination and compatible endpoints with bounded attempts. An ordinary 403 from a single endpoint does not mean the whole conversation is unreadable; an explicit Cloudflare challenge stops immediately, and 429 responses share a cooldown. Existing cache remains exportable and shows its timestamp and completeness; when only page data exists, exporting the loaded portion requires explicit confirmation.
- **Images and formats:** Image files are not packaged by default. The image option applies only to messages included in the current export; when enabled, only uploaded, generated, tool-output, or body-image links in selected messages are packaged. Unselected messages are not scanned. The ZIP contains the selected format, those images, and a completeness manifest; text/image ordering remains consistent in memory and persisted cache. Single-page PNG downloads directly; multi-page PNGs are combined into one ZIP, both handed to the browser download manager.
- **Cancellation:** Closing the modal cancels the export. Shared requests keep reading for other callers; once the last caller cancels, the underlying request and pagination stop together.
- **Page compatibility:** Search uses Range highlights and does not replace React-managed text nodes. Browsers without that API retain message-outline hints. The disabled auto-collapse feature no longer registers global click listeners or reads remembered state; restoration code for legacy hidden messages is retained.

Resource thresholds and archive structure are documented in [Image export notes](./image-export.md). Concurrent image downloads stay at two or fewer, and the ZIP is still written sequentially. Page-world conversation capture was removed so same-page scripts cannot observe or replace exported data.

Cross-world message validation checks the sending window, origin, and field shape, with the target origin limited to the current site. The remaining page-world bridge only handles virtualizer scroll operations and carries no conversation data. Image URLs remain only in runtime-private properties and the local extension cache and do not enter exported image metadata; signed URLs in the cache may still expire. Conversation cache entries are bound to the verified account and cleared on sign-out or account mismatch; folder, collapse, and prompt records never fall back to page localStorage. The side panel talks only to the isolated content script; its lineage receipts use API data and its history search uses the signed-in ChatGPT tab.

## How to verify

```bash
npm ci
npm test
npm run test:browser
npm run package
```

Unit tests cover pagination completeness, shared-request cancellation, account-bound cache access and clearing, text/image ordering, trusted image hosts, branch replacement, late responses, 47 history items with 6 DOM messages, cached export after 403, origin validation, response-lineage receipts/refusals, history-search mapping, and archive resource limits. Browser tests load the actual extension in an isolated profile, intercept requests, and inject synthetic conversations and images. They cover 47-question history pagination, failure and retry after read failure, UI downloads, original image bytes, PNG pixels, navigation and message-area replacement, zero text-node mutation during search, single-download multi-page PNG, cancellation, temporary-file cleanup, and side-panel conversation/lineage/export/prompt/history flows via `npm run test:sidepanel`.

Tests use synthetic data and do not sign in to a real ChatGPT account. Live API and virtualized-list changes, as well as occasional red send errors after export, still need validation on a real account and cannot be considered eliminated solely based on these tests.

## Manual diagnostics

In developer tools, switch the console execution context to this extension, then run:

```js
__CGPT_TOOLKIT_INDEX_DEBUG__.summary()       // index count, completeness, update time
__CGPT_TOOLKIT_INDEX_DEBUG__.requests()      // request categories, redacted paths, status, duration
__CGPT_TOOLKIT_INDEX_DEBUG__.cache()         // local index count and timestamps
__CGPT_TOOLKIT_INDEX_DEBUG__.reload()        // manual retry; issues new requests
```

Diagnostic summaries do not contain chat content or authentication credentials. When reporting an issue, include the conversation type, export format, whether images were included, and the status of failed requests; no token or signed image URL is needed.
