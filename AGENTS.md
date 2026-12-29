# PaperDesk

## Scope

This is an independently evolving personal fork of egg-pikaq/PaperDesk.
Preserve upstream attribution and dependency licenses.
Keep the upstream remote for reference and selective backports.
Changes need not remain merge-compatible with upstream.
Keep the main process and preload in CommonJS.

## Work order

1. Run `git status --short` before edits. Preserve unrelated changes.
2. Find the relevant entry point below and trace its callers.
3. Update affected tests and usage instructions alongside the change.
4. Run `npm test` after any behavioral change.
5. Check the root for Library/, Cache/, Backups/ and leftover tmp/.
   Inspect the filesystem directly because Git ignores runtime data.
6. Review `git diff --check` and `git status --short` before delivery.

## Entry points

**Storage** — `src/main/storage/paths.cjs`
Read before changing startup, migration, backup or data locations.
Never write runtime data into the source root.
Use the resolved paths throughout the main process.
CLI `--data-dir` precedes `PAPERDESK_DATA_DIR`.
Test mode uses the staged app's tmp/test when both are absent.
Normal launches fall back to Electron's original userData path.
Capture it before redirecting Electron caches in `src/main/index.cjs`.

**SQLite** — `src/main/storage/database.cjs`
Read before changing kv reads, writes, checkpoints or backup snapshots.
Save the paper, queue and preferences in one transaction before notifying the UI.

**Library** — `src/main/services/library.cjs`
Read before changing search results, metadata, folders, notes, highlights or BibTeX.
Keep note conflict checks and save revisions before refreshing reading mirrors.

**Backup** — `src/main/services/backup.cjs`
Read before changing backup contents. Include only the originals required
by the selected backup mode. Publish the timestamped directory after verification.
Use src/main/services/restore.cjs for staged restores. A backup cannot authorize
external paths. Preserve the previous library until the user removes it.

**Task scheduling** — `src/main/services/tasks.cjs`
Read before changing queue priority, cancellation, resumption or model switching.
Persist tasks.jobs without transient cancellation flags or prompt fragments. Use tasks.snapshot() for renderer state.

**IPC** — `src/main/ipc/handlers.cjs` and `src/main/ipc/registry.cjs`
Add desk operations to the relevant domain group in handlers.cjs.
Preserve existing `desk.call(op, a)` names, arguments, return values and errors.
Before changing sender validation, trace registry.attach and the synchronous
flushNotes listener in `src/main/index.cjs`. Both use the same window check.
Keep external I/O in the main process behind those handlers.
Never expose raw filesystem or network access in `src/preload/index.cjs`.
Keep sandbox and contextIsolation enabled, Node integration and webviews off.
Preserve window, navigation and permission guards.
Keep the webRequest block for both HTTP and HTTPS.

**PDF import** — `src/main/services/import.cjs`
Read before changing deduplication, scheduling or persistence.
Check file permission in the IPC handler before calling the service.
Keep local imports out of the automatic job queue.

Resolve PDFs via src/main/services/sources.cjs. References are the default.
Verify the content ID before reading, relinking or recycling. Recycle only
owned originals through the OS. Keep reading mirrors inside the library.
Persist source and version changes in the same transaction as the paper.

**Classification** — `src/main/classification/profiles.cjs`
Read before changing initial categories, tag rules or rule order.
Keep the default neutral. Telecom rules require explicit selection.
Keep text extraction in `src/main/services/papers.cjs`.

**AI & Providers** — `src/main/ai/ai.cjs` and `src/main/ai/providers.cjs`
Read before changing Codex CLI invocation, model discovery or API key storage.

**Connectors & Zotero** — `src/main/connectors/registry.cjs`, `src/main/connectors/zotero/`, `src/main/connectors/online/`, `src/main/storage/connector-links.cjs`
Read before adding external source connectors or changing Zotero/online ingestion.
Keep Zotero access strictly read-only via short SQLite transactions; never write to Zotero files or copy live WAL/SHM sidecars sequentially.
Keep arXiv/DOI metadata and PDF downloads strictly in the main process behind HTTPS/SSRF validation and `%PDF-` checks; never bypass publisher paywalls or store temporary staging paths in `paper.sources`.
Keep PDF content SHA-256 as PaperDesk's immutable document ID and store external identity/metadata in `connector_links`.
Never overwrite existing local notes, highlights, or manual categories on re-import.

**Renderer & Scripts** — `src/renderer/` and `scripts/安装桌面快捷方式.ps1`
Keep renderer assets under `src/renderer/` (node_modules resolved via `../../node_modules/`).
Keep user docs under `docs/使用说明.md` and top-level root free of loose `.cjs` files.

**Electron fixtures** — `tests/helpers/stage-app.cjs`
Read before adding a launch test or changing staged dependencies.
Use stageTestApp and launch the copy with `--paperdesk-test`.
Clear inherited PAPERDESK_DATA_DIR and omit CLI data overrides.
Keep fixture writes in the staged copy and clean up after exit.

## Data safety and completion

Treat Library/paperdesk.db and its kv schema as authoritative.
Library/reading/<sha256>/*.md files are replaceable mirrors.
Regenerate them from stored records. Never restore records from a mirror.
Stop migration if both databases exist or verification fails.
Retain legacy files and report the conflict without overwriting either copy.
If unexpected runtime data appears, establish ownership before cleanup.
Stop before destructive changes to user data or weakening isolation.
Finish when phase4, unit, Zotero, Zotero UI, library UI and chat recovery suites pass and the
working tree contains only intended edits and pre-existing user changes.
Report any failed or blocked checks with the specific cause.
