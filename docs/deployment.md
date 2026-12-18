# サーバー配備

xangiのDocker Composeプロジェクトに、`wrapper`（Tatsuta本体、3080）と `google` を追加する手順です。xangiの拡張として登録する場合は[XANGI_SETUP.md](../XANGI_SETUP.md)を参照してください。

## 配置

```text
apps/
  xangi/                    # xangi本体
  tatsuta/                  # このリポジトリ
```

`tatsuta/.env.compose`（git管理外、権限600）を作成します。

```sh
WRAPPER_SOURCE=/absolute/path/to/tatsuta
WRAPPER_BIND_ADDRESS=127.0.0.1
XANGI_URL=http://xangi:18888
TATSUTA_AUTH_TOKEN=            # openssl rand -hex 24。空なら初回アクセスで設定
TATSUTA_WORKSPACE_PATH=/absolute/path/to/xangi/workspace   # compose.workspace.yaml を使う場合
```

## 起動・更新

xangiのディレクトリで実行します。

```sh
docker compose --env-file .env --env-file ../tatsuta/.env.compose \
  -f docker-compose.yml \
  -f ../tatsuta/compose.wrapper.yaml \
  up -d --build --wait wrapper google
```

xangi側で追加のComposeファイルを使っている場合は、同じ順番で含めます。任意の追加：

- `compose.github.yaml`：xangiのGitHub CLI認証を読み取り専用で共有
- `compose.workspace.yaml`：xangiと同じ作業フォルダへclone

イメージのビルド時に、ウェイクワード用の音声認識モデル（約50MB）を取得します。

## 公開範囲

既定ではホストの `127.0.0.1` だけで待ち受けます。別の端末から使う場合は、VPNやHTTPSの中継（例：`tailscale serve`）を利用し、インターネットへ直接公開しないでください。

- 同じComposeネットワークのコンテナ（xangiのエージェントを含む）は `wrapper:3080` に到達できます。パスワード未設定のまま放置せず、起動直後に設定してください。
- Tatsutaのパスワードはxangi本体を保護しません。xangiのポートは別途保護してください。

## 停止・バックアップ

停止は同じCompose指定で `stop wrapper google` を実行します（`down` はxangiも止めます）。データは `wrapper-data`（会話・記憶・パスワードのハッシュ・追加したアバター）と `google-data` ボリュームにあります。DBはSQLiteのバックアップAPI（`VACUUM INTO` など）で保存してください。
