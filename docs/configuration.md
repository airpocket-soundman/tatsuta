# 設定項目

`npm start` はリポジトリ直下の `.env` を読みます。Composeは `--env-file` の値を使います。**Composeでは一部の変数名が異なり**、表の「Compose」列にない項目は `compose.wrapper.yaml` の `environment` への追加が必要です（「固定」はファイル内で値を指定）。

## 本体

| 環境変数 | 既定値 | Compose | 内容 |
|---|---|---|---|
| `TATSUTA_AUTH_TOKEN` | 空 | 同じ | ログインのパスワード（24文字以上）。空なら初回アクセスで設定 |
| `XANGI_URL` | `http://127.0.0.1:18888` | 同じ（既定 `http://xangi:18888`） | xangiのWeb Chat API |
| `HOST` / `PORT` | `127.0.0.1` / `3080` | `WRAPPER_BIND_ADDRESS`（公開アドレス、既定 `127.0.0.1`） | 待ち受け先 |
| `DB_PATH` | `data/workers.sqlite` | 固定 | SQLite DB |
| － | － | `WRAPPER_SOURCE` | Composeのビルド元ディレクトリ |

## 会話と記憶

| 環境変数 | 既定値 | Compose | 内容 |
|---|---|---|---|
| `MAIN_CONTEXT_BUDGET_TOKENS` | `24000` | 同じ（既定 `100000`） | メインの入力予算（推定トークン） |
| `MAIN_HANDOFF_SUMMARY_TOKENS` | `2000` | － | 引き継ぎ要約の上限 |
| `MEMORY_EXTRACTION` | `on` | 同じ | `off` で記憶の自動抽出を停止 |
| `MEMORY_EXTRACTION_BACKEND` / `_MODEL` | メインのバックエンド（claude-codeはモデル `haiku`） | 同じ | 抽出に使うモデル |
| `MEMORY_EXTRACTION_REASONING` | 自動 | － | 抽出の推論強度 |

## 通知と予定

| 環境変数 | 既定値 | Compose | 内容 |
|---|---|---|---|
| `PROACTIVE` | `on` | 同じ | `off` でお知らせを停止 |
| `PROACTIVE_DIGEST_TIME` | `09:00` | 同じ | 毎日のまとめの時刻 |
| `REMINDER_TIMEZONE` | `Asia/Tokyo` | 同じ | リマインダーの時間帯 |
| `XANGI_SCHEDULE_TIMEZONE` | `UTC` | 同じ | xangiがcronを解釈する時間帯（xangiの `TZ` に合わせる） |

## GitHub連携

| 環境変数 | 既定値 | Compose | 内容 |
|---|---|---|---|
| `GITHUB_AUTH_MODE` | `token` | `compose.github.yaml` で `gh` | `token` か `gh`（認証済みCLI） |
| `GITHUB_TOKEN` | 空 | `TATSUTA_GITHUB_TOKEN` | tokenモードのトークン |
| `GITHUB_OWNER` | 空 | `TATSUTA_GITHUB_OWNER` | ユーザー名または組織名 |
| `GITHUB_OWNER_TYPE` | `user` | `TATSUTA_GITHUB_OWNER_TYPE` | `user` か `org` |
| － | `xangi_github-data` | `TATSUTA_GITHUB_AUTH_VOLUME` | 共有するCLI認証のボリューム |
| `REPOSITORY_ROOT` | `/workspace/github`（Windowsは `D:/github`） | `compose.workspace.yaml` と `TATSUTA_WORKSPACE_PATH` | cloneの保存先 |
| `TERMINAL_CWD` | `REPOSITORY_ROOT` | － | 共有ターミナルの開始場所 |

## Google連携（任意）

| 環境変数 | Compose | 内容 |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | `TATSUTA_GOOGLE_CLIENT_ID` / `_SECRET` | OAuthクライアント。画面からも登録できます |
| `GOOGLE_TOKEN_KEY` | `TATSUTA_GOOGLE_TOKEN_KEY` | 保存するトークンの暗号鍵 |
| `GOOGLE_URL` | 固定 | 分離した `google` サービスのURL（未指定なら本体内で処理） |

## 3081の画面とMCPブリッジ

| 環境変数 | 既定値 | Compose | 内容 |
|---|---|---|---|
| `UPSTREAM` | `http://127.0.0.1:3080` | 同じ（既定 `http://wrapper:3080`） | 本体のURL |
| `HOST` / `PORT` | `127.0.0.1` / `3081` | `UI_BIND_ADDRESS` | 待ち受け先 |
| `AVATAR_DIR` | `ui-tatsuta/avatars` | 固定 | 追加アバターの保存先 |
| － | `xangi_default` | `TATSUTA_NETWORK` | 参加するDockerネットワーク |
| `TATSUTA_WRAPPER_URL` | `http://127.0.0.1:3080` | － | `npm run mcp` の接続先 |

拡張モードでは `XANGI_EXTENSION_HOST_URL` と `XANGI_EXTENSION_AUTH_TOKEN` をxangiが渡します。
