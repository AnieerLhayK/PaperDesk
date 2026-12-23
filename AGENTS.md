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

**Storage** — `main/storage/paths.cjs`
Read before changing startup, migration, backup or data locations.
Never write runtime data into the source root.
Use the resolved paths throughout the main process.
CLI `--data-dir` precedes `PAPERDESK_DATA_DIR`.
Test mode uses the staged app's tmp/test when both are absent.
Normal launches fall back to Electron's original userData path.
Capture it before redirecting Electron caches in `main.cjs`.

**IPC** — `main/ipc/registry.cjs`
Read before adding an operation or changing sender validation.
Register explicit desk handlers in `main.cjs` and preserve existing
`desk.call(op, a)` names, arguments, return values and errors.
Keep external I/O in the main process behind those handlers.
Never expose raw filesystem or network access in `preload.cjs`.
Keep sandbox and contextIsolation enabled, Node integration and webviews off.
Preserve window, navigation and permission guards.
Keep the webRequest block for both HTTP and HTTPS.

**PDF import** — `main/services/import.cjs`
Read before changing deduplication, scheduling or persistence.
Check file permission in the IPC handler before calling the service.
Keep local imports out of the automatic job queue.

**Classification** — `main/classification/profiles.cjs`
Read before changing initial categories, tag rules or rule order.
Keep the default neutral. Telecom rules require explicit selection.
Keep text extraction in `papers.cjs`.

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
Finish when unit, library UI and chat recovery suites pass and the
working tree contains only intended edits and pre-existing user changes.
Report any failed or blocked checks with the specific cause.
