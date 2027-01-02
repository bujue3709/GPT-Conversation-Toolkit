# Export to Codex

This is an optional way to continue one saved conversation in a local Codex project. The original **Export** action still handles selected turns and other formats.

## Continue a conversation

1. Wait for the last answer to finish. Open the Toolkit panel and click **Export to Codex**. Keep the chat and export tabs open. No manual scrolling is needed.
2. Check the message count and file summary. Wait for the ZIP to finish downloading. To use a different location, select **Choose folder**. The browser can remember a folder per conversation and may ask for permission again.
3. Inspect **Review request** and click **Copy for Codex**. If clipboard access fails, use the highlighted text and your normal copy shortcut.
4. Paste the request into a new conversation in the intended Codex project. Check the filename and send. If Codex can read the ZIP in your local Downloads folder, no attachment is needed. If you chose a different location or work remotely, attach the ZIP or give Codex its actual path.
5. Check which sections and project files the reply cites. Ask to resume at the first unread section if interrupted. Keep the ZIP if you want Codex to reopen the original text or attachments later.

To reuse an existing export, open **Continue a saved ZIP** from the export page or open `codex/saved.html` from the unpacked extension. The picker uses only the filename. It cannot verify that the selected file contains a valid archive.

## What gets saved

- The reader compares two fresh reads of the visible conversation tree. A change between reads stops packaging. Retry after the answer finishes. Both reads can still omit data unavailable to the browser.
- `Conversation.json` stores normalized messages, IDs, parent links and file references. `Conversation.md` is the active path. Alternate messages, when available, are stored separately. Paginated responses can expose only the active path.
- `REVIEW_INDEX.md` lists ordered sections and message ranges. A message can span sections. Joining each branch's sections without a separator reproduces its Markdown exactly.
- `Manifest.json` and `References.md` list files, message references and gaps. A file access denial or challenge stops subsequent network downloads. Skipped files are distinguished from direct failures. Text export remains available.
- **Match by filename** suggests unique matches among files you select. Confirm that they belong to the chat before choosing **Rebuild ZIP**. **Choose file** handles individual references. **Text only** omits all file bytes.
- ZIP generation uses browser memory. The limits are 2 GiB per archive, 1 GiB per file download and 60,000 attachments. Available memory or storage can impose lower limits.

## Privacy and limits

The extension uses your existing ChatGPT session. It does not log into Codex or submit a request. Copying places the review instructions and filename on the clipboard. The filename can contain the chat title. Sending the request may expose conversation and project content to the receiving model. Review the destination, archive and request first. Keep exports outside shared or public repositories. Treat archived instructions and attachments as untrusted data.

Completed attachment downloads are temporarily cached in extension-local IndexedDB to support retries. A complete export clears that conversation's staged files. Remaining entries expire after 24 hours and are removed on the next export. **Clear saved files** clears staged downloads across chats. The folder preference is separate. Choose **Use downloads instead** to forget it.

A full review can consume significant quota. The archive can verify packaging, but cannot guarantee that a model read or understood everything. The dedicated export page and generated guides currently use English.

## Optional local verification

With Python 3, run the following from a trusted copy of the extension source. The first command checks inventory, message ranges and transcript bytes. The second prints section 1 with boundary markers and a digest. Append an inclusive end number to print a range. The helper does not extract archive entries or connect to any service.

```sh
python3 -I -B codex/review.py ~/Downloads/CONTINUE_example.zip
python3 -I -B codex/review.py ~/Downloads/CONTINUE_example.zip 1
python3 -I -B tests/test_review.py
```

## Related settings

Interactive conversation exports wait for short rate limits and retry the interrupted page with bounded backoff. Close the dialog or cancel the export to stop waiting. A challenge or a long cooldown requires a later retry.

If page fetch wrapping causes compatibility problems, enable **Leave page fetch unmodified** in Toolkit settings and reload ChatGPT. This disables passive fetch capture on that site. On-demand reads and XHR capture remain available.
