# 利用枠（リミット）表示

3081の「⚙ 設定 → 利用状況」に、Claude と Codex の5時間枠・週間枠（使用率とリセット時刻）を表示します。3080の画面は変更していません。

## 構成

`ブラウザ → 3081 /api/usage → wrapper → xangi GET /api/usage`（`src/usage.ts`）

認証情報の読み取りと取得はxangiが行います。Tatsutaは結果をClaude・Codexの2枠に絞り、180秒キャッシュします。専用の `usage` サービスと認証ボリュームのマウントは廃止しました（[DEDUP.md](DEDUP.md)）。xangiが値を返さないアカウントは「未取得」と表示します。

Claudeのログインが切れた場合は `docker exec -it xangi-xangi-1 claude auth login` で更新します。

## 確認記録（2026-12-17 JST、旧構成）

- テスト：Node 24のアプリイメージ内で本体テスト86件合格（`test/usage.test.ts` の3件を含む）、`node --test ui-tatsuta/test.mjs` 9件合格
- `wrapper`・`usage`・`ui-tatsuta` を再ビルドして起動。xangi本体は再起動していません。3080は200
- 設定画面：Codex 5時間枠 1%（リセット 12/17 01:17 UTC）、週間枠 31%（12/22 05:58 UTC）を表示
- 設定画面：Claudeは両枠とも「未取得（認証の期限切れ）」。**Claudeの実データでの表示は未確認**
- チャット：Claude（`claude-code / sonnet`）は `OAuth session expired and could not be refreshed` で**返信できません**。一時的にCodex（`gpt-6.3-astra`）へ切り替えて3081から送信し、返信を確認後、元の設定に戻しました
- 確認用の送信が会話履歴に残っています（失敗3件、成功1件。いずれも本文が「動作確認」で始まる）
