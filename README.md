# Tatsuta — xangi extension

一人に頼めば、各プロジェクトのエージェントへの指示と進捗管理を任せられる。アバターと話しながら使える、[xangi](https://github.com/karaage0703/xangi)の拡張です。

一人のメインエージェントが複数のプロジェクト担当へ作業を委任し、決定事項や作業状況をSQLiteに保存して会話を続けます。AIの実行はxangi経由で行うため、**動作するxangiと、そのAIバックエンド（claude-code、codexなど）が必要です**。

## 画面

1つのサーバー（単体起動の既定は `http://127.0.0.1:3080`）で、次の画面を提供します。

| パス | 内容 |
|---|---|
| `/` | チャット。アバター、音声入力と音声の対話モード、リマインダー、記憶、共有ブラウザ、共有ターミナル、設定。スマホではPWAとしてインストールできます |
| `/settings` | 管理画面。役割別のモデル、プロジェクト、メインのMCP・スキル、GitHub |

使うポートは1つです。単体起動では3080（`PORT` で変更可）、xangi拡張では空きポートで起動し、xangiの拡張一覧から開きます。0.1.0まであった3081の画面は、3080の `/` に統合しました（[変更履歴](CHANGELOG.md)）。

## クイックスタート

Node.js 24.11以降と、起動済みのxangi（Web Chat API、既定 `http://127.0.0.1:18888`）を用意します。

```sh
npm ci
cp .env.example .env    # XANGI_URL などを確認
npm run wake:fetch      # 任意：ウェイクワード用の音声認識モデル（約50MB）
npm start               # http://127.0.0.1:3080
```

**初回アクセスでパスワードを設定します**（12文字以上）。設定後はログインが必須です。続けて「⚙ 設定」でメインのモデルと作業場所を選びます。

xangi拡張としての登録は[XANGI_SETUP.md](XANGI_SETUP.md)、Docker Composeは[サーバー配備](docs/deployment.md)を参照してください。

## ドキュメント

- [セットアップ](docs/setup.md)：導入手順、ログイン、パスワードの再設定
- [機能一覧](docs/features.md)：できることと制限
- [設定項目](docs/configuration.md)：環境変数
- [サーバー配備](docs/deployment.md)、[xangi拡張の登録](XANGI_SETUP.md)
- [アバター](docs/avatars.md)、[Gmail・カレンダー連携](docs/google.md)
- 内部仕様：[実行時の挙動](docs/running.md)、[メインエージェント](docs/main-agent.md)、[役割別ワーカー](docs/role-workers.md)
- 設計時の資料：[システム仕様](docs/specification.md)、[開発計画](docs/development-plan.md)、[拡張化の仕様](docs/extension-migration.md)、[関連プロジェクト](docs/related-projects.md)、[開発記録](docs/notes/README.md)
- [変更履歴](CHANGELOG.md)

## セキュリティ上の注意

Tatsutaはシェル、ブラウザ、GitHubを操作できます。ログインできる人は、そのサーバーを操作できると考えてください。

- インターネットへ直接公開せず、localhostかVPN内で使ってください。
- パスワードが未設定のうちは、**最初にアクセスした人がパスワードを決めます**。起動したらすぐに設定するか、`TATSUTA_AUTH_TOKEN` を指定してください。
- パスワードはxangi本体を保護しません。xangiのポートは別途保護してください。
- 会話と記憶のDBは平文です。

## 開発

```sh
npm ci
npm run browser:install   # 画面の試験用Chromium
npm test
```

node-ptyをソースからビルドするため、LinuxではPython・make・C++コンパイラーが必要です。アイコンを変更したら `npm run icons` で `public/icons/` を作り直します。

本リポジトリはxangi本体のフォークではありません。xangiのソースは複製せず、APIを通じて利用します。

## ライセンス

[MIT License](LICENSE) です。Copyright (c) 2026 airpocket。xangi本体と同じライセンスです。ウェイクワードの音声認識（Vosk、`npm run wake:fetch` で取得）はApache-2.0です。
