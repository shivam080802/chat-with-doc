# Phase 5: Versions and delete

## Context

The data model has been version-ready since Phase 2 (`document_versions`, `is_current` on versions and chunks, one publish transaction). This phase adds the behaviour: re-uploading creates a new version that takes over only once processed, version history in the UI, and permanent delete (PRD rule 6).

## Versions

| Concern            | Design                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Creating a version | `POST /documents/:id/versions` (multipart), or `POST /documents` with a file named like one of the user's documents (PRD: same name or target). The target is checked in the upload storage engine before any byte is stored (404), and does not count against the document quota. Version numbers come from `max + 1` under a row lock on the document. Same bytes as any existing version → 409 with the document id.  |
| Becoming current   | Unchanged rule: only after `ready`, in one transaction. The publish now locks the document row and compares version numbers: a version that finishes after a newer one is already current is stored as ready ("Replaced"), never current. A failed version leaves the current one in place.                                                                                                                              |
| Retired versions   | Chunks of the previous version lose `is_current` and their embedding (`NULL`) in the same transaction. Text stays, so old answers can still open their cited passage (shown as an older version); vectors of retired content leave the HNSW index, which keeps filtered vector search fast as versions accumulate. Vector reuse for later versions comes from the current version, so nothing is re-embedded needlessly. |
| Files              | Each version keeps its original; `GET /documents/:id/file?versionId=` downloads a specific one. Storage quota counts every version.                                                                                                                                                                                                                                                                                      |

## Delete

`DELETE /documents/:id` → one transaction: lock the document row (serialises with a concurrent publish), collect the versions' storage keys, remove the document from conversation scopes (`array_remove`, keeping an empty scope rather than widening it to all documents), delete the document (versions and chunks with their embeddings cascade). After commit, a `delete-files` job on the `file-cleanup` queue removes the stored objects (12 attempts, exponential backoff; deletes are idempotent; keys are checked to be `{userId}/{versionId}`). An ingestion still running for a deleted version finds nothing to publish. Answers that cited the document keep only ids, which resolve to "source removed". A conversation whose scope became empty answers that its documents were deleted instead of searching everything.

## Frontend

Document detail: version history (current / replaced / processing / failed, per-version download), "Upload new version" with progress, a note while a newer version processes ("answers keep using version N"), and Delete behind a confirmation that says it is permanent. Document list: delete per row. Uploads that became a new version say so. The chat scope picker shows an emptied scope.

## Results

`yarn verify` and `yarn format:check` pass. Per the user's instruction no further testing was run in this phase.
