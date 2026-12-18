# xangi 相当化：点検と対応（2026-12-17 JST）

対象は稼働中の xangi v0.66.3 と Tatsuta（3080／3081）。

## ログイン

- 3080／3081 はパスワードが必要です。値は `.env.compose` の `TATSUTA_AUTH_TOKEN`（権限600、git管理外）。
- 一度ログインすると30日有効で、同じホスト名の3080と3081で共通です。
- 変更するときは値を書き換えて `wrapper` を再作成します。全端末がログアウトされます。
- 画面にログアウトボタンはありません（`POST /logout` はあります）。

## 安全性

| 不足 | 対応 |
|---|---|
| 3080／3081に認証がなく、tailnetの端末とxangiコンテナ（エージェント自身）からGitHub作成承認などを操作できた | パスワード認証（`src/auth.ts`）。CookieはHttpOnly・SameSite=Lax・HTTPSではSecure。MCPブリッジはBearer |
| 任意の Host／Origin の組で状態を変更できた（DNSリバインディング） | Cookieがホスト名に紐づくため、認証で防止 |
| `google:3091` が無認証で、エージェントがTatsutaの権限確認を通さずGmailなどを扱えた | `wrapper` とだけ共有する `google` ネットワークに分離 |

認証なしで開けるのは `/health`、`/login`、`/logout`、Google連携の戻り先（`state` で保護）、アイコン類と、3081の静的な画面ファイルだけです。（その後の変更：`TATSUTA_AUTH_TOKEN` が空のときは、最初のアクセスでパスワードを設定する方式になりました。認証を無効にする方法はありません。）拡張モードの認証（ホストのBearer）は変えていません。

### 残るリスク（未対応）

- **xangi本体（18888）には認証がありません。** 18888を公開している場合は到達でき、そこからエージェント、作業フォルダ、共有ブラウザを使えます。Tatsutaの認証では守れません。
- Cookieはポートで分離されません。同じホスト名の他のサービスにも送られます。漏れた場合、到達できる相手は期限まで使えます。
- Tatsutaの `terminal_*` ツールはサーバーと同じユーザーで動くため、`/proc` から認証やGitHubのトークンを読めます。
- ログイン失敗は0.5秒の遅延のみで、回数制限はありません（自動生成した48文字を想定）。
- 会話と記憶のDBは平文です。

## 機能

| 機能 | 状態 |
|---|---|
| 生成ファイルの受け渡し | **追加**：xangiの `MEDIA:/絶対パス` を解釈し、`/api/workspace-file` を中継してダウンロード表示（`src/outputs.ts`）。作業フォルダ内のみ、1返信10件まで |
| 指定時刻のエージェント作業 | **追加**：`schedule_create/list/delete` がxangiの `/api/schedules` を使用（`src/schedules.ts`）。結果はxangiのWeb画面の新しい会話に届く。一覧・削除できるのはTatsutaが登録したものだけ |
| お知らせ（リマインダー） | 維持（[DEDUP.md](DEDUP.md)） |
| ブラウザ、利用枠、アップロード、モデル・作業場所 | 以前からxangiを利用 |
| 停止、待機列、記憶、圧縮、通知、音声 | Tatsuta側に実装済み |

未対応：Markdown表示、独立した複数の会話、予定の結果や管理画面のTatsuta内表示、エージェント／チームの画面、スラッシュコマンド。

## 指示の衝突

`chat.prompt()` の前提を「xangiのシステムプロンプトとAGENTS.mdに従い、食い違えばそちらを優先」に変えました。

- `MEDIA:` は表示されないとしていた指示を撤回し、規約どおり使う。
- `schedule_*` の禁止をやめ、お知らせは `reminder_*`、時刻指定の作業は `schedule_*`。
- agent run の禁止をやめ、担当作業は `tasks_*`、それ以外は同じ実行内で結果を待つ。
- 言語は「ユーザーの言語（指定がなければ日本語）」。

残る独自の制約は最終出力のJSON形式です（画面がプログラムで読むため）。モデルが常に従う保証はありません。

## 確認

- テスト：121件すべて成功（変更前117件＋新規4件、`test/parity.test.ts`）。Playwrightイメージで実行します。アプリのイメージはChromiumがなく、`terminal-ui.test.ts` が止まります。

  ```sh
  docker run --rm --init -v "$PWD":/src:ro -w /src -e HOME=/tmp mcr.microsoft.com/playwright:v1.64.1-noble \
    node --test --test-timeout=60000 test/*.test.ts ui-tatsuta/*.test.mjs ui-tatsuta/test.mjs
  ```
- 配備：`wrapper`・`google`・3081を再ビルドして再起動（healthy）。xangi本体は再起動していません。
- 未ログイン：3080／3081のAPIは401（localhostとTailscale HTTPS）。xangiコンテナから `wrapper` は401、`google` は名前解決不可。
- 3081（Tailscale HTTPS）の実チャット：ログインして送信し、返信と `parity-check.txt` を受信・ダウンロード。
- 同じく実チャット：2027-12-01の予定を登録し、xangi側で確認して削除。**予定の実行と結果の到着は未確認です。**
- Chromium：3081と3080でログインと返信・ファイルの表示、3080の設定画面を確認。画面エラーなし。
- 未確認：スマホ／PWA、画像の `MEDIA:` のインライン表示、Google実アカウント（未設定）、拡張モードでの新機能。
- 確認用の会話3件（本文が「動作確認」で始まる）と、作業フォルダの `tmp/parity-check.txt` が残っています。
- 点検中に、本番の待機列へ hold → release を各1回送りました。待機列は空で、影響はありません。

## 戻し方

- ソース（未コミット分を含む）：`../backups/tatsuta-pre-parity-20261217.tar.gz`
- `.env.compose`：`../backups/tatsuta-env-compose-pre-parity-20261217`
- 旧イメージ：`tatsuta-wrapper:pre-parity`、`tatsuta-google:pre-parity`、`tatsuta-ui-image:pre-parity`
- DBはテーブル追加のみ（`chat_outputs`、`xangi_schedules`）です。
