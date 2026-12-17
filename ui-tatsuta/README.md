# Tatsuta Chat UI

既存のTatsuta（3080）のAPIをそのまま使う、別ポート3081の画面です。既存のコード・UI・Composeは変更しません。

## 起動（Docker）

3080のTatsutaが動いている状態で、リポジトリのルートから実行します。

```sh
docker compose -f ui-tatsuta/compose.yaml up -d --build
docker compose -f ui-tatsuta/compose.yaml logs -f   # ログ
docker compose -f ui-tatsuta/compose.yaml down      # 停止
```

別のComposeプロジェクトとして、本体のネットワークに参加し `http://wrapper:3080` へ接続します。
ネットワーク名の既定値は `xangi_default` です。違う場合は `docker network ls` で確認し、`TATSUTA_NETWORK=名前` を指定してください。

## 起動（Nodeで直接）

```sh
node ui-tatsuta/server.mjs
```

Node 18以上、追加の依存はありません。`http://127.0.0.1:3081` を開きます。

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `PORT` / `HOST` | `3081` / `127.0.0.1` | 待ち受け先 |
| `UPSTREAM` | `http://127.0.0.1:3080` | Tatsuta本体 |
| `UI_BIND_ADDRESS` | `127.0.0.1` | Composeの公開アドレス |

認証は本体の `TATSUTA_AUTH_TOKEN` を使います（[../docs/notes/PARITY.md](../docs/notes/PARITY.md)）。本体で未設定なら、最初にアクセスしたときにパスワードを設定します（この画面からも設定できます）。`UI_BIND_ADDRESS` を変える場合は、信頼できるネットワーク（VPNなど）のアドレスだけにしてください。

## 確認

```sh
node --test ui-tatsuta/test.mjs                  # 偽の本体を使うテスト
curl -i http://127.0.0.1:3081/                # HTML
curl -i http://127.0.0.1:3081/api/chat/context  # プロキシ経由のAPI
```

## アバター

設定画面でアバターを追加・切り替えできます。素材の要件と配置は [../docs/notes/AVATAR.md](../docs/notes/AVATAR.md)。

## 待機アニメーション

`assets/` に動画（`tatsuta-idle-loop.mp4` など）を置く場合、`tatsuta-idle-loop.mp4` は継ぎ目が出ないように `tatsuta-idle.mp4` を往復再生にしたものです（ffmpeg）。同梱は静止画のみで、詳細は [assets/README.md](assets/README.md)。

```sh
ffmpeg -i tatsuta-idle.mp4 -filter_complex '[0:v]split[f][b];[b]reverse,trim=start_frame=1:end_frame=239,setpts=PTS-STARTPTS[r];[f][r]concat=n=2:v=1[c]' -map '[c]' -an -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart tatsuta-idle-loop.mp4
```

`end_frame` は元のコマ数（240）− 1 です。

## 対話モード（ウェイクワード）

右上の「対話」と「たつた」で音声入力を始めます。方式・ライセンス・注意・未確認事項は [DIALOGUE.md](DIALOGUE.md)。

## 音声モード（会話／ウェイクワード）

右上の「会話」（常時聞き取り・読み上げ・割り込み可）と「ウェイクワード」（「たつた」で入力開始・話し終わりで自動送信）。詳細は [VOICE-MODES.md](VOICE-MODES.md)。
