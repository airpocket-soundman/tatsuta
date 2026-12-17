# Tatsuta xangi拡張モード 対応記録

実施日: 2026-12-17

## 結論

Tatsutaはxangiのmanaged-http拡張（schemaVersion 2）として、実際のxangi（`xangi-xangi-1`、v0.66.3-local）に登録して動作した。
従来の単体モード（3080）と3081 UIも壊れていない。

## 実装状況（コード変更なし）

リポジトリには拡張対応が実装済みだったため、今回のコード変更は無い。確認した内容は次のとおり。

| 項目 | 場所 | 内容 |
| --- | --- | --- |
| マニフェスト | `xangi-extension.json` | id `tatsuta`、`managed-http`、capability `tatsuta.workspace`、healthPath `/health`、UI path `/` |
| 起動入口 | `bin/tatsuta-extension` → `src/extension.ts` | `serve --workspace <絶対パス>` で起動 |
| 接続情報 | `src/extension.ts` | `XANGI_EXTENSION_AUTH_TOKEN` は必須（xangiからの要求のBearer検証に使用）。接続先は `XANGI_EXTENSION_HOST_URL`、無ければ `XANGI_URL` |
| ready通知 | 同上 | 127.0.0.1の空きポートで待ち受け、stdoutに `{"schemaVersion":2,"event":"ready",...}` を1行出力 |
| 終了 | 同上 | stdin終了・SIGTERM・SIGINTでPTY・HTTP・DBを閉じる |
| DB | 同上 | 既定は `<workspace>/.tatsuta/workers.sqlite`。`DB_PATH` で上書き可 |

`XANGI_EXTENSION_AUTH_TOKEN` はxangiからTatsutaへ来る要求の認証用で、Tatsutaがxangiを呼ぶ認証には使わない（xangi側docsの「拡張サービス用Bearerと本体API用認証は別」に従う）。

## 登録手順（実施済み）

xangiのコンテナはホストの `~/apps/xangi/workspace` を `/workspace` にマウントしている。
コンテナ内からlinkするため、ソースを `/workspace` 配下へ置いた。

1. ソースを同期（`.git`、`node_modules`、tar.gz、sqlite、`ui-tatsuta`、`.env*` は除外）

   ```
   rsync -a --delete --exclude .git --exclude node_modules --exclude '*.tar.gz' \
     --exclude '*.sqlite' --exclude ui-tatsuta --exclude '.env*' \
     ./ ~/apps/xangi/workspace/.xangi/extensions/sources/tatsuta/
   ```

2. 依存の導入。xangiコンテナにはgcc等が無くnode-ptyをビルドできないため、node:24コンテナでビルドした。node-ptyはN-APIなので、xangi側のNode 22でも読み込める。

   ```
   docker run --rm -u 1000:1000 -e HOME=/tmp \
     -v ~/apps/xangi/workspace/.xangi/extensions/sources/tatsuta:/src -w /src node:24 npm ci
   ```

3. 登録と起動（`xangi-xangi-1` 内。`XANGI_TOOL_SERVER=http://127.0.0.1:$(cat /workspace/.xangi/tool-server-port)`）

   ```
   xangi extension link /workspace/.xangi/extensions/sources/tatsuta/xangi-extension.json
   xangi extension start tatsuta
   xangi extension status tatsuta
   xangi extension doctor tatsuta
   ```

   結果は `running:true / healthy:true / ready:true / workspaceMatches:true`、autostart有効。

4. 初期設定。拡張は新しいDBで始まるため、メインの担当設定が空だった。standaloneと同じ設定を入れた。

   ```
   PUT /api/extensions/tatsuta/service/api/defaults/main
   {"backend":"claude-code","model":"sonnet","workspaceId":"default","reasoning":"medium"}
   ```

   未設定のままチャットを送ると「設定画面で「メイン」のモデルと作業場所を設定してください」で待機列が保留（held）になる。設定後は `POST .../api/chat/queue/release` で再開できる。

登録前の `extensions.json` は `~/apps/xangi/workspace/.xangi/extensions.before-tatsuta-link.json` にバックアップした。戻すときは `xangi extension unlink tatsuta` を使う。

## 動作確認

| 確認 | 結果 |
| --- | --- |
| `node --test` を20ファイルで個別実行（node:24） | 19ファイル成功、失敗なし |
| `test/terminal-ui.test.ts` | node:24素のコンテナにChromiumが無く `browserType.launch` で失敗。今回の変更とは無関係。`npm run browser:install` 後に再実施が必要 |
| `test/extension.test.ts`（ready・Bearer認証・stdin終了・接頭辞） | 2件成功 |
| xangiコンテナ内（Node 22.24）で入口を直接起動 | ready JSONを出力 |
| `xangi extension status/doctor tatsuta` | healthy |
| xangi経由 `http://<xangiのホスト>:18888/api/extensions/tatsuta/service/` | 200、UI表示 |
| xangi経由のチャット送信（拡張モード） | 「OK」と返信、`succeeded` |
| 単体モード再ビルド・再起動（wrapper、google、ui-tatsuta） | 3つとも healthy。3080 `/health` と3081 `/health` は ready |
| 3081から実際にチャット送信（standalone経路） | 認証なしは401、Bearer付きで送信、「OK」と返信、`succeeded` |

ホストのNodeは18のため、テストと `npm ci` はnode:24コンテナで実行した。

## 注意

- 単体の3080と拡張は別DB。拡張は `workspace/.tatsuta/workers.sqlite`、単体は `wrapper-data` ボリュームを使う。履歴・記憶・設定は共有されない。同じDBを二重起動しない。
- ソースを更新したら、`sources/tatsuta` へ再同期して `xangi extension restart tatsuta` する。
- wrapper再ビルドではソース変更が無く、composeはコンテナを再作成しなかった。そのため `docker restart` で再起動した。xangi本体は再起動していない。
- 動作確認で送った2件のテスト発言は、それぞれのDBの履歴に残っている。
- git commitは行っていない。

EXIT:0
