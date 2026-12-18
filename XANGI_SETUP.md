# Tatsuta extension setup

対象: Node.js 24.11以降、Linux上のxangi schemaVersion 2 / managed-http拡張ホスト。
Windowsではアプリ単独起動とテストに対応。managed entrypointの直接起動はLinuxで利用する。

## 依存準備

リポジトリのルートで `npm ci` を実行する。prepareによりLinux用entrypointの実行権限も設定される。音声の対話モードでウェイクワードを使う場合は `npm run wake:fetch` も実行する（約50MBを取得、任意）。
ブラウザ機能にはxangiの「Xangi Browser」拡張（`xangi-browser`）の起動が必要。Tatsuta自身はChromiumを持たない。
managed拡張として利用する場合はxangiと同じコンテナ/実行環境からこのリポジトリ、Node.js、依存を参照できるようにする。Docker Compose（`compose.wrapper.yaml`）による単体配備はmanaged拡張とは別の構成である。

## ホストから起動する条件

xangiのWeb Chat APIを有効にする。ホストからXANGI_EXTENSION_HOST_URLとXANGI_EXTENSION_AUTH_TOKENが渡される。
ホストURLが渡されない環境はXANGI_URLを明示する。Tatsutaは127.0.0.1の空きポートへbindする。
workspace内に.tatsuta/workers.sqliteを作成する。DB_PATHで既存DBを指定できるが、先にバックアップを取り、そのDBを使う単体起動のTatsutaを停止する。同じDBを二重起動しない。

登録はユーザーが依頼した後に行う。登録時は対象xangiのCLI環境で `xangi extension link <このリポジトリの絶対パス>/xangi-extension.json` を使う。その後は同じ実行中インスタンスを対象として起動・状態確認・停止する。UIはxangiの拡張一覧から開く。チャット・アバター・音声・管理画面はすべてこのUIに含まれ、別ポートの画面はない。
このセットアップ文書を読むだけでlink、カタログ登録、配備を実行しない。

## 確認と復旧

`npm test` で既存機能、拡張のready/health/認証、Web中継のパス書き換えを検証する。画面の試験にはChromiumが必要（`npm run browser:install`）。
ブラウザのプロファイルとログイン状態はxangi-browser拡張が管理する（[docs/notes/DEDUP.md](docs/notes/DEDUP.md)）。
起動失敗時はstderrとホストの拡張状態を確認する。単体起動へ戻す場合は拡張を停止してから、DB_PATHと単体起動の配備設定を戻す。DBの自動変換や削除は行わない。
