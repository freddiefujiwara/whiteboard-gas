# Unified whiteboard journal: phase 2 reference contract (not deployed)

This is an offline model and executable specification. No request handler,
configuration key, trigger, Drive access, legacy API change, live migration,
or actual storage writer is introduced. The prototype directory is excluded by
.claspignore. All tests use synthetic data and the existing GAS board validator
in a VM. The result is not evidence of Apps Script transactional durability.

## Identity and snapshots

* A figure is one stable 64-hex ID, independently of its current content hash.
  Existing IDs, including edited history IDs, keep their URLs. New IDs are
  generated once by the future trusted writer; identical content may produce
  distinct records with distinct IDs. Only opId retries are deduplicated.
* The manifest contains generation, sequence, liveId, ordered records,
  tombstones and receipts. A record carries ID, contentId (legacy canonical
  JSON SHA-256), version, order, inserted, and a board (a private blob reference
  in the future adapter). Imported legacy rev becomes order without re-ranking.
  Generation and sequence are distinct from immutable ID and content hash.
* Migration initializes only from a complete, consistency-checked shadow
  snapshot, never a partial history_list. It preserves exactly the supplied
  archive, deletion generations, order, pointer, and canonical data. It rejects
  invalid IDs, hashes, order, duplicate IDs and record/tombstone overlap.
  The phase 1 shadow must have resolved all diagnostics first. In particular,
  a tombstoned raw live ID is never restored implicitly. Explicit privileged
  legacy recovery must compare the exact tombstone generation and live
  revision and have capacity; otherwise choose an already retained figure
  explicitly, or an empty live pointer. No mutation is performed by initialize.
* 20 retained figures maximum. Migration and insert refuse insufficient room.
  Ordinary publish may remove **only** the exact oldest ID explicitly named in
  the operation under the same snapshot CAS; if full and that ID is missing or
  stale, refuse. Retire that ID with a permanent tombstone. A future writer
  must also refuse an eviction of protected/pending work; the prototype assumes
  no external pending writes (checked by phase 1 and the writer cutover gate).
  Existing legacy publishing behavior is unchanged by this PR. The policy for
  legacy insert-at-capacity must be explicitly agreed before cutover.
* Snapshot digest is integrity/CAS, **not** authentication, and the epoch
  is fencing, not a credential. The adapter must use canonical deterministic
  JSON serialization and the existing board validation/hash contract.

## Future internal operation contract

Proposed internal-only route names (not implemented): journal_read,
journal_apply. Read returns current generation, seq, digest, manifest metadata
and authorized records; no Drive IDs or credentials to public viewers.
Apply receives generation, opId (UUID), expectedSeq, expectedDigest, type,
stable id, and type-specific fields:

| Operation | Fields | Effect |
|---|---|---|
| publish | board, evictId (null if room) | new record and live pointer together |
| insert | board | new record, live pointer unchanged |
| edit | board, expectedVersion | same ID/order, increment version on content change |
| delete | expectedVersion | tombstone and pointer update together |

Delete of a current live figure selects the previous retained figure, excluding
newer inserted figures; if no previous figure, reject, preserving current
behavior. A historical deletion leaves live pointer unchanged (viewer handles
navigation). A stale offline draft targeting a deleted ID is not restored;
the caller can explicitly publish a new ID instead. No content-equality
inference of a stable ID is permitted. Every successful distinct operation,
including same-content edit, consumes one journal sequence and stores its
receipt. A repeat opId with identical semantic request returns the original
receipt and latest snapshot without another mutation. Reusing opId for a
different request, an old generation, a stale sequence/digest, a missing ID
or record version conflict fails closed. Check duplicate receipt before CAS
but **after** generation/authentication. The pure model returns a proposed
new envelope; it never commits storage or acknowledges a real operation.

## GAS adapter: atomic publication of one durable reference

Apps Script ScriptLock serializes cooperating executions of one script
project; it is not a cross-service transaction, and multi-property updates
or Drive create/trash operations must not be treated as one atomic commit.
The adapter is a later phase requiring dedicated tests and separate approval.

1. Authenticate a server-only internal credential distinct from existing
   magic, viewer and write/restore keys; compare exactly, never return or log
   it. Require an explicit owner-controlled authority/fence mode. All legacy
   mutation routes must reject writes while the unified writer owns the
   generation (including background history_put, fallback, restore and old
   post), and unified writes must reject while legacy mode owns it. No
   simultaneous writers. Owner freezes admission and drains all in-flight
   legacy operations, synchronizes the durable distribution queue, captures
   full immutable snapshot under the lock, verifies hashes and phase 1
   invariants, then changes the single committed authority reference last.
   A separate staging project must never use production credentials.
2. Under ScriptLock read the committed reference and verify generation,
   sequence, manifest digest, opId receipt, private blob references, record
   versions and content hashes. Run the transition against that exact
   snapshot. Reject if configuration or authority changed. Readers use the
   same committed reference and verify digests.
3. Write new private immutable board blob(s) and a private immutable
   manifest (including tombstones and receipts). Verify exact readback,
   privacy and SHA-256. Stage the whole manifest before publishing. If any
   I/O fails before reference commit, old committed state remains visible.
   Orphan cleanup must be a later reachability-based operation, never trash
   a blob that could be referenced by a current or rollback manifest.
4. Commit by replacing **one small** Script Property containing the
   generation, sequence, manifest file reference and manifest digest. Never
   split the authoritative pointer across properties. A lost/ambiguous
   setProperty response must be verified by rereading the pointer under lock;
   do not assume failure or delete either candidate. Release lock only
   after determining committed/unconfirmed result. Do not send SSE for a
   GAS write that has not been confirmed. The distribution writer (next
   phase) may separately send an explicitly pending SSE after its own durable
   commit; the GAS projection does not become a second writer.
5. Only the committed reference is authoritative; legacy current board
   response and archive endpoints derive data from it after cutover. No
   independently writable board.json, index, cache or fallback copy. Readers
   that overlap commit see the previous complete immutable snapshot or
   the new complete one, never mixed data. Return bounded retry on conflicts.
   Delay old blob retirement until verified backup/reader safety conditions.

A single property update is the smallest commit candidate, not a proven ACID
transaction. The real adapter must confirm Apps Script semantics in isolated
staging: lock contention, crash or timeout around createFile and setProperty,
ambiguous write response, concurrent reader, permission loss, quota errors,
and restart. If those checks cannot establish safe commit behavior, stop and
use an external transactional persistence layer rather than claim atomicity.
Drive blobs permit large manifests without exceeding a Script Property's
individual value size. The prototype stores all receipts and tombstones
without silent compaction. The adapter needs bounded quotas, backpressure,
monitoring and a proven checkpoint/fencing protocol before receipt compaction;
tombstones must remain effective permanently, including for stale legacy IDs.
No acceptance of unbounded offline queue is promised.

## Rollback and failure boundaries

Before cutover: legacy remains sole writer; shadow/prototype may simply be
removed. Back up exact immutable original board/history files, tombstones,
manifests and both queue/pointer metadata; compare all stable URLs, hashes and
order. Cutover only once both repositories and clients support the authority
protocol. After any unified write: do not re-enable old writable storage or
restore an old snapshot merely because its checksum is valid. Freeze writes,
verify a trusted high-water generation/sequence and all committed receipts,
replay verified journal entries and durable pending work without duplication,
then resume. A new recovery generation fences stale commands. A rollback of
the frontend alone may use a compatibility read adapter; old legacy writers
must remain disabled. The prototype does not implement durable high-water
anchors, authentication, manifest storage, queue transport, SSE, clocks,
rollback/replay across epochs or actual cutover. They are explicit next-phase
dependencies, not optional safety measures.

Stop for any missing IDs, hash, order or tombstone mismatch, unconfirmed
commit, stale restore marker, concurrent legacy writer, unresolved queue,
capacity/permission/quota error or regression in existing CIT. Never remove
data merely to make a migration test pass.
