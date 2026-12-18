# ブラウザエンジン

共有ブラウザは、本人とTatsutaのAIが同じChromiumを操作権限を受け渡して使う機能です。Chromiumは次のどちらかで用意します。用意しない場合もほかの機能は使えます。

| 方法 | 設定 | 向いている環境 |
|---|---|---|
| ブラウザエンジンへ接続 | `TATSUTA_BROWSER_WS_ENDPOINT=ws://<エンジン>:3000/` | Docker。xangiのイメージ（`node:22-slim`）にOSパッケージを足さずに済む |
| ローカルのChromium | `npx playwright-core install --with-deps chromium` | 管理者権限でシステムライブラリを追加できる環境 |

`TATSUTA_BROWSER_WS_ENDPOINT` があれば接続を使い、なければローカルのChromiumを起動します。

## エンジンのコンテナ

`docker/browser-engine.Dockerfile` はPlaywright公式イメージで `playwright run-server` を動かします。版はTatsutaの `playwright-core`（1.64.1）と同じにしてください。違うと接続できません。

エンジンには認証がありません。ポートをホストへ公開せず、TatsutaまたはxangiのコンテナとだけDockerネットワークで接続します。

### 単体起動（Docker Compose）

```sh
docker compose -f compose.wrapper.yaml -f compose.browser.yaml up -d --build
```

`compose.browser.yaml` がエンジンを追加し、`TATSUTA_BROWSER_WS_ENDPOINT` を設定します。

### xangi拡張

Tatsutaはxangiの環境変数を引き継ぎます。エンジンをxangiと同じDockerネットワークで起動し、xangiの `.env` に接続先を書いて、xangiを再起動します。

```sh
docker build -f docker/browser-engine.Dockerfile -t tatsuta-browser-engine .
docker run -d --name tatsuta-browser-engine --network <xangiのネットワーク> --init --shm-size=1g --restart unless-stopped tatsuta-browser-engine
```

```sh
# xangiの .env
TATSUTA_BROWSER_WS_ENDPOINT=ws://tatsuta-browser-engine:3000/
```

## ログイン状態

Cookie、localStorage、IndexedDBはDBと同じフォルダの `browser-login/` に暗号化して保存し、ブラウザを閉じても次に開いたときに戻ります。ページやタブそのものは戻りません。保存した内容を返すAPIはありません。画面の「ログインを削除」（本人が操作しているときだけ押せます）で削除し、ブラウザを閉じます。

Googleなど、自動操作のブラウザからのログインを断るサイトがあります。その場合のログインは保証できません。

## 操作権限

- 新しく開いたブラウザはTatsutaの操作になります。本人は画面の「操作する」でいつでも受け取れ、「Tatsutaに渡す」で返します。
- 本人が操作している間、AIにはURL・タイトル・本文・画像・タブを返さず、操作と終了を拒否します。
- AIがログインなどを頼むときは理由を添えて本人へ渡し、開いている画面にブラウザを表示します。あとから開いた画面には表示しません。
- AIが読むURLからはクエリと断片を除きます（認証コードを含むことがあるため）。
- 任意のJavaScriptの実行、ダウンロード、普段のChromeのプロファイルの利用はできません。タブは最大20件です。
