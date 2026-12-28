# whiteboard-gas — ホワイトボード

表示側は [whiteboard](https://github.com/freddiefujiwara/whiteboard) です。
現在の保存・編集・削除は、統一ジャーナルと配信サーバーで扱います。
以前のGAS書き込み形式は、旧設定や鍵が残っていても受け付けません。
以前のデータやURLは書き換えず、必要な読み取り互換経路だけを維持します。
通常の運用では統一方式の `transport_mode` とジャーナルAPIを使ってください。

```sh
npm test
npm run coverage
```

### Local rendering measurements
The viewer measures draw/receive timing only in its browser/test process.
The former `render_timing` action is retired and rejects all requests; no
Spreadsheet scope or runtime log write is needed. Existing logs are retained.
Remove the obsolete timing properties only after the viewer and GAS changes
are deployed, and do not delete the spreadsheet.

## 資料の向き

ボードJSONの `orientation` は任意です。`landscape`（1200×675）または `portrait`（675×1200）を指定できます。未指定は従来の横長として扱い、保存・読み戻し・履歴の再投稿では指定された向きを保持します。認証・リビジョン制御は変更しません。


## 旧クライアントの読み取り互換

- `read`、`read_view`、`history_list`、`history_get`、`fallback_get` の認証と、統一切替後の確定データへの読み取り投影を維持します。`REQUIRE_LOGIN` および旧管理ページの既存の拒否動作は変えません。
- 履歴URLの安定IDは変えません。編集済みの図は `contentId ?? id` で内容を確認します。旧APIでは編集可能とは表示しません。
- 旧GASの書き込み・履歴操作・保留操作（生の `{key,rev,board}`、`write_view`、`history_put`、`history_update`、`history_delete`、`history_prepare_edit`、`history_restore_info`、`history_restore_live`、`insert_history`、`publish_fallback`、`fallback_ack`）は常に `legacy writer fenced` です。
- 旧ファイル、プロパティ、保留マーカーは移行確認のため残します。切替時に保留が空であることの確認も変えません。

## 鍵画面の Google 認証

表示・投稿・鍵は同じ Google ログインと、同じ許可リスト（スクリプトプロパティ `OWNER_EMAILS`）を使います。個人アカウントも会社アカウントも、許可リストに入っていれば同じ形で鍵を管理できます。別管理の判定はありません。`auth` (`sessionVersion: 1`) で Google ID トークンを検証し、固定30日間のアプリセッションを発行します。共有リンクだけでは鍵を管理できません。鍵の操作には `sessionToken`、ログアウトには `logout_session` を使います。

鍵画面は表示・投稿と同じ Pages の `/whiteboard/magic/` から配信します。画面内の管理操作は従来どおり GAS の認証済み `magic_admin_status`、`magic_admin_issue`、`magic_admin_rotate`、`magic_admin_revoke` API を使います。旧 GAS の `doGet?page=magic` は廃止済みで、JSON の `not found` を返します。

Google ID トークンは Google の公開鍵でローカル検証します（RS256、`tokeninfo` は呼びません。旧クライアント向けの `auth` も同じ検証です）。鍵はスクリプトプロパティ `GOOGLE_JWKS_JSON`、埋め込み公開鍵スナップショット（2026-12-28）、CacheService の順に探し、未知の `kid`（鍵ローテーション）のときだけ JWKS を1回取得して `GOOGLE_JWKS_JSON` へ保存します。取得に失敗したら認証は失敗側に倒れるため、既知の鍵では UrlFetch 上限枯渇中でもログインできます。`GOOGLE_JWKS_JSON` はアプリが管理するので、手動の投入は不要です。`authorize()` は `appsscript.json` の `script.external_request` 権限を付与するためにエディタから手動実行する関数で、資格情報を送らずに Google の公開 JWKS を取得します。

新しい設定・登録や OAuth 同意は不要です。セッションのハッシュと期限・権限をアプリ内部で保存し、期限切れの記録は次のログインやログアウトで整理します。Google の ID トークンやセッションの生値は保存・記録しません。共有リンクと既存の配信用資格情報は従来どおりです。

旧 GAS 鍵画面の削除は、同一 origin の鍵画面を提供する Pages のデプロイ確認後に行います。以前の Pages 用に有効な Google ID トークンを直接確認する従来APIは引き続き利用できますが、旧独自管理者トークンは受け付けません。

`JwtLibrary.js` は `npm ci && npm run build:gas` で再生成する配布用ファイルです。依存のライセンスは `LICENSE.node-forge` にあります。同梱するため、既存の GitHub Actions はマージ後に自動デプロイできます。手動の `clasp push` の前にも再生成とテストを実行してください。

### Unified record journal (local prototype)
Phase 2 of the proposed unified live/history storage is a non-deployed
reference model in [prototype/unified-journal.mjs](prototype/unified-journal.mjs).
See the [storage contract and cutover guardrails](prototype/UNIFIED-JOURNAL.md).
Run `node --test test/unified-journal.test.mjs` for synthetic tests.
No production/staging API, deployment behavior, or script property changes
are introduced.

### Unified journal pending fallback (local prototype)
The [pending fallback contract](prototype/PENDING-FALLBACK.md) extends the
proposed unified journal with offline publish/edit/delete intent acceptance
without giving GAS confirmed write authority.
Run `node --test test/pending-fallback.test.mjs` for synthetic checks.
The prototype is excluded from Apps Script deployment; no current API changes.

The revised prototype defines latest exclusively as the chronological
history tail (null if empty); it never persists a separate latest/live ID.
New publication/insertion appends, editing preserves order and deleting
derives latest again. Display selection is separate ephemeral viewer state.
The compatibility read API above remains unchanged. Legacy mutations are permanently fenced.

## Unified journal adapter (isolated staging opt-in only)

**Disabled by default. Do not enable on production.** This actual Apps Script
adapter is an isolated staging capability; it does not migrate, copy or
overwrite existing live/history data. Compatibility reads remain available
when disabled. See [unified storage contract](prototype/UNIFIED-JOURNAL.md)
and [pending fallback contract](prototype/PENDING-FALLBACK.md).

The owner must explicitly configure all of these **in a dedicated staging
Apps Script project only** (no values are provided by this repository):

- `UNIFIED_JOURNAL_ENABLED=true`, `UNIFIED_JOURNAL_ENV=staging`
- `UNIFIED_JOURNAL_STAGING_SCRIPT_ID`: exact current ScriptApp script ID
- `UNIFIED_JOURNAL_GENERATION`: 64 lowercase hex, provisioned by the owner
- `UNIFIED_JOURNAL_KEY`: at least 32 characters, distinct from existing
  viewer/write/magic/restore/timing keys; server-only, never in browser/URL/log
- `UNIFIED_JOURNAL_FOLDER_ID`: owner-private dedicated new folder, distinct
  from the legacy history folder and board file

The active staging fence refuses **all legacy board mutation routes**,
including key-authenticated legacy publication, write_view, history_put,
history_update, history_delete, insert_history, history_restore_live,
publish_fallback and fallback_ack. Legacy read-only routes are a baseline
for comparison, not unified state; callers must use the new journal reads.
No existing API or property is altered when the stage fence is off or
the current script ID does not match. Do not share the stage credentials
with production. This stage enablement is not a production cutover or a
replacement for distributor-side fencing, verified migration approval, and
an external high-water anchor.

All requests POST JSON using existing doPost size limit and config gate.
Each request includes `generation`; internal actions also require `key`.
Before opening the durable distributor writer, generate and persist its private
owner UUID in the local durable directory, then acquire the generation-scoped
GAS claim. Do not copy the owner identity to an independent directory/process.
The only viewer actions use the existing authenticated view `token`, not
the private key. Authentication/fence is rechecked under ScriptLock.

| Action | Payload fields | Response |
|---|---|---|
| journal_claim | owner (durable private UUID) | {ok,generation,claimedOwner,duplicate}; same owner exact retry safe, different owner rejected |
| journal_release | owner, expectedSeq, expectedDigest | {ok,generation,claimedOwner:null,duplicate}; clean settled release only |
| journal_init | owner, snapshot: {generation,records,tombstones,complete:true} | confirmed journal, FIFO, revision; explicit synthetic initialization only, exact repeat safe, different initialization refused |
| journal_read | optional owner | {ok,generation,claimed,claimedOwner,authority:"distributor",mode:"staging-isolated",confirmed,revision,pending,pendingCount,blocked,latestId,preview} |
| journal_project | owner, op, receipt, digest | {ok,duplicate,generation,receipt,digest,confirmed,revision,pendingCount}; digest is original committed op's digest, even on duplicate |
| journal_pending_read | token | same display fields as journal_read without private FIFO requests |
| journal_pending_accept | token, op, expectedRevision | {ok,generation,pending,duplicate,confirmed,latestId,revision,pendingCount,blocked,preview}; already confirmed exact retry includes receipt/digest |

The distributor is the only confirmed writer. A separate single Script
Property `UNIFIED_JOURNAL_CLAIM` records the active generation and owner UUID
under the same ScriptLock, with exact readback before claim acknowledgment.
A second distinct owner cannot claim even with the same internal key and
generation. Read is key-authorized for preflight, but `claimedOwner` is only
returned if the caller supplies the matching owner; otherwise null, with
`claimed` indicating an active claim. Viewer reads never expose claim IDs.
Claim identity is not a replacement for the dedicated key or an external
trusted high-water anchor. Local exclusive lock plus the verified durable
manifest are required before same-owner restart; a different directory
must not reuse a claimed identity. No timeout, TTL, automatic stale takeover
or implicit recovery of a missing/corrupt claim with existing manifest.

Clean release requires the claimant's exact current confirmed sequence/digest
and zero GAS pending intents. The distributor must separately stop
admission, drain its own durable outbox, verify its local durable head
against GAS, and explicitly release. GAS cannot independently verify local
outbox emptiness. Release records the exact checkpoint; a subsequent new
owner may claim only if that confirmed checkpoint is unchanged. Pending
intents may be accepted while released and transferred via FIFO recovery.
An uninitialized, crashed or ambiguous writer is not automatically
released; operator recovery requires proof of prior owner termination and
verified local journal/outbox/anchor before any explicit fence change.
Old release retries cannot release a different active owner.

After claim, the distributor first durably accepts an
operation, then sends the original operation, receipt and resulting digest
to GAS in order. GAS verifies the exact transition against its confirmed
projection. A duplicate returns the original saved digest and receipt, not
the latest digest. Pending acceptance commits only a private FIFO intent;
it never modifies the confirmed journal. The preview contains chronological
records and derived latestId, plus provisional expectedSeq/expectedDigest
for a subsequent queued operation. This preview is not an authoritative
envelope. Recovery reads FIFO, applies exact original opId/CAS at the
distributor in order, and projects accepted operations. A confirmed
projection settles the exact pending head if it has the matching receipt;
a duplicate projection may settle an already accepted head. Conflicts keep
the entire queue/drafts; no automatic rebase, skip or resurrection.

A full immutable manifest contains the complete confirmed history, permanent
tombstones, journal receipts, original committed operation digests and
pending ledger. There is no stored latest ID or shared display selection:
latest is always the retained chronological tail or null. Under ScriptLock
create a private immutable file, verify its parent, privacy, name and exact
readback, then replace **one** small Script Property reference
`UNIFIED_JOURNAL_POINTER` and compare exact readback. An ambiguous write
response does not count as success until this check. Prior files and
unconfirmed candidate files are never automatically trashed. Read validates
the private folder/file, pointer generation/revision, manifest digest,
canonical board hashes, projection receipt sequence and ledger. The manifest
is bounded at 8 MiB of serialized characters and the pending FIFO at 100;
capacity/size/lock/quota/integrity failures stop safely and do not silently
delete data. The existing 220,000-character POST bound means large real
migration initializers require separate reviewed import protocol. Production
quota, orphan cleanup, receipt compaction, external anchor, and true
Apps Script failure/restart semantics remain real staging acceptance
criteria; a VM test is not proof of GAS transactional durability.

`UnifiedJournal.js` is generated from the reviewed prototype models with
only GAS-compatible hashing/JSON clone/runtime compatibility substitutions.
Run `npm run build:gas` and `npm test` / `npm run coverage`. Tests invoke
actual doPost against synthetic ScriptLock, Drive and Script Properties,
including ambiguous commit/claim/release failures, competing owner rejection,
private-file checks, 20-entry eviction
CAS, complete pending reconciliation, and legacy API fencing. No actual
Apps Script project, credentials or shared staging/live data are used.

### Isolated staging: resumable, chunked journal bootstrap

The existing `journal_init` remains available for small snapshots. To import a
larger **synthetic** snapshot into a fresh, private, fenced staging journal,
use these calls in order (all POST, with the dedicated `generation`, `key`
and already claimed `owner`):

1. `journal_bootstrap_begin` with `expectedDigest` (the canonical genesis
   envelope digest), `totalChunks`, `totalChars` (JS string length of
   `JSON.stringify(snapshot)`). The snapshot is the same exact schema as
   `journal_init`: generation, complete=true, ordered records and tombstones.
2. `journal_bootstrap_chunk` with `expectedDigest`, zero-based `index` and
   `data` (a nonempty substring, maximum 60,000 UTF-16 code units, never split
   a surrogate pair). Keep the whole JSON request under the existing 220,000
   character limit. At most 256 chunks and 8 MiB characters total; the
   canonical manifest has its separate existing 8 MiB ceiling.
3. `journal_bootstrap_seal` with `expectedDigest`. Only after complete
   verification and atomic canonical pointer readback does the journal
   become visible. The response is the same as `journal_init`.

Begin/chunk return `ok,generation,expectedDigest,nextIndex,receivedChars,
duplicate,sealed`. Resume by starting with the same begin metadata, then
replay all already accepted chunks with identical data to verify the
durable prefix before sending new chunks. Replaying an identical earlier
chunk returns duplicate=true with unchanged progress. Missing/out-of-order
chunks, conflicts, bad digest, different owner and unauthorized calls fail
closed. If begin returns sealed=true, repeat seal and verify the canonical
genesis digest; do not resend chunks. Seal is idempotent for that genesis.
Ordinary init cannot bypass an incomplete reservation. The existing
canonical journal/pending/read state is untouched before seal, and this
does not activate production or change the existing stage configuration.

Chunks and the immutable upload index are stored privately in the dedicated
stage folder. Only a small index pointer is written in Script Properties;
the new `UNIFIED_JOURNAL_BOOTSTRAP` property is managed by this implementation,
not a setting to configure by hand. The ScriptLock protects reservation,
ordering, owner/fence verification and commit. Uncertain writes are checked
by exact pointer readback. Candidates and previous references are not
deleted automatically. A different snapshot cannot replace a reserved one;
operator-led recovery/garbage collection is separate, must examine durable
references and claims, and is not authorized by an upload failure alone.

### Executable cutover rehearsal (fresh private staging only)

This is an opt-in **isolated staging** runtime, not production authorization.
All three rehearsal properties absent preserves existing legacy and normal
staging behavior. Explicit configuration that is incomplete, mismatched or
corrupted fails closed. The existing stage script ID fence, separate internal
key, private folder and generation remain required. Do not set these properties
on existing production or an already initialized ordinary stage.

The management-only `UNIFIED_CUTOVER_PROOF` Script Property is an immutable
synthetic fixture (never a client-provided request body), with these exact
fields:

- `generation`, `owner` (UUID), `legacyRevisionBase` (positive integer below
  the 13-digit ceiling), `stableIdAware:true`, and `writerDirectoryDigest`
  (SHA-256 UTF-8 of JSON.stringify({generation,owner,directory}), where
  directory is the canonical absolute path). The same-host distributor must
  verify this binding; GAS cannot attest local filesystem ownership.
- `captures`: two complete captures, each exactly
  `{complete:true,legacyDigest,canonicalDigest}`, matching both digests.
- `externalCheckpoint` and `distributorCheckpoint`: matching exact
  `{generation,owner,seq:0,digest}`, where digest is the canonical genesis.
- `queues`: exact zero counters `inFlight,legacyOutbox,gasPending,deviceDrafts,
  unifiedPending`.
- All ten boolean flags true: `privateStorage,separateStorage,separateKey,
  legacyIngressClosed,legacyWriterStopped,mutationFenceInstalled,
  oldDeploymentsFenced,completeTombstones,completeQueues,completeDeviceDrafts`.

Set `UNIFIED_CUTOVER_REHEARSAL=true` only in that fresh synthetic stage.
Configuration applies a legacy mutation fence immediately. Keep the normal
stage gate and private storage. The exact proof owner preclaims with
`journal_claim`; no other owner is accepted. With the dedicated journal key,
generation and owner, `journal_cutover_read` returns the phase, proofDigest,
genesis/legacy capture digest, owner, generation, revision base, writer
directory digest, all ten
flags, five queue counters and both checkpoints. Its mode (also returned by journal read/init/seal) is
`staging-cutover-rehearsal`, and **activationAllowed is always false** for
production purposes.

`journal_cutover_transition` takes
`{expectedPhase,targetPhase,expectedProofDigest}` in addition to that internal
authentication. Under ScriptLock, it persists an exact CAS phase progression
legacy → prepared → fenced → active. Exact transition retries are safe;
skipping/rewinding phases, changing proof/owner/generation, missing state after
bootstrap, unsettled legacy GAS pending and conflicting genesis are rejected.
In fenced phase, bootstrap (single or chunked) must match the configured
genesis. No project or viewer fallback intent before active. Actual activation
requires a matching verified seq0 manifest, confirmed empty pending queue
and exact owner and proof. Release is not supported in a rehearsal; owner
loss is an operator recovery, never automatic transfer.

Once active, existing authenticated `read`, `read_view`, `history_list`,
`history_get`, `fallback_get`, and permitted anonymous GET are routed under
ScriptLock to the **confirmed** journal only. Read authorization is rechecked
after lock acquisition. The proof certifies reader capability; requests cannot
assert it themselves. Stable IDs and the derived tail/empty state are
preserved, legacy editable capability is not advertised, provisional pending
content is never shown as confirmed, and fallback_get reports no legacy
pending item. Corrupt/missing active claim, proof or manifest does not fall
back to old figures. Legacy mutation calls are fenced before and after lock,
while new canonical writer/fallback calls remain authority-checked.

Production remains deliberately unsupported by this change. The synthetic
proof is not trustworthy evidence of real operator approval, stopped old
deployments, zero in-flight/device drafts, complete tombstones or a private
external high-water witness. Actual production wiring needs a trusted
management attestation source, independent rollback-resistant checkpoint
including distributor operations not yet projected to GAS, compatible
readers, fully fenced old ingress/deployments, verified migration capture,
and separate explicit operational approval. Script Properties are trusted
operator-controlled storage, not an anti-rollback mechanism: manual removal or
replacement of all rehearsal state is outside the protocol. Preserve the
manifest, phase and claim; no implicit recovery or garbage collection.

### Transport mode discovery and production witness admission gate

The new authenticated POST `{action:"transport_mode",token:viewToken}`
returns exactly `{ok:true,mode,generation,scope}`. Mode is `legacy`,
`unified` or `frozen`. Generation is a 64-hex value only for unified,
otherwise null. Scope is the owner-provisioned, opaque 64-hex
`TRANSPORT_SCOPE` Script Property: it identifies the board's shared viewer
role, **not an individual user or device**, and must match the distributor's
configured scope. It does not change when the view token is rotated.
Missing or malformed scope gives an explicit error on this new RPC only;
existing legacy clients and auth/magic APIs are unaffected. Set the same
scope on GAS and distributor, deploy both mode-discovery implementations
first, and only then deploy the mode-aware frontend. The new frontend must
stop on missing, contradictory or unauthorized mode responses, not infer
legacy or fallback on error.

Normal legacy is reported explicitly when no cutover/production gate is
configured. The existing isolated stage can report unified only with a
verified journal and owner claim; isolated rehearsal requires active phase
and exact proof/authority. Missing state, corrupt configuration or explicit
production admission configuration reports frozen. Old canonical journal
RPCs still require their exact configured generation; no browser receives
internal keys. Legacy reads and mutations are refused while the production
gate is configured; existing board/auth configuration is not migrated.

**This release does not activate production, even after a valid witness
signature.** It implements the actual authenticated verifier and one-use
challenge CAS; the independently durable commit/high-water witness protocol
and real operator proof remain mandatory before enabling production writer,
projection or fallback. Do not set any production-gate property on the
current running production board for a test: explicit presence will freeze
legacy board reads/writes. Use synthetic VM tests only unless separate
operational authorization establishes a dedicated isolated environment.

The future owner-managed production admission properties are:

- `UNIFIED_PRODUCTION_GATE=true`, `UNIFIED_JOURNAL_ENV=production`,
  `UNIFIED_JOURNAL_ENABLED=true`, and the exact
  `UNIFIED_PRODUCTION_SCRIPT_ID`; no rehearsal properties.
- `UNIFIED_PRODUCTION_KEY`: separate internal management key (not viewer,
  magic, posting, restore, timing or journal key).
- `TRANSPORT_SCOPE`, `UNIFIED_JOURNAL_GENERATION`, and
  `UNIFIED_PRODUCTION_EXPECTED`: exact JSON identity
  `{scope,generation,owner,hostDigest,writerDirectoryDigest,proofDigest,
  legacyCaptureDigest,genesisDigest,legacyRevisionBase,phase,checkpoint}`.
  Owner is UUID; IDs/digests are 64 hex; phase fenced or active;
  checkpoint is exact `{seq,digest}` (fenced must be genesis seq0).
- `UNIFIED_PRODUCTION_WITNESS_JWK`: independently provisioned public RSA
  JWK, exact `{e,kty,n}`, exponent AQAB, 2048–4096-bit modulus, canonical
  base64url. The key ID is SHA256 UTF-8 JSON.stringify({e,kty:"RSA",n}).
  Neither a request nor a signed response may select a new trust key.

The management-only requests `journal_production_challenge` and
`journal_production_admission` require the separate key, exact owner and
generation. Challenge generates a durable, expiring nonce (one challenge
at a time per script), bound to expected identity, pinned key, management
key and script ID. Admission includes `attestation`, a compact RS256 JWS.
The protected header is exactly
`{alg:"RS256",typ:"whiteboard-witness+jws",kid}`; payload is the exact
expected identity fields plus `version:1,purpose:"cutover-admission",
audience:"whiteboard-production",nonce,iat,exp` (epoch milliseconds), nine
true flags `legacyIngressClosed,legacyWriterStopped,mutationFenceInstalled,
oldDeploymentsFenced,completeTombstones,completeQueues,completeDeviceDrafts,exclusiveOwner,independentHighWater`,
and the five exact zero queue counters listed in rehearsal above. Header/payload must be canonical JSON with canonical base64url segments. The verifier
requires a matching nonce, 60-second maximum signed lifetime, expiry after
now, issued-at freshness, exact signed identity/checkpoint, actual empty
legacy GAS pending and a valid signature under the pinned key. It consumes
the nonce under ScriptLock and verifies the write by exact readback; replay,
changed config, mismatched key/owner/checkpoint, absent/malformed signature,
expired challenge and ambiguous unconfirmed write do not authorize anything.
A success is `{ok:true,verified:true,mode:"frozen",activationAllowed:false,
generation,owner,checkpoint}`: it is a verification result, not permission
to serve canonical writes. On lost response, use a fresh challenge.

### Synthetic witnessed GAS projection (local VM only)

The optional projection witness boundary is only executable in the synthetic
VM whose fake Script ID is exactly `synthetic-stage`; it cannot run on an
actual Apps Script project. It requires the existing private isolated-stage
fence and a fresh owner/genesis-bound fixture, with:

- `UNIFIED_PROJECTION_WITNESS_TEST=true`
- `UNIFIED_PROJECTION_WITNESS_IDENTITY`: exact
  `{scope,generation,owner,hostDigest,writerDirectoryDigest,proofDigest}`,
  matching configured TRANSPORT_SCOPE, generation and claimed owner.
- `UNIFIED_PROJECTION_WITNESS_JWK`: the independently pinned RSA public key
  (same exact pin/canonical format as production admission).
- `UNIFIED_PROJECTION_WITNESS_GENESIS`: the expected canonical genesis digest.

Before claiming, the distributor must use authenticated read-only
`journal_projection_probe` (generation, internal key, exact owner). Only
a complete private dedicated fixture returns
`{ok:true,mode:"staging-synthetic-witnessed",generation,owner,genesisDigest}`;
ordinary or inconsistent endpoints cannot create a claim through this call.

An internal immutable `UNIFIED_PROJECTION_WITNESS_BINDING` is verified and
persisted before the owner claim, binding this identity, genesis, key, private
folder and synthetic script. An already initialized ordinary stage cannot be
adopted, a different owner cannot claim, malformed or removed settings fail
closed, and witness mode never falls back to ordinary staging. Journal
read/init/seal advertise `staging-synthetic-witnessed`; legacy staging's
existing mode and projection requests are unchanged if all witness properties
are absent. The ordinary staging/rehearsal/production routes are separate.
Production activation remains refused, and no production setting is
introduced by this synthetic-only fixture.

The internal `journal_projection_challenge` request takes the usual
generation, key, exact owner, and `op,receipt,digest`. Under ScriptLock the
actual canonical model is applied against the current confirmed manifest;
its receipt and checkpoint are verified, and the original predecessor
checkpoint is derived from the accepted chain (including for exact
duplicates). Only then does it issue and persist a fresh nonce, returning
`{ok:true,nonce,issuedAt,previous,checkpoint,opId}`. Checkpoints are exact
`{seq,digest}`, with checkpoint.seq = previous.seq + 1.

An independent witness must durably retain its accepted CAS rows and perform
a **read-only membership check** for the requested original row, even when
its current high-water is further ahead. Its `attest_projection` response
is a compact RS256 JWS with the same protected header/pinned key and canonical
encoding as production admission, and payload exactly:

`{version:1,purpose:"projection",audience:"whiteboard-production",
nonce,iat,exp,scope,generation,owner,hostDigest,writerDirectoryDigest,proofDigest,
previous,checkpoint,opId}`.

The request `journal_project` carries the original op, receipt, digest and
this fresh `attestation`. GAS checks canonical signature, freshness,
identity, challenge row, current model/CAS, exact receipt and original
checkpoint under the same ScriptLock. It consumes the one-use nonce by
exact durable write readback **before** committing the confirmed manifest
pointer. Missing/changed/expired proof, competing op or unconfirmed nonce
consumption leave confirmed head unchanged. A nonce consumed before a
failed manifest commit is deliberately not reusable: obtain a new GAS
challenge and fresh witness membership proof for the same operation. A
post-commit lost response is recovered by an exact duplicate with a fresh
challenge; the canonical receipt prevents a second head advance. Pending
fallback intent remains provisional until this witnessed projection succeeds.

The synthetic fixture tests actual GAS doPost and generated RSA verifier,
with local signing keys and in-memory Apps Script services only. A valid
signature proves possession of the pinned key, not that a real independent
witness has durable membership records; the independent witness service
and true production admission/high-water operations are separately required.
Do not configure these test properties on a real project.

### Two-system asynchronous production admission

The production CI must update the existing deployment ID; creating a new URL invalidates the pinned production identity. CI fails before pushing if its existing deployment ID is unset.

The optional `production-two-system` path is off by default. It uses the
existing distributor and GAS only, after an operator-approved migration.
`UNIFIED_TWO_SYSTEM_PRODUCTION=true`, `UNIFIED_TWO_SYSTEM_SCRIPT_ID`,
`UNIFIED_TWO_SYSTEM_DEPLOYMENT_ID`, `UNIFIED_JOURNAL_ENV=production`,
`UNIFIED_JOURNAL_ENABLED=true` and the existing private journal folder/key,
transport scope, generation and complete phase proof must all agree.
The actual `ScriptApp.getScriptId()` and deployed `getService().getUrl()`
are checked, with no fallback to another stage or witness configuration.
A partial new configuration freezes rather than enabling legacy writes.
The old witness and staging configuration are mutually exclusive with this
production path. The phase proof is `policy: "two-system-async"`, scope,
scriptId, deploymentId, gasCheckpoint and distributorCheckpoint, in addition
to the current complete capture/old writer fence/empty queue checks.
Before active, new fallback writes and old mutations are rejected. Active
reads use the exact unified state and old mutating APIs stay fenced.

This accepts the operational risk that a local disk loss/rollback before
GAS acknowledgement may lose an unreplicated edit. It does not add a witness
service or send any extra request on each commit. Existing stage and witness
paths retain their old behavior. Settings are **not** provisioned by this
code or CI. The operator must separately verify and disable all previously
deployed old write endpoints, actual backups, complete snapshots, and exact
local/GAS initial checkpoint before activating. Local tests use only the
VM and synthetic identities, not actual Apps Script deployment.

### Board JSON schema 2 compatibility

The GAS validator retains the original schema 1 implementation and JSON
property order so historical content IDs remain byte-identical. Schema 2
uses the canonical `board-json@1.0.1` validator, pinned as a build-time
development dependency and bundled by esbuild into `BoardJsonV2.js`. Apps
Script needs no npm runtime or network access for validation. The generated
file is included in the clasp upload allowlist and verified by `npm test`.

The schema 2 validator supports the same ellipse, polygon, animation and
embedded-image validation/canonicalization as the distribution server.
Authentication, transport mode, storage limits, stable history IDs, CAS,
witness checks and legacy writer fencing are unchanged. The actual initial
Faceboard idle fixture from Faceboard commit
`11b3f64093b703bec6df4a1b805517ca8feabf75` is covered by the tests; its
canonical content SHA-256 is
`aeeb05072d863f6663a522b940a871b7a87045a3d24e8e61fdde631933ccacdc`.

The dedicated development branch `dot/whiteboard-v2-schema` runs CI but
skips the staging deployment job; other branch and main deployment conditions
are unchanged. Deployment requires a separate operator decision.
