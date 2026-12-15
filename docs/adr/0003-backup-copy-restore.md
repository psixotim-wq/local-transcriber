# ADR 0003: restoration from database backup as non-destructive copies

- **Status:** accepted for this implementation slice
- **Date:** 2026-12-13

## Context
The v2 IndexedDB contains recording rows and append-only audio chunks. The existing backup format validates schema, hashes, and archive bounds; its original restore path deliberately required empty stores. A normal user profile is not empty, so that API alone was not a usable recovery workflow. Replacing or clearing a populated database would risk existing audio and is outside the recovery goal.

## Decision
Add a user-facing export of the recording database and restore as **new copies**. Validate the archive envelope, SHA-256, structure, and existing size/row/depth limits before writing. Generate fresh recording IDs, remap each related chunk to its copied recording, and assign fresh IDs to orphan-chunk groups while preserving their sequence numbers. Insert all rows using `add()` in one read-write transaction across both v2 stores. Existing rows are not overwritten or deleted; any key/schema/transaction failure aborts the entire import. The UI requires confirmation, refreshes the recording list, and reports counts. Existing empty-target restore remains available for isolated tests and controlled migration callers.

## Alternatives
1. Replace the current database — rejected because it would destructively remove existing user data.
2. Merge using source IDs — rejected because key collisions could overwrite or fail ambiguously.
3. Create a separate imported database and switch active database — deferred; adds runtime routing and migration complexity.

## Consequences and limits
- Repeatedly importing the same archive intentionally creates another independent set of copies; there is no deduplication or idempotency key.
- Current limits remain 12 MiB total Blob data, 24 MiB JSON characters, 10,000 rows, depth 32; the implementation is non-streaming and can use substantially more memory than file size.
- The backup contains only `recordings` and `recordingChunks` from `local-transcriber` v2. It does **not** include the separate `local-transcriber-projects` metadata database or model/service-worker caches.
- SHA-256 detects accidental corruption but is not a signature and does not authenticate the file source.
- Recovery is copy/import, not version downgrade; it does not make old application code compatible with IndexedDB v2.
- UI download completion must be checked by the user. This feature does not automatically copy files to cloud storage or the operating system's chosen backup directory.

## Verification
Unit/integration tests cover valid restore-as-copy, ID remapping, orphan chunks, collision preservation, corrupted archives, duplicate keys, and transaction rollback. A browser test must use an isolated origin and synthetic data; no user recordings are used. Physical devices and large-archive performance remain separate tests.
