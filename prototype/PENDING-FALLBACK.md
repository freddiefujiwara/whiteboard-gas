# Offline GAS fallback acceptance (additional reference contract)

This is a pure local prototype, excluded from Apps Script deployment. No
route, property, auth change, trigger, Drive operation, network request or
runtime writer is introduced. It extends the phase 2 journal and phase 3
distributor design: **the distributor remains the only confirmed writer.**
GAS can durably accept pending publish/edit/delete intents when the
distributor cannot respond, without acquiring confirmed write authority.

## Pending receipt and provisional display

The future adapter authenticates the same permitted user/server actions
under the existing access model and validates the current generation and
canonical request. A client must allocate the stable publication ID and
operation UUID exactly once and keep the original generation, expectedSeq,
expectedDigest, target ID and expectedVersion (edit/delete) or explicit
evictId (publish). On timeout or connection failure it retries that exact
request through GAS, never generates another ID/opId or silently refreshes
CAS. A hard authentication/validation rejection is not a connectivity
failure and must not be bypassed. Stale generation and malformed requests
are refused, with the original unsaved client draft retained.

GAS returns an explicit pending acknowledgement only after its **pending
intent ledger** is durable, not an authoritative journal receipt or a promise
that the operation will succeed. An exact replay of a queued operation
returns the same pending acknowledgement. If an authoritative receipt is
already visible in the authenticated confirmed projection, an exact replay
can be reported as confirmed. Reuse of an opId for a different request is
rejected. Queue capacity is bounded; on saturation retain the client draft
and report a retryable failure, never discard a previously accepted intent.

The ledger contains the last authenticated confirmed projection, a
monotonically increasing queue revision, and FIFO original pending requests.
It runs the same journal transition model only to calculate an in-memory
provisional preview. That prediction does not create a real journal
sequence, receipt, tombstone, eviction, or SSE confirmation. Latest is always
derived from the provisional or confirmed ordered tail respectively, never
a separate persisted ID.
If an intent cannot be predicted against GAS's potentially lagging base, it
is retained as pending/unverified; stop the preview at the first blocked
intent rather than show speculative dependent changes. The UI must always
label preview/draft state as pending or conflict and also make the confirmed
state distinguishable. Do not expose a hypothetical envelope to any
authoritative snapshot ingress; only the necessary display data and
provisional dependency tokens leave the preview adapter.

For a predicted delete, hide/flag the targeted figure in the provisional
view. Deleting the tail predicts the remaining tail; deleting the last
figure predicts an empty timeline (latestId null). Deleting a non-tail does
not change latest. No new publication or persistent latest pointer is
created. Preserve that pending delete intent until the
writer acknowledges it or the user explicitly resolves the conflict; do
not silently display it as both deleted and confirmed. Its confirmed record
may remain visible separately while unresolved. The real tombstone and
derived tail become visible as confirmed only after the distributor commits
the deletion. Subsequent queued edit of a deleted ID, implicit resurrection,
unapproved eviction, and new ID substitution do not pass reconciliation.

At capacity, only an ordinary publish with the explicit oldest target ID
under the exact snapshot CAS can predict a replacement; actual eviction is
performed only by the confirmed writer at commit. Insert is outside this
fallback extension (publish/edit/delete only). No migration eviction.

## Recovery sequencing and lost responses

1. Reconnect to the authenticated distributor and read a verified head.
   Require the same active generation and no rollback/fork relative to all
   trusted confirmed checkpoints. A receipt prefix/digest check in this
   pure model is only a reference invariant, not authentication or proof of
   ancestry. The real adapter must verify the externally anchored manifest
   chain and never trust a client-supplied head or preview.
2. Inspect only the oldest pending intent. If the distributor's durable
   receipt proves the identical opId already committed (an original or
   replay response was lost), settle that intent without a second operation.
   Otherwise predict against the verified head and send the exact original
   operation to the distributor. Treat this prediction as a plan, not a
   write. Do not send invalid/stale CAS operations just to force them.
3. On durable response, validate receipt, original committed digest,
   generation, target and sequence; verify the authoritative head includes
   the operation. If a later head is returned, the authenticated chain must
   prove the original digest. The phase 3 projection receipt contract is
   required, not merely an arbitrary latest digest. Atomically record the
   confirmed head and dequeue the exact accepted first intent under queue
   revision CAS. If a new pending request arrived during the round-trip,
   reread the ledger and verified distributor head; the duplicate receipt
   path safely settles without overwriting the new request.
4. Timeout, unknown response, invalid acknowledgement or failed ledger
   commit leaves the original intent queued. Next read/retry resolves the
   exact same opId. Never infer deletion or success from a network error.
   A confirmed conflict, stale generation, tombstone, insufficient capacity,
   or unknown/inconsistent ancestry blocks the head of
   the queue. Retain all subsequent drafts. No auto-skip, auto-rebase,
   tombstone clearing or queue destruction. Conflict resolution requires a
   new explicit user decision and new operation if necessary, against a
   freshly authenticated confirmed base. That workflow is not implemented
   by this prototype.
5. Continue strictly FIFO until empty. Resuming normal confirmed publication
   and consuming GAS's older queue must be coordinated by the distributor;
   admit new competing confirmed mutations only under the single-writer
   policy and CAS, or hold them until replay completes. This avoids silently
   reordering offline requests against new online actions.

## Durable ledger and authority separation (future implementation)

GAS pending acceptance is not a second confirmed writer. Legacy fallback
APIs remain unchanged in this PR. During future cutover, the owner-controlled
fence and server-only internal credentials from the phase 2/3 contracts
must be in force: disable all old direct confirmed mutation routes,
including implicit history_put/fallback/restore, while allowing only the
new scoped pending-intent acceptance route for authorized users. Never
switch write authority based on HTTP timeout or network partition. Only the
distributor can accept a journal commit, even during recovery.

Persist pending intents in private immutable blobs/ledger manifests, separate
from the immutable confirmed journal manifest; publish the pending manifest
via one small pointer property under ScriptLock plus expected queue revision.
An ambiguous setProperty response requires readback; never return pending
acceptance before proof of durable ledger commit. Refuse while generation
changes, ledger/head integrity fails, quota prevents durable acceptance or
the lock cannot be obtained. Keep durable retry metadata and prevent
unbounded pending storage/receipt growth; no destructive automatic cleanup.
The confirmed projection and pending reference must each be verified; never
overwrite confirmed data from a preview. The projection adapter can advance
the confirmed cache only from the authenticated distributor/high-water
chain. This prototype has no actual auth, lock, private file persistence,
timeout timer, automatic retry, user conflict UI, SSE or active fallback.
These remain separate adapter work and real staging acceptance criteria.

The production cutover must test publisher timeout before and after durable
commit, GAS projection lag, queued delete followed by edit, two clients
submitting simultaneously, duplicate on both sides, full capacity, stale
generation and conflicting changes, recovery with new online requests,
and app/server restart without dropping drafts. No production data or
shared staging writes are used by this prototype.
