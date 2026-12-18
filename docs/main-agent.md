# Tatsutaのメインエージェント

## 画面と役割

`/` は会話履歴・メッセージ欄・設定へのリンクを持つチャット。モデルや担当はチャット上で選ばない。開発プロジェクトのGitHub作成確認だけを会話内に表示する。

設定画面は次の3ページ。

- `/settings`：メイン・プロジェクト担当・専門ワーカーの共通モデル、プロジェクト別上書き、指示、作業場所。
- `/settings/main`：組み込みMCPとスキルの説明、有効・無効、公開ツールの入力スキーマ、スキル本文の編集、コンテクスト検索。
- `/settings/projects`：ローカル／Git管理の台帳、GitHub一覧の同期、リポジトリ作成確認。

キャラ名はTatsuta（タツタ）。キャラクター表示・3Dモデル・モーション制作はユーザーの指示で中止中。生成済みの静止画と8コマの素材は `public/assets` に保管するが、チャットからは読み込まない。

## メインの実行

メインはxangiの独立Agent Runとして実行する。直近20件・本文40,000文字までの会話を背景として渡し、過去の詳細は検索ツールで読む。画面の初期表示は直近200件。原文はDBに保持する。

メインの基本プロンプトは新規／既存／単なる相談の判定、既存案件の検索、曖昧な対象の確認、登録成功後の作成報告を指示する。有効なスキル本文とツールのスキーマを読み込む。モデルはJSONの `message` と `toolCalls` を返し、サーバーが許可したツールだけを入力検証後に実行して結果をモデルへ返す。1回につき4操作で制限する。総回数の上限はなく、同じ操作の繰り返しや失敗の連続で停止する。モデル内部の推論は保存しない。

最初にメインのモデルと作業場所を設定する。プロジェクト担当が未設定なら、作成時にメインの設定を自動継承する。役割ごとに設定済みのモデルは優先する。モデルやCLIの構造化応答が守られない場合はエラーになり、任意の文章を操作として実行しない。役割の共通設定を変えても作成済み実行計画には反映しない。

## プロジェクトとGitHub

ローカル管理はGitHubと関連付けないプロジェクト。Git管理はDBへ同期したリポジトリと関連付けたプロジェクト。名前の正規化一致とリポジトリの一意制約で重複作成を抑制する。

登録時に担当の設定を固定し、目的・状態・次の作業を管理する。登録成功後はサーバーが確認した作成報告を会話へ付ける。通常のプロジェクト登録はDBと担当の割り当てを行う。`repositories_clone` は追加で作業フォルダへのcloneとxangiのWorkspace登録を行う。xangiの常設Project/Agent登録はまだ行わない。

開発テーマの新規ローカル案件はリポジトリ作成確認を作る。ユーザーが所有者・名前・非公開設定を確認して「作成する」を押した場合だけGitHubへ送信する。MCPには承認ツールを公開しない。「今回は作らない」を選ぶとローカル管理を続ける。成功後はGit管理へ切り替える。受付応答を失った場合は `unknown` にして再送しない。`unknown` の照合・手動解消画面は未実装。

GitHub接続は `GITHUB_OWNER`、`GITHUB_OWNER_TYPE=user|org` と認証方式を指定する。既存のGitHub CLI認証を使う場合は `GITHUB_AUTH_MODE=gh` と `GH_CONFIG_DIR` を指定し、`GITHUB_TOKEN` は不要。トークン方式では `GITHUB_AUTH_MODE=token` と `GITHUB_TOKEN` を指定する。Composeでは `TATSUTA_GITHUB_*` から渡す。トークンはDBやモデルの指示に保存しない。一覧はページを辿って取得し、全件の取得成功後だけDBへ反映する。同期から消えたリポジトリは選択候補から除外するが、既存プロジェクトや過去の関連情報は消さない。同期は画面またはMCPからの明示操作であり、自動定期同期は行わない。

## コンテクストの索引

メインのユーザー発言・確定応答、ワーカーの結果（検索用本文は先頭100,000文字まで）、プロジェクト更新をSQLiteの `context_documents` に出典付きで保存する。FTS5 trigram索引をトリガーで更新する。日本語の3文字以上の検索は索引を使い、1〜2文字は範囲を絞ったLIKE検索で補う。検索結果は最大20件の抜粋、本文は最大8,000文字ずつ取得する。これは速度を保証する数値ではなく、取得上限である。

既定の検索範囲は全体会話のみ。対象案件は `projectId`、明示的な横断検索は `allProjects: true`。原文取得・削除も範囲を確認する。検索用記録の削除時には索引と本文を除き、出典の墓標を残して、実行結果の再保存から復活するのを防ぐ。会話・実行の監査原文を消す操作とは別である。自動の会話世代切り替えやトークン予算制御は今後の実装。

## MCPとスキル

HTTPのMCP接続先は `/api/mcp`。stdio接続は `npm run mcp` または `node src/mcp.ts` で起動し、稼働中のラッパーへ中継する。stdioプロセスが別のDBや実行ワーカーを持つ構成にはしない。

```json
{
  "mcpServers": {
    "tatsuta-main": {
      "command": "node",
      "args": ["/absolute/path/to/tatsuta/src/mcp.ts"],
      "env": {"TATSUTA_WRAPPER_URL": "http://127.0.0.1:3080", "TATSUTA_AUTH_TOKEN": "<ログインに使うパスワード>"}
    }
  }
}
```

組み込みMCPは「プロジェクト管理」「コンテクスト検索」の2グループ。有効・無効はツールの一覧と実行の両方へ適用する。メインは同じツール実装を組み込みで呼ぶため、CLI側へのMCP登録は必須ではない。外部MCPの追加・インストール機能は含まない。

スキルは `main-project-manager`、`context-retrieval`、`worker-routing`、`behavior-guidelines`（タツタ行動指針）の4件。行動指針の読み込みはMCPの有効・無効に左右されず、スキル自体の設定で切り替える。初期本文の出典は `docs/tatsuta-persona-prompt.md`。初回起動で同梱 `SKILL.md` をDBへ登録し、以後の編集はDBが正本となる。同梱ファイルの変更でユーザー編集を上書きしない。管理画面は本文と説明を表示し、編集時はバージョンを照合して上書き競合を検出する。MCP resourcesでも有効なスキル本文を読める。

プロトコルの参照：[MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)、[MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。GitHubの作成APIは[公式RESTリポジトリAPI](https://docs.github.com/en/rest/repos/repos)を参照。

GitHub CLIの呼び出しは[公式gh apiマニュアル](https://cli.github.com/manual/gh_api)を参照。`github_status` ツールで現在の接続を実際に確認できる。

## 自動準備

`workers_ensure` と作業計画作成時の補完により、未設定の調整・設計・実装・SVG・シナリオ・制作統括・編集の担当には、既存のプロジェクト担当またはメインのモデルを継承できる。既存設定と生成専用モデルは上書きしない。`repositories_clone` は同期済みの正式なGitHubリポジトリ名を受け取り、同じクローンを再利用する。originが違う既存フォルダ、保存ルート外、途中のクローンは自動上書きしない。


## 共有ブラウザ

`browser_open` で起動・再利用し、`browser_read` で本文と操作できる要素の座標を読み、`browser_action` で操作する（navigate、click/move、type、key、scroll、back/forward/reload、new_tab/switch_tab/close_tab）。操作には最新のid・version・tabIdを指定し、古い世代は拒否される。AIが読むURLからはクエリと断片を除く。

`browser_show` は開いている画面にブラウザを表示する（操作権限は変えない）。ログインなど本人の操作が必要なときは `browser_yield` で理由を伝えて渡す。本人が操作している間（`private: true`）、AIにはURL・本文・画像・タブを返さず、操作と終了を拒否する。返却は本人が画面の「Tatsutaに渡す」で行う。返答の停止ではAIの作業を止めて本人へ戻す。`browser_close` はAIが操作中のブラウザを終了し、保存したログインは残す。


## ターミナルの背景作業とログイン

通常の作業はterminal_open/read/writeで非表示のまま進める。terminal_openのnewTab/titleで別シェルを追加し、terminal_list/select/closeで作業タブを管理する。出力を読むタブはterminal_readのidで指定できる。表示を希望されたときはterminal_showで指定id/versionを表示する。閲覧先の選択はTatsutaの作業先を変更しない。

ログインにはterminal_loginを使い、reasonと必要なログインCLIのcommandを指定する。新しいユーザー専用タブが表示されるので、秘密情報はそこへ直接入力してもらう。Tatsutaはそのタブを読まず、ユーザーの返却後にid/versionを再取得する。既存作業タブは継続する。認証状態が別プロセスへ自動反映するとは仮定せず、ログイン後に接続確認する。
