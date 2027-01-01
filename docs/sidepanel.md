# Side panel integration

The side panel is a second UI for the same extension. It does not replace the
existing floating toolbar or duplicate the conversation parser: the isolated
content script remains the only component that reads ChatGPT data or the
current page.

## Message boundary

`features/sidepanel-bridge.js` exposes a narrow, explicit protocol to the side
panel. The side panel never receives cookies, bearer tokens, raw image URLs, or
DOM nodes.

| Message | Effect |
|---|---|
| `toolkit-sidepanel-context` | Active URL and conversation ID candidates. |
| `toolkit-sidepanel-state` | Loads or refreshes the active branch index and returns its identity, completeness, message counts, and the first page of message previews. |
| `toolkit-sidepanel-search` | Filters the loaded index by role and full message text, and returns one page of matches with short snippets. Never starts a network request. |
| `toolkit-sidepanel-jump` | Scrolls to one indexed message, by ID or index, through the existing virtualized-jump flow. |
| `toolkit-sidepanel-export` | Runs the existing export/download pipeline for a chosen format, role filter, and image option. |
| `toolkit-sidepanel-open-export-dialog` | Opens the existing full export dialog in the page. |
| `toolkit-sidepanel-lineage-list` | Fetches/reads conversation API data and lists visible assistant targets. |
| `toolkit-sidepanel-lineage-receipt` | Builds exact response bytes and a lineage receipt for one selected target. |
| `toolkit-sidepanel-prompts-list` / `save` / `delete` | Uses the existing prompt library storage. |
| `toolkit-sidepanel-history-search` | Queries the signed-in ChatGPT `/backend-api/conversations/search` endpoint and returns mapped results. |

A message page holds at most 120 messages with previews of about 320
characters, so its size does not grow with the conversation. Full message text
stays in the ChatGPT tab, except for a lineage response the user copies. Search
queries are limited to 200 characters. Each page carries a revision; if the
conversation changes between pages, the panel reloads the list from the start.

## EdgeFactory integration

The **EdgeFactory** tab is a read-only adapter surface backed by the
background service worker. It uses OAuth 2.1 PKCE + dynamic client
registration (`chrome.identity.launchWebAuthFlow`) and MCP Streamable HTTP
against:

- `https://approval-mcp-acp-staging.thinking.systems/mcp` — Attention
  projection (`acp_get_now`, `acp_list_decisions`, `acp_list_work`), exact
  `get_approval` reads, and proposal-only `acp_capture_thought`.
- `https://node.thinking.systems/mcp` — optional live Document Vault,
  scoped to `vault:read`; only advertised tools with `readOnlyHint: true`
  are runnable. Until live `tools/list` is inspected the UI shows `UNKNOWN`.

All responses are wrapped in `edgefactory-projection/v1` with
`authority_effect: NONE` and `execution_enabled: false`. The side panel never
receives access/refresh tokens, client secrets, or approval decision controls.
Tokens and OAuth client registration live only in extension-origin IndexedDB
inside the background service worker; `chrome.storage.local` holds only
explicitly labelled capture drafts. The background listener rejects
`toolkit-edgefactory-*` messages sent by content scripts (`sender.tab`).

Capture is sent to `acp_capture_thought` only when the live tool schema
advertises `clientCaptureId` and `source` provenance metadata; otherwise the
panel saves an explicitly labelled **local draft** and never makes a canonical
write. The deterministic Knowledge view uses the bundled
`sidepanel/edgefactory-knowledge.js` snapshot (`ntwrkfx/knowledge` revision
`6445cf68166287531a36bad82f3c169c74131663`, 9 records, authority NONE) and
links to exact pinned source revisions.

## Lineage safety

Response lineage operates on conversation API data, not the removed page-world
capture bridge. A response is accepted only when:

- conversation ID matches the active page;
- the data is not paginated and has a valid `current_node`;
- the target is on the active branch and is a visible assistant text response;
- the response is terminal (`finished_successfully`, `end_turn !== false`,
  `metadata.is_complete !== false`);
- the response has one exact text part and a validated parent prompt.

The receipt binds the exact bytes, UTF-8 SHA-256 digest, conversation, branch
path, message ID, parent prompt, completion fields, and source data timestamp.
The side panel re-checks the snapshot token before copying so a conversation
change invalidates the selection.

## History search

History search is performed from the active ChatGPT tab with same-origin
credentials, so it uses the account already signed in in that tab. Only the
conversation ID, title, snippet, update time, and pagination cursor are sent
back to the side panel. Empty queries make no request; results open in new
tabs at `https://chatgpt.com/c/<conversationId>`.

## Permissions

The manifest adds `sidePanel`, `clipboardWrite`, and `identity` to the existing
`storage` and ChatGPT host permissions. The existing host permissions cover
active-tab URL access for ChatGPT pages; the side panel does not request the broader
`tabs` permission. `clipboardWrite` supports copying lineage responses,
receipts, and prompts from the side panel. MCP hosts are requested as narrow
`optional_host_permissions` only when connecting. The manifest pins a stable
public `key` (`ijafojbmdmlbljncnobbkdbloicgmijf`) so the OAuth redirect and
server-side origin allowlist do not change across profiles and checkouts; the
private key stays outside the repository.

## Verification

- `npm test` covers history-search mapping, response-lineage receipts and
  refusal cases, plus existing export, cache, and safety tests.
- `scripts/test-sidepanel.cjs` loads the unpacked extension in Brave, serves a
  synthetic ChatGPT conversation and search response, opens the side panel
  page, and verifies conversation loading, filtering, jump, quick export,
  lineage receipt generation, prompt add/copy, and history search.
