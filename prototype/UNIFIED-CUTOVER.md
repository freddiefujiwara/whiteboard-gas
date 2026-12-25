# Unified production cutover preparation (synthetic only)

The original preparation phase's deployed-code change is a second, **under ScriptLock**
check of the *already-existing isolated staging fence* before any legacy
board/history/fallback mutation. The fast pre-lock rejection remains;
read-only legacy routes and all existing authorization, posting, key and
history contracts remain unchanged. The check covers raw key/magic writes,
`write_view`, history put/insert/update/delete/admission/restore, and fallback
publish/ack. An allowed writer queued at the lock cannot bypass a fence
established before it acquires the lock. A future actual cutover must change
its durable phase **under that same lock**; an operator manually editing
properties while writers run is not an atomic transition.

The initial preparation introduced no production mode. The subsequent
executable isolated-stage rehearsal reuses this pure contract in the generated
Apps Script bundle, with actual ScriptLock, authenticated phase CAS and
confirmed legacy read routing. See README for the rehearsal contract. No real
production mode or migration is enabled. The pure source itself cannot read
keys, Properties, Drive or external services.

## Dry-run contract (not an admission decision)

A future production controller has explicit phases:

- **legacy**: old service remains the only writer.
- **prepared**: review migration captures, identity, capacity, and separate
  private storage/key; no change of authority.
- **fenced**: stop old ingress and old writers, drain in-flight requests,
  local outbox, legacy GAS pending submissions, and every known device draft;
  lock-protected legacy mutation fence is established.
- **active**: only after independent authoritative verification and a future
  reviewed atomic activation. The synthetic model does not perform it.

`createCutoverContract(journal).dryRun(fixture)` accepts only
`mode:'synthetic-dry-run'` and `phase:'fenced'`. All of the following are
explicit synthetic proofs, not real operational evidence:

- Dedicated 64-hex `generation`, `expectedOwner` UUID and matching
  `claimedOwner` (not a browser credential).
- True `legacyIngressClosed`, `legacyWriterStopped`,
  `mutationFenceInstalled`, `privateStorage`, `separateStorage`,
  `separateKey`. No actual credentials in the fixture.
- `queues` counters `inFlight`, `legacyOutbox`, `gasPending`,
  `deviceDrafts`, `unifiedPending` all exactly 0.
- A verified canonical genesis `confirmed` envelope for that generation,
  sequence 0, with immutable `legacyRevisionBase` at least its maximum
  record order, and two complete `captures` with identical
  `legacyDigest` and matching `canonicalDigest`.
- Exact `externalCheckpoint` and `distributorCheckpoint` objects matching
  `{generation,owner,seq:0,digest}`.

A successful dry run proposes the next phase and derives the latest ID
from the record tail, but **always returns `activationAllowed:false`**.
A fixture can be fabricated; this result never proves a real writer
stopped, all devices drained, a real owner claim is valid, or a storage
rollback did not occur. Actual admission needs a dedicated trusted
management response, independent durable high-water/owner proof, and
operator approval. No automatically adopted owner, time expiry, or
rollback to an old writer is allowed.

The complete legacy capture must include the raw current figure, every
retained record with stable ID/content digest/order, all tombstone
generations, and the drained legacy queue. A partial history list or
unknown offline draft does not suffice. Verify equality in two captures
while the old ingress and mutation fence are closed. Large snapshots can
exceed request/manifest limits: a future reviewed chunked bootstrap must
verify the complete ordered snapshot and final digest *before* changing
the authority pointer. Never truncate or silently evict to fit. Retain
old storage and journal manifests; a future GC may only remove proven
unreachable generations after a verified retention/receipt policy.

## Future compatibility read projection

`legacyRead(fixture,body)` is a pure simulation available only for explicit
synthetic **active** fixtures, verified confirmed head and same generation /
owner, and `authorized:true`. The future adapter must actually enforce each
existing route's authentication before selecting this projection. The subsequent isolated-stage rehearsal wires these projections under actual
authentication and lock. No production endpoint is wired.

- `read_view` and authenticated `read` derive the live board from the last
  **confirmed** record; compatibility revision is
  `legacyRevisionBase + seq + 1` (positive, bounded 13-digit integer).
  The immutable migration base is not a current-board pointer. This
  revision advances monotonically beyond the old raw revision even for
  same-board edits; `read_view.after` retains its unchanged response.
- Responses carry canonical `id` and `contentId`. The old viewer assumes
  live ID equals content SHA-256 and cannot safely handle empty timelines.
  Without a stable-ID-aware reader, the contract **refuses** a live
  projection where ID differs from content hash or the timeline is empty.
  A verified updated reader explicitly supports both; empty is board/id
  null, never an old board. This capability is not inferred from an
  untrusted request in a future real adapter.
- `history_list` is newest first, original order as string `rev`, stable
  ID, existing inserted flag and content ID for edited/different-ID
  records. Known IDs (at most 20) report canonical tombstones.
- `history_get` verifies the stable ID and returns the confirmed board.
  Does not advertise legacy `editable`, since the old mutations are fenced
  and the new writer must use canonical opId/CAS.
- `fallback_get` returns pending null. Pending intents/provisional preview
  must never be exposed as confirmed legacy content or sent to an old
  fallback acknowledgement route. Keep them through the journal protocol.

Before any real cutover, verify compatible reader behavior, old
authorization and route semantics, atomic phase fencing, serialized
projection/receipt recovery, and the independent high-water checkpoint.
