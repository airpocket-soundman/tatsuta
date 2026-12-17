# 長期記憶の自動抽出（2026-12-16）

## 状態

実装・テスト済み。**稼働中の3080 / 3081には未反映**（再ビルドしていません）。git commit はしていません。
実際のxangi・モデルでの抽出は未確認です（テストは偽のxangiを使用）。

## 流れ

1. 返信の確定と同じトランザクションで `memory_jobs` に登録する（停止・失敗した返信は対象外）
2. チャットを待たせず、xangiの `/api/agent-runs` に抽出を依頼する（会話順に1件ずつ）
3. JSONを検証して `memories` / `memory_sources` へ保存し、全文索引（`context_documents`、出典 `memory:<id>`）にも登録する
4. 次のメインチャットで、関連する記憶をプロンプトへ注入する

実装は `src/memory.ts` です。

## 抽出

- 対象：好み（preference）・決定（decision）・人物（person）・約束（promise）・訂正（correction）
- 出力：`{"memories":[{"op","id","kind","subject","content","always","quote"}]}`
- モデルに渡すもの：今回の発言と返信、直前の1往復、保存済みの記憶（関連最大20件＋直近30件）

| 状況 | 扱い |
|---|---|
| 実行失敗・時間切れ（120秒）・JSONや項目の形式が不正 | その回は何も保存しない。再試行しない |
| `quote` が今回のユーザー発言に無い（約束の新規追加だけは返信も可） | その項目を捨てる |
| パスワード・APIキーらしい内容 | その項目を捨てる（簡易判定で、完全ではありません） |
| 本文が同じ、または `op=merge` | 出典だけ追加（重複統合） |
| `op=update` | 本文を上書きし、訂正前の本文を出典に残す |
| `merge` / `update` の対象が無い（削除済みなど） | 保存しない |

言い換えの重複と訂正対象の特定は、モデルの判断に依存します。

再起動時は、受付済みの実行には再接続し、未送信の分は処理します。受付結果が不明な分は再送せず失敗にします。

## 注入

- 検索：発言から語を取り出し（`Intl.Segmenter`）、既存の `contextSearch` を記憶に限定して検索。件名が発言に含まれる場合は加点
- 関連する記憶は最大8件、`always`（呼び方・口調など）は最大5件、合計約1200トークンまで
- 注入分はコンテキスト予算の計算に含まれる
- 言い換え（「飲み物」と「紅茶」など）は、語も件名も一致しなければ注入されません。モデルは `context_search` で探せます

## API（3080）

| API | 内容 |
|---|---|
| `GET /api/memories?q=&kind=` | 記憶と出典（`turnId`・引用・訂正前）、抽出状況（`enabled` / `pending` / `failed` / `lastError`） |
| `DELETE /api/memories/:id` | 記憶・出典・索引を削除 |

3080の画面ファイルは変更していません。表示と削除は ui-tatsuta（3081）の「🧠 記憶」です。

削除しても残るもの：元の会話、送信済みプロンプトの記録、その返信を含む直近会話や引き継ぎ要約。
このため、同じ話題を話すと再び抽出されることがあります。
`context_remove` で `memory:<id>` の文書を消した場合も、記憶は削除されます。

## 設定

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `MEMORY_EXTRACTION` | `on` | `off` で抽出を止める（保存済みの記憶の利用は続く） |
| `MEMORY_EXTRACTION_BACKEND` | メインと同じ | |
| `MEMORY_EXTRACTION_MODEL` | claude-codeは `haiku`、他はメインと同じ | 別バックエンドを指定する場合は必須 |
| `MEMORY_EXTRACTION_REASONING` | 指定なし | Composeで使う場合は `environment` に追加する |

作業場所はメインの設定を使います。

## 注意

- 返信1件につきモデル呼び出しが1回増え、利用枠を消費します。メインがclaude-code以外の場合は、軽量モデルを指定してください。
- 抽出はxangiの通常のエージェント実行です。プロンプトでツール使用を禁じていますが、技術的な制限ではありません。xangi側の実行一覧にも表示される可能性があります。
- 抽出は自動では過去の会話をさかのぼりません。

## 反映

本体と ui-tatsuta を再ビルドします。作業ツリーの他の未コミット変更も一緒に反映されます。

```sh
cd <xangiのディレクトリ>
docker compose -f docker-compose.yml -f compose.deploy.yaml \
  -f ../xangi-agentic-wrapper/compose.wrapper.yaml \
  -f ../xangi-agentic-wrapper/compose.github.yaml \
  -f ../xangi-agentic-wrapper/compose.workspace.yaml up -d --build wrapper

cd <このリポジトリ>
docker compose -f ui-tatsuta/compose.yaml up -d --build
```

## テスト

`test/memory.test.ts`（7件）と `ui-tatsuta/test.mjs`（追加1件）。全17ファイル・91件が通過。
Node 24が必要です。ブラウザ系4ファイルはChromiumのある `xangi-wrapper` イメージで実行しました。
