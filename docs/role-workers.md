# 役割別ワーカー

プロジェクト担当はプロジェクト全体の文脈と進捗を管理し、専門ワーカーは仕事の役割ごとに使う。共有するのはワーカーの設定であり、他プロジェクトの会話や作業場所ではない。

## 実装済みの基盤

`src/workers.ts` の `WorkerRegistry` はNode.js 24.11以降の組み込みSQLiteで設定と作業計画を保存する。外部パッケージは不要。DBファイルの親フォルダは呼び出し側で用意する。

- 役割ごとの既定バックエンド・モデル・推論強度・指示。
- プロジェクト作成と同時の担当割り当て、プロジェクト単位の役割設定の上書き・解除。
- 設定の優先順位はプロジェクトの役割設定、全体の役割設定の順。調整・設計・コード制作の担当が未設定ならメインまたはプロジェクト担当を継承して自動準備する。画像・動画・音楽生成のモデルは自動代用しない。
- 各工程の依存関係とモデル設定を固定して保存する作業計画。後の設定変更は保存済み計画に反映しない。
- 動画制作を制作統括、シナリオ、画像、SVG、BGM、編集に分割。動画生成は任意の追加工程。

```typescript
import { WorkerRegistry, videoProductionSteps } from './src/workers.ts';

const workers = new WorkerRegistry('workers.sqlite');
workers.setDefault('project', { backend: 'codex', model: 'YOUR_COORDINATOR_MODEL' });
workers.setDefault('svg_authoring', { backend: 'codex', model: 'YOUR_SVG_MODEL' });
const project = workers.createProject('紹介動画');
workers.setOverride(project.id, 'svg_authoring', {
  backend: 'codex', model: 'YOUR_PROJECT_SVG_MODEL',
});
// 他の必要な役割も設定した後で計画を保存する。
// const plan = workers.plan(project.id, videoProductionSteps());
workers.close();
```

モデル名はユーザー設定の識別子。設定保存だけで実モデルの存在・利用権限・対応能力を検証したことにはならない。認証情報は設定に保存せず、実行アダプター側で管理する。

## 次の接続工程

Web画面・HTTP API・xangiの独立Run実行と結果照会を追加した。起動と復旧は[起動とxangi接続](running.md)を参照。メイン会話から構造化ツール経由で担当設定・計画作成・実行を行える。専用メディア生成API、編集処理は未完了。`planned` は計画の保存を意味し、実行完了を意味しない。

実行時はメインまたはプロジェクト担当の構造化された役割指定を検証し、ラッパーの実行スケジューラーが配送する。専門ワーカーからの任意の再委任は認めない。共有設定から作る実行単位・セッション・成果物は必ずプロジェクトとタスクに紐付ける。

xangiは対応するAI実行のアダプターとし、画像・動画・音楽の生成サービスとソフトウェア編集は能力ごとのアダプターを追加する。利用可能モデルと対応能力を確認できない設定は実行前にエラーにする。生成済み素材の参照、尺・形式、編集プロジェクト、書き出し結果を工程間で受け渡し、失敗した工程だけ再開できるようにする。

## 検証

`npm test` で永続化、設定の優先順位、プロジェクト分離、計画の設定固定、不正な依存関係、動画生成と動画制作の分離を検証する。
