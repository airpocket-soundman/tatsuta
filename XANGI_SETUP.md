# Tatsuta extension setup

対象: Node.js 22.18以降（xangi公式イメージの `node:22-slim` を含む）、Linux上のxangi schemaVersion 2 / managed-http拡張ホスト。
Windowsではアプリ単独起動とテストに対応。managed entrypointの直接起動はLinuxで利用する。

## 依存準備

リポジトリのルートで `npm ci --omit=dev` を実行する（試験も行う場合は `npm ci`）。コンパイラーは不要で、共有ターミナルはビルド済みのPTYを使う。prepareによりLinux用entrypointの実行権限も設定される。更新時はmanifestの `update.prepare` により同じ `npm ci --omit=dev` が実行される。
音声の対話モードでウェイクワードを使う場合は `npm run wake:fetch` も実行する（任意。約50MBを取得し、チェックサムを照合する。`tar` だけを使う）。取得しない場合もウェイクワード以外の機能は使える。アバター動画は同梱しない。置かない場合は静止画で表示する（[アバター](docs/avatars.md)）。
共有ブラウザは任意の機能で、Chromiumを次のどちらかで用意した場合に使える。用意しない場合もほかの機能は使え、ブラウザを開くと理由が表示される。
- ブラウザエンジンへの接続（推奨）：Playwright 1.64.1のサーバー（`playwright run-server`）を別コンテナで動かし、`TATSUTA_BROWSER_WS_ENDPOINT`（例 `ws://browser-engine:3000/`）に指定する。xangiのコンテナへOSパッケージを追加せずに済む。例は[ブラウザエンジン](docs/browser-engine.md)。
- ローカルのChromium：`npx playwright-core install --with-deps chromium`。システムライブラリの追加に管理者権限が必要なため、`node:22-slim` のxangiイメージでは使えない。行う場合は利用者の承認を得る。
managed拡張として利用する場合はxangiと同じコンテナ/実行環境からこのリポジトリ、Node.js、依存を参照できるようにする。Docker Compose（`compose.wrapper.yaml`）による単体配備はmanaged拡張とは別の構成である。

## ホストから起動する条件

xangiのWeb Chat APIを有効にする。ホストからXANGI_EXTENSION_HOST_URLとXANGI_EXTENSION_AUTH_TOKENが渡される。
ホストURLが渡されない環境はXANGI_URLを明示する。Tatsutaは127.0.0.1の空きポートへbindする。
workspace内に.tatsuta/workers.sqliteを作成する。DB_PATHで既存DBを指定できるが、先にバックアップを取り、そのDBを使う単体起動のTatsutaを停止する。同じDBを二重起動しない。

登録はユーザーが依頼した後に行う。登録時は対象xangiのCLI環境で `xangi extension link <このリポジトリの絶対パス>/xangi-extension.json` を使う。その後は同じ実行中インスタンスを対象として起動・状態確認・停止する。UIはxangiの拡張一覧から開く。チャット・アバター・音声・管理画面はすべてこのUIに含まれ、別ポートの画面はない。
このセットアップ文書を読むだけでlink、カタログ登録、配備を実行しない。

## 確認と復旧

`npm test` で既存機能、拡張のready/health/認証、Web中継のパス書き換えを検証する。画面の試験にはChromiumが必要（`npm run browser:install`）。
共有ブラウザのログイン状態（Cookie、localStorage、IndexedDB）はDBと同じフォルダの `browser-login/` に暗号化して保存する。画面の「ログインを削除」で消せる。
起動失敗時はstderrとホストの拡張状態を確認する。単体起動へ戻す場合は拡張を停止してから、DB_PATHと単体起動の配備設定を戻す。DBの自動変換や削除は行わない。

## 互換性

確認済み（2026-12-18、公式xangi `main` c1b246b を公式Dockerfileでビルドした検証用インスタンス、Node.js 22.24）:
- 拡張画面の「GitHubリポジトリから追加」と同じAPIで取得し、コミットを固定、MITとして認識。
- `npm ci --omit=dev`（コンパイラーなし）、link、起動、`status`・`doctor` が成功。拡張一覧にアイコン・版・取得元を表示。
- `xangi extension update --to <commit>` で更新。UIの入口が変わる更新では、xangiが承認を求めることを確認。承認後に `update.prepare`・再起動・`doctor` まで成功。
- xangiの画面内でTatsutaの画面、共有ターミナル（ビルド済みのPTY）、管理画面が動作。
- `node:22-slim` での自動試験（Chromiumを使う画面試験2件はNode.js 24で確認）。

未確認:
- AIによるセットアップ会話（検証用インスタンスにAIのログインがないため、手順は手作業で実行）と、AIとの会話。
- 公開カタログ（コミュニティ拡張）からの追加。
- xangiの画面内での音声入力・対話モード。
- linux-arm64 でのPTY（ビルド済みのファイルは同梱される）。

## 注意

共有ターミナルとGitHub操作は、xangiと同じ実行環境・権限で動く。managed拡張は親の環境変数を引き継ぎ、`permissions` はOSによる隔離を保証しない。シェルへは秘密情報を含む環境変数を渡さないが、実行環境のファイルには届く。分離したい場合はDocker Compose（`compose.wrapper.yaml`）で別コンテナとして動かす（[サーバー配備](docs/deployment.md)）。

共有ブラウザを本人が操作している間、TatsutaのAIにはページの内容を返さない。本人の操作（操作権限の切り替え、ブラウザ・ターミナルの本人用API）はTatsutaの画面からだけ受け付ける。xangiの拡張呼び出し（`extension_request`）はxangiのトークンだけを持ち、画面のCookieを持たないため区別できる。ただしAIは同じOSユーザーで動くため、この境界は誤操作を防ぐもので、ファイルやプロセスを読む意図的な迂回までは防げない。
