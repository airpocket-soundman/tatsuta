# サーバー配備

xangiのDocker Composeプロジェクトに、`wrapper`（3080）と `google` を追加し、必要なら別プロジェクトで3081の画面を起動する手順です。

## 配置

```text
apps/
  xangi/                    # xangi本体
  xangi-agentic-wrapper/    # このリポジトリ
```

`xangi-agentic-wrapper/.env.compose`（git管理外、権限600）を作成します。

```sh
WRAPPER_SOURCE=/absolute/path/to/xangi-agentic-wrapper
WRAPPER_BIND_ADDRESS=127.0.0.1
XANGI_URL=http://xangi:18888
TATSUTA_AUTH_TOKEN=            # openssl rand -hex 24。空なら初回アクセスで設定
TATSUTA_WORKSPACE_PATH=/absolute/path/to/xangi/workspace   # compose.workspace.yaml を使う場合
```

## 起動・更新

xangiのディレクトリで実行します。

```sh
docker compose --env-file .env --env-file ../xangi-agentic-wrapper/.env.compose \
  -f docker-compose.yml \
  -f ../xangi-agentic-wrapper/compose.wrapper.yaml \
  up -d --build --wait wrapper google
```

xangi側で追加のComposeファイルを使っている場合は、同じ順番で含めます。任意の追加：

- `compose.github.yaml`：xangiのGitHub CLI認証を読み取り専用で共有
- `compose.workspace.yaml`：xangiと同じ作業フォルダへclone

3081の画面（このリポジトリで実行）：

```sh
docker compose -f ui-tatsuta/compose.yaml up -d --build
```

## 公開範囲

既定ではホストの `127.0.0.1` だけで待ち受けます。別の端末から使う場合は、VPNやHTTPSの中継（例：`tailscale serve`）を利用し、インターネットへ直接公開しないでください。

- 同じComposeネットワークのコンテナ（xangiのエージェントを含む）は `wrapper:3080` に到達できます。パスワード未設定のまま放置せず、起動直後に設定してください。
- Tatsutaのパスワードはxangi本体を保護しません。xangiのポートは別途保護してください。

## 停止・バックアップ

停止は同じCompose指定で `stop wrapper google` を実行します（`down` はxangiも止めます）。データは `wrapper-data`（会話・記憶・パスワードのハッシュ）と `google-data` ボリュームにあります。DBはSQLiteのバックアップAPI（`VACUUM INTO` など）で保存してください。
