# 動画カードの「背景音の除去」（声を残して BGM・雑音を消す。当初の名前は「BGM の残し具合」）- 仕様書と実装計画

## 概要

> 2026-12-16 更新: 項目名を「BGM の残し具合」から **「背景音の除去」** に改め、スライダーを「除去の強さ」（0%＝元の音、100%＝背景音を消す）にした。保存値は残す割合 `bgmKeepRatio`（= 1 − 強さ）のまま。以下の本文は当初の名前のまま残す。

動画カードごとに「BGM の残し具合」（0〜100%）を設定できるようにする。端末内の AI（DeepFilterNet3）で動画の音を「声」と「それ以外（BGM など）」に分け、`声 + 残し具合 ×（元の音 − 声）` で混ぜ直す。0% で BGM を消し、100% で元の音のまま。プレビューと書き出しの両方に反映する。

## 背景・課題

- 素材の動画に BGM が入っていて、人の声だけを使いたい（別の BGM を付け直したい）ことがある。
- 品質は試作で確認済み（2026-12-16、公式 CLI v0.5.6 で評価）。声の合間の BGM は約 30dB 下がってほぼ無音になる。話している最中の BGM は一部残り、声も 3dB 前後小さくなる。利用者が聴き比べ、「この品質で良い。小さめの BGM ならきちんと消える」と判断した。
- 方式の比較（利用者が選択）: 端末内 AI の軽量モデル DeepFilterNet3（MIT / Apache-2.0、無料、外部送信なし）を採用した。Demucs は学習済みの重みのライセンスが不明確（研究用途のみとの指摘あり）なので見送った。外部 API（ElevenLabs）は費用と外部送信があるので見送った。

## 要件一覧

| # | 要件 | 優先度 | 説明 |
|---|------|--------|------|
| R1 | カードごとの残し具合 | 必須 | 動画カードの「音量・再生速度」欄に「BGM の残し具合」スライダー（0〜100%・1% 刻み・既定 100%）。100% は処理しない（従来と同じ） |
| R2 | 端末内で分離 | 必須 | DeepFilterNet3 を onnxruntime-web（WASM）で動かす。音声を外部へ送らない。重い処理は Web Worker で行い、画面を止めない |
| R3 | 一度だけ分離 | 必須 | 分離は素材ファイルごとに 1 回。スライダーを動かしても再処理しない（混ぜ直すだけ）。分割・コピーしたカードも同じ結果を共有する |
| R4 | 書き出しに反映 | 必須 | OfflineAudioContext の事前レンダリングで、カードの音を混ぜ直した音へ置き換える。速度・トリム・フェード・ディゾルブ・2 画面の扱いは従来の経路のまま |
| R5 | プレビューに反映 | 必須 | 混ぜ直した音を、動画要素に追従する別の音声要素で鳴らし、動画要素の音は 0 にする |
| R6 | 進み具合と失敗 | 必須 | 処理中は「声と BGM を分けています… N%」、失敗時は理由を表示し、元の音のまま扱う（書き出しを止めない） |
| R7 | 保存 | 必須 | 残し具合を保存・読込・自動保存の変更検知に含める。分離結果は保存しない（読み込み後、必要になったら自動で分離し直す） |
| R8 | 対象 | 必須 | Android/PC（standard）のみ。iPhone/iPad（apple-safari）には UI を出さず、保存値があっても無視する |
| R9 | 初回の読み込み | 推奨 | AI モデル（約 8.6MB）と実行環境（WASM）は、初めて使うときだけ読み込む。PWA の事前キャッシュには入れず、実行時キャッシュに入れる |
| R10 | ライセンス表記 | 必須 | DeepFilterNet（MIT / Apache-2.0）と onnxruntime-web（MIT）を第三者ライセンスに追加する |

## 方式（DeepFilterNet3 の再現）

- 公式モデル `DeepFilterNet3_onnx.tar.gz` の `enc.onnx` / `erb_dec.onnx` / `df_dec.onnx` / `config.ini` をそのまま使う。
- 信号処理（STFT、ERB 特徴、複素特徴の正規化、マスク、Deep Filtering、合成）は、上流 libDF（Rust、`lib.rs` / `tract.rs`）を TypeScript へ移植する。ストリーミング処理を、オフラインの一括処理として同じ結果になるよう並べ直す。
  - 48kHz、FFT 960、hop 480、ERB 32 帯、DF 96 ビン、DF 次数 5、先読み 2 フレーム、正規化 α = 0.99。
  - ステップ n のマスク・係数は X[n−2] に掛ける。DF は X[n−4..n] を使う。低域 96 ビンは DF（雑音入りスペクトルから）、高域はマスク後のスペクトルを使う。
  - LSNR による段の切り替えは、CLI の既定（−15 / 35 / 35 dB）に合わせる。
  - 出力の遅延（1440 サンプル）を取り除き、入力と同じ長さで返す。
- モデルは読み込み時に書き換え（`dfnStreamingGraph.ts`: GRU の状態を入出力に出し、時間方向の Pad を Identity に）、10 秒ずつ区切って、GRU の状態と直前のフレームを次の区切りへ渡す（`dfnStatefulRunner.ts`）。区切っても通しの計算と完全に同じで、メモリは区切りの長さで決まる。
  - 経緯: 当初の「15 秒区切り・慣らし 5 秒」では、15 秒より長い素材の 15 秒以降が通しの計算と −9〜−15dB 違い、利用者が「最後のほうで音が違う」と気づいた。通しで計算すると 30 秒で約 210MB 使うので、状態を持ち越す方式にした。
- 正しさの確認: 公式 CLI の出力（評価用 WAV）と、移植版の出力の相関で比べる（目標 0.99 以上）。

## 影響を受けるファイル

| ファイル | 変更内容 |
|---------|---------|
| `src/flavors/standard/voiceIsolation/dfnDsp.ts`（新規） | libDF の信号処理の移植・オフライン一括処理（モデル呼び出しは注入） |
| `src/flavors/standard/voiceIsolation/dfnModel.ts`（新規） | onnxruntime-web でモデルを読み込み・実行 |
| `src/flavors/standard/voiceIsolation/voiceIsolation.worker.ts`（新規） | Worker 本体（分離・進み具合） |
| `src/flavors/standard/voiceIsolation/voiceIsolationService.ts`（新規） | ファイル単位のキャッシュ・重複防止・状態通知・混ぜ直し・プレビュー用 WAV |
| `src/utils/voiceIsolationMix.ts`（新規） | 混ぜ直し・リサンプル・WAV 生成の純関数 |
| `public/models/deepfilternet3/*`（新規） | 公式モデルと LICENSE |
| `src/types/index.ts` / `src/utils/indexedDB.ts` / `src/stores/projectStore.ts` | `bgmKeepRatio?: number`（0〜1、未定義は 1） |
| `src/stores/mediaStore.ts` | `updateBgmKeepRatio` |
| `src/hooks/useAutoSave.ts` | 変更検知 |
| `src/components/sections/ClipAudioSettingsPanel.tsx` / `ClipItem.tsx` / `ClipsSection.tsx` / `TurtleVideo.tsx` | スライダー・状態表示・配線 |
| `src/flavors/standard/export/exportEngine.ts` | 事前レンダリングでの置き換え |
| `src/flavors/standard/preview/usePreviewEngine.ts` | 追従する音声要素・動画要素の音を 0 に |
| `src/constants/sectionHelp.ts` | ヘルプ |
| `vite.config.ts` | 実行時キャッシュ（モデル・WASM） |
| ライセンス一覧 | DeepFilterNet / onnxruntime-web |

## データ構造

```ts
interface MediaItem {
  /** BGM の残し具合（0〜1）。未定義・1 は処理しない。standard の動画カードだけで使う */
  bgmKeepRatio?: number;
}
```

## 実装計画

### Phase 0: 準備
- [x] onnxruntime-web 1.31.1 を依存に追加（WASM 版 `onnxruntime-web/wasm`・1 スレッド。`.wasm` 約 14.8MB は初回利用時に読み込む）
- [x] 公式モデルと LICENSE を `public/models/deepfilternet3/` へ置く（SHA-256 は同フォルダの README）
- [x] PWA の実行時キャッシュ設定（`.onnx` と `assets/*.wasm` を CacheFirst。事前キャッシュには入れない）
- **完了条件**: 既存テスト・ビルドが通る

### Phase 1: 信号処理の移植（モデルに依存しない）
- [x] `dfnDsp.ts`（窓・ERB 帯・分析・合成・特徴・マスク・DF・オフライン一括処理）
- [x] テスト `src/test/dfnDsp.test.ts`: FFT が素直な DFT と一致、分析→合成の完全再構成、ERB 帯の合計、恒等モデルで入力がそのまま返る、LSNR の段、無音、区切り実行の一致、中断
- **完了条件**: 新規テスト・既存テスト・ビルドが通る

### Phase 2: 分離エンジン
- [x] `src/utils/voiceIsolationService.ts`（1 回だけ分離・順番に処理・状態通知・混ぜ直し WAV・解放）とテスト
- [x] `dfnModel.ts`・`voiceIsolation.worker.ts`・`dfnWorkerEngine.ts`・エンジン登録（`StandardApp.tsx`）。Vite は `worker.format: 'es'`、Worker の JS は事前キャッシュから外して実行時キャッシュ
- [x] ヘッドレス Chrome で評価用 WAV を処理し、公式 CLI と比較（下の「検証結果」）
- **完了条件**: 相関・処理速度（PC で音声の長さの 2 倍速以上）を記録

### Phase 3: 書き出しへの反映
- [x] 混ぜ直しの純関数とテスト、事前レンダリングでの置き換え（カードの音源を混ぜ直した WAV に差し替え。速度・トリム・キャプチャ・伸縮は既存経路のまま）、失敗時は元の音

### Phase 4: プレビューへの反映
- [x] 追従する `<audio>`（`voice:<id>` で mediaElementsRef に登録・位置/速度/再生停止を写す）、動画要素の音を 0 に（アクティブ・ディゾルブの前クリップ・2 画面の相手）、使わない分は毎フレーム停止、ObjectURL の解放

### Phase 5: UI・保存・ヘルプ
- [x] スライダー・状態表示・やり直し・保存・自動保存・ヘルプ・テスト

### Phase 6: 仕上げ
- [x] ライセンス表記（`scripts/generate-third-party-licenses.mjs`: DeepFilterNet を npm 以外の同梱物として追加。onnxruntime-web / -common はライセンスファイルを同梱しないため、上流 v1.31.1 の `LICENSE` と `ThirdPartyNotices.txt` を `scripts/third-party-notices/onnxruntime/` に置いて使う）
- [ ] `spec.md`・対策記録・機能一覧、実アプリで確認（エンジン完成後）

## 既知の制限（v1）

- 書き出しの「ライブ音声の予備経路」（OfflineAudioContext が使えないとき）では、元の音のまま書き出す。
- 波形表示・音割れ検出・音量揃えは元の音で計算する。
- 分離結果は保存しない。読み込み後、残し具合を下げたカードは自動で分離し直す（終わるまでは元の音で再生）。

## 検証結果（2026-12-16）

- 移植の正しさ（公式 CLI v0.5.6 の出力との比較）: 合成音（BGM −6dB）は完全一致（相関 1.000・差 −68dB）。BGM 0dB は相関 0.988、実素材は 0.955。差は「BGM だけの区間で両方とも −40〜−75dBFS まで消している所の残り方」と tract / onnxruntime の数値差による段の切り替わりで、聴感上の差はない。
- 区切り方: 10 秒区切り・慣らし 2 秒では区切り以降が CLI からずれた（−2〜−4dB）。区切らなければ −14〜−29dB まで一致する。既定を 15 秒区切り・慣らし 5 秒にした。
- 速さ（ヘッドレス Chrome・PC・1 スレッド）: 2 本目以降は音の長さの 12〜14 倍速。初回はモデルと WASM の読み込みで約 9 秒。
- 実アプリの通し確認（`turtle_video_1796846964717.mp4`・BGM 0%）: 15 秒の分離が約 2 秒で終わり、カードの表示が「分けています… → 減らしています」へ変わった。プレビュー再生で動画要素と追従用 `<audio>`（混ぜ直し）が再生された。書き出した音は、エンジンの声だけの出力と相関 0.998（ずれ 0）、元の音とは 0.17。BGM の区間は −13〜−16 → −50〜−60dBFS。
- 検証に使ったスクリプト（一時フォルダ。消えていたら作り直す）: 評価用 WAV の作成・公式 CLI の実行・採点（声の合間の BGM の減り・SI-SDR）・アプリのエンジン実行・CLI との比較・実アプリの通し確認。

## 完了状況（2026-12-16 再開後）

- 全テスト: 2552 件成功（失敗は既存の無関係な 4 件: ヘルプの古い文言、ローカル `.env` の API キー）。型チェック・ビルド・ライセンス監査（11/11）合格。
- 記録: `spec.md`、対策記録 13-348、`project-details.md`（機能・技術スタック）、`degre-checklist.md`、ライセンスの人間向けガイドとスキルの記録。
- 欄の説明とヘルプに初回の読み込み量（約 24MB）を書いた。
- 配布サイズ: `dist` に WASM 約 14.8MB・モデル約 8.6MB・Worker 約 85KB・告知 +約 0.35MB（合計 約 24MB 増）。アプリ本体の事前キャッシュは +約 15KB。初回利用時の通信は約 23.5MB（サーバーが WASM を圧縮すれば約 12MB）。リポジトリに入るのはモデルの約 8.6MB（WASM はビルド時に node_modules から作る）。
- 区切りの不具合の修正（上の「方式」）: 区切り 37 / 100 / 120 / 1000 フレームのいずれも、通しの計算と差 0。ブラウザ（Worker）でも公式 CLI との一致は変わらず（合成音で相関 1.000）、読み込み後 15.8 倍速。実アプリの通し確認（分離・プレビュー・書き出し）も再確認した。
- 残り: Android 実機での確認（速さ・メモリ・追従のずれ）。
