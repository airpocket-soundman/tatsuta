# PWA対応（2026-12-16）

## 状態：実装済み・**動作未確認**

作業環境の権限設定で次が「承認が必要」となり、テスト・ビルド・HTTP確認はどれも実行していません。
稼働中の3081コンテナは**変更前のイメージ**のままです（反映には再ビルドが必要）。

| 操作 | 結果 |
|---|---|
| `node --test test.mjs` | 実行できず（追加テストは一度も動いていない） |
| `docker compose -f compose.yaml up -d --build` | 実行できず |
| `curl http://127.0.0.1:3081/health` | 実行できず |
| `python3`（アイコン生成） | 実行できず。Dockerビルド内での生成に変更 |

行ったのはソースを読んでの確認だけです。

## 内容（変更は `ui-tatsuta/` 内のみ）

| 項目 | ファイル |
|---|---|
| manifest（Tatsuta、standalone、テーマ色 `#faf9f5`） | `public/manifest.webmanifest` |
| service worker | `public/sw.js` |
| ホーム画面追加の案内（Android等はボタン、iOSは手順表示。×で以後非表示） | `public/pwa.js` |
| 状態ごとの動画 | `public/companion.js` |
| モバイル用メタ、apple-touch-icon、動画要素、バナー | `public/index.html`, `style.css`, `app.js` |
| 追加ファイルの配信、動画のRange対応 | `server.mjs` |
| アイコン生成（192 / 512 / maskable 512） | `Dockerfile` |

### 動画の切り替え

| 状態 | 動画 |
|---|---|
| 待機・失敗（失敗は彩度を下げる） | `idle` |
| 処理中 | `pc` |
| 処理中で、経過の文に「実装・作成・テスト」などを含む | `making`（文言による推定） |
| 完了直後の2.5秒 | `celebrate` |

- 動画はヘッダーと空の画面だけです。返信ごとの小さいアイコンは静止画（`tatsuta-avatar.jpg`）です
- 「動きを減らす」設定では再生しません。自動再生が止められた場合は静止画を表示します
- 動画は丸く切り抜き、背景は白にしています。見え方は実機で確認してください

### キャッシュ

- 画面のファイル：ネットワーク優先。つながらないときや5xxのときはキャッシュを表示
- 動画・アイコン：キャッシュ優先。**差し替えたら `sw.js` の `CACHE` の番号を上げてください**
- API応答・添付ファイル：キャッシュしません（オフラインでは会話は表示されず「接続を確認しています…」）

### 制限

- アイコンはDockerビルドで作るため、`node server.mjs` の直接起動では404になります
- ビルドにはimagemagickを取得するネットワーク接続が必要です

## スマホから使うには（未設定）

3081は `127.0.0.1` だけで待ち受けています。また、service workerとインストールはHTTPS（または localhost）でのみ動きます。
Tailscaleを使っている場合の例（未実行。MagicDNSとHTTPS証明書の有効化が必要）：

```sh
tailscale serve --bg 3081      # https://<PC名>.<tailnet>.ts.net/ で開ける
tailscale serve status
```

この画面に認証はないため、tailnetに入れる端末は誰でも操作できます。`tailscale funnel`（インターネット公開）は使わないでください。

## 確認手順（未実施）

```sh
cd ui-tatsuta
node --test test.mjs
docker compose -f compose.yaml up -d --build
curl -i http://127.0.0.1:3081/manifest.webmanifest
curl -I http://127.0.0.1:3081/icons/icon-512.png
curl -i -H 'Range: bytes=0-1' http://127.0.0.1:3081/media/tatsuta-idle.mp4    # 206
```

- [ ] PCのChrome：DevTools → Application で manifest と service worker にエラーがない
- [ ] 送信すると `pc` / `making`、完了で `celebrate`、その後 `idle`
- [ ] オフラインで再読み込みしても画面が出る
- [ ] Android：案内の「追加」からインストールでき、単独ウィンドウで開く
- [ ] iPhone（Safari）：案内が出て、ホーム画面から開くと動画が再生される

## Androidのシステムバー（2026-12-17）

ダークモードでもナビゲーションバー（戻る・ホーム・アプリ切替）が白いままになる件への対応です。

- manifestの最上位の `theme_color` を削除しました。Chromiumの `WebappIntentDataProvider` は、ライトの色だけが指定されていると、端末がダークでもライト側の配色を使います。
- `color_scheme_dark`（W3C仕様）を追加しました。Chromeが読むことは確認できていないため、将来向けです。
- ステータスバーと画面の色は、これまで通り `meta theme-color` と `theme.js` で切り替えます。
- `display` は `standalone` のままです（`fullscreen` は帯そのものを隠すため使いません）。

### 実機で確認が必要（未確認）

- **ナビゲーションバーが暗くなるかは未確認です。** 色を指定しない場合にAndroidが端末のダーク設定に合わせる、というのはソースからの推測です。
- インストール済みのアプリは、古いmanifestの色を持っています。Chromeの自動更新は時期を指定できないため、**端末でPWAを削除して追加し直してから**確認してください。
- ジェスチャーナビと3ボタンナビの両方で、ライト／ダークを確認してください。
- アプリ内のテーマを端末と逆に固定した場合、ナビゲーションバーは端末の設定に従う見込みです（Webページから直接は指定できません）。
- 直らない場合は、Chromeのバージョン、Androidのバージョン、ナビゲーション方式を控えてください。

## 起動画面（スプラッシュ）がダークでも白い件（2026-12-17）

### Chromium のソース（main）で確認したこと

- manifestから読む起動画面の色は `background_color` の1色だけです。`manifest_parser.cc` はダーク用の色を読みません。上の `color_scheme_dark` はChromeには無視されます。
- インストールされるアプリ（WebAPK）にはダーク用の色の欄（`darkBackgroundColor`）がありますが、manifestからは空のまま渡ります。端末がダークのときの色は、Googleの生成サーバーが決めます（公開されておらず未確認）。
- Chromeは起動後にmanifestを見直し、`background_color` が変わっていればアプリを作り直します（`BACKGROUND_COLOR_DIFFERS`。時期は指定できません）。

### 原因（推定。実機未確認）

インストール済みアプリが明るい `background_color` を持っていると考えられます。
これまでの `theme.js` は、インストール後も端末の設定に合わせてmanifestを切り替えていました。端末がライトのときに起動すると、アプリが明るい色に作り直される可能性がありました。

### 修正（`public/theme.js`）

| 状況 | 起動画面の色に使うmanifest | 画面の色 |
|---|---|---|
| ブラウザのタブ（インストール前） | 表示中のテーマ | 表示中のテーマ |
| インストール済み・テーマ「自動」 | 最後に保存した値（`tatsuta-launch-theme`）のまま | 端末の設定に追随 |
| インストール済み・テーマ「ライト／ダーク」固定 | 固定したテーマ（端末と逆でも固定側） | 固定したテーマ |

- 起動画面は**端末のライト／ダークに合わせて自動では切り替わりません**。インストール時の1色です。
- 固定テーマの変更は、Chromeがアプリを作り直すか、追加し直すまで起動画面に反映されません。
- 保存値がない場合は、最初に起動したときのテーマを使います。インストール後にChromeのタブでも開くと、保存値はそのタブのテーマに変わります。
- ライトで追加した場合の起動画面は、従来通り明るい色です。
- service workerはネットワーク優先で、古いmanifestを返すのはオフライン時だけです（変更なし）。

### 確認

- `node --test test.mjs`（node:24.11.1）：12件成功
- 3081：再ビルド後 healthy。`/manifest.webmanifest` と `?theme=light` は `#faf9f5`、`?theme=dark` は `#1f1d1a`
- 3081からチャット送信：`succeeded`、返信 `OK`
- **未確認**：Chromeがどのmanifestを拾うか（PCのヘッドレスChromeはページ読み込みがタイムアウト）、Android実機の起動画面

### 実機の手順（既存インストールは追加し直し）

1. 端末と、Chromeのテーマ設定をダーク（または「システムのデフォルト」）にする
2. ホーム画面のTatsutaをアンインストールする
3. ChromeでTatsutaを開き、設定のテーマが「ダーク」か「端末の設定に合わせる」で画面が暗いことを確認して、再読み込みする
4. ホーム画面に追加し、数分待ってから、アプリを終了して起動し直す
5. ライトに切り替えた端末でも確認する（起動画面は暗いままの見込み）

これでもダーク時に白い場合は、生成サーバーがダーク用の色を白にしている可能性があり、manifestでは指定できません。
残る手段は `background_color` の既定を暗い色にすることですが、ライトの起動画面も暗くなり得ます（未実施）。

## アイコン（2026-12-17）

| 用途 | ファイル（3081が配信） | 寸法 | 元 |
|---|---|---|---|
| ブラウザのタブ | `/icons/favicon-64.png?v=2`（image/png） | 64×64 | `assets/tatsuta-avatar.jpg` |
| `/favicon.ico` の直接要求 | `/favicon.ico`（image/x-icon） | 16・32・48 | 同上 |
| manifest | `/icons/icon-192.png?v=3`、`icon-512.png?v=3` | 192、512 | `icons-src/tatsuta-t.svg` |
| manifest（maskable） | `/icons/maskable-512.png?v=3` | 512 | 同上（76%に縮小） |
| apple-touch-icon | `/icons/apple-touch-icon.png?v=3` と `/apple-touch-icon.png` | 180 | 同上 |
| 通知 | `/icons/icon-192.png` | 192 | 同上 |

- タブの画像：`tatsuta-avatar.jpg` は頭頂から足先まで写った全身像です。白背景を抜き、縦横比を保って緑の角丸に配置します（3080側の `public/assets/tatsuta.png` は別デザインなので使っていません）。
- アプリのアイコン：既存ロゴを参考にせず、書き味（一筆書き風、二つの山、両端の細い跳ね）を参考にした独自のTです。ロゴそのものは写していません。色は下の「白地への変更」の通りです。
- 形を変えるときは `icons-src/make-t.py` の曲線を編集して `python3 icons-src/make-t.py` を実行し、再ビルドします。PNG / ICOはDockerビルドで生成します。
- 3081は `/favicon.svg`・`/favicon.ico`・`/apple-touch-icon.png` を3080へ転送しません（`/favicon.svg` は404）。
- キャッシュ対策：PWAアイコンのURLは `?v=3`（タブの画像は `?v=2` のまま）、`sw.js` の `CACHE` は v13。アイコンを差し替えたら該当のURLと `CACHE` を上げてください。

### 確認（3081、再ビルド後 healthy）

- `node --test ui-tatsuta/test.mjs`（node:24.11.1）：13件成功
- 上の表のURLは200。寸法と画像の見た目を取得したファイルで確認。maskableの絵柄は中心から半径196.9px（安全領域204.8px）以内
- 3081からチャット送信：`succeeded`、返信 `OK`
- **未確認**：実ブラウザのタブ表示、Android / iOSのホーム画面と通知の見た目

### 反映手順

- PCのタブ：再読み込み。古いTが残る場合は Ctrl+Shift+R、それでも残ればタブを閉じて開き直す。ブックマークの古いアイコンは、そのページを開き直すまで残ることがあります。
- インストール済みPWA（Android / PC）：Chromeはmanifestの変化を見て自動更新しますが、時期は指定できず、確認を求められることもあります。すぐ反映するには、アンインストールして追加し直してください。
- iOSのホーム画面：自動では変わりません。削除して「ホーム画面に追加」し直してください。

### 白地への変更（2026-12-17）

- 地色：`#FFFFFF`。192 / 512 / maskable / apple-touch / 通知のすべてで、角丸なしの全面白・透過なし（RGB）です。角丸はOS側のマスクに任せます。マスクしない環境（PCのインストール先など）では白い正方形になります。
- T：`#C5701F`（従来の地色グラデーションの濃い側）。Tatsutaのオレンジを残せて、白地とのコントラストが約3.7:1（図形の目安3:1以上）。薄い側の `#E5A23F` は約2.2:1のため使いません。
- 葉：`#48684F`（変更なし。白地で約6:1）。Tの形は変更なし（SVGのパスが一致）。
- `background_color` は変更していません。ライトの起動画面（`#faf9f5`）では、白い正方形がわずかに見える可能性があります。
- タブの画像（`favicon-64.png`、`favicon.ico`）は変更前とバイト単位で一致。
  - favicon-64.png `e3321c6d16d8f7550e07b77ac0ed99e60d52c1610f4481c2855a6f7659db632d`
  - favicon.ico `e318778aca6bf2c5e5d1c118a138a4d39e17d0cdd2ca82751b87f2487695e0d5`

#### 確認（3081、再ビルド後 healthy）

- `node --test test.mjs dialogue.test.mjs`（node:24.11.1）：25件成功
- 配信ファイル：すべて200・image/png。192×192、512×512、maskable 512×512、apple-touch 180×180。四隅はすべて (255,255,255)
- maskableの絵柄は中心から半径198.3px（安全領域204.8px）以内
- `/icons/icon-192.png`（通知用、版数なし）は `?v=3` と同一。配信は `Cache-Control: no-cache`
- 画像を角丸・円マスクで明暗の背景に並べて目視。Tと葉は欠けずに見える
- 3081からチャット送信：`succeeded`、返信 `OK`
- **未確認**：実機のホーム画面・通知・起動画面の見え方

#### 既存インストールへの反映

- ブラウザのタブ：変更ありません。
- PCで開いたまま通知を出す場合：再読み込みすると新しいservice worker（v13）になります。
- Android / PCのインストール済みPWA：Chromeの自動更新は時期を指定できず、確認を求められることもあります。確実に反映するには、アンインストールし、Chromeで開いて再読み込みしてから追加し直してください。
- iOSのホーム画面：自動では変わりません。ホーム画面から削除し、Safariで開いて再読み込みしてから「ホーム画面に追加」してください（削除するとアプリ内に保存した表示設定が消える場合があります）。
