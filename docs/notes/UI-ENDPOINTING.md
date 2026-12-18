# 発話終了判定（end-of-utterance）

## 実装（public/endpoint.js）
固定1.6秒をやめ、認識テキスト末尾から待ち時間を決める。`mic.js` の `silenceMs` は数値または
`(text) => ms` を受け付け（数値は従来どおり）、新しい語が来るたびに再計算する。`app.js` が `endpointDelay` を渡す。

| 末尾 | 例 | 待ち |
|---|---|---|
| 文末表現（〜して/〜ですか/〜ください/。？等） | 「教えてください」 | 0.9秒 |
| 接続・言い淀み（〜で/〜けど/〜から/えーと/読点等） | 「なんだけど」「えーと」 | 2.8秒 |
| どちらでもない | 「明日の天気予報」 | 1.6秒（3文字以下は2.0秒） |

「〜して」は助詞「て」より優先（文末扱い）。ただし「えーと」「、」で終われば継続扱い。
調整は `WAIT` と正規表現のみ。限界: Web Speech APIは音声ではなくテキストしか返さず、イントネーションや無音長は使えない。ヒューリスティックなので誤判定はあり得る。

## 既存技術の日本語適用可否（2026-12 調査）
- **Silero VAD**: 音声/非音声のみを判定する言語非依存モデル（README上は100言語超のコーパスで学習）。日本語でも動くが、
  「話し終えたか」の意味判断はできず、固定の無音しきい値になるため今回の課題は解決しない。ブラウザでは
  ricky0123/vad-web（ONNX Runtime Web）で利用可能。日本語での精度の独立ベンチマークは確認できず、要実測。
  本UIは既にWeb Speech APIを使っており、生音声を別途VADに通すにはマイク共有の再設計が必要（Androidでの競合に注意）。
- **LiveKit turn detector**: テキストベースの `MultilingualModel`（HF `livekit/turn-detector`）は日本語(ja)を含む14言語に対応。
  音声ベースの `inference.TurnDetector` も日本語対応（言語別しきい値、例: ja 0.6）。ただしLiveKit Agents（Python/Node）の
  サーバ側パイプライン前提で、このブラウザUIには直接組み込めない。将来サーバ側にSTTを置く構成にするなら有力候補。
- **TEN VAD**: Sileroより軽量とされ、日本語字幕プロジェクトの文末検出の推奨コメントはあるがベンダー側の証言で独立評価ではない。
- 結論: 現構成（Web Speech）ではテキスト末尾ヒューリスティックが現実的。サーバSTT化する場合は LiveKit turn detector（ja対応）+ Silero VADを再評価。

Sources: https://docs.livekit.io/agents/build/turns/turn-detector/ , https://huggingface.co/livekit/turn-detector , https://pypi.org/project/silero-vad , https://huggingface.co/TEN-framework/ten-vad
