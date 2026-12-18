# 設定メニューと不具合修正（2026-12-16）

## 状態：実装済み・**未テスト・未反映**

作業環境の権限設定により、次の操作は「承認が必要」となり実行できませんでした。
稼働中の3080 / 3081は変更前のままです。

| 操作 | 結果 |
|---|---|
| `node --test test/claude-queue.test.ts` / `node --test ui-tatsuta/test.mjs` | 実行できず |
| `curl`（3081経由のAPI確認） | 実行できず（詰まっている待機列の実データは未確認） |
| `docker compose -f ui-tatsuta/compose.yaml up -d --build` | 実行できず |
| メッセージを送って返信を確認、ブラウザ表示 | 未実施 |

## 反映と確認の手順

```sh
cd <このリポジトリ>
node --test test/*.test.ts
node --test ui-tatsuta/test.mjs

# 本体（3080）。モデル一覧と待機列の修正はここに入っています
cd <xangiのディレクトリ>
docker compose -f docker-compose.yml -f compose.deploy.yaml \
  -f ../xangi-agentic-wrapper/compose.wrapper.yaml \
  -f ../xangi-agentic-wrapper/compose.github.yaml \
  -f ../xangi-agentic-wrapper/compose.workspace.yaml up -d --build wrapper

# 別UI（3081）
cd <このリポジトリ>
docker compose -f ui-tatsuta/compose.yaml up -d --build
```

本体を再ビルドすると、作業ツリーにある未コミットの他の変更も一緒に入ります。

反映後の確認：

1. 3081を再読み込み → ☰（PCでは左の欄）の「⚙ 設定」
2. Claude Code を選び、モデルに sonnet / opus / haiku / fable が出ることを確認して保存
3. 詰まっている待機列があれば「待機列の処理を開始」
4. メッセージを送り、返信が返ることを確認

## 不具合の原因と修正

| 不具合 | 原因 | 修正 |
|---|---|---|
| claude-codeのモデル一覧が空 | xangiの候補をそのまま返していた | 本体の `/api/xangi/models` が、claude-codeで候補が無い（または取得失敗）場合に固定の4件を返す（`static: true`）。3080の設定画面にも反映 |
| 待機列が進まない | モデル候補エラーは送信前に起き、ターンが `paused` のまま残る。`paused` があると待機列は処理されず、releaseでも同じ（コードから特定） | 送信前の設定エラーは `failed` にする。`failed` の後も待機列を進める。releaseは `paused` のターンを再開してから待機列を処理する |

通信エラーなど一時的な失敗は、これまで通り `paused`（再開できる）です。

## 設定メニュー

| 項目 | 内容 |
|---|---|
| モデル | バックエンド・モデル・reasoning・作業場所。`PUT /api/defaults/main` に保存し、次の送信から使う。指示文は保持。候補にreasoningが無いバックエンドは「未対応」 |
| 利用状況 | 選択中バックエンド、直近5時間・7日の送信件数（参考値）、コンテキスト予算（推定） |
| 5時間・週間リミット | Claude（非公式APIを `usage` サービスが180秒キャッシュして取得）とCodex（最後の利用時の記録）。取れない値は「未取得」と理由を表示 |
| テーマ | 端末に追従 / ライト / ダーク |
| 表示 | アバター、コンテキスト予算 |
| 通知 | 返信到着のブラウザ通知（画面を見ていないときだけ）。HTTPSかlocalhostが必要。画面を閉じている間は届かない |
| 静かな時間帯 | 指定時間は通知しない（日をまたぐ指定可） |

表示と通知の設定はブラウザの `localStorage` に保存します（端末ごと）。
3081のプロキシに追加したのは `/api/defaults/main` だけです。3080の画面ファイルは変更していません。

## アバター名・上部の暗いフェード・歯車の削除（2026-12-17）

| 項目 | 内容 |
|---|---|
| アバター名 | アバター下はメインチャットでは名前を表示（プロジェクトのスレッドではプロジェクト名）。「設定 → 表示 → アバターの名前」で変更（30文字まで）。保存先はブラウザの `localStorage`（`tatsuta-settings` の `name`、端末ごと）。空欄は `Tatsuta` |
| 上部のフェード | `public/style.css` の `header` が `var(--shade)` を表示（`pointer-events:none`）。以前の黒30%はダーク地でほぼ見えなかったため、ライトとダークで濃さを分けた |
| 歯車 | 右上のボタンを削除。設定は左上の☰（PCでは左の欄）の「⚙ 設定」 |

通知の文面（「Tatsutaから返信が届きました」）と、アプリ名・アイコンは `Tatsuta` のままです。

確認済み：`node --test ui-tatsuta/test.mjs`（12件成功、Node 24.11.1）、3081の再ビルドとhealthy、3081からの送信に `OK` が返ること、ヘッドレスChromium（390×780と1200×800）で歯車が無いこと・☰から設定が開くこと・名前が再読込後も残ること・空欄で `Tatsuta` に戻ること・フェードの見た目。

**未確認（実機）**：スマホのブラウザやホーム画面アプリでのフェードの濃さ、ステータスバーとの境目（特にライトテーマ）、ノッチ周り、日本語キーボードでの名前入力。
