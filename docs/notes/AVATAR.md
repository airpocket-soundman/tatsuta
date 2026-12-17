# アバターの切り替えと動画素材（2026-12-17 JST）

対象は3081の画面（`ui-tatsuta`）です。3080の画面と本体は変更していません。

## 使い方

左のメニュー →「⚙ 設定」→「アバター」。

1. 「新しいアバターを追加」に名前を入れて「追加」。
2. 場面ごとに「選ぶ」で動画を登録します。**「待機」を登録すると表示に使います。**
3. 「使うアバター」で、いつでも切り替えられます（標準のTatsutaにも戻せます）。

- 追加したアバターは全端末で共有します。**どれを使うかはブラウザごと**の設定です。
- 表示名（「表示」欄の「アバターの名前」）は、アバターの切り替えとは別の設定です。
- 削除は元に戻せません（確認が出ます）。

## 必要な場面

| ファイル名 | 場面 | いつ表示するか | 必須 | ないときの代用 | 標準Tatsuta |
|---|---|---|---|---|---|
| `idle` | 待機 | 何もしていないとき | **必須** | ― | あり |
| `thinking` | 考え中 | 処理中で、経過がまだないか「考え」「検討」「分析」を含むとき | 任意 | `pc` → `idle` | なし（`pc`を表示） |
| `pc` | 処理中 | 上と下以外の処理中 | 任意 | `idle` | あり |
| `making` | 制作中 | 経過が「実装・作成・生成・編集・修正・テスト・コード」などを含むとき | 任意 | `pc` → `idle` | あり |
| `celebrate` | 完了 | 返信が成功した直後の約2.5秒 | 任意 | `idle` | あり |
| `error` | エラー | 返信の失敗直後、本体に接続できない間 | 任意 | `idle` | なし（`idle`を表示） |
| `poster` | 静止画 | 動画の読み込み前や自動再生できないとき | 任意 | 動画の最初のコマ | あり |

- エラーの場面は、表示の彩度を下げます（専用の動画にも適用します）。
- 場面は経過の文章から判定するため、正確な工程分けではありません。実際の経過は「返信の準備をしています」「AIが処理を実行しています」などが多く、その間は `pc` か `making` になります。`thinking` は主に送信直後です。

## 形式

| 項目 | 要件 |
|---|---|
| 動画 | MP4（H.264、yuv420p）を推奨。WebMも可（古いiPhoneなどでは再生できないことがあります） |
| 静止画 | JPEG・PNG・WebP |
| 大きさ | 正方形。標準は384×384。円形に切り抜くので、四隅に大事なものを置かない |
| 背景 | 白を推奨（円の中は白地） |
| 長さ | 3〜10秒程度（標準は10秒、待機は往復で約20秒） |
| 音声 | 不要（常にミュート） |
| 容量 | 動画は1本20MBまで、静止画は2MBまで。1MB以下を推奨 |
| 件数 | アバターは30件まで |

- ファイルの種類は中身で判定します。拡張子だけを変えたファイルや、GIF・アニメーションWebPは登録できません。
- MP4の中のコーデックは確認しません。そのブラウザで再生できない動画があると、標準のTatsutaに戻して表示します。

## ループの要件

- **すべての場面を繰り返し再生します**（完了も同じ）。最後と最初のコマがつながるように作ってください。
- 状態が変わると途中で切り替わります。どこで切れても不自然でない動きにしてください。
- 完了は約2.5秒しか表示しないので、見せ場は最初の2秒に置いてください。
- つながらない素材は、往復再生にすると継ぎ目が消えます（240コマの例。`end_frame` は総コマ数 − 1）。

```sh
ffmpeg -i idle-src.mp4 -filter_complex '[0:v]split[f][b];[b]reverse,trim=start_frame=1:end_frame=239,setpts=PTS-STARTPTS[r];[f][r]concat=n=2:v=1[c]' -map '[c]' -an -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart idle.mp4
```

- 変換だけの例（正方形・音声なし）：

```sh
ffmpeg -i in.mov -vf "crop='min(iw,ih)':'min(iw,ih)',scale=384:384" -an -c:v libx264 -crf 22 -pix_fmt yuv420p -movflags +faststart out.mp4
```

「待機の動画は上半身を拡大して表示」をオンにすると、待機だけ約1.6倍（上寄せ）で表示します。全身が画面上部にある素材向けです。標準はオン、追加したアバターはオフです。

## ファイルの配置

### 追加したアバター

Docker：ボリューム `tatsuta-ui_avatars`（コンテナ内 `/app/data/avatars`）。Nodeで直接起動する場合は `ui-tatsuta/avatars/`（`AVATAR_DIR` で変更可、git管理外）。

```
avatars/
  <id>/                 英小文字・数字・-・_ で40文字まで（default は不可）
    avatar.json         {"name":"表示名","bust":false}（なくても可。IDが名前になる）
    idle.mp4            必須
    thinking.mp4  pc.mp4  making.mp4  celebrate.mp4  error.mp4   （各 .webm も可）
    poster.png          （.jpg .webp も可）
```

同じ場面に `.mp4` と `.webm` の両方を置くと `.mp4` を使います。

手で置くこともできます。設定画面を開き直すと一覧に出ます。

```sh
docker cp ./my-cat tatsuta-ui-ui-tatsuta-1:/app/data/avatars/my-cat
docker exec -u root tatsuta-ui-ui-tatsuta-1 chown -R node:node /app/data/avatars/my-cat   # 画面から編集・削除できるようにする
```

バックアップ：`docker cp tatsuta-ui-ui-tatsuta-1:/app/data/avatars ./avatars-backup`

`docker compose ... down -v` を実行すると、ボリュームごと消えます。

### 標準のTatsuta

公開版に同梱するのは静止画 `ui-tatsuta/assets/tatsuta-avatar.jpg` だけです。動画 `tatsuta-{idle,pc,making,celebrate}.mp4` を置くと使われます（[assets/README](../../ui-tatsuta/assets/README.md)）。待機は `tatsuta-idle-loop.mp4`（往復版）を配信します。差し替えたら再ビルドし、`ui-tatsuta/public/sw.js` の `CACHE` を上げてください。

## API（3081のみ）

本体のログインが必要です（画面サーバーが本体に確認します。ログアウトの反映は最大30秒遅れます）。

| 操作 | パス |
|---|---|
| 一覧・追加 | `GET` / `POST /api/avatars` |
| 名前・拡大の変更、削除 | `PATCH` / `DELETE /api/avatars/<id>` |
| 登録・削除（本文はファイルそのもの） | `PUT` / `DELETE /api/avatars/<id>/files/<場面またはposter>` |
| 配信 | `GET /media/avatars/<id>/<ファイル名>` |

追加したアバターの動画は、オフライン用のキャッシュに入りません。

## 動作確認（2026-12-17 JST）

### アバター

- テスト：本体と `ui-tatsuta` の126件が全件成功（うちアバター5件、`ui-tatsuta/avatars.test.mjs`）。
- 3081を再ビルドして再起動（healthy）。`wrapper`・`google`・xangi本体は再起動していません。
- 3081（Tailscale HTTPS、Chromium）：追加、3場面の登録、再読み込み後の維持、切り替え、削除を確認。
- 実チャット送信中の切り替わり：考え中 → 待機の動画（`pc` 未登録の代用）→ 完了 → 待機。返信を受信。
- 確認用の動画はブラウザで作ったWebMです。**追加アバターのMP4の再生と、スマホ実機（iPhoneを含む）は未確認です。**

### xangi側を使う機能

| 機能 | 結果 | 確認した内容 |
|---|---|---|
| チャット（agent run） | 成功 | 3081から送信して返信を受信 |
| 共有ブラウザ | 成功 | example.com を開いて読み取り。xangiのログで `/api/agent/open`・`action`・`read`。3080側からの状態取得・操作の取得・終了も成功 |
| 利用枠 | 成功 | ClaudeとCodexの5時間枠・週間枠を設定画面に表示 |
| 予定（schedule） | 成功 | 登録 → `schedule_list` → 9:57に実行され `Agent completed` → xangiの一覧から消去。**結果の会話がxangiの画面に表示されることは未確認** |
| 生成ファイル（`MEDIA:`） | 成功 | テキストファイルを受信してダウンロード |
| モデル・作業場所 | 成功 | バックエンド・作業場所の候補を取得。モデルはxangiが固定の候補を返す |
| お知らせ（Tatsuta側） | 成功 | `reminder_create` で登録して削除 |
| Google連携 | 対象外 | 未設定 |
| 未確認 | ― | `schedule_delete`、cron形式の予定、担当への委任（`tasks_*`）、ターミナル、ファイルのアップロード（自動テストのみ） |

確認のために、チャット履歴に「動作確認」で始まる会話が残っています。作業フォルダの `tmp/avatar-tool-check.txt` と、xangiのWeb画面の予定実行の会話も残っています。テスト用のアバター、予定、お知らせ、ブラウザのセッションは削除しました。

## 戻し方

- ソース：`../backups/tatsuta-pre-avatar-20261217.tar.gz`
- 旧イメージ：`tatsuta-ui-image:pre-avatar`
