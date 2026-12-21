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
