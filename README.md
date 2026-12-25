# whiteboard-gas — 通話ホワイトボード（保存側・最小試作）

Google Driveの専用ファイル `API/whiteboard/board.json` を読み書きする
Apps Scriptです。表示側は
[whiteboard](https://github.com/freddiefujiwara/whiteboard) です。

**閲覧には認証がないため、この版にはダミー情報だけを置いてください。**
仕事や通話の実データを入れる本番には認証を追加します。書き込みキーは
スクリプトプロパティと権限のある呼び出し側だけで管理し、
フロント・公開ファイル・URL・チャットには入れません。

## API

- GET `/exec?after=<前回のrev>` → `{ok,rev,board}`。
  同じ版なら `{ok,rev,unchanged:true}` のみで、ファイル本文を読みません。
- POST `/exec` → JSON本文 `{key,rev,board}`。
  `rev` は先に行ったGETで受け取ったものです。更新競合はエラーになります。
  タイムアウト時に自動再送せず、GETで版を確認してください。
- `board.json` の形式は `{schema:1,demo:true,objects:[...]}`。
  固定座標1200×675で `rect/text/line/image` に対応し、外部画像URLは
  受け付けません。

## セットアップ

1. Google Driveの `API/whiteboard/` フォルダ内に、スタンドアロン
   Apps Scriptプロジェクト `whiteboard-gas` を作り、`Code.js` の内容を
   `Code.gs` へ、`appsscript.json` をマニフェストへ配置します。
2. スクリプトプロパティ `BOARD_JSON_FILE_ID`（ダミーJSONのファイルID）、
   `SYNTHETIC_DEMO_ENABLED=true`、`BOARD_WRITE_KEY`（十分長い秘密値）を
   設定します。書き込みキーの値はリポジトリに書きません。
3. ダミー専用の新規デプロイで、実行ユーザー「自分」、アクセスできる
   ユーザー「全員（匿名を含む）」として公開します。組織の設定が
   匿名アクセスを許可しない場合は、公開範囲を変更せず認証を追加してください。
4. 新規GASで正しく読めること、キーなしの書き込みが拒否されることを
   確認します。

Googleスライド連携、PNG生成、閲覧ログインは試作の対象外です。

## テスト

```sh
npm test
```

GASとDriveを模擬し、変更なし、書き込み許可・競合、外部画像の拒否を
確認します。実際のGASへのデプロイは、現段階ではApps Scriptエディタから
手動で行います。

### Optional viewer timing log
Set script properties `BOARD_TIMING_LOG_SHEET_ID` to an owner-only Sheet and
`BOARD_TIMING_KEY` to a separate random string of at least 32 URL-safe characters.
Never use the board write key. Reauthorize the deployment for the Sheets scope
before testing. Open the viewer with `#measure=KEY` for an opt-in measurement
session. Do not publish that link; the fragment is consumed by the viewer and
the key kept only in that tab's memory. An already open viewer sends a sample
only when a new board revision is drawn. Check the private `render_timing` tab
for one row per revision. Times are UTC ISO strings; request, receive and draw
timestamps come from the viewer device, so Drive-to-viewer differences can
include clock skew. The log contains no board contents, browser identity or URL.

## 資料の向き

ボードJSONの `orientation` は任意です。`landscape`（1200×675）または `portrait`（675×1200）を指定できます。未指定は従来の横長として扱い、保存・読み戻し・履歴の再投稿では指定された向きを保持します。認証・リビジョン制御は変更しません。


## Shared history (authenticated, separate from live board)

History requires the existing 32+ character `VIEW_TOKEN`; there is no public history GET. Stored files stay in an app-created private Drive folder. The index retains 20 entries ordered by the original revision. An entry's `id` is its stable URL reference, initially the SHA-256 of the validated Board JSON. After an in-place edit, `contentId` is the SHA-256 of the current validated JSON. Verify a read against `contentId ?? id`. Existing entries need no migration. Neither `history_put` nor an in-place edit writes the live board, SSE, fallback queue, or `board_meta`.

- `history_list`: `{action, token}` → `{ok, entries:[{id,rev}]}`
- `history_get`: `{action, token, id, edit?:true}` → `{ok, entry:{id,rev,board,contentId?}, editable?:true}`. `editable` is returned only when requested on an existing, readable snapshot.
- `history_update`: `{action, token, id, expectedContentId, board}` → `{ok, entry:{id,rev,inserted?,contentId?}}`. Saves the existing entry in place. A stale digest returns `history conflict`; an identical retry is safe. New JSON is saved privately before the index switches; the old file then goes to Trash. `BOARD_WRITE_KEY` and `MAGIC_TOKEN` are not accepted for updates. Do not reuse an edited entry's original digest to insert another copy under its occupied URL.
- Readers that assume `id === SHA256(board)` must support `contentId` before reading edited snapshots. History edits are available to authenticated viewers without an additional rollout setting. Rolling GAS back to code without `contentId` support after the first edit will make edited records unreadable. Unedited records are unaffected.
- `history_put`: `{action, token, rev, board}` → `{ok, retained, entry:{id,rev}}`
- `history_prepare_edit`: distributor-only workflow, `{action, token, id, expectedContentId, rev, board}` → `{ok,retained:true,entry:{id,rev,contentId?}}`. The distributor verifies that this is the unchanged live figure before sending it. Both digests must equal the SHA-256 of the validated original board. Under the script lock, the same authenticated history access and tombstone rules apply, and a new entry is admitted only if a free slot exists. Existing snapshots remain unchanged, even when the archive is full. A new entry at capacity returns `history capacity` without creating or evicting any files; a tombstone returns `history deleted`. This action is separate from ordinary retention/rotation so older GAS deployments fail closed. The subsequent edit still uses `history_update` and CAS.
- Explicit recovery of a tombstoned current live figure uses two separate actions. `history_restore_info` with `{action,token,key,id}` only returns the current tombstone generation and never writes; the distributor verifies current live identity and asks the owner to confirm. Then `history_restore_live` with `{action,token,key,id,expectedContentId,rev,board,expectedTombstone}` admits only the unchanged original if the exact generation is still tombstoned and capacity is available. It atomically installs the original and clears its marker without evicting other entries. A newer deletion or an already restored/missing marker returns `history restore changed`; full capacity returns `history capacity`. Deletion retries retain the same generation; any new deletion after restoration uses a fresh UUID. Legacy markers of `1` are accepted. Ordinary archive synchronization and editing never clear tombstones. Both recovery actions require the authenticated view token **and** a private key matching the distributor's existing write-key. Configure the GAS Script Property `HISTORY_RESTORE_KEY` to that private value if it differs from the normal GAS posting key. Use `BOARD_WRITE_KEY` only if `HISTORY_RESTORE_KEY` is absent (backward compatibility). An explicit but empty, short, incorrect or unsafe recovery key never falls back. The recovery key must be at least 32 characters and distinct from `VIEW_TOKEN` and `MAGIC_TOKEN`; it must never be sent to browsers or included in magic links. Do not change `BOARD_WRITE_KEY`, `VIEW_TOKEN`, or `MAGIC_TOKEN` to enable recovery. Other APIs do not accept the dedicated recovery key.

## 鍵画面の Google 認証

表示・投稿・鍵は同じ Google ログインと、同じ許可リスト（スクリプトプロパティ `OWNER_EMAILS`）を使います。個人アカウントも会社アカウントも、許可リストに入っていれば同じ形で鍵を管理できます。別管理の判定はありません。`auth` (`sessionVersion: 1`) で Google ID トークンを検証し、固定30日間のアプリセッションを発行します。共有リンクだけでは鍵を管理できません。鍵の操作には `sessionToken`、ログアウトには `logout_session` を使います。

鍵画面そのものは GAS から配信します（`doGet` の `?page=magic`）。Pages 側の `/whiteboard/magic/` は、表示・投稿と共有しているログインセッションをフラグメントで渡して GAS の鍵画面へ移るだけなので、再ログインなしでシームレスに入れます。

新しい設定・登録や OAuth 同意は不要です。セッションのハッシュと期限・権限をアプリ内部で保存し、期限切れの記録は次のログインやログアウトで整理します。Google の ID トークンやセッションの生値は保存・記録しません。共有リンクと既存の配信用資格情報は従来どおりです。

先に GAS をデプロイし、次に Pages をデプロイします。更新前の Pages に限り有効な Google ID トークンを直接確認する従来APIも使えますが、旧独自管理者トークンは受け付けません。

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
The existing deployed legacy API above remains unchanged.
