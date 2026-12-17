# リマインダー機能（2026-12-16）

## 状態

**実装済み・未検証。** `node --test` と `npm test` は作業環境の権限設定で実行が承認されず、テストは一度も走っていません。型チェック、ブラウザでの表示確認、コンテナの再ビルドも未実施です。

確認のしかた（リポジトリ直下で実行）:

```
npm test
node --test ui-tatsuta/test.mjs
```

## 仕様

### データ

- `reminders(id, text, due_at, repeat, done, created_at)`。`due_at` はUTCのISO 8601で保存。
- `reminder_events`: 発火の記録。SSEの再送に使い、30日で削除。

### API（本体3080）

| メソッド | パス | 内容 |
|---|---|---|
| POST | `/api/reminders` | `{text, due_at, repeat?}`。`due_at` はタイムゾーン必須。`repeat` は `none`／`daily`／`weekly` |
| GET | `/api/reminders` | 未完了の一覧。`?all=true` で完了分も含む |
| DELETE | `/api/reminders/:id` | 削除 |
| GET | `/api/reminders/events` | SSE（`event: reminder`）。直近7日・最大50件を再送 |

### チャットからの登録

- ツール `reminder_create`／`reminder_list`／`reminder_delete` を追加。
- 「プロジェクト管理MCP」の有効・無効に従います（3080の設定画面に項目を増やさないため）。
- メインのプロンプトに現在日時を追加しました。待機列にあった発言は、処理を始めた時点の時刻が基準になります。

### 通知

- 本体が毎秒期限を確認します。停止中に過ぎた分は起動時に1回だけ通知します。
- タイムゾーンは `REMINDER_TIMEZONE`（既定 `Asia/Tokyo`）。繰り返しは24時間・7日の固定間隔で、夏時間のある地域では時刻がずれます。
- 本体にはSSEがなかった（画面はポーリング）ため、この機能用のSSEを追加しました。

### ui-tatsuta（3081）

- サイドバーの「⏰ リマインダー」で一覧・削除。期限が来ると画面上部に表示し、「確認」で閉じます。
- 端末通知はこの画面で許可した場合のみ。静かな時間帯は端末通知を出しません。
- 画面（PWA）を閉じている間は届きません（Web Pushは未実装）。
- HTTPSかlocalhost以外では端末通知を使えません。
- 3080の画面は変更していません。

## 追加したテスト

- `test/reminders.test.ts`: テーブル定義と入力検証、発火と繰り返し、ツールと二重登録防止、APIとSSE。
- `ui-tatsuta/test.mjs`: リマインダーの中継と、ブラウザ切断時に上流のSSEを閉じること。

## 反映

本体（wrapper）と ui-tatsuta の両方の再ビルドが必要です。作業ツリーには本機能と無関係の未コミット変更もあり、再ビルドするとそれも反映されます。
