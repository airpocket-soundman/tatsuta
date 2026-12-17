# Tatsuta — xangi extension

一人に頼めば、各プロジェクトのエージェントへの指示と進捗管理を任せられる。

[xangi](https://github.com/karaage0703/xangi)の上で動くラッパー／拡張です。一人のメインエージェントが複数のプロジェクト担当へ作業を委任し、決定事項や作業状況をSQLiteに保存して会話を継続します。AIの実行はxangi経由で行うため、**動作するxangiと、そのAIバックエンド（claude-code、codexなど）が必要です**。

## 画面

| ポート | 画面 |
|---|---|
| 3080 | チャットと管理画面（モデル、プロジェクト、MCP・スキル） |
| 3081 | スマホ向けの画面（PWA、アバター、リマインダー、音声の対話モード）。任意 |

## クイックスタート

Node.js 24.11以降と、起動済みのxangi（Web Chat API、既定 `http://127.0.0.1:18888`）を用意します。

```sh
npm ci
cp .env.example .env    # XANGI_URL などを確認
npm start               # http://127.0.0.1:3080
```

**初回アクセスでパスワードを設定します**（12文字以上）。設定後はログインが必須です。続けて設定画面で「メイン」のモデルと作業場所を選びます。

Docker Compose、3081の画面、xangi拡張としての利用は[セットアップ](docs/setup.md)を参照してください。

## ドキュメント

- [セットアップ](docs/setup.md)：導入手順、ログイン、パスワードの再設定
- [機能一覧](docs/features.md)：できることと制限
- [設定項目](docs/configuration.md)：環境変数
- [サーバー配備](docs/deployment.md)、[xangi拡張の登録](XANGI_SETUP.md)、[3081の画面](ui-tatsuta/README.md)
- 内部仕様：[実行時の挙動](docs/running.md)、[メインエージェント](docs/main-agent.md)、[役割別ワーカー](docs/role-workers.md)
- 設計時の資料：[システム仕様](docs/specification.md)、[開発計画](docs/development-plan.md)、[拡張化の仕様](docs/extension-migration.md)、[関連プロジェクト](docs/related-projects.md)、[開発記録](docs/notes/README.md)

## セキュリティ上の注意

Tatsutaはシェル、ブラウザ、GitHubを操作できます。ログインできる人は、そのサーバーを操作できると考えてください。

- インターネットへ直接公開せず、localhostかVPN内で使ってください。
- パスワードはxangi本体を保護しません。xangiのポートは別途保護してください。
- 会話と記憶のDBは平文です。

## 開発

```sh
npm ci
npm run browser:install   # 画面の試験用Chromium
npm test
node --test ui-tatsuta/*.test.mjs ui-tatsuta/test.mjs
```

node-ptyをソースからビルドするため、LinuxではPython・make・C++コンパイラーが必要です。

本リポジトリはxangi本体のフォークではありません。xangiのソースは複製せず、APIを通じて利用します。

## ライセンス

[MIT License](LICENSE) です。Copyright (c) 2026 airpocket。xangi本体と同じライセンスです。
