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

The `history_list`, `history_get`, and `history_put` POST actions require the existing 32+ character `VIEW_TOKEN`; no public GET exposes a history item. The API creates its own private Drive folder on the first accepted snapshot, with one JSON file per content ID (SHA-256 of the validated Board JSON). It checks private owner-only sharing before read/write. Never share that folder. The 20 newest distinct snapshots are indexed by revision; a duplicate does not move the original version to the front. Older indexed files are moved to Trash, not permanently deleted. URLs use the content ID, not the Drive file ID or a credential. This history API never changes the live board, SSE, or `board_meta`. Existing current-board endpoints remain temporarily for backwards compatibility; retire the old sync only after the new viewer and realtime server are deployed.

- `history_list`: `{action, token}` → `{ok, entries:[{id,rev}]}`
- `history_get`: `{action, token, id}` → `{ok, entry:{id,rev,board}}`
- `history_put`: `{action, token, rev, board}` → `{ok, retained, entry:{id,rev}}`

## 鍵画面の Google 認証

鍵専用のスクリプトプロパティは不要です。ウェブアプリは「次のユーザーとして実行: 自分」でデプロイしてください。Apps Script の実行アカウントと、Google が署名した ID トークンの確認済みメールアドレスを照合します。実行アカウントが拾えない場合は鍵管理だけを拒否します。共有リンク・閲覧・投稿の設定は変わりません。

管理 API は Google が署名した、クライアント ID と所有者が一致する期限内の ID トークンだけを受け付けます。以前の独自管理者トークンを発行・再発行・受け付けません。共有リンク・閲覧用のトークンは引き続き別物です。既存の公開デプロイが古い版を指していないことも切替時に確認してください。

`JwtLibrary.js` は `npm ci && npm run build:gas` で再生成する配布用ファイルです。依存のライセンスは `LICENSE.node-forge` にあります。同梱するため、既存の GitHub Actions はマージ後に自動デプロイできます。手動の `clasp push` の前にも再生成とテストを実行してください。
