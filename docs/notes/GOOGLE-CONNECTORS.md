# Gmail・Googleカレンダー連携

Tatsuta（3081の画面）の「⚙ 設定」→「Google連携」から接続します。未設定でも画面と会話はそのまま使えます。

## できること

| 権限 | ツール | 内容 |
|---|---|---|
| 読み取り（既定） | `gmail_search` / `gmail_read` | メールの検索、本文の閲覧（1通あたり先頭6000文字） |
| 読み取り（既定） | `calendar_events` | メインのカレンダーの予定（既定は今から7日間） |
| 追加で許可した場合 | `gmail_create_draft` | 下書きの保存。**送信する機能はありません** |
| 追加で許可した場合 | `calendar_create_event` | 予定の登録。招待は送りません |

予定の変更・削除、メールの送信・削除、添付ファイルの取得はできません。

## 事前準備（初回のみ・10分程度）

Googleの仕様上、OAuthクライアントは利用者が自分で作る必要があります。

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成（または選択）します。
2. 「APIとサービス」→「ライブラリ」で **Gmail API** と **Google Calendar API** を有効にします。
3. 「Google Auth Platform」（OAuth同意画面）でアプリ名と連絡先を登録します。
   - 会社などのGoogle Workspaceで使う場合は、対象を **内部** にします。
   - 個人のGmailは **外部** です。「テスト」状態では自分をテストユーザーに追加します。テスト状態の接続は**7日で切れる**ため、続けて使う場合は「アプリを公開」します。自分用なら審査は不要ですが、接続時に「確認されていないアプリ」の警告が出ます。
4. 「クライアント」→「クライアントを作成」→ 種類は **デスクトップアプリ** を選び、JSONをダウンロードします。
5. Tatsutaの「設定」→「Google連携」→「OAuthクライアントの設定」でJSONを読み込み、「保存」を押します。
6. 下書き・予定登録も使う場合はチェックを入れ、「Googleに接続」を押して許可します。Googleの画面で項目を外すと、その機能は使えません。

Workspaceの管理者が外部アプリやGmailへのアクセスを制限している場合は、管理者の許可が必要です。

### 別の端末・アドレスから使う場合

Googleが認証結果を返せるのは `https://` か `http://127.0.0.1`（localhost）だけです。

- `http://127.0.0.1:3081`（SSHのポート転送を含む）：そのまま完了します。
- それ以外のhttp（VPNのIPアドレスなど）：「Googleの画面を開く」から許可し、表示に失敗したページのアドレス全体を「移動先のURL」に貼り付けます。
- httpsで公開している場合：デスクトップアプリではなく **ウェブアプリケーション** のクライアントを作り、リダイレクトURIに `https://<公開先>/api/google/callback` を登録します。

### 画面で入力せず環境変数で設定する場合

Composeの `.env` に `TATSUTA_GOOGLE_CLIENT_ID` と `TATSUTA_GOOGLE_CLIENT_SECRET` を書き、`google` サービスを作り直します。画面の入力欄は非表示になります。

## トークンの保管

- クライアントシークレットと更新トークンは、AES-256-GCMで暗号化して `google` サービス専用のボリューム（`google-data`）に保存します。本体と共有ターミナルからは読めません。
- 画面・API応答・ログには返しません。認可にはPKCEと1回限りのstate（10分で失効）を使います。
- 暗号鍵は既定で同じボリュームの `google.key`（権限0600）です。ボリュームを丸ごと複製されると復号できます。分離するには `TATSUTA_GOOGLE_TOKEN_KEY` に長いランダムな文字列を設定してください（変更すると再接続が必要です）。
- 「接続を解除」はGoogle側の許可を取り消し、保存したトークンを削除します。クライアントの設定は残ります。
- Composeを使わない拡張モードでは、DBと同じ場所の `google/` に保存します。この場合は共有ターミナルと同じ利用者から読めるため、上の分離はありません。

## 注意（安全面）

- ツールで読んだメールや予定の内容は、回答のためにメインのモデル提供元へ送られ、実行記録として本体のDBとxangiに残ります。
- メール本文には、AIへの指示を装った文章が含まれる可能性があります。指示に従わないようモデルに伝えていますが、完全には防げません。Tatsutaにはブラウザとターミナルのツールもあるため、不審な操作があれば停止してください。
- 3080 / 3081 / MCPには認証がありません。接続後は、これらに到達できる人がメールと予定を読めます。公開アドレスは `127.0.0.1` か信頼できるネットワークに限ってください。
- 共有ターミナルからは `google` サービスを直接呼び出せます（トークンは取得できませんが、上の表の操作は可能です）。

## 反映と確認

```sh
cd <xangiのディレクトリ>
docker compose -f docker-compose.yml -f compose.deploy.yaml \
  -f ../xangi-agentic-wrapper/compose.wrapper.yaml \
  -f ../xangi-agentic-wrapper/compose.github.yaml \
  -f ../xangi-agentic-wrapper/compose.workspace.yaml up -d --build wrapper

cd ../xangi-agentic-wrapper
docker compose -f ui-tatsuta/compose.yaml up -d --build
curl http://127.0.0.1:3081/api/google/status
```

## うまくいかないとき

| 表示 | 対処 |
|---|---|
| `invalid_client` | IDとシークレットを確認して保存し直す |
| `redirect_uri_mismatch` | クライアントの種類とリダイレクトURIを確認する |
| `access_denied` | テストユーザーへの追加、管理者の制限を確認する |
| `Google API 403` | Gmail API / Calendar APIが有効か確認する |
| 「接続が失効しました」 | 再接続する。7日ごとに切れる場合は、同意画面がテスト状態です |
