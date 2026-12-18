# セットアップ

## 必要なもの

- 起動済みのxangi（Web Chat API）と、ログイン済みのAIバックエンド
- Node.js 24.11以降（Dockerを使う場合は不要）
- 任意：xangiの「Xangi Browser」拡張（ブラウザ機能）、GitHub CLIの認証またはトークン（GitHub連携）

## A. Node.jsで起動

```sh
npm ci
cp .env.example .env
npm run wake:fetch   # 任意：ウェイクワード用の音声認識モデル（約50MB、Apache-2.0）
npm start
```

`http://127.0.0.1:3080` を開きます（ポートはこの1つだけです。0.1.0で3081を使っていた場合も、今後は3080を開きます）。音声入力・対話モードやPWAのインストールは、HTTPSかlocalhostで開いたときだけ使えます。

## B. Docker Compose

xangiと同じComposeプロジェクトに追加します。手順は[サーバー配備](deployment.md)を参照してください。

## C. xangiの拡張として起動

[XANGI_SETUP.md](../XANGI_SETUP.md)を参照してください。この場合の認証はxangiのホストが行い、下記のパスワードは使いません。

## ログイン

A・Bでは認証を無効にできません。パスワードは次のどちらかで決まります。

| `TATSUTA_AUTH_TOKEN` | 動作 |
|---|---|
| 設定する（24文字以上） | その値がパスワードです。`openssl rand -hex 24` で生成できます |
| 空 | 最初にアクセスした画面で設定します（12〜200文字）。DBにはscryptのハッシュだけを保存します |

- 空の場合、**最初にアクセスした人がパスワードを決めます**。起動したらすぐに設定してください。他の人が到達できる環境では `TATSUTA_AUTH_TOKEN` を使ってください。
- 設定が終わるまで、APIは利用できません。
- ログインは30日間有効です。
- APIやMCPブリッジからは `Authorization: Bearer <パスワード>` を使います（`npm run mcp` は環境変数 `TATSUTA_AUTH_TOKEN` の値を送ります）。

### パスワードを忘れた・変更する

`TATSUTA_AUTH_TOKEN` の場合は値を変えて再起動します。画面で設定した場合はハッシュを削除し、ブラウザで開いて設定し直します。全端末がログアウトされます。再起動は不要です。

```sh
# Node.js（DB_PATHを変えた場合はそのパス）
node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/workers.sqlite').exec('DELETE FROM auth_password')"
# Docker
docker exec <wrapperのコンテナ名> node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/app/data/workers.sqlite').exec('DELETE FROM auth_password')"
```

`TATSUTA_AUTH_TOKEN` を後から設定すると、画面で設定したパスワードより優先されます。

## 最初の設定

1. 画面左のメニュー →「⚙ 設定」で、メインのバックエンド、モデル、作業場所を選びます。担当・専門ワーカーやプロジェクトの設定は「🗂 プロジェクト・ワーカー管理」（`/settings`）です。
2. チャットで依頼します。
3. 任意：[GitHub連携](configuration.md#github連携)、[Gmail・カレンダー連携](google.md)、[アバター](avatars.md)。
