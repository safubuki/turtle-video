# Turtle Video 実装パターン・注意点リファレンス

本プロジェクトに組み込まれている実装パターン・ワークアラウンド・注意すべきポイントを網羅的にまとめたドキュメントです。新機能の追加や既存コードの変更時に必ず確認してください。

---
## 0. Recent Notes

### 0-1. iOS Safari preview の遅延 `play()` は再生試行世代で無効化する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **背景**:
  - 同じ操作でも preview の成功率が揺れる場合、`seeked` / `canplay` を待っている古い `play()` callback が、次の seek や再生再開の後に遅れて発火していることがある
  - `isPlayingRef` だけでは「今の再生試行か」を識別できず、seek 中断や 0 秒戻しの直後に stale callback が割り込む
- **実装指針**:
  - `previewPlaybackAttemptRef` のような世代 ref を持ち、`stopAll()`, `handleSeekStart()`, preview の新規 `startEngine()`, `handleSeekEnd()` の再開時に必ずインクリメントする
  - 遅延 `play()` は helper で `isCurrentAttempt && isPlaying && !isSeeking && !mediaSeeking && readyState >= minReadyState` をまとめて判定する
  - seek 開始時は video だけでなく audio-only 要素も pause し、drag 中の古い再生状態を一旦切る
- **注意点**:
  - iOS Safari では `canplay` 自体が遅延到達することがあるため、listener を外すだけでは不十分で、発火後の no-op ガードが必要
  - timeout fallback で `play()` を再試行する場合も同じ世代 helper を使わないと、seek 直後の race が再発する


### 0-2. iOS Safari preview の future video prewarm は「画像区間中の次動画」を例外維持する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **背景**:
  - 遠い future video の prewarm を一律 `0.35s` に制限すると、画像クリップが 350ms を超える一般的なタイムラインで次動画が事前 `play()` 対象から外れる
  - `renderFrame()` は対象外になった inactive video を `pause()` するだけで、後から lead window に入っても rAF 外で再 prime されないため、iOS Safari の gesture credit を失った `play()` に逆戻りしやすい
- **実装指針**:
  - `shouldKeepInactiveVideoPrewarmed()` では、通常は lead window で future video を絞りつつ、**現在が画像/無動画区間で、かつ最も近い次動画** だけは距離に関係なく prewarm 維持を許可する
  - `startEngine()` / seek 再開 (`proceedWithPlayback`) / `renderFrame()` で同じ「最も近い future video」判定を共有し、初回 prime と維持判定が食い違わないようにする
- **注意点**:
  - 例外維持を許可するのは次動画 1 本だけに留め、2 本目以降の future video まで走らせない
  - active video 再生中まで例外を広げると、元の「遠い future video が BGM と競合する」問題を再発させやすい

### 0-3. iOS Safari の動画音声 + BGM preview は単一 WebAudio mix に寄せる

- **ファイル**: `src/utils/iosSafariAudio.ts`, `src/utils/previewPlatform.ts`, `src/components/TurtleVideo.tsx`, `src/hooks/useExport.ts`
- **背景**:
  - iOS Safari では動画要素のネイティブ音声と BGM/ナレーション要素を別経路で同時再生すると、AudioSession 競合で preview が無音化することがある
  - Android / PC の既存 preview / export は安定しているため、共通処理ではなく iOS Safari 専用分岐に閉じる必要がある
- **実装指針**:
  - iOS Safari 判定は `src/utils/platform.ts` の関数に集約し、呼び出し側へ UA 判定を散らさない
  - preview では `src/utils/iosSafariAudio.ts` の判定で「動画音声 + audio-only」が同時に鳴る場合だけ video も WebAudio へ寄せ、`masterDest` / `ctx.destination` に一本化する
  - `createMediaElementSource()` は `sourceElementsRef` と `sourceNodesRef` を使って同一 element へ 1 回だけ作成する
  - Safari 専用ログとして、判定結果・AudioContext state・gain 値・export route・失敗理由を残す
- **注意**:
  - Android / PC の既存ルートは変更しない。iOS Safari 専用 helper を経由して分岐させる
  - Safari 対応を理由に `previewPlatform` 全体の既定挙動を変えず、影響範囲を iOS 条件に限定する

### 0-4. 非アクティブ復帰の preview は blur / pagehide 先行でも再同期前提で扱う

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **背景**:
  - Android / PC では別アプリ遷移やタブ移動の際、`visibilitychange(hidden)` より先に `blur` や `pagehide` が届くことがある
  - hidden 側イベントだけで `needsResyncAfterVisibilityRef` を立てていると、復帰時に `isPlayingRef` は再生中のままでもメディア要素が pause / decoder reset 済みで、ブラックアウトや `play()` 不安定が再発しやすい
- **実装指針**:
  - 復帰判定は `getVisibilityRecoveryPlan()` にまとめ、`resumedFromHidden` と `needsResyncFromLifecycle` の両方を見る
  - `blur` 先行時も、再生中 / 処理中なら `needsResyncAfterVisibilityRef` を立てて復帰時の `resyncMediaElementsToCurrentTime()` を保証する
  - `pagehide` では `visibilitychange(hidden)` と同様に pending seek を落とし、実行中メディアを pause して UI 再生状態も整える
- **注意点**:
  - `blur` だけで即 pause するとファイルピッカーや保存ダイアログでも再生が止まりやすいので、blur では「再同期予約」までに留める
  - 可視復帰時の `load()` は停止中だけに限定し、再生中は `resync + renderFrame` で復旧させる

### 0-5. export 音声は iOS/非 iOS とも OfflineAudioContext を先行プリレンダリングし、非 iOS はフレーム境界へ揃える

- **ファイル**: `src/hooks/useExport.ts`, `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/test/exportStrategyResolver.test.ts`
- **背景**:
  - 非 iOS の warmup-only 経路では、端末負荷やリアルタイム音声キャプチャの揺れ次第で export 品質が不安定になりやすい
  - Android / PC では 30fps 出力でも、再生タイムラインがフレーム境界に揃っていないと「ところどころ引っかかる」見え方になりやすい
- **実装指針**:
  - `shouldUseOfflineAudioPreRender()` は platform を問わず `hasAudioSources` だけで判定し、iOS / Android / PC すべてで export 開始前に音声を確定生成する
  - 非 iOS の export 再生ループは `1 / FPS` のフレーム境界へ時間をスナップし、Canvas に描く映像時刻と CFR エンコード時刻を揃える
  - TrackProcessor / ScriptProcessor は OfflineAudioContext が失敗した場合のフォールバックとして維持する
- **注意点**:
  - iOS Safari の MediaRecorder 経路はそのまま維持し、非 iOS の滑らかさ対策を iOS 側へ波及させない
  - 非 iOS の時刻スナップは export ループだけに閉じ、通常 preview の再生体感は変えない

### 0-6. 非 iOS export の時間進行は壁時計ではなく決定的なフレームカウンタで進める（旧方針）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/exportFrameTiming.ts`, `src/test/exportFrameTiming.test.ts`
- **背景**:
  - `Date.now()` ベースで `elapsed` を切り下げるだけでは、rAF の遅延やメインスレッド負荷が大きいと描画時刻自体が飛び、30fps 出力でも motion が所々で引っかかったように見えることがある
  - 非 iOS export は OfflineAudioContext で音声を先行確定できるため、映像側もリアルタイム追従より「1 フレームずつ確実に進める」方が安定しやすいと判断していた
- **実装指針**:
  - 非 iOS export では `fromTime + renderedFrameCount / FPS` を現在時刻として使い、壁時計ではなくフレームカウンタから `renderFrame()` の描画時刻を決める
  - export 開始時と `onAudioPreRenderComplete` 後にフレームカウンタを必ずリセットし、準備時間や一時停止の遅れがタイムライン進行へ混ざらないようにする
  - フレームカウンタは `stopAll()` でもクリアし、次回 preview / export セッションへ持ち越さない
- **注意点**:
  - この方針は 2026-03-23 時点で非 iOS 実機/実ブラウザでカクつき悪化報告があり、現行実装では採用しない
  - 進行基準を frame index に寄せても、実デコード/描画準備が追いつかないケースまでは吸収できない

### 0-7. 非 iOS export の滑らかさ制御は壁時計ベースへ戻し、音声プリレンダリングのみ維持する

- **ファイル**: `src/components/TurtleVideo.tsx`
- **背景**:
  - 非 iOS export を決定的なフレームカウンタ進行へ寄せると、rAF の遅延そのものは吸収できても、実ブラウザの動画デコードや Canvas 描画の準備が追いつかない場面で同一実フレームの取り込みが増え、結果として出力の体感がかえってカクつくケースがある
  - 一方で OfflineAudioContext による音声プリレンダリング自体は export 品質安定化に有効なため、その経路は維持する必要がある
- **実装指針**:
  - 非 iOS export の映像時刻は `Date.now()` ベースの既存進行へ戻しつつ、`1 / FPS` 単位のフレーム境界スナップは残して CFR エンコード時刻と概ね揃える
  - OfflineAudioContext の先行プリレンダリング判定や `onAudioPreRenderComplete` 後の開始時刻リセットは従来どおり維持する
- **注意点**:
  - 非 iOS の滑らかさ問題を再調整する場合でも、映像の時間進行変更と音声プリレンダリング変更は切り離して評価する
  - iOS Safari の MediaRecorder 経路や preview 再生の時間管理には波及させない

### 0-8. Teams 向け export は決定的なフレーム列を維持しつつ、最終フレームだけで総尺を合わせる

- **ファイル**: `src/hooks/useExport.ts`, `src/utils/exportTimeline.ts`, `src/test/exportTimeline.test.ts`
- **背景**:
  - Teams デスクトップへの投稿後は再エンコード時の音声・映像の総尺差に敏感で、1 フレーム未満の延長でも「少し遅い」見え方へ繋がることがある
  - 一方で全フレームの timestamp を実時間ベースへ戻すと、過去に潰した VFR ジッターが再発しやすい
- **実装指針**:
  - フレーム順序ベースの決定的 timestamp 採番は維持し、通常フレームの並びは壊さない
  - export の総尺は raw timeline duration に合わせ、必要な端数は **最後の 1 フレームだけ** の duration で吸収する
  - 音声のプリレンダリング長・AudioEncoder の終端 clamp も raw duration 基準へ揃え、映像側の切り上げ尺へ引っ張られないようにする
- **注意点**:
  - Teams 対策だからといって preview や iOS Safari MediaRecorder 経路へ同じ補正を広げない
  - 総尺合わせを理由に `frameCount` 自体を減らすと最後の静止保持が欠けるため、フレーム数は維持して duration 配分だけを調整する

### 0-9. Teams 向け export の音声 clamp / プリレンダ長も raw timeline duration へ揃える

- **ファイル**: `src/hooks/useExport.ts`, `src/utils/exportTimeline.ts`, `src/test/exportTimeline.test.ts`
- **背景**:
  - 映像だけ raw duration 基準へ戻しても、音声の clamp や OfflineAudioContext のプリレンダ長が `alignedDuration` のままだと、結局コンテナ上の総尺が CFR 切り上げ値へ寄ってしまう
  - その状態では Teams デスクトップ再エンコード時に AV 総尺差の補正が入り、以前抑えられていた「少し遅い」見え方が再発しやすい
- **実装指針**:
  - `expectedVideoFrames` は `ceil(totalDuration * FPS)` のまま維持し、映像フレーム数は減らさない
  - `getExportFrameTiming()` の最終フレーム duration、`maxAudioTimestampUs`、`feedPreRenderedAudio()` へ渡す最大長、`offlineRenderAudio()` へ渡す `totalDuration` は **すべて raw timeline duration 基準** に揃える
  - 通常フレームの timestamp / duration は決定的な CFR 採番を維持し、端数吸収は最終フレームだけへ閉じる
- **注意点**:
  - `alignedDurationSec` / `alignedDurationUs` は frame count 診断やデバッグ用途として残っていても、Teams 対策の実処理基準に混ぜない
  - raw duration へ戻す修正は export 専用で、preview の再生・シーク・停止や iOS Safari workaround へ波及させない

### 0-10. Android preview 境界の next video warmup は「実行済み状態」を必須にする

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`
- **背景**:
  - `readyState=4` かつ次動画が存在していても、境界前 warmup が未実行だと `preview.trimmedEntry.preseekMiss` / `preview.nextVideo.startLatency` が再発し、境界直後の進みが鈍って `drift` が増える
  - 特に Android は decoder warmup が未完了のまま active 昇格すると、最初の 100ms 前後で停止体感が残りやすい
- **実装指針**:
  - 境界 500ms 前から next video warmup を開始し、`warmupExecuted` / `warmupCompleted` / `preseekCompleted` / `decoderWarmupCompleted` を state で保持する
  - `preview.preflight.ready` は上記 4 フラグが true になるまで成功扱いにしない（Android + 次動画ありの場合）
  - 境界ログで warmup state を必ず出し、active 昇格時の state 持ち越し成否（`stateCarriedToActive` / `stateLost`）を診断可能にする
- **注意点**:
  - holdFrame 条件や drift 閾値の緩和だけで品質問題を覆い隠さない
  - warmup 失敗時は warning を残し、次動画デコード未準備のまま smooth 扱いにしない

### 0-11. Android preview 境界は warmup フラグではなく実 video 状態と preroll で扱う

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/useInactiveVideoManager.ts`, `src/test/standardPreviewEngine.test.tsx`
- **背景**:
  - Android preview の境界で warmup 系フラグが false 固定になり、実際には preroll 済みでも stateLost / preseekMiss 判定に引っ張られていた
- **実装指針**:
  - preflight では next video を `trimStart - 0.35s` へ合わせて `muted + playsInline + play()` で preroll し、readyState / currentTime / paused / seeking など実要素状態を基準に判定する
  - Android preview の inactive reset では active / next / previous を `protectedVideoIds` として除外し、境界前後の準備状態を壊さない
- **注意点**:
  - Android 分岐に閉じる（iOS Safari / export ルートへ波及させない）
  - preroll 失敗時は warning を残して診断可能にする

### 0-12. プレビュー再生中の video フェードアウト終端は黒クリア優先を無効化する

- **ファイル**: `src/components/turtle-video/usePreviewEngine.ts`
- **背景**:
  - `shouldBlackoutVideoFadeTail` は終端の残像対策として有効だが、再生中にも適用するとフェードアウトが途中で急に黒へ落ち、プレビューで「徐々に消える」見え方が損なわれる
  - 特にフェード長が短いクリップでは、終端保護の黒クリアが体感上ほぼ全量を上書きし、フェードが効いていないように見える
- **実装指針**:
  - `shouldSkipVideoDrawForFadeTail` は停止時/保持時（`!isActivePlaying`）に限定する
  - 再生中は `ctx.globalAlpha` による通常フェード描画を維持し、終端残像対策だけを最小範囲に閉じる
- **注意点**:
  - 終端黒フレーム防止の既存ロジックは維持し、export や iOS/Android 分岐の挙動は変更しない

### 0-13. iOS Safari export completion UI trusts only confirmed downloadable results

- **Files**: `src/hooks/useExport.ts`, `src/components/TurtleVideo.tsx`, `src/flavors/apple-safari/export/iosSafariMediaRecorder.ts`, `src/hooks/export-strategies/types.ts`
- **Issue**: iOS Safari MediaRecorder can create a valid Blob URL after the export loop reaches the natural end, while stale `cancelReason='user'` remains in the export FSM. If the UI callback is suppressed in that state, the preview button stays in the blue "creating video" state even though a downloadable result exists.
- **Approach**:
  - 2026-05-26 success baseline: iOS Safari preview and export both work. The successful export path reaches natural timeline end, stops the active MediaRecorder, creates a Blob URL, clears processing, and transitions the preview action area from the blue creating state to the green download button.
  - MediaRecorder completion callbacks must include `ExportRecordingResult` metadata: `source`, `blobSizeBytes`, and `signalAborted`.
  - `TurtleVideo` must pass the recorderRef returned by the main `exportRuntime.useExport()` call into `previewRuntime.usePreviewEngine()`. The iOS Safari natural-end path uses this ref to stop/requestData from the active MediaRecorder; a local or preview-cache ref leaves export finalization waiting and prevents `exportUrl` from reaching the UI.
  - `useExport` may recover from stale user-cancel only when the result is confirmed downloadable (`url`, `ext`, positive blob size) and either the timeline is at natural end or iOS MediaRecorder reports `signalAborted === false`.
  - User-initiated aborts keep `signalAborted === true`; even if a partial Blob arrives later, the UI callback remains suppressed and the green download button is not shown.
  - Recovery memo: `Docs/reports/ios-safari/2026-05-26_success_ios-safari-preview-export.md`.
- **Caution**:
  - Do not broaden this recovery to Android/standard preview cleanup. Keep it inside export completion notification logic so iOS preview quality and Android preview behavior remain unchanged.
  - The green download button is controlled by the UI store `exportUrl`, so every successful export path must deliver the UI callback after the Blob URL is actually created.

## 1. スクロール/スワイプ誤操作防止

### 1-1. モーダル表示時のボディスクロールロック

- **ファイル**: `src/hooks/useDisableBodyScroll.ts`
- **問題**: モーダル表示中に背景がスクロールする（特にモバイル）
- **対策**:
  - `body.style.overflow = 'hidden'` + `position: fixed` + `top: -scrollY`
  - クリーンアップ時に `window.scrollTo({ behavior: 'instant' })` で元の位置に復帰
- **注意**: `position: fixed` にすると元のスクロール位置がリセットされるため、`top: -scrollY` で視覚的な位置を保持する必要がある

### 1-2. スライダーのスワイプ保護（モバイル誤操作防止）

- **ファイル**: `src/hooks/useSwipeProtectedValue.ts`, `src/components/SwipeProtectedSlider.tsx`
- **問題**: モバイルで縦スクロール中にスライダーに指が触れて値が変わる
- **対策**:
  - `onTouchStart` → `onTouchMove` で `deltaX` vs `deltaY` を比較し方向を判定
  - 縦移動 > 横移動 → 縦スクロールと判断しスライダーの値をリセット
  - 80ms 未満のタッチは「通りすがりタップ」としてリセット
- **注意**: 方向判定は一度決めたら変更されない（`directionDecidedRef`）。閾値は `minMovement=15px`, `minTouchDuration=200ms`

---

## 2. ブラックアウト対策・表示復帰

### 2-1. タブ復帰時の Canvas 自動リフレッシュ

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**: タブ切り替え後に Canvas が黒画面のまま
- **対策**:
  - `visibilitychange` イベントで Page Visibility API を監視
  - `document.visibilityState === 'visible'` で `requestAnimationFrame(() => renderFrame(...))` を実行
  - `readyState < 2` のメディア要素には `element.load()` で再読み込み
- **注意**: `visibilitychange` リスナーのクリーンアップを必ず行う

### 2-2. メディアリソースの可視配置（display: none 回避）

- **ファイル**: `src/components/media/MediaResourceLoader.tsx`
- **問題**: `display: none` にするとブラウザがビデオのデコードを停止する
- **対策**: `opacity: 0.001`, `position: fixed`, `zIndex: -100`, `pointerEvents: 'none'` で視覚的に隠しつつ、ブラウザにはレンダリング対象として認識させる
- **禁止**: `display: none` や `visibility: hidden` は使わない

### 2-3. メディア読み込みエラー時の自動リトライ

- **ファイル**: `src/components/media/MediaResourceLoader.tsx`
- **対策**: `onerror` 時に `setTimeout(() => el.load(), 1000)` で 1 秒後に再読み込み

### 2-4. シークバー終端での最終フレーム表示

- **ファイル**: `src/components/TurtleVideo.tsx`（`renderFrame`, `syncVideoToTime`）
- **問題**: シークバーを終端までスライドすると `time === totalDuration` となり、アクティブクリップの検索条件 `time < t + item.duration` を満たさないため黒画面が表示される（通常再生の終端では直前フレームが保持されるため問題なし）
- **対策**:
  - `renderFrame`: アクティブクリップが見つからず `time >= totalDuration` の場合、最後のクリップの最終フレーム（`duration - 0.001`）にフォールバック
  - `syncVideoToTime`: 同様に終端ケースで最後のビデオの最終フレーム位置にシーク
- **注意**: `0.001` のオフセットは最終フレームを確実に表示するための安全マージン。フレーム保持（`holdFrame`）パターンとの組み合わせで黒画面を完全に防止

### 2-5. 停止→再生経路での終端黒フレーム防止

- **ファイル**: `src/components/TurtleVideo.tsx`（`renderFrame`, `loop`, `startEngine`）
- **問題**: 「停止→再生→終端到達」で黒画像が一瞬挟まる。「途中シーク→終端到達」では再現しない
- **原因（完全版）**:
  - **直接原因**: ビデオ要素の内部再生クロックと `Date.now()` ベースのタイムラインクロック（`startTimeRef`）のドリフト。ビデオクロックが僅かに速いと、最終クリップのビデオが `trimEnd`（`= originalDuration`）に先に到達し、ブラウザが `ended` / `paused=true` にする。次の `renderFrame`（`isActivePlaying=true`）で: ① `holdFrame` チェック: `readyState >= 2 && !seeking` = true → `holdFrame = false` ② 黒クリア実行（`shouldGuardNearEnd` は `isActivePlaying=true` で無効） ③ `play()` on ended → HTML仕様によりposition 0へシーク → `seeking=true` ④ 描画チェック `readyState >= 2 && !seeking` → `seeking=true` で描画スキップ → 黒フレーム
  - **シーク操作が防ぐ理由**: シーク後の再生再開（`proceedWithPlayback`）で `startTimeRef` がリベースされ、蓄積ドリフトがリセットされる。残り再生時間が短く、ビデオが先に自然終了する前にタイムライン finalization が到達する
  - （旧原因）`startEngine` に `resetInactiveVideos()` がなかった問題、`loop` 終端分岐後の遅延 `renderFrame` 競合 → 既に対策済
- **対策**:
  - `startEngine` に `resetInactiveVideos()` を追加し、seek 経路と同一の初期化を実施
  - `renderFrame` に `shouldGuardNearEnd` 条件を追加: `!isActivePlaying && time >= totalDuration - 0.1` のとき黒クリアを抑止
  - `endFinalizedRef` フラグ: `finalizeAtEnd()` で設定し、後続の遅延 `renderFrame` による黒クリアを 300ms 間完全に抑止。`startEngine` / `handleStop` / `handleSeekChange` でクリア
  - **`shouldHoldForVideoEnd` ガード（v3.0.6）**: holdFrame チェックで `activeEl.ended` またはビデオの `currentTime >= duration - 0.05` を検出し、タイムライン終端 0.2 秒以内なら `holdFrame = true` にして黒クリアを抑止。これにより `play()` on ended → seeking の連鎖を根本的にブロック
  - **`isEndedNearEnd` play() ガード（v3.0.6）**: forEach 内のアクティブビデオ処理で、ended 状態かつ終端 0.2 秒以内のとき sync と `play()` の両方を抑止。position 0 へのシーク発動自体を防止
  - 終端付近（±0.5秒以内）での黒クリア実行時に診断ログを出力
- **注意**: `shouldGuardNearEnd` は `isActivePlaying=false` のときのみ適用。`shouldHoldForVideoEnd` は `isActivePlaying` の値に関わらずビデオ終了状態を検出。アクティブ再生中のフェードアウト等には影響しない

### 2-6. Android再生中シークの遅延change競合対策

- **ファイル**: `src/components/TurtleVideo.tsx`（`handleSeekChange`, `handleSeekEnd`）
- **問題**: Android でシーク終了（`pointerup`/`touchend`）後に `change` が遅延発火すると、シーク再開準備と競合して `renderFrame(..., false)` が走り、再生のカクつきやブラックアウトが発生する
- **対策**:
  - `handleSeekChange` は `isSeekingRef.current === false` の場合、再生状態を維持したまま `syncVideoToTime(..., { force: true })` で同期する
  - `cancelPendingSeekPlaybackPrepare()` / `cancelPendingPausedSeekWait()` はアクティブなシークセッション中にのみ実行し、遅延 `change` で再開準備を破壊しない
  - `handleSeekEnd` の再生再開時刻は固定値ではなく `currentTimeRef.current` から再取得し、遅延イベントで更新された最終シーク位置を取りこぼさない
- **注意**: シークセッション外イベントで `renderFrame(..., false)` を実行すると、再生中動画を誤って `pause()` しやすい

---

## 3. AudioContext 管理

### 3-1. 遅延初期化 + ユーザージェスチャー要件

- **ファイル**: `src/hooks/useAudioContext.ts`, `src/utils/audio.ts`
- **問題**: AudioContext は Autoplay Policy によりユーザージェスチャー後でないと `resume()` できない
- **対策**:
  - `window.AudioContext || window.webkitAudioContext` でクロスブラウザ対応（Safari）
  - 初回呼び出し時にのみ AudioContext を作成（遅延初期化）
  - `ctx.state === 'suspended'` チェック後に `ctx.resume()`（必ず `.catch()` する）
- **注意**: メディアアップロード時やエンジン起動時に `resume()` を呼ぶ

### 3-2. SourceNode の重複防止

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/hooks/useAudioContext.ts`
- **問題**: `createMediaElementSource()` を同じ要素に2回呼ぶとエラー
- **対策**: `sourceNodesRef.current[id]` で存在チェックし、既存のノードを再利用
- **注意**: 一度 `createMediaElementSource()` した要素は他の AudioContext で使えない

### 3-3. オーディオルーティング切替（再生 vs エクスポート）

- **ファイル**: `src/hooks/useAudioContext.ts`
- **対策**: `configureAudioRouting(isExporting)` で GainNode の接続先を `ctx.destination`（通常再生）/ `masterDest`（エクスポート）に切り替え

---

## 4. メモリ管理

### 4-1. ObjectURL の確実な解放

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/stores/audioStore.ts`, `src/stores/uiStore.ts`
- **問題**: `URL.createObjectURL()` で作成した URL はメモリリークの原因
- **対策**:
  - `revokeObjectUrl()` ユーティリティで安全に解放（null/undefined チェック + try-catch）
  - メディア削除時、全クリア時、リストア時（既存 URL を先に解放）、エクスポート URL 更新時
- **注意**: `restoreFromSave` 時は「既存の」URL を先に解放してから新しいアイテムを設定する

### 4-2. AudioContext / MediaRecorder のクリーンアップ

- **ファイル**: `src/components/TurtleVideo.tsx`
- **対策**: `useEffect` のクリーンアップで `cancelAnimationFrame`、`audioCtx.close()`、`recorder.stop()`、全メディア要素の `pause()` を実行
- **注意**: 各操作を個別の `try-catch` で包み、1 つの失敗が全体のクリーンアップを阻害しないようにする

### 4-3. エクスポート中断時の AbortController

- **ファイル**: `src/hooks/useExport.ts`
- **対策**: `AbortController` + `videoReaderRef` / `audioReaderRef` を保持し、`stopExport()` で `abort()` + `reader.cancel()`

### 4-4. メモリ使用量の定期監視

- **ファイル**: `src/stores/logStore.ts`, `src/components/TurtleVideo.tsx`
- **対策**: 10 秒間隔で `performance.memory`（Chrome 限定）からヒープ使用量を取得・記録

---

## 5. エラーハンドリング（3層防御）

### 5-1. ErrorBoundary（コンポーネント層）

- **ファイル**: `src/components/common/ErrorBoundary.tsx`
- **対策**: クラスコンポーネントで `getDerivedStateFromError` + `componentDidCatch`。「再試行」と「リロード」の 2 段階リカバリ。`import.meta.env.DEV` で開発時のみ詳細表示

### 5-2. グローバルエラーハンドラ（window 層）

- **ファイル**: `src/main.tsx`
- **対策**: `window.addEventListener('error', ...)` + `unhandledrejection` で未捕捉エラーを `logStore` に記録

### 5-3. エラーメッセージの重複集約

- **ファイル**: `src/stores/uiStore.ts`
- **対策**: 同じメッセージはカウントインクリメント、`ErrorMessage` で「(N件)」表示。10 秒後に自動消去

### 5-4. ログの重複抑制

- **ファイル**: `src/stores/logStore.ts`
- **対策**: `DUPLICATE_SUPPRESS_MS = 10000` で 10 秒以内の同一キー（level+category+message）のログを抑制

---

## 6. パフォーマンス最適化

### 6-1. React.memo の適用

- **適用**: `ErrorMessage`, `Toast`, `MiniPreview`, `ClipItem`, `CaptionItem`, `PreviewSection`, `ClipsSection`, `BgmSection`, `NarrationSection`, `CaptionSection`, `SettingsModal`, `Header`
- **注意**: 新しいコンポーネントを作成したら、必要に応じて `React.memo` の適用を検討する

### 6-2. カスタム比較関数付き memo

- **ファイル**: `src/components/media/MediaResourceLoader.tsx`
- **問題**: トリミング等のプロパティ変更で DOM 要素を再作成したくない
- **対策**: `memo(Component, (prev, next) => prev.item.id === next.item.id && prev.item.url === next.item.url)` で URL と ID 以外の変更を無視

### 6-3. MiniPreview の描画最適化

- **ファイル**: `src/components/common/MiniPreview.tsx`
- **対策**:
  - `IntersectionObserver` で画面外のプレビューは描画しない
  - ビデオ再生中は約 15fps（66ms 間隔）でスロットリング
  - `itemRef` パターンで `useCallback` 依存から `item` を除外し関数再生成を防止

### 6-4. 再生/一時停止のデバウンス

- **ファイル**: `src/components/TurtleVideo.tsx`
- **対策**: `lastToggleTimeRef` で 200ms 以内の連続クリックを無視

### 6-5. シークのスロットリング

- **ファイル**: `src/components/TurtleVideo.tsx`
- **対策**: `lastSeekTimeRef` + `pendingSeekRef` で高頻度のシーク操作を間引く

### 6-6. 次のビデオのプリロード

- **ファイル**: `src/hooks/usePlayback.ts`
- **対策**: アクティブクリップの残り時間が 1.5 秒未満になったら、次のビデオの `currentTime` を `trimStart` 位置に設定

---

## 7. モバイル / レスポンシブ対応

### 7-1. 画面向き固定

- **ファイル**: `src/hooks/useOrientationLock.ts`
- **対策**: `screen.orientation.lock(orientation)` で固定。PC や非対応ブラウザではエラーを黙殺
- **注意**: クリーンアップ時のアンロックは**意図的に行わない**（アプリに戻った時も固定を維持）

### 7-2. playsInline 属性

- **ファイル**: `src/components/media/MediaResourceLoader.tsx`
- **問題**: iOS Safari ではデフォルトでビデオがフルスクリーン再生になる
- **対策**: `<video playsInline>` 属性を必ず付与

---

## 8. データ永続化

### 8-1. IndexedDB によるプロジェクト保存

- **ファイル**: `src/utils/indexedDB.ts`
- **対策**: Promise ベースのラッパー。`'auto'` / `'manual'` の 2 スロット方式
- **注意**: `request.onerror` と `request.onsuccess` の両方ハンドリングが必要。トランザクション後に `db.close()`

### 8-2. メディアファイルのシリアライズ

- **ファイル**: `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`
- **問題**: `File` オブジェクトや Blob URL はそのまま IndexedDB に保存できない
- **対策**: 保存時 `File → ArrayBuffer`、復元時 `ArrayBuffer → File → URL.createObjectURL()`
- **注意**: ArrayBuffer は大容量になり得る。`getStorageEstimate()` で容量確認可能

### 8-3. 自動保存（変更検知付き）

- **ファイル**: `src/hooks/useAutoSave.ts`
- **対策**: 保存対象のメディア/BGM/ナレーション/キャプション属性を連結したハッシュで変更検知。少なくとも動画の `trimStart` / `trimEnd` に加え、`scale` / `positionX` / `positionY` の transform 変更も差分として扱う。空データ時とエクスポート中はスキップ
- **注意**: エクスポート中（`isProcessing`）は保存をスキップ（動画品質保護）

### 8-4. ページ離脱防止

- **ファイル**: `src/hooks/usePreventUnload.ts`
- **対策**: `beforeunload` イベントで `e.preventDefault()` + `e.returnValue` 設定（複数ストアのデータ有無を確認）


### 8-5. 手動保存の容量不足リカバリ

- **ファイル**: `src/stores/projectStore.ts`, `src/components/modals/SaveLoadModal.tsx`, `src/utils/indexedDB.ts`
- **問題**: 大きなプロジェクトでは `auto` + `manual` の2スロット保持で容量上限に達し、手動保存が `QuotaExceededError` で失敗しやすい
- **対策**:
  - IndexedDB 例外の詳細（DOMException名/メッセージ）を保存エラーに付与
  - 手動保存時に容量不足を検知した場合、`auto` は自動削除せず失敗を返す
  - UI 側で「自動保存を削除して続行」確認を出し、ユーザー同意時のみ `auto` 削除後に手動保存を再試行
- **注意**: `auto` 削除は明示同意時のみ実行し、勝手に復元ポイントを失わないようにする

### 8-6. 自動保存失敗時は変更検知ハッシュを進めない

- **ファイル**: `src/hooks/useAutoSave.ts`, `src/stores/projectStore.ts`, `src/test/useAutoSave.test.tsx`
- **背景**:
  - `saveProjectAuto()` は失敗を store に記録して呼び出し元へ例外を投げない設計のため、hook 側が戻り値なしで「成功」と見なすと、IndexedDB 失敗後でも `lastSaveHashRef` だけ進んでしまう
  - その状態では内容が変わらない限り次回以降が `skipped-nochange` になり、保存日時表示だけ古いまま固定される
- **実装指針**:
  - `saveProjectAuto()` は成功/失敗を boolean で返し、`useAutoSave()` は成功時だけ変更検知ハッシュを更新する
  - 失敗時は `autoSaveError` / `lastSaveFailure` を保持したまま、次周期で同じ内容を再試行できるようにする
- **注意**:
  - 自動保存は silent failure になりやすいので、hook 側で「保存 API を await した」ことと「実際に保存できた」ことを分けて扱う
  - `skipped-processing` だけでなく、失敗ケースでも catch-up 判定の基準時刻を不用意に進めない


---

## 9. メディアハンドリング

### 9-1. WebCodecs + mp4-muxer による MP4 エクスポート

- **ファイル**: `src/hooks/useExport.ts`
- **対策**:
  - `VideoEncoder`（H.264 Main Profile）+ `AudioEncoder`（AAC-LC）
  - **CFR 強制**: フレームインデックスからタイムスタンプを再計算し、VFR による再生速度問題を回避
  - `VideoFrame` は `close()` しないとメモリリーク
- **注意**: `recorderRef.current` にダミー MediaRecorder を設定（既存コードとの後方互換性）

### 9-2. Canvas 描画パイプライン

- **ファイル**: `src/hooks/usePlayback.ts`, `src/utils/canvas.ts`
- **対策**: 毎フレーム黒塗りクリア → `drawImage` → フェードアルファ適用。`ctx.save()/restore()` でトランスフォームを安全に管理
- **注意**: `ctx.globalAlpha` を描画後に `1.0` に戻す必要がある

### 9-3. ビデオ同期制御

- **ファイル**: `src/hooks/usePlayback.ts`
- **対策**: 再生中は `0.8 秒` 以上ズレた場合のみシーク（頻繁なシークを回避）。停止中は `0.01 秒` のより厳密な閾値

### 9-4. 再生開始時のビデオ準備待機

- **ファイル**: `src/components/TurtleVideo.tsx`
- **対策**: `canplay` イベント（readyState >= 3）を `{ once: true }` で待機。1 秒タイムアウトのフォールバック
- **注意**: `canplaythrough` ではなく `canplay` を使用（長い動画では `canplaythrough` が発火しない場合がある）

### 9-5. 再生ループの世代管理

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**: 複数の再生ループが同時に走ると競合
- **対策**: `loopIdRef` をインクリメントし、各ループが自身の ID を検証。不一致なら自動終了

### 9-6. GainNode によるボリューム / フェード制御

- **ファイル**: `src/hooks/usePlayback.ts`
- **対策**: `gain.setTargetAtTime(vol, ctx.currentTime, 0.05)` でスムーズなボリューム遷移。非アクティブ要素は即座にミュート

### 9-7. iOS Safari エクスポート安定化

- **ファイル**: `src/hooks/useExport.ts`, `src/components/TurtleVideo.tsx`
- **問題**:
  - iOS Safari で音声トラックが取得できないケースや空バッファ時に、UI が「作成中」のまま復帰しない
  - エクスポート中の時間補正シークで、黒フレームが周期的に混入する
  - iOS Safari では `MediaStreamTrackProcessor` 経由の `masterDest.stream` 音声読み取りが正しく動作しない
  - `needsCorrection` が通常再生時にも `holdFrame` を発動し、iOS Safari で再生がカクつく
  - iOS Safari では `MediaStreamAudioDestinationNode` → `ScriptProcessorNode` 経由のリアルタイム音声キャプチャが root cause として機能しない（ストリーム経由データドロップ、ScriptProcessor メインスレッド競合、iOS 最適化によるノード無効化）
- **対策**:
  - `startExport` に失敗コールバックを追加し、例外・中断・空バッファ時に呼び出し元で `isProcessing` を確実に解除
  - `MediaStreamTrackProcessor` 非対応または iOS Safari では、`VideoFrame(canvas)` による直接キャプチャへフォールバック
  - **muxer と AudioEncoder は常に音声付きで設定**（`audioTrack` の有無に関わらず）
  - **iOS Safari では `OfflineAudioContext` による音声プリレンダリング方式を使用**:
    - エクスポート開始前に全音声ソース（動画音声、BGM、ナレーション）の `File` オブジェクトを **メインAudioContext** の `decodeAudioData` で `AudioBuffer` に変換（OfflineAudioContext上でのビデオコンテナ(MP4)デコード失敗を回避）
    - `OfflineAudioContext` 上で各ソースを `BufferSourceNode` + `GainNode` でタイムライン通りにスケジューリング（音量・フェードイン/アウト含む）
    - `startRendering()` で完全なミックスダウン済み `AudioBuffer` を生成
    - プリレンダリング済みバッファを **`f32-planar` 形式**の `AudioData` チャンクに分割し、`AudioEncoder` に直接供給（AudioBufferのネイティブ形式であり、iOS Safari AudioEncoderとの互換性が高い）
    - これにより `ScriptProcessorNode`、`MediaStreamAudioDestinationNode`、リアルタイム同期を完全に回避
    - **診断ログ**: レンダリング後の振幅チェック、AudioEncoder出力チャンクカウンタ、flush前後の状態ログを出力
  - **iOS Safari の `decodeAudioData` はビデオコンテナ(.mov/.mp4)のデコードに非対応**（`EncodingError: Decoding failed`）。音声専用ファイル(.mp3/.m4a/.wav)は正常にデコードできる
  - **ビデオコンテナのデコード失敗時のフォールバック**: `extractAudioViaVideoElement()` 関数で `<video>` 要素 → `MediaElementAudioSourceNode` → `ScriptProcessorNode` 経由のリアルタイム音声抽出を行う。動画の長さと同程度の時間がかかるが確実に動作する
  - **エクスポートのタイミング制御**: `ExportAudioSources.onAudioPreRenderComplete` コールバックにより、音声プリレンダリング（リアルタイム抽出含む）が完了した後にビデオキャプチャ用の再生ループを開始する。これにより、音声抽出とビデオエンコードのタイミング競合を回避。TurtleVideo.tsx の `startEngine` でエクスポートモード時は `loop()` をコールバック内で呼び出す
  - **startTimeRef のリセット（v3.0.5）**: `onAudioPreRenderComplete` コールバック内で `startTimeRef.current = Date.now() - fromTime * 1000` を再セットする。リアルタイム音声抽出に費やした時間（動画の長さと同等）だけ `startTimeRef` が古くなり、`loop()` の `elapsed` 計算で即座に `elapsed >= totalDuration` となりループが0フレームで終了する問題を防止
  - OfflineAudioContext 失敗時は従来の ScriptProcessorNode 方式にフォールバック
  - `renderFrame` で「補正シークが必要なフレーム」を事前に `holdFrame` 扱いにし、黒クリアを回避（**エクスポート時のみ適用、通常再生には影響させない**）
  - iOS Safari のエクスポート時は動画同期しきい値を緩和（通常 0.5 秒 / Safari エクスポート時 1.2 秒）
  - iOS Safari の通常再生時は同期しきい値を 1.0 秒に緩和し、過剰なシークによるカクつきを防止
  - iOS Safari MediaRecorder 経路では live `masterDest.stream` へ依存せず、`OfflineAudioContext` で事前レンダリングした `AudioBuffer` を `MediaStreamAudioDestinationNode` 経由の専用録音ストリームに変換して録音へ渡す。`画像 -> 動画` 境界で video 要素の `play()` 立ち上がりが遅れても、録音音声はそこで途切れない
- **注意**:
  - クリップ切替直後のみ厳密同期（0.05 秒）を維持し、それ以外は過剰なシークを避ける
  - `OfflineAudioContext` はリアルタイムではなく最大速度でレンダリングするため、メインスレッド負荷の影響を受けない
  - `decodeAudioData` が失敗した音声ソース（画像アイテム、音声トラックなし等）は自動的にスキップ（各ソースのデコード成否をログ出力）
  - フェード時間の重複（短いクリップ）は按分で自動クランプ
  - BGM/ナレーションのフェードアウトはプロジェクト終端からの相対位置で計算
  - iOS MediaRecorder がプリレンダ済み音声ストリームを使う場合は、strategy 側で `recorder.start()` 後に `preRenderedAudio.startPlayback()` を呼び、その後 `onAudioPreRenderComplete` で export ループを開始する。録音開始前に音声だけ先走らせない

### 9-8. Platform capability 判定の共通化

- **ファイル**: `src/utils/platform.ts`, `src/components/TurtleVideo.tsx`, `src/hooks/useExport.ts`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`
- **問題**: `isIosSafari`、`showSaveFilePicker`、`MediaStreamTrackProcessor`、MediaRecorder MP4 対応、音声アップロード `accept` が複数箇所に重複し、iOS 分岐を更新するたびに Android/PC 側へ差分が漏れやすい
- **対策**:
  - `src/utils/platform.ts` にブラウザ判定と capability 判定を集約
  - セクション UI の `accept`、プレビュー側の保存 API 判定、エクスポート側の TrackProcessor / MediaRecorder 判定を同じ utility 参照へ統一
- **注意**: capability 共通化フェーズでは判定ロジックの集約に留め、再生ループやエクスポート戦略の分岐順序は変更しない

### 9-9. Preview platform policy による iOS 再生制御の分離

- **ファイル**: `src/utils/previewPlatform.ts`, `src/components/TurtleVideo.tsx`, `src/test/previewPlatform.test.ts`
- **問題**: プレビュー側の同期しきい値、caption blur fallback、AudioContext 再初期化、ネイティブ音声 mute 方針が `TurtleVideo.tsx` に直書きされ、iOS Safari 向け調整を変えるたびに render / visibility / audio attach の複数箇所を同時修正する必要があった
- **対策**:
  - `src/utils/previewPlatform.ts` に `PreviewPlatformPolicy` を追加し、通常再生/エクスポートの同期しきい値、可視復帰の debounce、AudioContext resume 再試行回数、caption blur fallback、native mute 方針を集約
  - `TurtleVideo.tsx` 側は `isIosSafari` を直接見ず、preview policy の helper で判定する形へ置換
  - pure logic は `src/test/previewPlatform.test.ts` で自動検証する
- **注意**:
  - iOS 向け挙動を追加調整するときは、`TurtleVideo.tsx` に数値や `isIosSafari` 条件を増やすのではなく、まず preview policy に寄せる
  - 既存の終端黒フレーム対策や export fallback seek の条件順序は変えず、policy は「閾値と方針」のみに留める

### 9-10. Export strategy resolver による iOS 経路の分離

- **ファイル**: `src/hooks/useExport.ts`, `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/hooks/export-strategies/iosSafariMediaRecorder.ts`, `src/test/exportStrategyResolver.test.ts`, `src/test/iosSafariMediaRecorder.test.ts`, `src/test/useExport.test.ts`
- **問題**: `useExport.ts` に iOS Safari MediaRecorder 経路と標準 WebCodecs 経路の選択・実装が混在し、分岐条件の変更時に iOS 固有ワークアラウンドを WebCodecs 側へ誤って波及させやすかった。加えて、分離後に片方の経路だけが壊れても自動検知しづらかった
- **対策**:
  - strategy resolver で優先経路を決め、`useExport.ts` は選択と共通セッション初期化を担当する
  - iOS Safari の MediaRecorder 経路は `iosSafariMediaRecorder.ts` に切り出し、keep-alive 音声、visibility pause/resume、requestData 後 stop 遅延を strategy 側へ閉じ込める
  - resolver には WebCodecs 側の音声キャプチャ分岐（offline rendered / TrackProcessor / ScriptProcessor）も寄せ、純粋ロジックを `src/test/exportStrategyResolver.test.ts` で自動検証する
  - iOS strategy は `src/test/iosSafariMediaRecorder.test.ts` で、fallback、成功時の callback 伝播、track cleanup を検証する
  - `src/test/useExport.test.ts` では hook 契約として、iOS 優先起動、fallback 時の WebCodecs 移行、stop/abort、Blob URL 解放を薄く確認し、strategy 分離後のオーケストレーション回帰を拾う
- **注意**:
  - iOS 固有の録画回避策を追加する場合は `useExport.ts` に直接条件を戻さず、まず strategy / resolver へ寄せる
  - WebCodecs 側の CFR、AudioEncoder 終端クランプ、TrackProcessor / ScriptProcessor fallback の順序は既存どおり維持する

### 9-11. Capability ベースの保存/ダウンロード経路統一

- **ファイル**: `src/utils/fileSave.ts`, `src/components/TurtleVideo.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/constants/sectionHelp.ts`, `src/test/fileSave.test.ts`
- **問題**: エクスポート動画、AI ナレーション保存、生成画像保存で `showSaveFilePicker` と `a[download]` の分岐が重複し、iOS Safari 向けの保存導線や完了メッセージを調整するたびに複数箇所を直す必要があった。ヘルプ文言も iPhone を一律非対応扱いのままで、現状の保存方針とずれていた
- **対策**:
  - `src/utils/fileSave.ts` に `file-picker` / `anchor-download` の resolver と保存 helper を追加し、caller 側はファイル名・MIME・通知文言だけを持つ
  - `TurtleVideo.tsx` の動画ダウンロードとナレーション保存、`SaveLoadModal.tsx` の生成画像保存を同じ helper に寄せる
  - `src/test/fileSave.test.ts` で strategy 選択、object URL 保存、blob 保存の回帰を自動検証する
  - `sectionHelp.ts` と SaveLoadModal のヘルプでは、iPhone / iPad Safari を「正式対応に向けて検証中」とし、保存ダイアログ対応の有無で挙動が分かれること、手動保存 / 自動保存 / 読込の確認観点を明示する
- **注意**:
  - 保存データ本体は引き続き IndexedDB の共通経路を使い、iOS Safari 向けの保存領域 fork は実機不具合が出るまで追加しない
  - 新しいダウンロード導線を増やす場合は個別に `showSaveFilePicker` を判定せず、まず `fileSave.ts` の helper を再利用する

### 9-12. サポート表記は「検証中」と「正式対応」を分けて扱う

- **ファイル**: `README.md`, `Docs/reports/ios-safari/2026-03-11_report_ios.md`, `src/constants/sectionHelp.ts`, `src/test/sectionHelp.test.ts`
- **問題**: 実装と自動テストが進んでも、README や help に「iPhone 非対応」が残ると現状の案内と乖離する。一方で、保存 / 読込 / 設定を含む実機受け入れが終わる前に「正式対応済み」と書くのも過剰
- **対策**:
  - ユーザー向け表記は「正式対応に向けて検証中」に統一し、保存先ダイアログ対応の有無などブラウザ差だけを案内する
  - `Docs/reports/ios-safari/2026-03-11_report_ios.md` には、自動確認済み項目・部分実機確認済み項目・未確認項目を分けて記録し、正式対応可否の判断材料を残す
  - `src/test/sectionHelp.test.ts` で app/help 文言に「非対応」が戻っていないことと、保存導線の説明が維持されていることを確認する
- **注意**:
  - 「正式対応済み」へ切り替えるのは、保存 / 読込 / 設定まで含む iOS Safari の主要受け入れ条件を実機で確認した後に限る
  - ドキュメント上の表記変更だけで Phase 完了扱いにせず、必ず test/build と実機確認ステータスをセットで更新する

---

## 9.5. プレビューキャプチャ

### 9.5-1. CanvasフレームのPNGキャプチャ

- **ファイル**: `src/utils/canvas.ts` (`captureCanvasAsImage`), `src/components/TurtleVideo.tsx` (`handleCapture`), `src/components/sections/PreviewSection.tsx`
- **機能**: プレビューの現在のフレームをPNG画像としてダウンロード
- **対策**:
  - 再生停止中: 現在のCanvas内容をそのまま `canvas.toBlob('image/png')` でキャプチャ
  - 再生中: 先に `stopAll()` + `pause()` で一時停止し、現在のフレームをキャプチャ
  - `URL.createObjectURL(blob)` で一時URLを生成し、`<a>` 要素のクリックでダウンロードをトリガー
  - ObjectURLは `setTimeout(() => URL.revokeObjectURL(url), 1000)` で確実に解放
- **ファイル名规則**: `turtle_capture_{time}_{timestamp}.png`（例: `turtle_capture_1m30s_1738900000000.png`）
- **UI**: PreviewSectionの再生コントロール横にCameraアイコンボタンを配置する。停止とキャプチャの通常配色は既存のグレー系を維持し、キャプチャだけ押下後 0.42 秒のエメラルド系フラッシュ + 外側ハローで反応感を返す
- **注意**: エクスポート中（`isProcessing`）はキャプチャ不可。メディアがない場合も無効

### 9.5-2. キャプチャ画像は書き出す動画と同じ寸法で描き直す（プレビュー canvas をそのまま保存しない）

- **ファイル**: `src/utils/canvas.ts`（`renderFrameToSizedCanvas`）, `src/components/TurtleVideo.tsx`（`handleCapture`）, `src/constants/sectionHelp.ts`, `src/test/captureOutputSize.test.ts`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: 9.5-1 はプレビュー canvas（上限 1280×720）を保存していたため、書き出し（上限 1920×1080）と解像度が違った。「素材に合わせる」の 21:9 では偶数丸めで比率もずれ（1280×550 と 1920×824）、キャプチャ画像から作り直した動画が 1920×826 になっていた。
- **対策**: 保存時だけ `exportWidth` / `exportHeight` の裏 canvas を作り、同期処理の間 `canvasRef.current` を差し替えて `renderFrame` に描かせる。表示中の canvas は寸法も画素も変えない。撮影後に表示用の寸法で 1 回描き直し、エンジンが控える `captionFreeSnapshot` 等の寸法を戻す。
- **注意**:
  - 差し替え中に `await` を挟まない（別の描画が裏 canvas へ流れる）。`finally` で必ず戻す。
  - 動画がシーク中などでエンジンが「前フレーム保持」にすると何も描かれない。先に表示中の絵を全面へ敷き、黒い画像を保存しない。
  - 待ちの間に再生・書き出しが始まっていたら `renderFrame(..., false)` を呼ばない（停止描画が動画を `pause()` する）。敷いた絵だけを保存する。
  - 素材の位置は 13-349 の換算を通すので、キャプチャの構図もプレビュー・書き出しと揃う。

## 10. 状態管理パターン

### 10-1. ストアの責務分離

| ストア | 責務 |
|--------|------|
| `mediaStore` | 動画・画像クリップの状態管理 |
| `audioStore` | BGM・ナレーションの状態管理 |
| `captionStore` | キャプションの状態管理 |
| `uiStore` | UI 状態（Toast、エラー、再生、エクスポート、AI モーダル） |
| `projectStore` | プロジェクト保存・読み込み管理 |
| `logStore` | ログ管理（エラー・警告・メモリ監視） |

### 10-2. ストア間の協調

- フック内で複数ストアのセレクタを使ってデータを集約
- ストア間の直接依存（import）は避け、**フック層で統合**する
- React 外からは `useXxxStore.getState().action()` でアクセス可能

### 10-3. Ref + State 並行管理

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**: `useState` は非同期更新のため、再生ループ内で最新値が取れない
- **対策**: `currentTimeRef`, `isPlayingRef` 等の `useRef` でリアルタイム値を保持し、UI 再レンダリング用に `useState` も並行更新

### 10-4. 保存復元パターン（restoreFromSave）

- 全ストアに `restoreFromSave()` アクションを持たせ、保存データから状態を復元
- **復元前に既存 URL を `revokeObjectUrl` で解放**
- `totalDuration` も `calculateTotalDuration(items)` で再計算

### 10-5. ログの sessionStorage 永続化

- **ファイル**: `src/stores/logStore.ts`
- ページリロードでもログを保持。`MAX_LOG_ENTRIES = 500` でサイズ制限

---

## 11. PC / タブレット レスポンシブ対応

### 11-1. デスクトップアダプティブ戦略

- **原則**: モバイル（<768px）は一切変更せず、`md:` / `lg:` ブレイクポイントでのみPC/タブレット向けスタイルを追加
- **レイアウト**: `TurtleVideo.tsx` で `lg:grid lg:grid-cols-[1fr_480px]` による2カラムレイアウト（左: 編集コントロール、右: スティッキープレビュー）
- **コンテナ幅**: `max-w-md md:max-w-3xl lg:max-w-6xl` でビューポートに応じて拡大
- **注意**: 新しいコンポーネントを追加する場合は、モバイルファーストのスタイルを書き、必要に応じて `md:` / `lg:` レスポンシブバリアントを追加

### 11-2. テキスト・UIスケーリング

- **テキスト**: `text-[10px] md:text-xs`、`text-xs md:text-sm`、`text-sm md:text-base` のパターンで段階的に拡大
- **ボタン**: `px-3 py-1.5 lg:px-4 lg:py-2` でタッチターゲット拡大
- **アイコン**: `w-5 h-5 lg:w-6 lg:h-6` で視認性向上
- **スライダー**: `index.css` の `@media` クエリでトラック・サムのサイズを自動拡大
- **注意**: `index.css` に `@media (min-width: 768px)` / `@media (min-width: 1024px)` でグローバルなスライダー・スクロールバーの拡大ルールあり

### 11-3. 画面向き制御

- **ファイル**: `src/hooks/useOrientationLock.ts`
- **対策**: `window.innerWidth >= 768` の場合は向き固定をスキップし、タブレットの横画面使用を許可
- **注意**: スマホ（<768px）のみ `portrait` ロックを適用

---

## 横断的な注意点まとめ

| カテゴリ | 注意点 |
|---------|--------|
| **AudioContext** | `suspended` → `resume()` はユーザージェスチャーが必要。必ず `catch` する |
| **ObjectURL** | 作成したら必ず `revokeObjectURL` で解放。特にリストア時の古い URL に注意 |
| **速度のなめらか接続** | 時刻換算は `resolveVideoSpeedRampForItem` 付き `resolveVideoSourceTime`、rate・dilation は `resolveItemPlaybackSpeedAtLocalTime`。`playbackSpeed` を直接掛けない。開始速度と尺は mediaStore の set ラッパーが並びから取り直す（13-296） |
| **ファイルのドラッグ&ドロップ** | window の `usePreventWindowFileDrop` が Files の drop を常に preventDefault する。ファイルを受け付ける UI を新設するなら要素自身で onDrop を処理し、受付判定は追加ボタンと同じ accept 文字列（`matchesFileAccept`）で揃える（13-298） |
| **位置の移動（パン）** | 描画位置は `resolveMediaPosition(item, localTime)`（端点確認中は `zoomPreview.scaleTime`）で求める。`positionX/Y` を描画に直接使わない（開始位置にすぎない）。分割・続き・引き継ぎは `createMediaPanRangePatch` / `createMediaPanHoldPatch` を通す（13-299） |
| **サイズ・位置・動き** | カードの構図編集は `ClipCompositionPanel` に集約。開始・終了の構図の読み書きは `mediaMotion.ts`（ズーム・移動の保存値をまとめて扱う）を通す。同じ値を別の欄へ二重に出さない。動かさない＝`updateScale`/`updatePosition`（両端連動）、動かす＝`updateMotionPoint`（選んだ時点だけ）（13-301） |
| **Canvas** | `display: none` の video からは描画不可。`opacity: 0.001` で隠す |
| **WebCodecs** | `VideoFrame` は `close()` しないとメモリリーク。CFR 強制が重要 |
| **Safari Export** | iOS Safari では OfflineAudioContext による音声プリレンダリング方式を使用。メインAudioContextで`decodeAudioData`を実行し、`f32-planar`形式のAudioDataをAudioEncoderに直接供給する。**重要**: iOS Safari の `decodeAudioData` はビデオコンテナ(.mov/.mp4)をデコードできない（`EncodingError`）ため、`extractAudioViaVideoElement()` で `<video>` 要素経由のリアルタイム音声抽出にフォールバックする。muxer/AudioEncoder は常に音声付きで初期化。OfflineAudioContext 失敗時は ScriptProcessorNode にフォールバック |
| **タブ切替** | `visibilitychange` で hidden 時は通常再生を明示一時停止（`isPlayingRef=false` + `pause()`）、復帰時に Canvas 再描画と必要なメディア再同期を実行 |
| **字幕と映像の同期** | 字幕はタイムライン時計に従う。standard preview の active video は ±10% の rate 微調整で時計へ寄せ（export は補正しない）、一時停止時は絵を時計の時刻へ合わせ直す。時刻を確定する操作は `currentTimeRef` を読み、seek の区間判定はディゾルブ重なり窓で後勝ち（13-275） |
| **下部モーダル** | 下から開くモーダルは `history.pushState` + `popstate` で戻るキー閉じを実装し、モバイルでは縦下スワイプ（72px超）で閉じる。長文入力やヘルプ／変更履歴のような別スクロール本文を持つモーダルでは、タッチ判定をハンドル＋ヘッダーに限定するか、本文スクロール領域からの開始を対象外にする（13-28 / 13-125 / 13-214）。シート全体 + `scrollTop=0` 判定は本文スクロールと競合しやすい。クリーンアップ時は自分の履歴 state が先頭のときのみ `history.back()` する |
| **AIナレーション(TTS)** | 場面＋区間語り口は `narrationDelivery.ts` で公式構造（Audio Profile / Scene / Director's Notes / Transcript）と英語 audio tags に変換する。UI の《語り口》は読み上げない。拒否時は素原稿へリトライ（13-2 / 13-162） |
| **AIナレーション(原稿文量)** | 原稿生成は長さモードを秒数目安で統一する。`短め=約5秒（20〜35文字）` / `中くらい=約10秒（35〜60文字）` / `長め=約20秒（100〜140文字）` をプロンプトで明示し、過剰な長文化を防ぐ |
| **オフラインモード** | `offlineModeStore` を localStorage 永続化し、AIナレーション入口・Gemini 呼び出し・更新確認を一元ガードする。オフライン中の AI 追加/編集ボタンは disabled にして「押してエラー」ではなく「押せない」挙動へ寄せ、既存ナレーションの移動や削除は止めない。UI文言は「インターネット接続が必要な機能を使わない」ことを示し、ブラウザ/OSレベルの完全遮断ではないと明記する。ON 切替時だけ注意ダイアログを必須にし、OFF 復帰時は service worker 登録済みなら即時更新確認、未登録なら登録完了後に 1 回だけ更新確認する |
| **手動更新確認** | 設定タブの更新確認は `updateStore.checkForUpdate()` に集約し、更新検知時だけ既存の `ReloadPrompt` / `needRefresh` 表示を使う。更新が無いときだけ短い通知を出し、オフラインモード中はボタンを disabled にして実行自体を止める。`ReloadPrompt` の横幅は iOS Safari だけ左右余白付きの可変幅にして画面外にはみ出させず、Android / desktop の右下レイアウトは維持する |
| **設定モーダル操作** | API キー保存やオフラインモード切替のような設定変更は、その場で完了状態や警告を表示してモーダルを閉じない。説明文は短く保ち、無効/有効トグルや更新ボタンで分かる状態を重ねて説明しない。設定タブの操作ボタンは 無効=青系 / 有効=オレンジ系 の大きめトグルにし、ソフトウェア更新の手動確認は同サイズの青ボタンを中央寄せで置く。`history.pushState` を使うモーダルは最新の `onClose` を ref で参照し、親再描画だけで effect が張り直されて `history.back()` しないようにする |
| **自動保存タイマー** | `setInterval` は最新状態Refを参照して固定周期で実行し、編集状態の変化でタイマーを再生成しない。差分ハッシュは保存対象の実フィールドに合わせ、`trim` の後に `scale/position` だけ変わったケースも見逃さない。`visibilitychange/focus/pageshow` 復帰時は短い遅延でイベントを集約してから経過時間を判定し、手動保存中は追いつき保存を走らせない。手動保存成功時は現在ハッシュを自動保存の基準にも反映し、直後の重複 auto save を防ぐ。保存間隔変更は custom event + `storage` で即時反映する |
| **ヘッダーモーダル遷移** | 設定/保存ボタン押下でモーダルを開く前に、通常プレビュー再生中なら `stopAll() + pause()` で明示一時停止する。再生継続のまま開くとモバイルでタップ競合し、モーダルが瞬時に閉じる誤動作を誘発しやすい |
| **先頭フレーム描画** | `time <= 0.05` の先頭付近は、`エクスポート中` または `非再生時` に限ってキャンバスを強制クリアし、終端フレーム残像（終端キャプション）との重なりを防ぐ。通常再生開始時は保持ロジックを優先して黒フラッシュを回避する |
| **モバイル** | スライダー誤操作を `useSwipeProtectedValue` で防止。`playsInline` 必須。数値＋スライダー＋−/+ は **数値 → スライダー → −/+**（PC も同じ。13-227）。＋操作中に数値が指で隠れない。−/+ 長押し加速は 12px 移動でキャンセルし、スクロールを奪わない |
| **レスポンシブ** | モバイル既存スタイルは変更禁止。`md:` / `lg:` バリアントのみ追加で対応 |
| **IndexedDB** | `File → ArrayBuffer → File` のラウンドトリップが必要。大容量データに注意。容量不足時は`auto`を自動削除せず、確認後のみ削除リトライする。保存失敗は `lastSaveFailure` に reason / recoveryAction / storageEstimate を残し、復旧導線を UI から再実行できるようにする。`File` 読み出し失敗時は `file.arrayBuffer` / `FileReader` / object URL fetch の順に救済し、素材名付きで失敗理由を残す |
| **Zustand** | `getState()` で React 外アクセス可能。Ref+State 並行管理でリアルタイム値と再レンダリングを両立 |
| **再生ループ** | `loopIdRef` で世代管理。古いループの自動停止メカニズムが重要 |
| **シーク終端** | `time >= totalDuration` で最終クリップにフォールバックし黒画面を防止 |
| **停止→再生終端** | `startEngine` で `resetInactiveVideos()` を実行、`shouldGuardNearEnd` + `endFinalizedRef` で非アクティブ描画の黒クリア抑止、`shouldHoldForVideoEnd` でビデオ自然終了時の holdFrame 強制、`isEndedNearEnd` で ended ビデオへの play()/sync 抑止 |
| **キャプチャ** | 再生中は一時停止してからCanvasをキャプチャ。ObjectURLは`setTimeout`で解放 |
| **エラー** | 3 層防御: ErrorBoundary（コンポーネント）、グローバルハンドラ（window）、try-catch（個別処理） |
| **フレーバー分離** | export エンジンは `src/flavors/<flavor>/export/exportEngine.ts` に物理フォーク済み。共有コード→flavors の import、flavor 相互 import、共有コンポーネントでの `getPlatformCapabilities()` 直接呼び出しは ESLint で禁止。共有コンポーネントの UA 判定は `usePlatformCapabilities()`（PlatformCapabilitiesContext）経由。凍結レガシー（`components/turtle-video/usePreview*` / `utils/previewPlatform` / `utils/iosSafariAudio`）は編集禁止 |
| **export後preview（#209）** | 共有 `<video>` を同一要素のまま `load()` / hard src で直しても Chromium decoder wedge が残ることがある（表面の readyState 4 は信用しない）。本命は MediaResourceLoader remount（`reloadKey++` + MediaElementSource detach、13-141）。13-135〜140 は保険。成功/失敗/中断の全経路で remount を要求する |
| **動画サムネ（#208）** | アプリ内ポスターだけでは OS アイコンは変わらない。export で **covr 埋め込み + 先頭 KF 差し替え**（13-146）が本命。**ユーザー確認済み成功事例**。設定後の再書き出し必須。**自動モードは並び替え・先頭変更で dataUrl を再キャプチャ**（13-167 / 13-240）。手動設定は並び替えでも変えない |
| **自動サムネの黒画像** | canvas キャプチャ前に **video のシーク完了を待つ**（`renderFrame` は seek を要求するだけ・完了は非同期。描画条件は `readyState>=2 && !seeking`）。**キャプチャ時刻は先頭黒クリア帯 `time<=0.05` の外**へ逃がす。撮った画像は黒検証し、黒なら撮り直し。**同じ先頭の見た目調整では既存画像を維持して黒で上書きしない**。**先頭クリップ自体が変わった自動設定では古いクリップの画像を残さない**（13-168 / 13-240）。rAF 数回で済ませないこと |
| **倍速 export 映像** | rate=speed のみは途中切れ、毎フレーム seek は静止画化。**rate=1 連続 + 壁時計 Δt/speed（wall dilation）**が成功（13-166 / export-speed-video-wall-dilation-postmortem-2026-08-01）。プレビューの rate=speed と無理に一本化しない |
| **export の高速化** | 現行の駆動方式（壁時計 dilation / native 連続再生 / backpressure / 末尾補完）は**ユーザー実機で最良と確認済み。速度を理由に変更しない**。負荷を下げたいときは **VideoEncoder の configure 交渉**（`prefer-hardware`、13-169）から手を付ける。**`latencyMode:'quality'` は禁止**（内部バッファリングが `encodeQueueSize` を曇らせ backpressure 検知を遅らせる＝後半黒画面の再発条件。13-116 も同旨）。queue 上限の緩和と bitrate 低下はリカバリ性・画質を損なうので最後の手段 |
| **export の滑らかさ** | プレビューは rAF（多くは約60Hz）提示、export は固定30fps CFR。滑らかさ改善は駆動方式を変えず、提示フレーム合わせとスロット単位スナップショットに閉じる（13-204）。**ユーザー実機で「劇的にスムーズになった」と確認済み（2026-08-17）**。フレーム駆動化・毎フレームseek・出力fps変更・bitrate変更は再導入しない |
| **preview の UI 時刻** | 再生時計・Canvas・`video.currentTime` は毎 rAF のまま。Zustand の `currentTime` だけ約 50ms に間引き、pause/stop/終端で flush する。字幕グリフ Canvas は LRU 再利用（13-226）。駆動方式・export・apple-safari には広げない |
| **preview / export の見た目一致** | Canvas へ焼き込む要素（ロゴ・文字・バッジ・ぼかし・線）は必ずキャンバス寸法に比例させる。プレビューは 720p、書き出しは 1080p 等なので、元画像のピクセル数や固定 px で描くとずれる（13-295） |
| **スロー export 音声** | スローはプレビューと同じ `preservesPitch` キャプチャを第一経路にし、decode+WSOLA 参照で先頭遅延だけ切る（13-237）。キャプチャは TrackProcessor / AudioWorklet 優先で、ScriptProcessor は出力無音化の予備（13-238）。エネルギー無音切りは禁止。キャプチャ失敗時のみ WSOLA。13-236 の WSOLA 第一経路は音質退行のため改訂 |
| **BGM クリップ／ナレーションの preview 追従** | `processNarrationClip` の通常プレビューは `previewAudioClipSync.ts` で判定する。シーク中に次のシークを重ねない・ずれ補正は実測所要時間ぶん先回り・区間 2 秒前に頭出し。「0.5 秒超なら毎フレーム今の位置へシーク」に戻すと、シークの重い素材（動画 BGM）や一括音量操作中に区間全体が無音になる（13-329） |
| **export のキーフレーム・ビットレート** | standard の Canvas 経路は `prefer-hardware + realtime + bitrateMode:'quantizer'` と適応 QP 制御（`exportAdaptiveQuantizer.ts`、22〜34 クランプ）を最優先し、非対応・設定失敗時は既存ビットレート経路へフォールバックする。キーフレームは `exportKeyframePlan.ts` で 2 秒基準・ハードカット合わせ・フェード／ディゾルブ回避（最大 4 秒）とする。下限は `computeStandardExportVideoBitrate` の 10 Mbps（iOS・キャプションレイヤーは共有の `computeExportVideoBitrate` のまま）。`% FPS` だけの定期キーフレームや `bitrateMode` 無制御へ戻すとフェード・カット直後の QP=51 ブロックノイズが再発する（13-330 / 13-335） |

## 12. Dev Script Pattern (media-video-analyzer STT)

### 12-1. Whisper STT in dedicated venv

- **Files**: `scripts/dev/setup-media-analysis-env.ps1`, `scripts/dev/run-media-analysis.ps1`, `scripts/dev/analyze-video.py`, `scripts/dev/requirements-media-analysis-stt.txt`
- **Behavior**:
  - Keep STT dependencies optional via setup flag `-WithStt`.
  - Provide npm shortcut `npm run dev:media:setup:stt`.
  - `run-media-analysis.ps1` forwards STT args to analyzer for `-Mode transcribe`.
  - `analyze-video.py` uses provider fallback order: `faster-whisper` -> `openai-whisper`.
- **Caution**:
  - Install STT dependencies only after explicit user approval.
  - STT model download can require network and extra time; report this before execution.

### 12-2. Whisper model prefetch + blocked proxy guard

- **Files**: `scripts/dev/setup-media-analysis-env.ps1`, `scripts/dev/prefetch-whisper-models.py`, `package.json`
- **Behavior**:
  - Add `-PrefetchSttModels` and `-SttModels` to setup script for proactive model caching (`tiny`, `small`).
  - Add npm shortcut `npm run dev:media:setup:stt:models`.
  - Setup script temporarily disables only blocked loopback proxy values (`127.0.0.1:9`, `localhost:9`, `::1:9`) for install/prefetch commands and restores environment variables afterwards.
- **Caution**:
  - Guard is intentionally narrow; valid corporate proxies are left unchanged.
  - Prefetch still requires network access and can take time on first run.

### 12-3. Media analysis artifact cleanup policy

- **Files**: `scripts/dev/cleanup-media-analysis-artifacts.ps1`, `package.json`, `Docs/guides/developer_guide.md`
- **Behavior**:
  - Provide `npm run dev:media:cleanup` to remove generated files under `tmp/video-analysis` and `.media-analysis-output`.
  - Provide `npm run dev:media:cleanup:keep-json` to keep only `*.json` reports in `tmp/video-analysis`.
  - Treat extracted audio and frame image dumps as disposable artifacts by default.
- **Caution**:
  - Keep JSON reports when evidence or review records are required.
  - Removing artifacts does not affect app runtime; they are developer-only outputs.

### 12-4. Issue CLI local gh fallback

- **Files**: `scripts/create-github-issue.mjs`, `.tools/gh/bin/gh.exe`, `Docs/guides/github_issue_workflow.md`
- **Behavior**:
  - `issue:create` uses `gh` from `PATH` first.
  - If not found, it falls back to local bundled CLI at `.tools/gh/bin/gh.exe` (Windows).
  - Authentication remains required (`gh auth login` or `GH_TOKEN`).
- **Caution**:
  - `.tools/gh/LICENSE` should be kept together with bundled `gh.exe`.
  - Without authentication, issue creation fails even when `gh` binary is available.

### 12-5. Skills sync symlink preservation

- **Files**: `scripts/sync-skills.mjs`, `.github/skills/skills-sync-guard/scripts/safe-sync-skills.mjs`
- **Behavior**:
  - `Dirent.isFile()` だけではなく `Dirent.isSymbolicLink()` も同期対象・監査対象に含める。
  - 差分判定ハッシュは、通常ファイルは内容ハッシュ、symlink は `readlink()` のリンク先文字列を使う。
  - `latest` / `base` の両戦略で symlink を欠落させずに同期する。
- **Caution**:
- symlink をハッシュ対象から外すと `hasDiff=false` となり、必要な同期がスキップされる可能性がある。
- symlink を `stat/readFile` 前提で扱うと、リンク先の変更検知が不正確になる。

---

## 13. 文字コード・AI TTS 応答処理

### 13-1. ソース文字コードの UTF-8 統一

- **ファイル**: `src/components/sections/NarrationSection.tsx`, `src/stores/audioStore.ts`, `src/stores/projectStore.ts`
- **問題**: 一部ファイルが CP932 で保存されると、ビルド時に UTF-8 として解釈され、UI 文言が文字化けする
- **対策**:
  - 日本語文言を含むソースは UTF-8（BOMなし）で統一
  - 変換時は「CP932として読み取り → UTF-8で再保存」を行い、文字列自体は維持する
- **注意**:
  - PowerShell の既定エンコーディングで書き戻すと再発しやすい。書き込み時は `-Encoding utf8` または明示的な UTF-8 指定を使う
  - 画面上で `�` が出た場合は、まず対象ファイルの UTF-8 妥当性を確認する

### 13-2. Gemini TTS の `inlineData` 探索を固定位置依存にしない

- **ファイル**: `src/components/TurtleVideo.tsx`（`generateSpeech`）
- **問題**: `candidates[0].content.parts[0].inlineData` に固定すると、応答の並びや形式差分で `inlineData` を拾えず「音声データを取得できませんでした」になる
- **対策**:
  - 全 `candidates[].content.parts[]` を走査し、`inlineData` / `inline_data` の両方を探索
  - `promptFeedback.blockReason` / `finishReason` を補助情報として扱い、エラー原因を判別しやすくする
  - `mimeType` が WAV の場合は再変換せず利用し、PCM 系のみ WAV へ変換する
- **注意**:
  - `inlineData` 欠落時は API 側の安全ブロックや応答形式差分の可能性があるため、コンソール警告ログを確認する
  - `Model tried to generate text ... only be used for TTS` が返る場合は、話し方指示付きプロンプトが拒否されている可能性がある。`src/components/TurtleVideo.tsx` ではこのエラー時に「声の調子なしの素の原稿」で自動リトライする
  - `finishReason=OTHER` で音声未返却の場合は、`Say ...` / `TTS ... exactly` の厳密プロンプトへ切替えて再試行する
  - リトライは API コールを追加で消費するため、現在は最大2回（初回 + フォールバック1回）に制限してレートリミット悪化を抑える

### 13-3. ナレーションセクションの縦スクロール統一

- **ファイル**: `src/components/sections/NarrationSection.tsx`
- **問題**: ナレーションが増えるとセクションが伸び続け、動画・画像セクションと操作感が不一致になる
- **対策**: `max-h-75 lg:max-h-128 overflow-y-auto custom-scrollbar` を適用して内部スクロール化する。動画・画像セクションは後にモバイルだけ高さを拡張したため、現在はナレーションと完全同一ではない（13-169参照）。
- **注意**: モバイルの誤操作防止のため、既存の `SwipeProtectedSlider` は維持する

### 13-4. ナレーションの複数ファイル一括追加

- **ファイル**: `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`
- **問題**: ナレーションファイル入力が単一選択のみで、動画・画像セクションと操作性が揃っていない
- **対策**:
  - `NarrationSection` のファイル入力に `multiple` を付与
  - `handleNarrationUpload` を複数ファイル対応に変更し、選択された全ファイルを順番にメタデータ読み込みして `addNarration` する
  - 読み込み失敗したファイルは `ObjectURL` を解放し、失敗件数をトースト表示する
- **注意**:
  - 一括追加後の開始位置は「追加時点の currentTime スナップショット」を全ファイルに適用する
  - TTS側のフォールバックリトライと同様に、API呼び出しが増える処理は必要最小限に維持する

### 13-5. AIスクリプト生成モデル廃止へのフォールバック

- **ファイル**: `src/constants/index.ts`, `src/components/TurtleVideo.tsx`, `src/hooks/useAiNarration.ts`
- **問題**: `gemini-2.5-flash-preview-09-2025` のような preview モデルが廃止されると、スクリプト生成が即失敗する
- **対策**:
  - 既定モデルを `gemini-2.5-flash` に更新
  - `GEMINI_SCRIPT_FALLBACK_MODELS` を導入し、モデル未提供エラー時に自動で次候補へ再試行
  - フォールバックで成功した場合はユーザーへ通知し、生成体験を維持する
- **注意**:
  - モデル未提供判定は `no longer available / not found / 404` 系メッセージで実施
  - 不要な多段リトライはレートリミットを悪化させるため、候補数は最小限にする

### 13-6. ナレーションらしい原稿のための指示強化

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/hooks/useAiNarration.ts`
- **問題**: テーマ入力だけでは説明文・見出し付き文など、読み上げに不向きな文体が生成されることがある
- **対策**:
  - `systemInstruction` を追加し、出力を「本文のみ・1段落・短尺動画向け口語文」に明示制約
  - ユーザープロンプトに用途（短い動画のナレーション）を明記
  - 生成後に軽い正規化（改行圧縮、先頭ラベル除去）を行い、読み上げ原稿として扱いやすくする
- **注意**:
  - 過度な整形は意味改変リスクがあるため、正規化は最小限に留める

### 13-7. AIナレーションUIの運用性向上

- **ファイル**: `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/types/index.ts`
- **問題**:
  - テーマ生成の長さ調整ができず、意図した尺の原稿を作りにくい
  - テーマ未入力でも手動で原稿を入力できることが画面上で伝わりにくい
  - PC表示で「声の調子」説明文が小さく視認性が低い
- **対策**:
  - `NarrationScriptLength`（`short` / `medium` / `long`）を導入し、Step 1 にラジオボタンで長さ選択UIを追加
  - 選択長さを `generateScript` の指示文に反映（文字数目安を可変化）
  - 「Step 1は任意」「Step 2へ直接入力可能」の補助文言を追加し、手動運用を明示
  - 「声の調子」ラベル・説明を `md:text-sm` へ拡大し、PCで読みやすく調整
- **注意**:
  - 音声生成ボタンは `aiScript.trim()` 判定で有効化し、空白のみの入力を防止する
  - 長さ選択は生成時のみ利用し、既存の手動編集フローを妨げない

### 13-8. ナレーション終了位置マーカー

- **ファイル**: `src/components/sections/NarrationSection.tsx`
- **問題**: 開始位置スライダー上で「そのクリップがどこで終わるか」が見えず、次クリップとの重なり確認がしづらい
- **対策**:
  - 各ナレーションカードの開始位置スライダー上に、終了位置（三角マーカー）を参考表示
  - 終了位置は `startTime + duration` から算出し、スライダー上に重ねて描画
  - タイムライン終端を超える場合はマーカーを右端にクランプして表示（非表示にはしない）
- **注意**:
  - マーカーは参考表示のみで、ナレーションの同時再生仕様（重なり許容）は変更しない
  - 右端クランプ時は色を変えて「終端超え」を視覚的に示す

### 13-9. AIナレーションモーダルの動線最適化

- **ファイル**: `src/components/modals/AiModal.tsx`
- **問題**:
  - Step1でテーマ入力後、長さ指定と作成操作の視線移動が大きく、操作動線が長い
  - 「声の選択」と「声の調子」で見出しのサイズ感・太さが揃っていない
- **対策**:
  - Step1の入力欄を `w-full` にし、長さ選択行の右端に「作成」ボタンを移動
  - `Step 3: 声の設定` を新設し、その下に「声の選択」「声の調子」を配置
  - 「声の選択」「声の調子」のラベルクラスを同一に統一して視覚的一貫性を確保
- **注意**:
  - `作成` は引き続き `aiPrompt.trim()` が空の場合は無効化する
  - Step2直入力フロー（テーマ未入力でも音声生成可能）は維持する

### 13-10. AIモーダルの操作ラベル明確化

- **ファイル**: `src/components/modals/AiModal.tsx`
- **問題**: ボタン文言が短すぎると、何を作る操作か分かりにくい
- **対策**:
  - Step1ボタンを `AI原稿を作成` に変更し、原稿生成操作だと明示
  - 最終ボタンを `AIナレーションを作成して追加` に変更し、音声生成と追加まで行う操作だと明示
- **注意**:
  - 生成対象の区別（原稿 vs 音声）を文言で維持し、誤操作を防ぐ

### 13-11. エクスポート音声の長さ超過・途切れ対策

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - 実動画で「映像尺より音声尺が長い」「後半ナレーションが途切れる/プツプツする」事象が発生
  - 既定のリアルタイム音声キャプチャ（TrackProcessor/ScriptProcessor）では、環境依存のバッファ遅延や終端超過が起きやすい
- **対策**:
  - `OfflineAudioContext` を iOS Safari 限定から全環境優先へ拡張し、エクスポート音声を非リアルタイムで確定生成
  - プリレンダリング音声長を `totalDuration` へ厳密に合わせる（余剰マージン `+0.5s` を廃止）
  - `feedPreRenderedAudio` に最大長指定を追加し、エンコード対象サンプル数を `totalDuration * sampleRate` で上限化
  - リアルタイム音声フォールバック経路でも `maxAudioTimestampUs` を超えるチャンクを打ち切り
- **注意**:
  - `offlineAudioDone=true` のときは TrackProcessor 音声キャプチャを同時実行しない（二重エンコード防止）
  - decode失敗時は既存フォールバック（ScriptProcessor / video要素抽出）を維持し、互換性を確保する

### 13-12. 静止画区間で映像尺が短くなる問題（TrackProcessor）

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - WebCodecs + `canvas.captureStream()` + `MediaStreamTrackProcessor` 経路では、Canvasに変化が少ない静止画区間でフレーム供給が疎になる場合がある
  - その状態でCFR用に `frameIndex * frameDuration` へタイムスタンプを書き換えると、静止画区間が圧縮され「画像の表示時間だけ短い」見え方になる
  - 結果として映像長が音声長より短くなり、後半でAVタイミングがズレる
- **対策**:
  - TrackProcessor映像経路でも `CanvasCaptureMediaStreamTrack.requestFrame()` を FPS 間隔で定期実行し、静止画区間でもフレームを明示供給
  - 完了時/例外時の両方で frame pump の `setInterval` を必ず `clearInterval` する
  - ログに frame pump 有効状態を出力し、現場診断を容易にする
- **注意**:
  - 本事象の主因はフェード設定ではなく、静止画区間のフレーム供給欠落とCFR補正の組み合わせ
  - iOS Safari の MediaRecorder 経路にある frame pump と同種の対策を、WebCodecs 経路にも適用する

### 13-13. `captureStream(FPS)` と `requestFrame()` 併用時の映像尺伸長

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - `captureStream(FPS)` の自動供給に加えて `requestFrame()` を定期実行すると、ブラウザ実装によってはフレームが二重供給される
  - CFRタイムスタンプ（`frameIndex * frameDuration`）でエンコードしているため、フレーム数増加がそのまま映像尺伸長（音声とのズレ増大）になる
- **対策**:
  - `requestFrame` 利用時は `captureStream(0)` の手動キャプチャモードへ切替え、自動供給を停止する
  - 手動モード時のみ frame pump を動かし、`captureStream(FPS)` とは併用しない
  - ログに `captureMode`（`manual-requestFrame` / `auto-fps`）を出力して診断可能にする
- **注意**:
  - 「静止画区間の欠落対策」と「二重供給対策」はセットで実装する必要がある
  - `requestFrame` 非対応ブラウザでは `auto-fps` にフォールバックする

### 13-14. フレーム供給を再生タイムライン基準で同期

- **ファイル**: `src/hooks/useExport.ts`, `src/components/TurtleVideo.tsx`
- **問題**:
  - `setInterval` の周期だけで `requestFrame()` を呼ぶと、CPU負荷やタブ状態でフレーム供給数が前後し、映像尺が短縮/伸長する
  - 特に静止画主体タイムラインでは「フレーム供給不足→画像が短い」「供給過多→映像が長い」が起こりやすい
- **対策**:
  - `TurtleVideo` から `getPlaybackTimeSec` を `useExport` へ渡し、エクスポート中の現在再生時刻を参照可能にする
  - `useExport` 側は `floor(playbackTimeSec * FPS)` を目標フレーム数として `requestFrame()` を補充し、供給数をタイムライン進行に同期
  - 停止要求後は目標フレーム数（`totalDuration * FPS`）まで不足分を補完してから終了し、AV尺を一致させる
- **注意**:
  - 壁時計（`Date.now()`）だけで供給数を決めると、非アクティブ時間や負荷変動を誤って取り込む
  - `completionRequested` 後の補完は末尾フレーム複製が入るため、常時発生する場合は供給遅延の根本要因調査が必要

### 13-15. 画像尺ズレ調査中の暫定運用（Canvas直接フレーム固定）

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - `captureStream` + TrackProcessor 経路は環境差が大きく、静止画区間で「短縮」と「伸長」の両症状が再現した
- **対策**:
  - 映像エンコード経路を一時的に `useManualCanvasFrames = true` で固定し、Canvasから直接 `VideoFrame` を生成
  - 音声は既存の OfflineAudioContext 優先経路を維持し、AV同期の切り分けを容易にする
- **注意**:
  - 暫定措置のため、将来的には TrackProcessor 経路を再導入する場合の再検証が必要
  - 固定後もズレが残る場合は、`renderFrame` 側（`TurtleVideo.tsx`）の時間進行と停止判定を優先調査する

### 13-16. エクスポート中UIの状態表示は `isPlaying` に依存しない

- **ファイル**: `src/components/sections/PreviewSection.tsx`
- **問題**:
  - エクスポート中は `isPlaying` が必ずしも true にならないため、`isPlaying` 依存の状態判定だと表示が「準備中」に固定される
- **対策**:
  - フェーズ判定を `currentTime` の進捗検知（差分閾値）ベースへ変更
  - 初回進捗前は `preparing`、進捗後に停滞したら `stalled`、進行中は `rendering` として表示
- **注意**:
  - 「再生中かどうか」と「エクスポート進捗の有無」は別概念として扱う

### 13-17. Androidでナレーション見出しが不自然に改行される問題

- **ファイル**: `src/components/sections/NarrationSection.tsx`
- **問題**:
  - Android の狭い画面幅でセクション見出し `ナレーション` が文字単位で改行され、`ナレ / ーション` のように分断されて見える
- **対策**:
  - 見出し文字列を `span.whitespace-nowrap` で包み、単語内改行を抑止
  - 同一ヘッダー内ボタン（`AI追加` / `ファイル追加`）のモバイル横余白を `px-2` に縮小し、見出し表示領域を確保
- **注意**:
  - タイトル文言を将来長文化する場合は、`whitespace-nowrap` により横幅不足が顕在化しやすいためモバイル実機で再確認する

### 13-18. ナレーションセクションは初期表示で閉じる

- **ファイル**: `src/components/sections/NarrationSection.tsx`
- **問題**:
  - 初回表示でナレーションセクションが常に展開されると、編集開始時の視認領域を圧迫しやすい
- **対策**:
  - アコーディオン状態の初期値を `useState(false)` に設定し、デフォルトで閉じた状態にする
- **注意**:
  - 既存のクリック開閉挙動は変更しない。初期状態のみ変更する

### 13-19. セクションヘッダー操作系の配置・文言統一

- **ファイル**: `src/components/sections/ClipsSection.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/sections/CaptionSection.tsx`
- **問題**:
  - セクションごとにボタン配置・文言・色が揃っておらず、モバイルで操作の予測がしづらい
  - 2段レイアウトは視線移動が増え、ヘッダーの情報密度が上がりすぎる
- **対策**:
  - ヘッダー右側を1行レイアウトに統一し、右端を主要操作（`追加`）に固定
  - 動画・画像/BGM/ナレーションのアップロード導線は文言を `追加` に統一し、配色はタートルテーマ寄りの緑（`emerald`系）へ揃える
  - ナレーションは `AI追加` をインディゴ-ブルー系グラデーション、`追加` を緑で分離し、機能差を視覚化
  - ナレーションの `AI追加` / `追加` は `h-7 md:h-8` で縦幅を統一
  - キャプションの入力欄と `追加` ボタンは `h-9 md:h-10` に揃えて、全体を僅かにコンパクト化
  - `?` ボタンは青系ライン（青枠 + 青アイコン）に統一し、各セクションのタイトル横へ配置して文脈を明確化
  - キャプションは右側に「表示ON/OFF（目アイコン） + ロック」を維持し、ヘルプはタイトル側へ移動
  - ヘルプボタン押下時は `SectionHelpModal` を開き、項目別の説明を表示
- **注意**:
  - アコーディオンの開閉クリック領域と干渉しないよう、操作ボタン側は `stopPropagation` を維持する
  - 既存の編集フローを壊さないため、機能追加ではなく配置・文言・見た目の統一に留める
  - 4ボタンが並ぶナレーションヘッダーは、狭幅端末で折返しが発生しないか実機確認を行う

### 13-20. ヘッダーブランド表示のノイズ低減（AIバッジ削除 + ロゴ丸型化）

- **ファイル**: `src/components/Header.tsx`
- **問題**:
  - タイトル横の `AI` バッジがブランド名の視認を分断し、ヘッダー上部で視線ノイズになりやすい
  - ロゴが小さい角丸四角だと、端末によっては潰れて見えやすく、ブランドアイコンの認識性が下がる
- **対策**:
  - タイトルを `タートルビデオ` 単体にして `AI` バッジを削除
  - ロゴコンテナを `rounded-full` + `overflow-hidden` にし、サイズをモバイル/PCとも一段大きく調整
  - ロゴ画像は `object-cover` を適用して、比率崩れによる潰れ感を抑える
  - サイズは段階的に調整し、現行はコンテナ `h-10/w-10`（PC `h-12/w-12`）、画像 `h-8/w-8`（PC `h-9/w-9`）を基準にする
- **注意**:
  - モバイル/PCともにヘッダーの基本レイアウト（横並び）は維持し、操作導線を変えない
  - ロゴ拡大時は保存・設定アイコンとの最小タップ余白が不足しないか確認する

### 13-21. キャプション空状態カードと一覧パネルの高さバランス調整

- **ファイル**: `src/components/sections/CaptionSection.tsx`
- **問題**:
  - キャプション未登録時に `キャプションがありません` カードの縦幅が薄く見え、右カラムのプレビュー下部と高さ感が合いにくい
  - 一覧パネルの最小高さがなく、状態によってセクションの見た目が詰まって見える
- **対策**:
  - 一覧パネルに `min-h-28 lg:min-h-32` を追加し、空状態でも安定した高さを確保
  - 一覧パネルの上限を `max-h-64 lg:max-h-[23rem]` に拡張し、キャプション領域をさらに少し広げる
  - 空状態カードを `py-5 lg:py-7` + `min-h-24 lg:min-h-28` + `flex items-center justify-center` にして、縦方向の余白と視認性を向上
- **注意**:
  - 追加入力行（入力欄/追加ボタン）の `h-9 md:h-10` は維持し、操作系の高さ統一を崩さない
  - 一覧が長くなるケースでは `overflow-y-auto` を維持し、ページ全体のスクロール暴走を防ぐ

### 13-22. セクションヘルプのデータ駆動化（UI変更に追従しやすい構成）

- **ファイル**: `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/components/TurtleVideo.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/sections/CaptionSection.tsx`
- **問題**:
  - `?` ボタンの説明が `showToast` の短文固定だと、操作項目が増えた時に説明不足になりやすい
  - セクションごとに説明文が分散し、UI変更時の更新漏れが起きやすい
- **対策**:
  - セクション別ヘルプ文言を `src/constants/sectionHelp.ts` へ集約し、データ駆動で管理
  - `SectionHelpModal` を追加し、`?` 押下時に「追加/ロック/表示時間/位置・サイズ/フェード」等を項目ごとに表示
  - 文字だけでなく、ボタン色・アイコンを実物に近いトークンで表示し、認識負荷を下げる
  - 動画・画像の「削除」「個別ロック」などは、実UIに合わせてテキストなしのアイコンボタンとして表示する
  - スライダー操作は固定デモではなく、ヘルプ内で疑似的に動くトラック/ノブ表示でイメージを伝える
  - `TurtleVideo` でアクティブなヘルプセクションを管理し、各セクションは `onOpenHelp` を呼ぶだけに単純化
  - モバイルはボトムシート、PCは中央モーダルの同一実装で表示し、ESC・背景クリックで閉じられるようにする
- **注意**:
  - ヘルプ文言を更新する際は `src/constants/sectionHelp.ts` を修正すれば全セクションへ反映される
  - セクション見出しがアコーディオンの場合、ヘルプボタン押下で誤って開閉しないよう `stopPropagation` を維持する
  - お客様向けヘルプ画面には、開発者向けの更新ガイド文を表示しない

### 13-23. 操作ボタンの実UI統一とプレビューヘルプ追加

- **ファイル**: `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/media/CaptionItem.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`
- **問題**:
  - BGM削除導線がヘッダー側にあり、対象（現在のBGM）との距離が遠く分かりづらい
  - ナレーション/キャプションの行操作ボタンが、動画・画像（ClipItem）と見た目ルールが揃っていない
  - ヘルプがプレビューに無く、停止/再生/キャプチャ/書き出し/ダウンロードの意味が画面だけでは伝わりにくい
  - フェード・音量・リセット説明が抽象的で、実際のアイコンとの対応が弱い
- **対策**:
  - BGM削除をヘッダーから外し、BGMパネル内のゴミ箱アイコン（実UI同形）へ移動
  - ナレーション行に `設定` ボタンを追加し、開始位置/音量の詳細表示を開閉可能にした
  - ナレーション/キャプションの上下移動・編集・設定・削除・保存ボタンを `ClipItem` と同系統の角丸/枠/色ルールへ統一
  - `SectionHelpKey` に `preview` を追加し、プレビュー見出し横にも `?` ヘルプ導線を実装
  - ヘルプトークンにチェック付きフェード、スピーカー（ミュート）、くるくる（リセット）、プレビュー操作ボタン群を追加し、実UIに寄せた表記へ更新
  - プレビュー説明に「停止/再生後でも動画ファイル作成可能」「作成後はダウンロード表示」を明記
- **注意**:
  - `sectionHelp.ts` のトークン追加時は、`SectionHelpModal.tsx` の `renderVisualToken` に必ず対応ケースを追加する
  - プレビューヘルプ追加時も、既存のREC表示やヘッダーレイアウトを壊さないよう最小差分で実装する

### 13-24. ヘルプ表現の実UI追従強化（フェードチェック・黒帯除去・AIモーダル）

- **ファイル**: `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/components/modals/AiModal.tsx`
- **問題**:
  - フェードON/OFFの説明がテキスト中心だと、実際のチェックボックス操作と結び付きにくい
  - 動画/画像の「黒帯除去」設定意図がヘルプに無く、用途が伝わりにくい
  - スライダーデモの幅がカードごとに揺れて見えやすく、補助テキストが冗長
  - AIナレーションスタジオ側に導線付きヘルプがなく、API準備やSTEP進行が初見で分かりにくい
- **対策**:
  - 各セクションのフェード説明は `fade_in_checkbox` / `fade_out_checkbox` トークンで統一し、チェック操作を視覚化
  - `blackbar_toggle_chip` を追加し、黒帯除去（102.5%拡大）の目的を「微妙な上下隙間を目立ちにくくする」と要約表示
  - `slider_demo` は `basis-full w-full` にして幅を統一、補助文（スライダー操作イメージ）を削除
  - AIモーダルのヘッダーにヘルプボタンを追加し、APIキー設定必須・Google AI Studioリンク・STEP1〜3説明を表示
  - プレビューヘルプは文言を見直し、`動画ファイルを作成できます` と `ダウンロード後に停止/再生で再作成可能` を明記
- **注意**:
  - 外部リンクは `target=\"_blank\" rel=\"noreferrer\"` を付与して安全に開く
  - ヘルプ文言は実画面ラベル変更に追従して `sectionHelp.ts` 側を先に更新する

### 13-25. モーダルヘルプ導線の統一（AI / 保存・素材 / 設定）

- **ファイル**: `src/components/modals/AiModal.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/components/modals/SettingsModal.tsx`, `src/constants/sectionHelp.ts`
- **問題**:
  - モーダルごとにヘルプ導線の位置と閉じ方が揃っておらず、初見ユーザーが使い方を探しづらい
  - AIモーダルのヘルプボタンがタイトルから離れており、機能文脈が伝わりにくい
  - 保存・素材モーダル、設定モーダル（APIキー・ログ）に共通ヘルプ導線が無かった
- **対策**:
  - ヘルプボタンをタイトル右横に統一し、セクションヘッダーと同じ青系 `?` スタイルへ統一
  - ヘルプカード内に `×` ボタンを追加し、カードのみを閉じられる導線を実装
  - 保存・素材モーダルに、自動保存間隔/保存読み込み/素材生成の要点ヘルプを追加
  - 設定モーダルに、APIキー運用とログ機能の要点ヘルプ、および API取得リンクを追加
  - プレビューヘルプのキャプチャ説明を「現在の表示内容を画像として保存」に更新
- **注意**:
  - 保存・素材モーダルは `menu` モード時のみヘルプ表示を許可し、確認ダイアログ系モードでは表示を閉じる
  - ヘルプ文言は重複を避けるため要点に絞り、詳細説明は既存の各タブ本文へ委ねる

### 13-26. モーダルヘルプの配色分離（本体UIとの差別化）

- **ファイル**: `src/components/modals/AiModal.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/components/modals/SettingsModal.tsx`
- **問題**:
  - モーダルのヘルプカードと本体UIが同系色（青系）だと、視覚的なレイヤー差が弱く、ヘルプ領域が埋もれやすい
- **対策**:
  - AIヘルプを `fuchsia/indigo`、保存・素材ヘルプを `emerald/teal`、設定ヘルプを `amber/orange` に分離
  - ヘルプボタン（`?`）とヘルプカードの色相を揃え、カード内テキスト/リンク/閉じるボタンも同系色で統一
- **注意**:
  - 色変更対象はヘルプUIに限定し、モーダル本体の既存ブランド配色や主要導線ボタン色は維持する

### 13-27. ダウンロード完了通知の確実化（File System Access API + フォールバック）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/sections/PreviewSection.tsx`
- **問題**:
  - `a[download]` のみで保存すると、アプリ側で「保存完了」のタイミングを検知できない
  - 同一レンダー中の `Date.now()` 由来ファイル名が再利用され、再ダウンロード時に上書き確認が出やすい
- **対策**:
  - ダウンロード操作を `TurtleVideo` の `handleDownload` に集約し、`PreviewSection` はボタン経由で呼び出す
  - `showSaveFilePicker` 対応ブラウザでは、`createWritable() -> write() -> close()` 完了後に「ダウンロード完了」ダイアログを表示
  - 非対応ブラウザでは `a[download]` フォールバックを使い、完了検知不可であることをトーストで案内する
  - ファイル名はクリック時に生成し、連続クリック時の同名衝突を減らす
- **注意**:
  - `showSaveFilePicker` はユーザーキャンセル時に `AbortError` を投げるため、エラー扱いせずキャンセル通知に分岐する
  - フォールバック経路ではブラウザ仕様上、完了時刻の厳密検知はできない

### 13-28. セクションヘルプの本文スクロール保証と下スワイプ閉じる競合回避

- **ファイル**: `src/components/modals/SectionHelpModal.tsx`
- **問題**:
  - モーダル本体に `max-height` があっても、本文スクロール領域が高さを確保できず、BGMヘルプなど項目数が多い場合に下部が見切れる
  - シート全体で下スワイプ閉じるを判定すると、本文の縦スクロール操作と競合しやすい
- **対策**:
  - モーダル本体を `flex flex-col` に変更し、本文を `flex-1 min-h-0 overflow-y-auto` で明示的にスクロール可能にする
  - タッチ開始位置が本文スクロール領域内の場合は、下スワイプ閉じる判定を開始しない
  - これにより本文スクロールを優先しつつ、ヘッダー/ハンドル側での下スワイプ閉じる操作は維持する
- **注意**:
  - `overflow-y-auto` を有効化する場合、親に `flex` と子に `min-h-0` が無いとスクロールが効かず見切れやすい
  - モーダル系で同様のジェスチャーを実装する際は、スクロール領域と閉じるジェスチャー領域を分離する

### 13-29. Skills同期ベース選定の更新進捗評価

- **ファイル**: `.github/skills/skills-sync-guard/scripts/safe-sync-skills.mjs`
- **問題**:
  - ディレクトリ単位の最終更新時刻のみで `base` 候補を選ぶと、1ファイルだけ新しいフォルダが正として選ばれ、更新が進んだ別フォルダを上書きするリスクがある
- **対策**:
  - `base` 候補の自動選定に `freshness` 指標（`latestWins` / `staleFiles` / `missingFiles`）を導入
  - 比較順を `latestWins` 優先にし、同点時は `staleFiles` / `missingFiles` / `fileCount` / `newestMtimeMs` で決定
  - `--verbose` / `--json` に各ディレクトリの freshness 指標を出力し、選定根拠を可視化
- **注意**:
  - ベース固定で運用する場合は `--base agents` などを明示し、意図しない自動選定を避ける

### 13-30. Issue Forms に AI簡易依頼テンプレートを追加する運用

- **ファイル**: `.github/ISSUE_TEMPLATE/00-ai-assist.yml`, `.github/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`, `.agents/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`, `.agent/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`, `.github/skills/issue-specialist/scripts/setup-issue-specialist.mjs`, `.agents/skills/issue-specialist/scripts/setup-issue-specialist.mjs`, `.agent/skills/issue-specialist/scripts/setup-issue-specialist.mjs`
- **問題**:
  - 詳細テンプレート（バグ/改善/ドキュメント/メンテ）だけだと、起票時の入力負荷が高く、アイデア段階の依頼が止まりやすい
  - テンプレート追加時に `assets` と `setup` スクリプトを同時更新しないと、再セットアップ時に新規テンプレートが消える
- **対策**:
  - 文章入力1欄のみの `00-ai-assist.yml` を追加し、Issue作成画面に「AI依頼（簡易）」を表示する
  - 追加テンプレートは実運用 `.github/ISSUE_TEMPLATE` だけでなく、スキル資産（`.github/skills`, `.agents`, `.agent`）にも同一内容で配置する
  - `setup-issue-specialist.mjs` の `ISSUE_TEMPLATE_FILES` に `00-ai-assist.yml` を追加して再生成時の消失を防ぐ
- **注意**:
  - Issue Forms ではトップレベル `type` は使わない（テンプレート無効化の原因になる）
  - 必須項目を増やすと「文章だけで依頼」の目的に反するため、必須は本文1欄に留める

### 13-31. Issue Forms の画像貼り付け欄は `render` を付けない

- **ファイル**: `.github/ISSUE_TEMPLATE/01-bug-report.yml`, `.github/skills/issue-specialist/assets/issue-templates/01-bug-report.yml`, `.agents/skills/issue-specialist/assets/issue-templates/01-bug-report.yml`, `.agent/skills/issue-specialist/assets/issue-templates/01-bug-report.yml`
- **問題**:
  - `textarea` に `render: shell` を付けると、コードブロック前提の入力になり、画像貼り付けや添付導線（Paste/Drop）が通常の本文欄より弱くなる
  - その結果、ログ・スクリーンショット欄で画像を貼り付けできない運用になりやすい
- **対策**:
  - 画像貼り付けを想定する `textarea` では `render` を指定しない
  - すでに設定済みの `render: shell` は削除し、通常の Markdown 入力欄に戻す
- **注意**:
  - `render` はコード片（JSON/YAML/ログテキスト）専用欄に限定して使用し、画像添付欄には使わない
  - 実運用テンプレートとスキル資産（`.github/skills`, `.agents`, `.agent`）を同時に更新して再生成時の逆戻りを防ぐ

### 13-32. 00テンプレートを「ザクっと登録→後でAI整理」前提にする

- **ファイル**: `.github/ISSUE_TEMPLATE/00-ai-assist.yml`, `.github/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`, `.agents/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`, `.agent/skills/issue-specialist/assets/issue-templates/00-ai-assist.yml`
- **問題**:
  - 起票時点で種別（bug/enhancement/documentation/maintenance）を判断し切れない内容は、詳細テンプレートに入力しづらく登録が止まりやすい
  - 後でAIに整理依頼するときに、毎回プロンプトを作る手間がある
- **対策**:
  - テンプレート名を「ザクっと登録」に変更し、最小入力で起票できる粗メモ欄を必須化
  - AIにそのまま渡せる「整理依頼文」を既定値付き textarea として同梱し、Issue本文に残す
  - 整理依頼文で、種別判定・タイトル整形・ラベル提案・本文構造化の出力フォーマットを固定化
- **注意**:
  - 00テンプレートではラベル固定を避け、種別確定は後段のAI整理で行う
  - 実運用テンプレートとスキル資産の4系統を同時更新し、再同期で仕様が戻らないようにする

### 13-33. ナレーションクリップの trimStart/trimEnd 対応

- **ファイル**: `src/types/index.ts`, `src/stores/audioStore.ts`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/hooks/useExport.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`
- **問題**: 波形分割機能を実装せずに、長いナレーション素材をクリップ単位の入出点トリムで再利用したい。
- **対策**:
  - `NarrationClip` に `trimStart` / `trimEnd` を追加し、クリップ作成時に初期化する。
  - ストア更新（`updateNarrationTrim`）で最小間隔を保った正規化・クランプを行い、無効レンジを防ぐ。
  - プレビュー再生と可視範囲再同期で、`sourceTime = trimStart + clipTime` によりタイムライン時刻をソース時刻へ変換する。
  - エクスポート時は `source.start(clipStart, trimStart, playDuration)` を使い、`playDuration` はトリム後尺と残りタイムラインから算出する。
  - trim項目はプロジェクト保存/読込に永続化し、旧データは後方互換デフォルトで補完する。
  - trim項目を自動保存の差分検知ハッシュに含める。
  - ナレーションUIに trim スライダー/入力を追加し、表示尺はトリム後レンジ基準で表示する。
- **注意**: 同一ナレーション素材を複数クリップとして配置し、クリップごとに trim する運用は、専用分割機能の実用的代替になる。

### 13-34. ナレーショントリム操作を折りたたみ化（初期は閉じる）

- **ファイル**: `src/components/sections/NarrationSection.tsx`
- **問題**: trim 操作を常時表示すると、ナレーションカードの情報密度が高くなりすぎる。
- **対策**:
  - 主要操作の `startTime` と `volume` は常時表示のまま維持する。
  - `trimStart` / `trimEnd` はクリップ単位アコーディオン（`openTrimMap`）に移し、初期は閉じる。
  - クリップ設定パネルと同じシェブロントグルの操作パターンを再利用する。
- **注意**: 日常操作を簡潔に保ちつつ、必要時だけ詳細トリム編集を開ける構成にする。

### 13-35. ナレーションヘルプをトリム折りたたみUIに同期

- **ファイル**: `src/constants/sectionHelp.ts`
- **問題**: trim 操作を折りたたみにした後、ヘルプ文面が実UIより古い内容のままになっていた。
- **対策**:
  - 実UI行操作に存在しない古いヘルプ表現（例: narration `settings_button`）を削除する。
  - trim 操作が折りたたみ内にあることを明示したヘルプ項目を追加する。
  - 通常操作として `startTime` と `volume` が常時表示である点を明記する。
- **注意**: ヘルプ説明を実UIに同期し、導入時の混乱や誤報告を減らす。

### 13-36. ナレーションのクリップ単位ミュート（プレビュー/エクスポート/保存）

- **ファイル**: `src/types/index.ts`, `src/stores/audioStore.ts`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/hooks/useExport.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`
- **問題**: ナレーションカードのミュートボタンは見た目だけで、実際のプレビュー/書き出し音声に反映されていなかった。
- **対策**:
  - `NarrationClip` に `isMuted` を追加し、後方互換デフォルト（`false`）で正規化する。
  - ストアに `toggleNarrationMute` を追加し、カードのスピーカーボタンへ接続する。
  - プレビュー再生では有効音量を `clip.isMuted ? 0 : clip.volume` とする。
  - エクスポート音声スケジューリングでは、ミュート中のナレーションクリップを混音対象から除外する。
  - `isMuted` をプロジェクト保存/読込に永続化し、自動保存差分ハッシュにも含める。
- **注意**: ミュート中もスライダー値は保持し、解除時に元の音量へ戻せるようにする。

### 13-37. 動画/BGM/ナレーションの音量レンジを0-250%に統一

- **ファイル**: `src/components/media/ClipItem.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/stores/mediaStore.ts`, `src/stores/audioStore.ts`, `src/stores/projectStore.ts`, `src/hooks/useExport.ts`
- **問題**: 音量上限が経路ごとに不一致で、一部は200%に制限されていた。
- **対策**:
  - UIスライダー、ストアのクランプ、復元経路、エクスポート混音経路の上限を `2.5`（250%）に統一する。
  - 既定値は `1.0` を維持し、表示ラベルは `Math.round(volume * 100)` を使う。
  - BGM/ナレーションの上限クランプ（`2.5`）をテストで検証する。
- **注意**: 体感音量は対数的なので、振幅200%（約+6 dB）は知覚上の「2倍の大きさ」とは一致しない。

### 13-38. Android/フォールバック向けナレーション保存UX改善

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/sections/NarrationSection.tsx`
- **問題**: Androidのフォールバック保存で、初回保存結果が分かりにくく、2回目保存時に上書き確認が混乱を招くことがあった。
- **対策**:
  - ナレーションカードの直接 `<a download>` をやめ、共通保存ハンドラ経由に統一する。
  - 保存時の提案ファイル名は元のファイル名を維持し、勝手な rename はしない。
  - `showSaveFilePicker` 対応時はそれを使い、非対応時はアンカーダウンロードへフォールバックする。
  - 保存開始/完了/キャンセルで明示的なユーザー通知（`alert` + toast）を出す。
- **注意**:
  - フォールバック経路ではOSレベル完了を厳密検知できないため、「保存開始」を明確に伝える。
  - 同名ファイルの扱いはブラウザ/OS側の保存UIに委ねる。

### 13-39. Gemini APIキー送信経路の強化（クエリパラメータ -> ヘッダー）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/hooks/useAiNarration.ts`
- **問題**: Gemini API呼び出しで `?key=...` をURLに付与しており、URL露出経路からの漏えいリスクが高まる。
- **対策**:
  - エンドポイント形式は `${GEMINI_API_BASE_URL}/{model}:generateContent`（クエリキーなし）を維持する。
  - APIキーは `x-goog-api-key` リクエストヘッダーで送る。
  - Gemini向け外部リクエストに `referrerPolicy: 'no-referrer'` を設定する。
  - 既存のリクエストボディ仕様とフォールバック動作は維持し、挙動/性能デグレを避ける。
- **注意**: 今後のGemini連携でも、APIキーをクエリパラメータに載せない。

### 13-40. キャプションヘルプの位置チップは厳密XY表現を避ける

- **ファイル**: `src/components/modals/SectionHelpModal.tsx`
- **問題**: キャプションヘルプのチップが `位置X/Y` 表記で、実際の操作意図（厳密座標指定ではない）とズレていた。
- **対策**:
  - キャプションスタイル案内のチップ文言は `位置` にする。
  - 移動アイコンは視覚連想のため維持しつつ、過度に座標を想起させる文言を避ける。
- **注意**: ヘルプラベルは内部パラメータ名ではなく、実運用での操作粒度に合わせる。

### 13-41. アプリヘルプ「主要な機能」にスワイプ誤操作防止の要約を追加

- **ファイル**: `src/constants/sectionHelp.ts`
- **問題**: ヘルプ上位サマリーにモバイルでのスライダー誤操作防止が記載されず、値が戻る挙動が意図不明に見えていた。
- **対策**:
  - `主要な機能` 配下に、誤操作防止の説明を1項目追加する。
  - スワイプ方向とタッチ時間による判定、および誤操作時に値が自動復元される点をユーザー向け表現で明記する。
- **注意**: 文言は `useSwipeProtectedValue` の実挙動と一致させ、過剰な期待を生まない。

### 13-42. Androidでのクリップ編集後の手動保存失敗を堅牢化（IDBトランザクション後始末 + 復旧経路）

- **ファイル**: `src/utils/indexedDB.ts`, `src/components/modals/SaveLoadModal.tsx`
- **問題**:
  - Androidでタイムラインのトリム/尺編集後に手動保存が失敗し、一度失敗すると連続して失敗しやすかった。
  - IndexedDB失敗経路でDBクローズが漏れる場合があり、容量復旧UIが古い `hasAutoSave` 状態に依存していた。
- **対策**:
  - IndexedDBラッパー（`saveProject` / `loadProject` / `deleteProject`）で、`oncomplete` / `onabort` / `onerror` / request error の全終端経路で idempotent ガード付きDBクローズを徹底する。
  - 書き込み/削除の成功判定は request success ではなく `transaction.oncomplete`（コミット確定）で行う。
  - 手動保存の容量エラー時は `refreshSaveInfo()` 後に必ず `confirmAutoDeleteForSave` へ誘導し、ローカル保存情報が古くても復旧経路を維持する。
- **注意**:
  - IndexedDBは request success だけではコミット確定を保証しないため、トランザクション完了で確定判定する。
  - 復旧UXを `lastAutoSave` のキャッシュ値だけに依存させない。

### 13-43. 音声エンコーダー（AudioEncoder）出力チャンクの終端クランプ（Teams向け最小保険）

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - 一部環境では、`maxAudioTimestampUs` を超えるAACチャンクが終端に残り、再生側（Teamsデスクトップ）で再エンコード/再パッケージ時に体感遅延が出るケースがある
  - 合計尺差分は小さくても、終端の扱い差で「わずかにスロー」に見えることがある
- **対策**:
  - `AudioEncoder` の `output` でチャンクごとに `timestamp/duration` を検査し、`maxAudioTimestampUs` 超過分をスキップまたはクランプする
  - 部分超過チャンクは `copyTo` + `muxer.addAudioChunkRaw(..., clippedDurationUs, ...)` で有効区間だけMuxする
  - `chunk.duration` が取れない場合に備えて、AAC 1024サンプル基準のフォールバック長を使う
  - クランプ/スキップ件数と切り詰め時間をDIAGログへ出し、実動画で追跡可能にする
- **解消確認（2026-03-05）**:
  - 本対応後、Teamsデスクトップで再生時の「わずかにスローに見える遅延」は再現しなくなった
- **なぜ解消したか**:
  - 以前は、動画末尾で音声チャンクが `maxAudioTimestampUs` をわずかに超えるケースが残り、Teams側の再パッケージ/再エンコードで終端タイミング補正が入ることで体感遅延につながっていた
  - 終端を事前にクランプして「音声終端が動画タイムライン内に収まる」状態を保証したため、Teams側での補正余地が減り、見かけ上のスロー再生が消えた
- **注意**:
  - 既存のエクスポート方式（WebCodecs + mp4-muxer）は維持し、コンテナ全面変更はしない
  - 本対応は「終端超過の抑制」が目的で、解像度・FPS・音量レンジなど他仕様には影響しない

### 13-44. 開始トリミング時のエクスポート黒画面防止（先頭フレーム事前同期）

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**:
  - 開始トリミング（`trimStart > 0`）した動画で、エクスポート開始時に動画要素を `currentTime = 0` へ初期化していたため、タイムライン先頭（`t=0`）で必要なソース時刻（`trimStart`）との差分が大きくなり、補正シークが連続して黒フレーム化しやすかった
  - 停止後に書き出す経路では、先頭フレーム準備待ちが不足するとプレビュー/保存動画とも黒画面になり得た
- **対策**:
  - エクスポート開始時の動画初期位置を `0` ではなく各クリップの `trimStart` に揃える
  - エクスポート開始時に `currentTimeRef` を開始時刻へ同期し、フレーム供給側の時刻計算を安定化する
  - iOS Safari 限定だった「先頭動画フレーム準備待ち（`loadeddata`/`canplay`/`seeked`）」を全ブラウザに適用し、先頭フレーム確定後に録画処理へ進む
- **注意**:
  - 開始トリム案件では、エクスポート前に `trimStart` 位置へ事前同期しないと黒画面が再発しやすい
  - `setCurrentTime(...)` だけでは不十分で、`currentTimeRef` も同時に更新しないとエクスポートの目標フレーム数計算とズレる

### 13-45. エクスポート中の `video.play()` 失敗時フォールバック（音声のみ進行で映像静止を回避）

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**:
  - 環境によってはエクスポート中の `video.play()` が失敗し、タイムライン時刻だけ進む一方で動画要素が停止し続け、出力が「音声は進むが映像は静止画」の状態になる
  - 失敗状態で通常のドリフト補正シークを継続すると `seeking` が連続して描画更新が止まりやすい
- **対策**:
  - エクスポート中の `play()` 失敗を動画IDごとに検知し、失敗した要素をフォールバックモードへ切り替える
  - フォールバック中は通常のドリフト補正（高頻度シーク）を止め、90ms間隔で制限した受動シーク同期を行う
  - 初回失敗時にログを出して、環境依存の再生開始失敗を追跡できるようにする
- **注意**:
  - フォールバックは「完全停止の回避」が目的で、通常再生経路（`play()` 成功時）の画質/同期特性は維持する
  - シーク実行間隔を短くし過ぎると `seeking` 連続で逆に静止化しやすいため、間隔制御が必須

### 13-46. 長い開始トリミング時のエクスポート静止化対策（trimStart 到達待ちの厳密化）

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**:
  - `trimStart` が大きい動画では、先頭フレーム準備待ちが「`readyState>=2 && !seeking`」のみだと、目標時刻へ未到達でも待機が解除される場合がある
  - その状態でエクスポート再生を開始すると、補正シークが過密になり、音声だけ進んで映像が静止しやすい
- **対策**:
  - 先頭フレーム待機条件に `|currentTime - trimStart| <= 0.05` を追加し、目標時刻到達まで待つ
  - 待機中に未到達の場合は再シークを再試行する
  - 待機タイムアウトを `1500ms -> 4000ms` へ延長して長い開始トリミングにも対応
  - エクスポート時の同期しきい値を緩和（`iOS: 1.2s / 非iOS: 0.5s`）し、過剰な補正シークを抑える
- **注意**:
  - 開始トリミングが大きいケースでは、`readyState` だけでなく目標時刻到達の確認が必須
  - 補正しきい値を厳しくし過ぎると `seeking` が連続して描画が止まりやすい

### 13-47. Codex向けPRレビュー運用の固定化（`AGENTS.md` + `Docs/review` + 軽量PRテンプレート）

- **ファイル**: `AGENTS.md`, `Docs/review/README.md`, `Docs/review/functional-review-checklist.md`, `Docs/review/non-functional-and-regression-checklist.md`, `.github/pull_request_template.md`
- **問題**:
  - AIレビューの指示が散在していると、文法・作法中心の指摘に寄りやすく、要件充足・デグレ・非機能観点が抜けやすい
  - PR本文の粒度が揃わないと、レビュアが変更意図と影響範囲を読み取りにくい
- **対策**:
  - ルート `AGENTS.md` に、Codexレビュー時の言語、優先順位、出力形式を固定する
  - 具体的なレビュー観点は `Docs/review/` に分離し、機能要件と非機能・デグレ観点を明示する
  - `.github/pull_request_template.md` は Markdown ベースでさらに軽量にし、`何を変えたか` `なぜ変えたか` `見てほしい点` `確認メモ` の最小構成にする
  - PR本文が薄い場合も、レビュー側が差分・Issue・`spec.md` から意図を再構成して観点を補完する
- **注意**:
  - GitHub の PR テンプレートは Issue Forms のような YAML フォームではなく Markdown 前提で設計する
  - 個人開発では、PR作成者に要件整理を過剰に要求せず、「困りごと」や「作りたい方向」だけでもレビューが回るようにする

### 13-48. 設定モーダルに前回タグ差分の概要履歴を追加（軽量な履歴カード）

- **ファイル**: `src/components/modals/SettingsModal.tsx`, `version.json`
- **問題**:
  - バージョン番号だけでは、更新後に何が変わったかが設定画面から分かりにくい
  - 全履歴を設定画面に載せると重くなり、APIキー設定やログ確認の主導線を邪魔しやすい
- **対策**:
  - 設定タイトル横に履歴ボタンを追加し、ヘルプと同じ位置に補助カードとして表示する
  - 配色はヘルプの暖色系と分け、客観情報として薄いライトグレー系で静かに見せる
  - `version.json` に `history` を追加し、前回タグから今回バージョンまでの概要だけを保持する
  - 全履歴配列にはせず、`previousVersion` + `summary` + `highlights` の最小構成にして運用負荷を抑える
  - `history` が無いビルドでは履歴ボタン自体を表示せず、内部の情報パネル状態も `history` に遷移させない
- **注意**:
  - 履歴カードは要約レベルに留め、詳細な技術メモや全変更一覧は載せない
  - `version.json` のファイル名は維持し、既存参照や保存データ上のバージョン利用箇所への波及を最小化する
  - `popstate` による戻る操作では、見えていない履歴パネルを閉じるだけの無駄な状態遷移を作らない

### 13-49. リリース用バージョン更新スキルの追加（差分収集 + `version.json` 更新補助）

- **ファイル**: `.agents/skills/release-version-manager/SKILL.md`, `.agents/skills/release-version-manager/scripts/collect-release-context.ps1`, `.agents/skills/release-version-manager/scripts/update-version-json.mjs`, `.github/skills/release-version-manager/SKILL.md`
- **問題**:
  - バージョン更新時に、最新タグ・コミット・差分を毎回手作業で確認すると抜けや揺れが出やすい
  - `version.json` の `history` を都度手編集すると、粒度や形式がぶれやすい
- **対策**:
  - `release-version-manager` スキルを追加し、タグ取得、差分収集、AI要約、`version.json` 更新、検証、タグ運用を段階化する
  - 差分収集は PowerShell スクリプトで `safe.directory` を付けて Git 情報を収集し、Windows 環境でも扱いやすくする
  - `update-version-json.mjs` は dry-run を既定にし、確認後にだけ `--write` で反映する
- **注意**:
  - `git push` / `git push --tags` はスキル内でも必ずユーザー確認を挟む
  - `version.json` には全履歴ではなく最新差分だけを保持する前提を崩さない
  - 実運用で参照される `.agents/skills` 側と、共有元の `.github/skills` 側は同一内容を維持する

### 13-50. AIレビューでは「防御コード」と「現行契約」を切り分けて評価する

- **ファイル**: `AGENTS.md`, `Docs/review/README.md`, `Docs/review/functional-review-checklist.md`, `Docs/review/non-functional-and-regression-checklist.md`
- **問題**:
  - 防御コード（`??`, optional chaining, null guard など）だけを見ると、実際には必須前提のデータまで optional 仕様だと誤認してレビューしやすい
  - その結果、型・テスト・スキーマが示す現行契約とずれた仮説ベース指摘が高優先度で出ることがある
- **対策**:
  - レビュー時は PR本文、Issue、`spec.md`、差分だけでなく、型・スキーマ・保存/読込コード・既存テストで現行契約を確認する
  - 到達可能性が確認できない懸念は、断定せず前提付きの open question として扱う
  - findings が 1 件だけでも、要件充足・デグレ・非機能の主要観点を確認した結果を短く添える
- **注意**:
  - `Docs/review/` は詳細基準であり、入口としてルート `AGENTS.md` から明示参照する
  - `Docs/review/` を置くだけでは、Codex が常に自動参照する前提ではない

### 13-51. モーダルの領域外クリック挙動は用途で分ける（AIのみ閉じない）

- **ファイル**: `src/components/modals/AiModal.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/components/modals/SectionHelpModal.tsx`, `src/components/modals/CaptionSettingsModal.tsx`
- **問題**:
  - モーダルごとに backdrop クリック/タップ時の挙動が揺れると、誤操作時の期待が崩れる
  - 特に AIナレーションは文字入力中の内容を失いやすく、領域外クリックで閉じると事故コストが高い
- **対策**:
  - `AiModal` は領域外クリック/タップでは閉じない
  - `SettingsModal`、`SectionHelpModal`、`SaveLoadModal`、`CaptionSettingsModal` は領域外クリック/タップで閉じる
  - 閉じるモーダルは backdrop 側で `onClose`、本体側で `stopPropagation()` を明示して、意図せぬバブリングを防ぐ
- **注意**:
  - 入力途中の破壊コストが高いモーダルだけは「閉じない」を選び、その他は操作の軽さを優先する
  - モーダル追加時は、入力破壊リスクの有無を基準に backdrop 方針を先に決める
### 13-64. iOS Safari preview 音声は「単一音源かつ音量1倍」のときだけ native fallback を使う

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - iOS Safari で attach 時に全音源を一律 `muted` 化すると、単一音源の preview でも無音になるケースがある
  - ただし native `HTMLMediaElement.volume` 経路は、BGM 音量変更やフェードを正しく反映できず、音量が 1 以外のときに preview と export がずれる
- **対策**:
  - `getPreviewAudioOutputMode()` で iOS Safari の preview 音声出力モードを判定する
  - `audibleSourceCount === 1` かつ `desiredVolume === 1` のときだけ `native` を返し、それ以外は `webaudio` を返す
  - export 中、複数同時再生、AudioNode 接続済み、または音量変更ありの経路では常に WebAudio mix を使う
  - `stopAll()` と media attach 時には native の `muted` / `volume` を初期状態へ戻す
- **注意**:
  - iOS Safari preview の無音修正は `handleMediaRefAssign` の一律 mute へ戻さず、必ず output mode helper 経由で調整する
  - BGM やナレーションの音量が 1 以外なら、単一音源でも native fallback へ逃がさない

### 13-65. iOS Safari の動画サムネイルは offscreen DOM + prime 再生で黒化を避ける

- **ファイル**: `src/components/common/ClipThumbnail.tsx`, `src/test/clipThumbnail.test.tsx`
- **問題**:
  - iPhone Safari では、`document.createElement('video')` で作った未配置 video から即座に `drawImage()` すると、iPhone 撮影動画で黒いサムネイルになることがある
  - `loadedmetadata` / `seeked` だけではフレームのデコード完了を保証できず、キャンバス描画だけが先行しやすい
- **対策**:
  - iOS Safari だけ、サムネイル生成用 video を一時的に offscreen DOM へ追加し、`loadeddata` / `canplay` / `seeked` と短い待機でフレーム準備を待つ
  - `playsinline` / `webkit-playsinline` を付けた muted video を一度だけ短く `play()` して、ネイティブデコーダにフレーム確定を促す
  - prime 再生で時刻がずれた場合は、目標時刻へ再シークしてからキャンバスへ描画する
- **注意**:
  - この workaround は iOS Safari 限定で適用し、Android / PC の既存サムネイル経路には波及させない
  - offscreen 配置した video はサムネイル確定後すぐに `pause()` と DOM 解除を行い、不要なデコーダ保持を避ける

### 13-66. 動画クリップ終端の `ended -> play()` 巻き戻りは途中クリップでもガードする

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - 動画の直後に画像が続くタイムラインで、動画要素がクリップ終端よりわずかに先に `ended` になると、再生ループが `play()` を再実行して `position 0` へ巻き戻すことがある
  - その直後は `seeking=true` で `drawImage()` がスキップされるため、PC Edge や Android を含む非iOS経路でも「動画 -> 画像」の境界に黒フレームが挟まり得る
- **対策**:
  - `shouldHoldVideoFrameAtClipEnd()` で「クリップ残り時間」と「動画 currentTime/ended 状態」を合わせて判定し、タイムライン終端だけでなく各クリップ終端でも最終フレーム保持へ倒す
  - export fallback seek、通常の同期シーク、`play()` 再始動の全てで同じ helper を参照し、境界条件のずれを防ぐ
  - helper の pure logic は `src/test/previewPlatform.test.ts` で自動検証する
- **注意**:
  - 終端ガードを「タイムライン全体の最後」だけに限定すると、途中クリップの切り替わりで同種の黒フレームが再発する
  - クリップ終端ガードは動画の自然終了そのものを止めるのではなく、終端直前の再始動だけを抑止する
  - **再発（2026-12-12）**: 2026-03-27 の「PC/Android export は途中クリップ終端で hold しない」例外で、書き出し時の動画 -> 画像境界だけこのガードが外れていた。黒または素材の先頭フレームが 1 コマ混入した。→ 13-345

### 13-67. `OfflineAudioContext` の事前音声プリレンダリングは iOS Safari 専用に閉じる

- **ファイル**: `src/hooks/useExport.ts`, `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/test/exportStrategyResolver.test.ts`
- **問題**:
  - Safari 向けの音声プリレンダリングを非iOSにも広げると、PC/Android のエクスポートが「先に音声準備、その後映像開始」の待機型フローへ変わり、既存の体感挙動を壊しやすい
  - 分離方針が曖昧なままだと、Safari 向け回避策が Edge / Android の標準経路へ混入する
- **対策**:
  - `shouldUseOfflineAudioPreRender()` で `OfflineAudioContext` の先行実行条件を `isIosSafari && hasAudioSources` に限定する
  - PC/Android は従来どおり TrackProcessor / ScriptProcessor のリアルタイム音声キャプチャを優先し、エクスポート再生ループを早く開始する
  - resolver の pure logic は `src/test/exportStrategyResolver.test.ts` で自動検証する
- **注意**:
  - Safari のために追加した「事前音声処理」は resolver で隔離し、`useExport.ts` に無条件で広げない
  - 体感フローの変更もデグレとして扱い、PC/Android の既定経路は明示的に守る

### 13-68. Android の停止後 0 秒復帰は `seeked` / `canplay` 待ちで先頭動画フレームを描く

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**:
  - Android で `動画 -> 画像 -> 動画 -> 画像` のタイムラインを停止して 0 秒へ戻すと、先頭動画を `trimStart` へ戻した直後は `seeking` または `readyState < 2` のままになりやすい
  - その状態で停止経路が即座に `renderFrame(0, false)` すると、キャンバス黒クリアだけが先に走り、先頭動画フレームが未描画のまま次回再生開始へ持ち越される
- **対策**:
  - 停止後の 0 秒描画は `renderPausedPreviewFrameAtTime(0)` に集約し、先頭動画が `seeked` / `loadeddata` / `canplay` を満たすまで paused フレーム描画を待つ
  - `pendingPausedSeekWaitRef` は単純な `seeked` listener 参照ではなく `cleanup` 関数保持に変え、停止・シーク・再開のどの経路からでも確実に待機解除できるようにする
  - `handleStop` では seek 世代と pending wait をクリアしてから 0 秒描画へ入れ、古い seek 待ちが先頭フレーム復帰を邪魔しないようにする
- **注意**:
  - Android / PC / iOS の platform policy 分岐には混ぜず、停止後の paused preview 初期化ロジックとして `TurtleVideo.tsx` 側で閉じる
  - 停止直後の 0 秒描画は「黒クリア優先」ではなく「先頭動画フレーム準備優先」で扱わないと、最初の動画だけ黒いまま再生されやすい

### 13-69. 動画コンテナ音声のフォールバック抽出は無音 gain 経由で real destination へ接続する

- **ファイル**: `src/hooks/useExport.ts`
- **問題**:
  - `decodeAudioData` が動画コンテナ音声の抽出に失敗したときは `extractAudioViaVideoElement()` で `ScriptProcessorNode` にフォールバックする
  - このとき `ScriptProcessorNode` を `MediaStreamDestination` だけへつなぐと、環境によって `onaudioprocess` が発火せず、抽出結果が空になって書き出し音声が無音化しやすい
- **対策**:
  - フォールバック抽出では `ScriptProcessorNode -> silent GainNode -> AudioContext.destination` の経路を使い、実デスティネーション到達でコールバック発火を保証する
  - `GainNode.gain = 0` と `outputBuffer` の無音書き込みを併用し、スピーカーへの漏れを防ぎつつ PCM 抽出だけを維持する
- **注意**:
  - これは Safari 専用分岐ではなく「動画コンテナ音声抽出フォールバック」の共有処理として扱う
  - `MediaStreamDestination` への接続だけで無音化を防ごうとすると、PC / Android / iOS いずれでも抽出失敗を招く可能性がある
### 13-70. 可視復帰では paused preview の待機状態を clear してから settled frame を描く
- **ファイル**: `src/components/TurtleVideo.tsx`
- **背景**:
  - タブ非アクティブ化や `visibilitychange` 復帰の前後で、seek 再開待ちや paused frame wait が残ると、古い `seeked` / `canplay` callback が後から発火して黒フレームや不安定描画を起こしやすい
  - 通常再生中でない復帰では `renderFrame()` を即時実行すると、まだ `readyState < 2` / `seeking` の動画を掴んでしまう
- **対策**:
  - hidden 入りでは `cancelPendingSeekPlaybackPrepare()` と `cancelPendingPausedSeekWait()` を先に流し、stale な preview callback を残さない
  - `blur` が `visibilitychange(hidden)` より先に来る環境でも同じ待機解除を先行し、古い `seeked` / `canplay` callback が復帰直後に割り込まないようにする
  - visible 復帰で停止中なら `renderFrame()` 直描きではなく `renderPausedPreviewFrameAtTime()` を使い、`seeked` / `loadeddata` / `canplay` 完了後に paused frame を再描画する
  - `renderPausedPreviewFrameAtTime()` 側でも `readyState === 0` の動画には `load()` を掛け直してから `syncVideoToTime(..., { force: true })` し、タブ復帰直後の黒画面を避ける
- **注意**:
  - この修正は preview visibility 復帰に閉じ、export strategy や `useExport.ts` には波及させない
### 13-71. 保存失敗は原因分類を保持し、UI から復旧アクションを再実行できるようにする
- **ファイル**: `src/stores/projectStore.ts`, `src/components/modals/SaveLoadModal.tsx`, `src/utils/indexedDB.ts`
- **問題**:
  - 手動保存で `保存に失敗しました` が一度出ると、その後も同じ underlying failure が続いても generic error toast しか出ず、ユーザーからは「何を消せば戻るのか」「DB を初期化すべきか」が分からない
  - `AbortError` / `UnknownError` のような IndexedDB 失敗は容量不足と別経路でも起きるが、従来は監視情報が残らず、復旧手段も auto save 削除しか見えない
- **対策**:
  - `projectStore` で保存失敗時に `lastSaveFailure` を構築し、`reason` / `recoveryAction` / `storageEstimate` を保持する
  - 復旧アクションは `quota / near quota -> delete-auto-and-retry`、`IndexedDB transaction error -> delete-auto-and-retry or reset-database-and-retry`、`素材シリアライズ失敗 -> inspect-media` に分類する
  - `SaveLoadModal` に直近の保存失敗カードを出し、推奨対応を表示する。手動保存失敗後は `lastSaveFailure` を参照して `confirmAutoDeleteForSave` または `confirmResetDbForSave` へ遷移する
  - `resetProjectDatabase()` で保存用 IndexedDB 全体を delete できるようにし、DB 初期化後に同じ編集中データで manual save を再試行できるようにする
  - manual/auto save 成功時、auto save 削除時、DB 初期化時は `lastSaveFailure` を clear し、古いエラー監視状態を持ち越さない
  - `File` 直読みが失敗した素材は object URL fetch へフォールバックし、それでも失敗した場合は `メディア「foo.mp4」` のように素材名付きエラーへ変換して、どの素材が壊れているかを UI / ログから追えるようにする
- **注意**:
  - DB 初期化は保存履歴を消す最終手段であり、現在編集中の state は React/Zustand 側に残っている前提でのみ案内する
  - `inspect-media` は素材 Blob / File 読み出し失敗系を想定しており、DB 初期化では解決しないため別導線に分ける

### 13-72. メディア追加時のファイル名は app 側で rename せず、対応ブラウザでは open file picker を優先する
- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/sections/ClipsSection.tsx`, `src/utils/platform.ts`
- **問題**:
  - `input[type=file]` 経由のメディア追加では、ブラウザ/OS によっては元ファイル名ではなく数値ベースの一時名が `File.name` として渡ることがある
  - app 側で rename しているように見えやすく、ユーザーが元ファイルとの対応を見失う
- **対策**:
  - クリップ追加ボタンは、`showOpenFilePicker` が使えるブラウザではそちらを優先し、`getFile()` で取得した `File` をそのまま `mediaStore` へ渡す
  - `showOpenFilePicker` 非対応環境だけ従来の hidden file input にフォールバックする
  - 追加後の表示名は引き続き `file.name` をそのまま使い、app 側で別名へ変換しない
- **注意**:
  - `showOpenFilePicker` 非対応ブラウザでは、ブラウザ/OS が返した `File.name` より元の名前を復元できない場合がある
  - この制約は特にモバイルの写真/動画ライブラリ選択で出やすく、app 側だけでは完全には補正できない

### 13-73. iOS Safari preview の複数音源開始は audio-only を先に起動し、通過済み video は止める
- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - iOS Safari で `動画 + BGM` のような複数可聴ソースを 0 秒から開始すると、動画側が先に `play()` して AudioSession の主導権を取り、BGM が鳴り始めないことがある
  - 逆に、通過済みの video を gain=0 のまま走らせ続けると、`動画 -> 静止画` の境界後も BGM へ周期的な干渉が出ることがある
- **対策**:
  - `preparePreviewAudioNodesForTime()` で「現在時刻の可聴 source 数」「active video の有無」「WebAudio mix 必要性」を返し、`shouldBundlePreviewStartForWebAudioMix()` で bundled start の要否を決める
  - bundled start が必要な場合は、`primePreviewAudioOnlyTracksAtTime()` で BGM / narration の `seeked` / `canplay` を待ちながら先に起動し、active video は最後に開始する
  - iOS preview の prewarm 対象は「現在以降の video」に限定し、render loop 中も通過済み video は pause して future/current video だけを維持する
- **注意**:
  - iOS Safari の無音対策で「全 video を常時走らせる」方向へ戻すと、静止画区間の BGM が揺れやすい
  - ただし future video まで止めると、画像区間から次の video へ入る際に gesture credit を失いやすいので、past video と future video は分けて扱う
  - `動画 -> 静止画` の境界では just-ended video を短い grace だけ prewarm 維持し、実際に pause した直後は `AudioContext.resume()` と `primePreviewAudioOnlyTracksAtTime()` で audio-only を再点火する

### 13-74. iOS Safari preview の future video prewarm は「直近の切替候補」だけに絞る
- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - iOS Safari で BGM / narration と video を混在再生するとき、future video をすべて gain=0 のまま `play()` すると、遠い将来の video まで AudioSession / デコード資源を消費し、結果として「動画だけ」「BGMだけ」は動くのに、両方同時だとどちらかが不安定になることがある
  - startEngine / seek 再開直後の一括 prewarm は gesture credit を確保しやすい一方で、対象を広げすぎると release 品質の安定性を落とす
- **対策**:
  - `shouldKeepInactiveVideoPrewarmed()` に `timeUntilVideoStartSec` と lead window を追加し、遠い future video は prewarm 維持対象から外す
  - `renderFrame()` の inactive video 制御だけでなく、`startEngine()` / seek 再開時の事前 `play()` ループにも同じ helper を使い、直近の切替候補だけを無音 prewarm する
  - これにより、最小限の gesture credit 維持は残しつつ、複数 video の常時再生による BGM 干渉を抑える
- **注意**:
  - lead window を広げすぎると再び「遠い future video まで走る」状態へ戻り、狭めすぎると画像区間→動画区間の立ち上がりが悪化する
  - iOS Safari preview の安定性を優先する場合は、「すべてを滑らかにする」より「今必要な video だけ確実に鳴らす」方針を維持する

### 13-75. 自動保存の経過判定は『実際に保存を再開できる時刻』を基準にし、export 見送り後は即 catch-up する

- **ファイル**: `src/hooks/useAutoSave.ts`
- **問題**:
  - 自動保存タイマーの tick 時点で export 中だと保存自体は見送るが、その時刻を次回判定基準にしてしまうと、export 終了後も次の1周期が来るまで保存が再開されない
  - Android / PC では長めの export や復帰操作のあとに「1分設定でもいつまでも auto save されない」体感につながりやすい
- **対策**:
  - 自動保存の経過判定は `lastAutoSaveActivityAtRef` のような『実際に保存可能だった最新時刻』で管理し、`skipped-processing` では更新しない
  - `isProcessing` が `true -> false` に戻った直後、かつ保存間隔を超過していれば短い遅延で catch-up save を実行する
  - `visibilitychange` / `focus` / `pageshow` 復帰時も同じ基準で overdue 判定し、hidden 中の見送りを持ち越さない
- **注意**:
  - export 中だけ保存を避け、通常の no-change / empty 判定では基準時刻を更新して次周期までの待機へ戻す
  - iOS Safari preview の再生制御とは分離し、保存再開ロジックだけを `useAutoSave.ts` に閉じる

### 13-76. `OfflineAudioContext` の先行プリレンダリング条件は resolver で iOS Safari に限定する

- **ファイル**: `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/hooks/useExport.ts`, `src/test/exportStrategyResolver.test.ts`
- **問題**:
  - Safari 向け回避策のはずの `OfflineAudioContext` 事前レンダリング条件が `hasAudioSources` だけだと、Android / PC でも常に音声準備待ちが入って export 準備時間が長くなる
  - 条件が hook 本体に散ると、iOS Safari 専用の責務境界が崩れて再発しやすい
- **対策**:
  - `shouldUseOfflineAudioPreRender()` の入力に `isIosSafari` を含め、`isIosSafari && hasAudioSources` のときだけ true を返す
  - `useExport.ts` 側は resolver の結果だけを参照し、Android / PC は従来どおり WebCodecs のリアルタイム音声キャプチャ経路へ進める
  - resolver の pure logic をテストで固定し、非iOSへの漏れを自動検知する
- **注意**:
  - iOS Safari export の音声安定化には必要なため、条件を削るのではなく resolver へ閉じ込めて platform 分岐を明示する
  - preview 側の iOS Safari workaround と混線させず、export strategy の責務として維持する

### 13-77. フェードアウト終端で動画フレームが欠けたら hold より黒クリアを優先する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - Android / PC では、トリミング済み動画のフェードアウト終端でデコーダが最後の `seeked` / `ended` に寄ると、`holdFrame` が直前の可視フレームを保持してしまい「黒へ落ち切る直前に最終フレームが残る」ことがある
  - このとき audio routing や native mute を触ると、過去に対策した Teams 共有時の遅延回避まで壊すリスクがある
- **対策**:
  - `shouldBlackoutVideoFadeTail()` で「fade alpha がほぼ 0 の tail」だけを pure に判定し、その区間でフレーム未確定なら `holdFrame` ではなくキャンバス黒クリアを優先する
  - 修正は `renderFrame()` の描画判定に閉じ、既存の `shouldHoldVideoFrameAtClipEnd()` / audio node / native mute 制御は変更しない
- **注意**:
  - フェード中盤まで黒クリアへ倒すと、正当なフェード途中フレームまで欠けて見えるため、alpha が十分下がった末尾だけに限定する
  - Teams 向けの muted / WebAudio 経路は既存 helper に委ね、描画不具合の修正を音声制御へ波及させない
  - 末尾 tail に入ったら「フレーム欠落時だけ黒、取得できたら描画」にすると黒↔最終フレームが交互に出て点滅しやすい。terminal window に入ったら描画自体を黒へ揃え、終端品質を優先する

### 13-78. export 音声の事前プリレンダリングは全環境で先行実行し、非 iOS はフレーム境界へ揃えて滑らかさを守る

- **ファイル**: `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/hooks/useExport.ts`, `src/test/exportStrategyResolver.test.ts`
- **問題**:
  - 非 iOS を warmup-only + リアルタイム音声キャプチャ優先へ戻した状態では、端末やブラウザ差で export 品質が安定せず、音声も映像も滑らかさが揺れやすい
  - CFR 30fps でエンコードしていても、Canvas 描画側の時刻がフレーム境界に揃っていないと motion が微妙に引っかかって見える
- **対策**:
  - `shouldUseOfflineAudioPreRender()` を `hasAudioSources` ベースへ戻し、Android / PC / iOS すべてで export 前に音声をプリレンダリングする
  - 非 iOS の export ループでは `elapsed` を `1 / FPS` 単位へ切り下げ、`renderFrame()` が CFR の出力フレームと同じ時刻を描くようにする
  - WebCodecs 側の TrackProcessor / ScriptProcessor は OfflineAudioContext 失敗時のフォールバックとして残し、完全撤去はしない
  - resolver テストで「非 iOS も事前プリレンダリングへ戻す」境界を固定する
- **注意**:
  - iOS Safari 固有の MediaRecorder / keep-alive / preview workaround は従来どおり維持し、非 iOS 向けの時刻スナップを iOS 条件へ混ぜない
  - フレーム境界スナップは export のみに適用し、通常 preview のシークや再生の追従性は維持する

### 13-79. export の live audio track は存在有無だけでなく `readyState === 'live'` まで判定する

- **ファイル**: `src/hooks/useExport.ts`, `src/hooks/export-strategies/exportStrategyResolver.ts`, `src/test/exportStrategyResolver.test.ts`
- **問題**:
  - `MediaStreamAudioDestinationNode.stream.getAudioTracks()[0]` が取得できても、環境や直前の録画停止手順によっては track がすでに `ended` のことがある
  - この状態を単なる「audio track あり」とみなして TrackProcessor 高速経路へ進むと、Android / PC でも音声 0 chunk のまま無音 mp4 になり得る
- **対策**:
  - export 開始時に `audioTrack.readyState === 'live'` を `hasLiveAudioTrack` として切り出し、**WebCodecs 音声キャプチャ戦略の判定**と診断ログで共有する
  - live でない track は TrackProcessor 高速経路に使わず、ScriptProcessor / オフライン補完側へ倒す
  - 診断ログにも `audioTrackReadyState` を残し、無音再発時に live/ended のどちらだったか追えるようにする
- **注意**:
  - Android / PC の速度最適化は「track が live な通常ケース」でのみ TrackProcessor を使う
  - iOS 側の事前プリレンダリング条件にはこの判定を混ぜず、platform 条件を分離して保つ

### 13-80. export 尺はタイムライン値ではなく CFR フレーム境界へ切り上げて音声終端も同じ長さへ合わせる

- **ファイル**: `src/hooks/useExport.ts`, `src/utils/exportTimeline.ts`, `src/test/exportTimeline.test.ts`
- **問題**:
  - WebCodecs export は 30fps の CFR で映像フレーム数を離散化するため、`totalDuration` がフレーム境界に乗らない案件では `frameCount / FPS` と音声長が数ms〜十数msずれることがある
  - この差分が小さくても、Teams 側が「音声と動画にズレあり」と見なして再パッケージ時に補正し、わずかな遅延やスロー再生感として再発する場合がある
- **対策**:
  - `alignExportDurationToFrameGrid()` で export 尺を `ceil(totalDuration * FPS) / FPS` へ切り上げ、映像フレーム数とコンテナ上の最終動画時刻を先に確定する
  - `useExport.ts` では `expectedVideoFrames`、`maxAudioTimestampUs`、`OfflineAudioContext` のプリレンダ長、`feedPreRenderedAudio()` の上限長に同じ aligned duration を共有し、動画・音声の終端を必ず一致させる
  - 診断ログにも raw duration と aligned duration を残し、境界ズレの再発を追跡できるようにする
- **注意**:
  - 端数を切り捨てると末尾コンテンツを欠く可能性があるため、必ず切り上げる
  - 修正は export 専用に閉じ、preview 再生の時間進行や iOS Safari MediaRecorder 分岐の責務は変えない

### 13-81. Android export の `画像 -> 動画` 境界は短時間だけ再生開始を抑止し、時刻同期を優先する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - Android で export 中に `画像 -> 動画` へ切り替わる瞬間、動画デコーダの立ち上がりと `play()` 再開が競合し、境界付近で映像が乱れる（プレビュー中は出にくいが書き出し結果で再現しやすい）ことがある
  - このタイミングで通常の再生再開ロジックをそのまま適用すると、同期補正と再生開始が同時に走り、境界フレームが不安定になりやすい
- **対策**:
  - `shouldStabilizeImageToVideoTransitionDuringExport()` を追加し、export かつ `画像 -> 動画` の先頭 120ms だけ安定化モードに入る
  - 安定化モードでは `play()` 再開を抑止し、`currentTime` を目標時刻へ強めに合わせることで、境界直後のフレーム確定を優先する
  - 判定ロジックは utility 化して `previewPlatform` テストで固定し、将来のしきい値変更でも回帰を検知できるようにする
- **注意**:
  - 対策は export 中の境界区間に限定し、通常 preview や動画→動画遷移には適用しない
  - 安定化ウィンドウを広げすぎると動画の立ち上がり体感を損なうため、最小限（120ms）を維持する
  - この安定化は Android export 専用に維持し、PC 非 iOS export には広げない。PC では v4.1.0 比較でコマ飛び要因になりやすいため、通常の同期制御へ戻す

### 13-82. 自動保存は起動/アクティブ復帰で即時トリガーし、定周期 tick では差分有無に関係なく保存を試行する

- **ファイル**: `src/hooks/useAutoSave.ts`, `src/test/useAutoSave.test.tsx`
- **問題**:
  - 自動保存が差分検知と overdue 判定に依存しすぎると、起動直後・復帰直後・設定変更直後に保存が走らず、実運用で「自動保存が止まっている」体感になりやすい
  - 差分なしスキップが続くと、復旧用スナップショットの更新が止まり、万一の破損時に最新寄りの復旧点を失う
- **対策**:
  - `visibilitychange` / `focus` / `pageshow` と初期タイマー開始時に prompt save を必ず発火する
  - `runAutoSave({ force: true })` を定周期 timer / 復帰 catch-up / export 終了後 catch-up に適用し、差分有無に関係なく保存を試行する
  - export 中 (`isProcessing`) だけは従来どおり保存を抑止し、処理終了後に catch-up で再開する
- **注意点**:
  - 強制保存は IndexedDB 書き込み回数が増えるため、将来最適化する場合でも「起動・復帰直後の prompt save」と「export 中のみ抑止」の契約は維持する
  - `runAutoSave` の `force` パラメータを変更する場合は、`useAutoSave.test.tsx` のライフサイクル系テストを必ず更新して回帰を防ぐ

### 13-83. 自動保存の復帰契機は「即時保存固定」ではなく overdue 判定で cadence を守る

- **ファイル**: `src/hooks/useAutoSave.ts`, `src/test/useAutoSave.test.tsx`
- **問題**:
  - `visibilitychange` / `focus` / `pageshow` のたびに prompt save を強制すると、設定間隔（例: 5分）より短い周期で `savedAt` が更新され、保存UIが「たった今」に張り付きやすい
  - 保存自体は成功していても、ユーザーからは「常時保存されているのか」「設定間隔が効いているのか」が判別しづらい
- **対策**:
  - 復帰契機の catch-up は `forcePromptSave` を使わず、`lastAutoSaveActivityAtRef` と設定間隔による overdue 判定でのみ実行する
  - 非アクティブ復帰時は残り時間を維持するタイマー再開（timeout -> interval）を優先し、期限前は保存を走らせない
  - 定周期 tick の `runAutoSave({ force: true })` は維持し、設定間隔どおりの強制保存契約を継続する
- **注意点**:
  - 保存失敗時は `lastAutoSaveActivityAtRef` を更新しないため、復帰イベントで overdue と判定されれば即時再試行が走る（失敗回復優先）
  - 復帰即保存を戻したい場合は UI 表示要件（「n分前」表示）との整合を再定義してから反映する

### 13-84. 保存モーダルの相対時刻は Date.now 基準で計算し、表示中だけ 30 秒ごとに更新する

- **ファイル**: `src/components/modals/SaveLoadModal.tsx`, `src/test/modalHistoryStability.test.tsx`
- **問題**:
  - モーダルを開いたままだと React の再描画契機がなく、`たった今` / `3分前` などの相対時刻表示が固定される
  - 端末時計ズレで `savedAt` が未来時刻になると、負の差分をそのまま扱うと不自然な表示になりやすい
- **対策**:
  - `formatDateTime()` を `Date.now()`（注入可能な `nowMs`）基準で差分計算し、負の差分は `0` に丸めて `たった今` として扱う
  - SaveLoadModal が開いている間だけ `setInterval(30_000)` で相対時刻更新用 state を更新し、閉じたら即 cleanup する
  - テストで「表示中に `たった今` -> `3分前` へ遷移すること」と「未来時刻が `たった今` 表示になること」を固定する
- **注意点**:
  - この更新は表示専用であり、保存タイミングや auto save cadence そのものは変更しない
  - interval はモーダル表示中に限定し、閉じた状態での不要な再描画を発生させない
### 13-85. 非 iOS export は壁時計ベースを維持しつつ、描画時刻の先行を 1 フレームまでに制限する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/exportTimeline.ts`, `src/test/exportTimeline.test.ts`
- **問題**:
  - `Date.now()` を `1 / FPS` へ切り下げるだけの非 iOS export では、`requestAnimationFrame` が 2 フレーム以上遅れた瞬間に中間フレームを描かずに後ろの時刻へ飛び、PC / Android でコマ飛びのように見えやすい
  - 一方で完全なフレームカウンタ進行へ戻すと、実デコードが追いつかない場面で同一フレームの連続取り込みが増え、別経路のカクつきを再発させやすい
- **対策**:
  - 非 iOS export のループ時刻は壁時計を `1 / FPS` に切り下げた値を基準にしつつ、`lastRenderedExportTimeRef + 1 / FPS` を上限にして 1 ループで 1 フレームまでしか先行させない
  - `lastRenderedExportTimeRef` は実際に Canvas が更新されたときだけ進め、hold frame 中は次ループでも同じ export 時刻を再試行する
  - これにより `v5` の音声・export 経路修正を維持したまま、rAF 遅延起因の中間フレーム欠落だけを抑制する
- **注意点**:
  - iOS Safari の別 export ルートには適用しない
  - export frame 数の基準を `currentTimeRef` へ戻すと再び render 済み時刻とのズレが広がるため、capture 側は引き続き `resolveExportPlaybackTimeSec()` で描画済み時刻を優先する

### 13-86. manual canvas export は 1 poll で同じキャンバスを複数回 encode しない

- **ファイル**: `src/hooks/useExport.ts`, `src/utils/exportTimeline.ts`, `src/test/exportTimeline.test.ts`
- **問題**:
  - PC / Android の WebCodecs export は `VideoFrame(canvas)` を setTimeout poll で取り込むため、render 側が少し遅れたときに pending frame 数だけ同じキャンバスを一気に複製 encode しやすい
  - `v5` では render 側の保護ロジックが増えたぶん、この catch-up burst が `v4.1.0` より起きやすくなり、見た目のカクつきとして表れやすい
- **対策**:
  - manual canvas export では pending frame 数が複数あっても、1 回の poll で encode するのは 1 フレームに制限する
  - これにより encoder が「同じ時点のキャンバス」を連続複製する burst を避け、render loop の追従結果をそのまま CFR 出力へ乗せやすくする
- **注意点**:
  - これは iOS Safari MediaRecorder 経路には適用しない
  - 滑らかさ優先の変更なので、export wall-clock 時間がわずかに伸びても frame burst を再許可しない
### 13-87. iOS Safari preview の future video prewarm は「keep」だけでなく silent prime まで行う

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - `shouldKeepInactiveVideoPrewarmed()` だけでは、future video が paused のままでも「prewarm 対象」と判定される。
  - 画像ギャップ中に次動画が paused のままだと、active 化した瞬間の `play()` が iOS Safari の AudioSession を壊し、動画音声と BGM がまとめて無音化することがある。
- **実装**:
  - `shouldAvoidPauseInactiveVideoInPreview()` で、iOS preview 中に AudioNode 済み inactive video の `pause()` を避ける条件を helper 化する。
  - `shouldPrimeFutureInactiveVideoInPreview()` で、prewarm 対象の future video を silent prime すべき条件を helper 化し、`renderFrame()` 側で `currentTime=trimStart` と `play()` を行う。
  - 判定は iOS Safari preview に閉じ、PC / Android / export の既存 pause 制御は変えない。
- **注意**:
  - iOS 無音対策を helper ではなく `TurtleVideo.tsx` の局所条件だけで戻すと、後続の export / non-iOS 調整で再び上書きされやすい。
  - `pause()` 回避と future video の silent prime はセットで扱い、「keep しているのに paused のまま」という中途半端な状態を作らない。
### 13-88. iOS Safari preview の stop -> play 復帰は AudioSession 初期化より先に stopAll を済ませる

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - iOS Safari preview では、`AudioContext.resume()` / `suspend()` / `resume()` で音声経路を立て直した直後に `stopAll()` が全メディアを `pause()` すると、作り直した AudioSession を自分で崩して再び無音化することがある。
  - 特に停止ボタン後の再生や先頭再生では、この順序差だけで「初回から無音」「数秒後に BGM だけ復帰」のような不安定さが出やすい。
- **実装**:
  - `shouldStopBeforePreviewAudioRouteInit()` で iOS preview だけ `stopAll()` を audio route 初期化より前へ移す条件を helper 化する。
  - `shouldRecoverAudioOnlyAfterVideoBoundary()` で `video -> image` 境界直後の短い窓だけ audio-only を再 prime する条件を helper 化し、BGM/ナレーションの復帰を早める。
  - Android / PC と iOS export は従来順序を維持し、今回の変更は preview の iOS 条件にだけ閉じる。
- **注意**:
  - `stopAll()` の順序変更を共有経路へ広げると、Android / PC の再生・export 初期化順序まで変わるので避ける。
  - `video -> image` 境界の recovery は短い窓に限定し、通常の audio-only 再生ループを乗っ取らない。
### 13-89. iOS Safari preview 開始直後の `renderFrame(..., false)` は active media を再 pause するので避ける

- **ファイル**: `src/components/TurtleVideo.tsx`
- **問題**:
  - preview 開始処理で active video / BGM / narration を `play()` した直後に `renderFrame(fromTime, false)` を呼ぶと、そのフレーム内の通常 paused-preview 分岐が active media を再度 `pause()` してしまう。
  - iOS Safari ではこの直後の pause -> play 循環が AudioSession を壊しやすく、「停止後の初回再生が無音」「video -> image -> video で次動画が鳴らない」の再発要因になる。
- **実装**:
  - iOS preview (`muteNativeMediaWhenAudioRouted=true`) では、開始直後の同期用 `renderFrame()` も active 扱いで呼び、初回フレームが active media を止めないようにする。
  - `resetInactiveVideos()` も iOS WebAudio 済み video には pause を打たず、paused の要素だけ trimStart へ戻す。
- **注意**:
  - Android / PC の paused-preview 描画フローはそのまま維持し、この回避策を共有経路へ広げない。
  - iOS のみ render/pause 条件を変える場合は、startEngine / seek resume / inactive reset の 3 箇所をセットで確認する。

### 13-90. iOS Safari preview の静止画始まりはループ開始直前に audio-only prime を 1 回だけ再試行する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **背景**:
  - 先頭が静止画で BGM / narration だけが鳴るケースでは、preview 開始条件が `primePreviewAudioOnlyTracksAtTime()` の成功に依存する。
  - stop 復帰直後は media element の `readyState` と seek 完了が揃う前に最初の prime が走ることがあり、その 1 回を取りこぼすと静止画区間だけ無音のまま進み、次の動画開始でだけ音が復帰する。
- **実装方針**:
  - `shouldRetryAudioOnlyPrimeAtPreviewStart()` で「iOS Safari preview かつ active video なし、かつ WebAudio 経路あり」のときだけ再 prime する helper を追加する。
  - `startEngine()` では最初の同期描画と seek の settle 待ちが終わった直後、ループ開始前に 1 回だけ `primePreviewAudioOnlyTracksAtTime(fromTime)` を再実行する。
- **注意点**:
  - retry 条件を `previewPlatform.ts` に寄せ、Android / PC / export では必ず `false` になるテストを入れて共有経路への漏れを防ぐ。
  - これは「静止画先頭の audio-only 起動を安定させる」ための補強であり、動画側の start 順や boundary recovery と混ぜて一般化しない。

### 13-91. Android preview の active video が pause/seek 残留した場合は即時リカバリする

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/utils/previewPlatform.ts`, `src/test/previewPlatform.test.ts`
- **問題**:
  - Android preview で active video が `paused=true` や `seeking=true` に残留すると、Canvas 側は再生中の想定で進む一方で映像デコーダが追従せず、ブラックアウト・カクつき・音飛びを誘発しやすい。
- **対策**:
  - `shouldRecoverAndroidPreviewVideoPlayback()` を追加し、Android preview かつ active 再生中だけ「pause/seek/readyState不足」を復帰対象として判定する。
  - `usePreviewEngine` の active video 制御で上記判定が true の場合、短い間隔で `load()` / `play()` を再試行してデコーダ停止を自己回復させる。
  - export/iOS/ユーザーseek中には適用しないガードを helper 側に集約する。
- **注意点**:
  - 復帰再試行間隔を短くしすぎると `play()` 連打で逆効果になるため、約 220ms の最小間隔を維持する。
  - Android preview 専用ロジックを共通経路へ広げない。

### 13-92. Android trimmed entry は preseek 完了条件を「hidden play の実進行」まで含めて判定する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`
- **問題**:
  - `readyState=4` と trimStart 近傍への seek 完了だけでは、Android 実機で境界直後にデコーダが立ち上がらず、`preseekMiss` / `startLatency` / 大きな drift が残る。
- **対策**:
  - `androidTrimPreseekRef` に `firstAdvancedAtSec` を持たせ、`currentTime` が target から実際に前進した時刻を記録する。
  - `preseek.completed` は `readyState>=3 && !seeking && !paused && drawable && drift<=0.12` に加え、`currentTimeAdvancedMs>=80` を満たした時のみ true にする。
  - start/stop/finalize で boundary 診断状態を明示的にリセットし、`frameGap` などのセッション跨ぎ偽陽性を防ぐ。
- **注意点**:
  - 境界 300ms 以内は clock rebase を抑制し、`drift>400ms` かつ drawable でない破綻時に限定する。
  - drawable かつ再生中 (`readyState>=3 && !paused && !seeking`) の場合は holdFrame を優先しない。

### 13-93. Android trimmed boundary では active/next の warmup 完了を厳格化し、drawable 時の hold を禁止する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`
- **問題**:
  - 境界直前まで preseek/warmup を実施していても、active 側で `preseeked=false` 相当の状態が残ると `preseekMiss` と `startLatency` が再発しやすい。
  - drawable (`readyState>=3 && !paused && !seeking && videoWidth/Height>0`) なフレームでも hold を発動すると、境界で瞬停として知覚される。
- **対策**:
  - trimmed entry の `isPreseekReadyEntry` 判定に `activeWarmupState.preseeked` と `decoderWarmupCompleted` を追加し、active 昇格時に warmup 未完了を明確に弾く。
  - `preview.trimmedEntry.preseekMiss` に warmup 実行/完了、active ready/paused/seeking を添えて「未実行か状態喪失か」を切り分け可能にする。
  - 境界前 warmup は `trimStart-0.3s` 起点で hidden muted play を行い、`currentTime` が 80ms 以上前進した実績が確認できた場合のみ `decoderWarmupCompleted=true` にする。
  - drawable 時は `holdFrame=false` を維持し、diagnostic の hold 表示も実際の挙動に一致させる。
- **注意点**:
  - この対策は Android preview 専用で、iOS/PC の共有経路や完了後 freeze の見た目ロジックは変更しない。
  - warmup 状態を trimStart 変更時に reset する際は `warmupStartAtSec` も同時に初期化し、古い進行量を再利用しない。

### 13-94. Android preview 境界では next video を pause/reset せず、再生中の endClear と warmup 警告を抑制する

- **ファイル**: `src/flavors/standard/preview/useInactiveVideoManager.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardInactiveVideoManager.test.tsx`
- **問題**:
  - Android preview で next video を inactive reset 時に `pause + trimStart seek` すると、境界時に `activePaused=true` となって start latency が増大し、引っかかりが発生する。
  - 再生中タイムライン途中でも `preview.endClear.executed` が走ると、黒化/瞬停を誘発する。
  - `nextPrerollArmed=false`（warmup 無効）でも `warmup.stateLost` / `preseekMiss` を warn し続けると、真因分析を阻害する。
- **対策**:
  - `useInactiveVideoManager` で Android preview 時は `nextVideoId` と `protectedVideoIds` を preserve 対象にし、pause/reset の両方を回避する。
  - `usePreviewEngine` の endClear 抑制条件を「isActivePlaying かつ active item が存在し、timeline end 前で、`shouldBlackoutFadeTail=false`」へ統一して再生中 clear を禁止する。
  - Android boundary warmup 無効時は `preview.warmup.stateLost` と `preview.trimmedEntry.preseekMiss` の warn を発火させない。
- **注意点**:
  - free-running preroll / hard seek / visual bridge 復活や holdFrame 許容拡大で隠蔽しない。
  - Android preview 専用条件に閉じ、export/iOS/通常 preview の reset 挙動を変えない。

### 13-95. Preview runtime の `usePreviewEngine` 契約は flavor 間で同期する

- **ファイル**: `src/components/turtle-video/usePreviewEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/TurtleVideo.tsx`
- **問題**:
  - standard flavor 側で `setPreviewPlaying` を必須パラメータに追加したあと、ベース runtime 側の `UsePreviewEngineParams` が未更新だと、`PreviewRuntime` の関数型が不一致になり CI の `tsc` が失敗する。
- **対策**:
  - runtime 契約として使っているベース側 `UsePreviewEngineParams` にも同じ `setPreviewPlaying` を追加し、`previewRuntime.usePreviewEngine(...)` の呼び出しオブジェクトと整合させる。
- **注意点**:
  - flavor 実装だけ更新しても型契約が分岐して破綻するため、`usePreviewEngine` の引数追加時はベース/標準の両実装を同時に点検する。

### 13-96. Standard preview の video -> video 境界は free-running preroll ではなく paused prebuffer で準備する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **問題**:
  - standard preview で境界前の next video 準備をすべて止めると、次動画が `preload=metadata` / `readyState=1` のまま active 化し、`play()` までのデコード開始が遅れて数100msのつなぎ目停止として見える。
  - 一方で過去の free-running silent preroll や active 境界直後の hard seek は、trimStart 付き素材で currentTime の先行・seek 残留を起こしやすい。
- **対策**:
  - standard preview かつ直後が video の video -> video 境界だけ、境界 3 秒前から next video を `preload="auto"` に戻し、metadata 取得済みなら paused のまま `trimStart` へ合わせる。
  - `preload="auto"` へ戻しても `readyState=1` のまま止まるブラウザがあるため、境界まで 250ms 以上残っている場合は同一境界で 1 回だけ `load()` と `trimStart` seek を明示し、current frame 取得を開始させる。
  - active 化後の `play()` は `readyState>=1` で要求し、`readyState>=2` 待ちによるデコード開始遅延を避ける。
  - これは paused prebuffer であり、muted play による free-running preroll、visual bridge、active hard seek は復活させない。
- **注意点**:
  - image -> video や image gap を挟む future video へ広げると、画像区間中の不要 seek / load が増えるため、直後の video -> video に限定する。
  - `preload="auto"` にした next video は inactive cleanup で即 `metadata` に戻さず、境界まで current data を保持する。
### 13-97. Preview 終端では final seek ではなく現在の drawable frame を固定する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **問題**:
  - 通常 preview のタイムライン終端で、最後に `duration - 0.001` へ強制 seek すると、再生の最後だけ 1 フレーム飛んだように見えることがある。
  - video -> video 境界の paused prebuffer が効いていても、終端の final seek は別経路なので、境界カクつき解消後も終端だけ違和感が残る。
- **対策**:
  - 非 export の再生中 preview が終端 window に入った場合は、active video を pause し、現在 drawable なフレームをそのまま Canvas に描いて保持する。
  - この経路では final video time への `currentTime` 強制代入を行わない。export / 明示的な停止後描画の終端合わせとは分離する。
  - BGM の終端 mute は `endFinalizedRef` 確定後に限定し、通常 `renderFrame()` の終端直前 fade 値を不用意に 0 へ潰さない。
- **注意点**:
  - video -> video の paused prebuffer、Android recovery seek、trimStart 直後の sync 抑制、image -> video export stabilization は残す。
  - free-running preroll、visual bridge、Android boundary warmup、previous-frame bitmap bridge は復活させない。

### 13-98. Standard preview 開始直後の同期描画は active video を止めない

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **問題**:
  - `startEngine()` で active video に `play()` を要求した直後、同期用の `renderFrame(fromTime, false, false)` を呼ぶと paused-preview 分岐が同じ active video を `pause()` する。
  - その結果、単一動画でも `play -> pause -> loop で play 再要求` の周期が入り、開始直後の一時停止や小さなコマ飛びとして見える。
- **対策**:
  - standard preview の開始直後は `renderFrame(fromTime, true, false)` として描画し、loop 中と同じ active 再生扱いにする。
  - active video の実再生開始を待つ追加 timeout や paused 状態に基づく wall clock 補正は入れず、既存の短い 50ms settle と通常 loop に任せる。
  - 回帰テストでは `play()` 後に同じ開始フレーム由来の `pause()` が呼ばれないことを呼び出し順で確認する。
- **注意点**:
  - この対策は preview 開始直後の pause 循環を切るためのもの。video -> video 境界の準備は paused prebuffer / inactive reset 保護の既存方針と分けて扱う。
  - カクつき対策として長い `playing` 待機や startTime 補正を足すと、単一動画の開始ディレイを悪化させるため慎重に評価する。

### 13-99. Android standard preview の境界診断ログは `boundary`/`detailed` モードに限定する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/modals/SettingsModal.tsx`, `src/test/standardPreviewEngine.test.tsx`
- **問題**:
  - Android 実機の video -> video 境界原因を切り分けるための `preview.boundary.smoothPlan` / `preview.boundary.judgement` / sample ログを通常再生中にも組み立てると、境界直後のコンソール出力自体が軽い FPS 低下や引っかかり要因になり得る。
- **対策**:
  - 既定の `preview.log.mode=smooth` では Android 境界診断ログを出さず、`boundary` または `detailed` のときだけ active boundary state を生成する。
  - `boundary` モードでは `preview.boundary.sample` に `phase` を載せ、`before-500ms` / `enter` / `after-100ms` / `after-200ms` / `after-300ms` を確認できるようにする。
  - `smoothPlan` には prebuffer の開始時刻・target・lead、boundary/100ms/200ms 状態、hold count、clock absorb、I/O 状態を載せる。visual bridge は standard preview では無効なので `[DIAG-BOUNDARY-VISUAL-BRIDGE]` は disabled として出す。
  - `preview.nextVideo.startLatency` には境界時と 100ms 時点の `currentTime` / target / paused / readyState を載せ、decoder は間に合っているが次動画の実再生開始だけが少し遅いケースを切り分ける。
  - `preview.android.boundary.passive-switch` も Android live preview かつ診断モード時に限定し、export / iOS Safari へ漏らさない。
  - 設定モーダルの「ログモード」で `標準` / `境界診断` / `詳細` の用途を説明し、再生中の変更は停止して再生し直すと次の preview 開始から反映されることを案内する。
- **注意点**:
  - この変更は診断ログの出力条件と内容だけを変える。preroll lead time、hold window、sync threshold、visual bridge、hard seek、export 経路は変更しない。
  - 実機で切り分けるときは設定画面で「境界診断」を選ぶか、再生前に `localStorage.setItem('preview.log.mode', 'boundary')` を設定し、確認後は「標準」または `localStorage.removeItem('preview.log.mode')` で通常の軽いログに戻す。

### 13-100. iOS Safari preview の video -> image -> video は paused prebuffer と微小 native keep-alive で復帰させる

- **ファイル**: `src/flavors/apple-safari/preview/previewPlatform.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewSeekController.ts`, `src/components/media/MediaResourceLoader.tsx`, `src/test/appleSafariPreviewEngineBoundary.test.tsx`, `src/test/appleSafariFlavorRegression.test.ts`, `src/test/mediaResourceLoader.test.tsx`
- **問題**:
  - video -> image -> video の画像区間中、次動画が `HAVE_METADATA` のまま境界へ入ると、active 化後の `play()` が通っても Canvas に描ける current frame が間に合わず、黒画面または静止画で固まったように見えることがある。
  - 一方で future video を gain=0 / native volume=0 の silent play で prewarm すると、iOS Safari では映像 decode が止まり、過去に「音は流れるのに映像が固まる」退行を起こした。
  - WebAudio 経路で動画音声だけ流れている場合でも、video element 側の native volume が完全に 0 のままだと、画像 -> 動画直後に映像 decode だけが復帰しないことがある。
- **対策**:
  - iOS Safari preview かつ active item が image、次 item が video、次動画が paused / `readyState < HAVE_CURRENT_DATA` の場合だけ、画像区間中に `trimStart + 0.001s` へ小さく seek して current frame 取得を促す。
  - この準備では `play()` を呼ばない。active 化した瞬間の再生開始は既存の境界キックに任せる。
  - active item が video、previous item が image、かつ clip local time が 1.2 秒以内の場合だけ、WebAudio mix は維持しつつ native video volume を `0.001` にして video pipeline を audible 扱いにする。
  - `MediaResourceLoader` の iOS Safari video は `webkit-playsinline` を付け、親 wrapper を `overflow: visible` にして clipped parent 内に閉じ込めない。
  - seek 再開経路に残っていた future video の silent `play()` も止め、gain=0 のまま再生する経路を再導入しない。
- **注意点**:
  - active video になった後の `currentTime` 上書きは iOS Safari で `seeking=true` 残留や映像 freeze を誘発するため、今回の小さな seek は「まだ image 区間で inactive next video」の間だけに限定する。
  - native keep-alive は 0.001 の短時間・画像 -> 動画直後に限定し、通常の WebAudio 音量制御や BGM mix へ広げない。
  - keep-alive の目的は「映像 decode pipeline の維持」であり、ユーザー音量とは独立。`desiredVolume` では分岐させない (mute 動画 / fade-in 先頭フレーム = desiredVolume 0 でも decode 抑止は起こるため、0.001 を当てて decode だけ起こす)。WebAudio 側 gain は別途 desiredVolume に従うので mute/fade の音量挙動は崩れない。
  - video -> video 境界、export、standard/Android preview には広げない。

### 13-101. iOS Safari preview は future video へ gesture credit を audible play→pause で付与する

- **ファイル**: `src/flavors/apple-safari/preview/previewPlatform.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/test/appleSafariPreviewEngineBoundary.test.tsx`, `src/test/appleSafariFlavorRegression.test.ts`
- **問題**:
  - iOS Safari は「ユーザー操作 (gesture) 内で一度も unmuted `play()` されていない video 要素」の後続 `play()` を拒否することがある。
  - `startEngine` の prewarm では v5.1.14 で silent prewarm play() を全廃したため、`fromTime` 時点の active 動画以外は gesture credit を得られず、画像 -> 動画境界での初回 `play()` (境界キック) が拒否されて paused のまま固まる (黒画面 / 映像かたまり)。
  - これが「初回まとめ追加 (動画→画像→動画) で再現し、2 動画を一度再生してから差し込むと再現しない」差の主因。後者は先のプレビューで credit を獲得済みのため。
  - 13-100 の prebuffer / keep-alive は decode 側を助けるが、gesture credit は復元しない。
- **対策**:
  - `shouldGrantPreviewGestureCreditToFutureVideo()` で「iOS preview かつ非 export かつ future video」を判定する helper を追加する。
  - `startEngine`（gesture 内）の prewarm 直後に future video だけを 1 巡し、native volume を可聴域以下 (`PREVIEW_GESTURE_CREDIT_NATIVE_VOLUME = 0.001`)・`muted=false` にして短く `play()` -> 即 `pause()` し、gesture credit だけ取得する。
  - v5.1.14 で freeze を起こした「gain=0 の持続 silent play」とは異なり、持続再生はしない (オーバービュー 3.3 が示す audible 代案)。位置ずれは画像区間中の prebuffer / 境界 sync が補正する。
- **注意点**:
  - `volume=0` だと iOS が muted 相当と見なし unmuted credit が付かないため、必ず 0.001 (>0) + `muted=false` で play() する。
  - credit 取得 (`play()` 解決) 後は必ず `pause()` で戻す。持続再生させると v5.1.14 の映像 freeze が再発する。
  - export / standard / Android preview には広げない。**実機での最終確認が必要**な領域 (fragile な prewarm play() 経路) のため、回帰時はまずこの pass の有無を疑う。

### 13-102. フレーバー分離を物理化し import 境界を ESLint とテストで機械強制する

- **ファイル**: `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/app/PlatformCapabilitiesContext.tsx`, `src/components/turtle-video/previewCacheContract.ts`, `eslint.config.cjs`, `src/test/exportRuntimeIsolation.test.ts`, `src/test/previewRuntimeIsolation.test.ts`
- **背景**:
  - preview はフレーバー別フォーク済みだったが、export は共有ファクトリ `src/hooks/useExport.ts`（2,800行）を両フレーバーが注入設定だけ変えて共用しており、Android 向け変更が iOS Safari export に波及し得た。
  - 共有コンポーネント（`MediaResourceLoader` / `ClipThumbnail` / `ReloadPrompt`）が `getPlatformCapabilities()` を直接呼び UA 判定しており、フレーバーのピン留め（standard は常に `isIosSafari=false`）が効かない経路があった。
  - 共有の `TurtleVideo.tsx` が `flavors/standard/preview/androidPreviewCache` を直接 import しており、共有→フレーバー依存の境界違反が実在した。
- **対応**:
  - `src/hooks/useExport.ts` を削除し、`createUseExport` エンジン本体を `src/flavors/<flavor>/export/exportEngine.ts` へ物理フォーク。共有契約（`UseExportReturn` / `UseExportRuntimeConfig` / `ExportCancelReason` / `ExportStopReason` / `clampAudioTrackVolume`）は `src/hooks/export-strategies/types.ts` に集約。
  - `PlatformCapabilitiesContext` を新設し、`StandardApp` / `AppleSafariApp` がフレーバー固定 capabilities を Provider で配布。共有コンポーネントは `usePlatformCapabilities()` で受け取る（Provider 外はテスト救済のため素の判定へフォールバック）。
  - プレビューキャッシュは `previewCacheContract.ts` の中立型 + `PreviewRuntime.shouldUsePreviewCache / createPreviewCacheKey` 経由に変更。apple-safari runtime は常に無効のスタブを返す。
  - ESLint（flat config）で境界を機械強制: flavor 相互 import 禁止 / 共有コード→flavors import 禁止 / 共有コンポーネントでの `getPlatformCapabilities` 値 import 禁止 / 凍結レガシー実装の値 import 禁止（`allowTypeImports: true`）。
  - `exportRuntimeIsolation.test.ts` にエンジン物理分離アサーション、`previewRuntimeIsolation.test.ts` にプレビューキャッシュのフレーバー分離アサーションを追加。
- **注意点**:
  - `src/components/turtle-video/usePreview*` / `src/utils/previewPlatform.ts` / `src/utils/iosSafariAudio.ts` は凍結レガシー（ランタイム未使用、PreviewRuntime の typeof 契約参照とテスト専用）。動作変更は必ず `src/flavors/<flavor>/preview/` を編集する。
  - flat config は同一ルールキーを後勝ちマージするため、同じファイル集合へ `no-restricted-imports` 系を追加するときは既存の設定オブジェクトへパターンを追記する（新オブジェクト分割すると既存制限が消える）。
  - `hooks/export-strategies/`（resolver / types / decodeAudioProbe）と `utils/exportTimeline` 等の純ロジックは引き続き両フレーバー共有。ここを変更する場合のみ両フレーバーの export 回帰確認が必要。
  - Android 側の export 改造は `src/flavors/standard/export/exportEngine.ts` を自由に編集してよい（iOS Safari へは波及しない）。フォーク直後は iOS 専用の死にコード（`isIosSafari` 分岐）が standard 側にも残っているが、capabilities ピン留めで実行されないため、カスタマイズ時に順次削ってよい。

### 13-103. Android 機能拡張パック（F1〜F4）は standard 限定機能として capabilities Context とクリップパイプライン再利用で実装する

- **ファイル**: `src/utils/captionFontCatalog.ts`, `src/utils/captionBulkInput.ts`, `src/stores/audioStore.ts`, `src/stores/mediaStore.ts`, `src/stores/captionStore.ts`, `src/components/sections/BgmClipList.tsx`, `src/components/modals/CaptionBulkAddModal.tsx`, `Docs/specs/*/2026-07-18_*.md`
- **内容**（詳細仕様は Docs/archive/plans/2026-07-18_android-feature-pack-overview.md）:
  - **F1 フォント拡張**: `CaptionFontStyle` に rounded/handwriting/mono/system を追加。解決は `captionFontCatalog.ts` の `resolveCaptionFontFamily()` が単一ソース（未知値は sans-serif フォールバック）。apple-safari / 凍結レガシーエンジンには型互換フォールバックのみ追加（挙動不変）。
  - **F2 簡単コピー**: `mediaStore.duplicateMediaItem`（直後挿入・新 ObjectURL）/ `audioStore.duplicateNarration`（トリム後末尾へ連続配置）。
  - **F3 複数 BGM**: `BgmClip = NarrationClip`（optional クリップ範囲フェード付き）。`audioStore.bgmClips` + 自動フィット（`resolveBgmClipAutoFit`）。再生/書き出しは TurtleVideo の `pipelineNarrations`（narrations + bgmClips マージ）としてナレーションパイプラインをそのまま流用。レガシー単一 bgm は standard 起動時に `migrateLegacyBgmToClips()` で自動移行し、保存時は先頭クリップを `deriveLegacyBgmMirror()` で bgm フィールドへミラー（iOS/旧版は 1 曲目のみ再生の縮退動作）。
  - **F4 一括キャプション**: `captionBulkInput.ts`（均等割り/固定秒の純ロジック）+ `CaptionBulkAddModal` + タイミング打ちバー（`onUpdateCaptionLive` = プレビュー停止なしの updateCaption を使用）。
- **Android 限定ゲートの定石**:
  - UI 出し分けは `usePlatformCapabilities().isIosSafari`（standard では常に false にピン留め）で行い、UA 直接判定はしない。
  - 挙動変更は standard フレーバー所有ファイルのみ。共有型・永続化は additive（optional フィールド/追加値）に限定し、iOS で開いてもクラッシュしない縮退動作を必ず用意する。
- **注意**:
  - タイミング打ちは `withPreviewPause` を通さない生の `updateCaption` を使う（再生継続が前提の機能。他のキャプション編集は従来どおり pause を通す）。
  - `SerializedNarrationClip` にフェード 4 フィールド、`ProjectData` に `bgmClips` を追加済み。復元は `restoreFromSave(..., bgmClips?)` の第 5 引数。
  - iOS への展開時は BgmSection の分岐解除 + apple-safari エンジンのクリップフェード対応 + 拡張フォント UI 解放が必要。

### 13-104. キャプション重点ブラッシュアップ（F5）: 時間記法ラウンドトリップと 2 フェーズタイミング打ち

- **ファイル**: `src/utils/captionBulkInput.ts`, `src/utils/captionStyle.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/components/sections/CaptionSection.tsx`, `Docs/specs/caption/2026-07-18_f5-caption-brushup.md`
- **内容**:
  - **時間記法**: 行頭 `[MM:SS.s-MM:SS.s]` プレフィックスのみ時間指定として解釈（`@` は歌詞と衝突するため不採用）。本文中の記号には反応しない。`formatCaptionsAsBulkText()` → `parseBulkCaptionInput()` がラウンドトリップし、外部 AI にこの形式で出力させて貼り付ける運用を想定。
  - **まとめて編集**: 既存キャプションを時間記法テキストへプリフィルし、反映は「行順マージ」（`captionStore.replaceCaptions`）。同じ行位置は id を保持して個別 override を維持、追加行は新規、消えた行は削除。
  - **割付オプション**: キャプション間隔 0/0.3/0.5 秒（既定 0.3）、1 行あたり表示秒数はステッパー+数値入力（0.5〜30 秒）。
  - **タイミング打ち v2**: 開始対象は現在の再生位置から自動選択 + ◀▶ ナビ。2 フェーズ方式（「区切って次へ」=終了と次開始を同時確定 / 「終了だけ」→「ここから開始」=間を空ける）。`onUpdateCaptionLive`（withPreviewPause を通さない生 updateCaption）を使い再生を止めない。
  - **フォント UI**: 固定 3（ゴシック/明朝/丸ゴシック `PINNED_CAPTION_FONT_OPTIONS`）+ ドロップダウン（`DROPDOWN_CAPTION_FONT_OPTIONS`）。カードグリッドは廃止。
  - **カスタム値**: `CaptionSettings.fontSizeCustom`（px @1080p、24〜240）と `positionCustom`（% XY・テキスト中心）。解決は `captionStyle.ts`（優先度: 個別 override プリセット > 一括カスタム > 一括プリセット）。standard エンジンのみ描画反映（iOS はプリセット縮退）。
- **注意**:
  - `captionStore.restoreFromSave` は `{ ...initialSettings, ...saved }` で新フィールドを既定値補完する（旧データ互換）。
  - すべて standard 限定ゲート（13-103 の定石どおり `usePlatformCapabilities().isIosSafari`）。
  - 均等割りは「全行が時間なし」のときだけ適用。明示時間の行が混在すると逐次配置へフォールバック（仕様書に明記）。

### 13-105. キャプションフォントは canvas 実在判定 + Local Font Access で「実在するものだけ」を出す

- **ファイル**: `src/utils/fontAvailability.ts`, `src/utils/captionFontCatalog.ts`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`
- **問題**: フォントスタックのフォールバック頼みだと「手書き風を選んだのに手書きにならない」偽装エントリが生まれる。Android Chrome にはフォント列挙 API が無い。
- **対策**:
  - `isFontFamilyAvailable()`: 候補ファミリ前置スタックと総称ファミリ単体の canvas 文字幅を比較して実在判定（monospace/serif/sans-serif の 3 基準、結果キャッシュ、canvas 不可環境は false）。
  - カタログは候補 ~15 種（Word/Excel 系日本語フォント中心）に `detectFamilies` を持たせ、`getAvailableDropdownFontOptions()` / `getAvailablePinnedFontOptions()` が実在分のみ返す（detector 注入可能でテスト容易）。
  - PC（Chromium）は `queryLocalFonts` で全インストールフォントを読み込み、`local:<family>` 形式の CaptionFontStyle として保存。`resolveCaptionFontFamily()` が `local:` プレフィックスを解決。`CaptionFontStyle` は `(string & {})` で開放済み。
  - 旧 'handwriting' は `legacyOnly`（UI 非表示・描画互換のみ）。丸ゴシック固定ボタンも実在時のみ表示。
- **注意**:
  - 選択中スタイルは「全面黄色背景」ではなく黄色リング+文字色アクセント（ユーザーフィードバック反映）。
  - `local:` 値を含むプロジェクトを他端末/iOS で開くと sans-serif 縮退（クラッシュしない）。

### 13-106. キャプション一括シフトと時間記法の前置/後置許容

- **ファイル**: `src/stores/captionStore.ts`, `src/components/sections/CaptionSection.tsx`, `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionBulkAddModal.tsx`
- **内容**:
  - `shiftCaptions(deltaSec, fromTime=0)`: fromTime 以降に開始するキャプションを一括移動（映像差し込み後の調整用）。開始 0 未満クランプ・表示時間維持。UI は「まとめてずらす」行（全部/現在位置以降 + 秒数 + 早める/遅らせる）。standard 限定。
  - 時間記法は前置 `[t1-t2] text` が標準（プリフィル出力もこれ）だが、後置 `text [t1-t2]` も parse で許容。両方ある行は前置優先で行末括弧は本文扱い。
  - 一括入力モーダルの日本語ラベルは `<br/>` で明示改行し、単語の途中で折り返さない（「表示時/間」のような不自然な改行の再発防止）。

### 13-107. タイミング打ちは交互/連続の 2 モード + トランスポート、シフトはカード基準

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/stores/captionStore.ts`, `src/components/TurtleVideo.tsx`
- **内容**（実機フィードバック反映・詳細は f5 仕様書 改訂 v4）:
  - タイミング打ちはモード制: 交互（開始→終了をワンボタン切替で確定・既定）/ 連続（終了=次開始の同時確定）。「終了だけ」ボタンは廃止。バーに -1s/再生・一時停止/+1s のトランスポートと ⇄ フェーズ手動切替を備え、打ち直しに対応。
  - トランスポートの相対シークは `handleStampSeekBy()` が `handleSeekStart/Change/End` のシークバー経路を合成イベントで再利用する（独自シーク実装を作らない）。
  - `shiftCaptions(deltaSec, fromIndex)` は**配列インデックス基準**（「[n] のカード以降」）。再生位置基準は分かりにくいため廃止。
  - 一括入力モーダルは外側クリックで閉じない。AI 音声解析→時間記法出力の依頼プロンプト定数 `AI_CAPTION_ANALYSIS_PROMPT` をヘルプ内でコピー可能。
  - 間隔プリセットは なし/200ms/カスタム（`BULK_CAPTION_GAP_PRESETS_SEC`、既定 0.2s）。
  - select の option には明示的に `bg-gray-800 text-gray-200` を付ける（select 本体の強調色が option リストへ継承されて見づらくなるのを防ぐ）。

### 13-108. クリップ間トランジションはタイムライン長を変えないオーバーレイ方式、プレビュー音量増幅は WebAudio 経路へ

- **ファイル**: `src/utils/clipTransitions.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/previewPlatform.ts`, `src/components/sections/ClipsSection.tsx`, `Docs/specs/clip/2026-07-18_f6-clip-transitions.md`
- **トランジション（standard 限定）**:
  - `MediaItem.transitionToNext`（ディゾルブ/フェード黒/フェード白 × 0.5/1/2 秒）。カード間のコネクタ UI から設定。
  - **クリップをオーバーラップさせない**設計: ディゾルブは現クリップ終端 d 秒で次クリップ（プリロール済み要素）のフレームをアルファ合成、フェードは境界前後 d/2 秒の色板ディップ。ON/OFF で totalDuration・音声・キャプションが一切変化しない（不整合を構造的に排除）。
  - 描画は standard renderFrame（プレビュー=エクスポート同一 WYSIWYG）。次クリップ未準備時はフェード黒へ縮退。純ロジックは `clipTransitions.ts`（テスト済み）。
  - 永続化は `SerializedMediaItem.transitionToNext`（additive）。cache key / autoSave ハッシュにも追加済み。
- **音量増幅バグ修正**:
  - 原因: standard preview の動画音声は native 経路で `HTMLMediaElement.volume` 上限 1.0 のため、100% 超（最大250%）が無視されていた（export は gain で効く）。
  - 修正: `getPreviewAudioOutputMode` に `baseVolume`（フェード前の基準音量）を追加し、基準音量 >100% の動画のみ WebAudio 経路へルーティング。100% 以下は従来どおり native（挙動不変）。フェードで瞬間音量が下がっても経路が揺れないよう判定は baseVolume で行う。
- **注意**: 動画音声の経路切替は fragile 領域。増幅設定時のみ webaudio になるため、増幅なしプロジェクトの音声挙動は完全に従来どおり。

### 13-109. ディゾルブは本物のオーバーラップ（総時間短縮）にし、タイムライン計算を transitionTimeline に単一化

- **ファイル**: `src/utils/transitionTimeline.ts`, `src/utils/media.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `usePreviewSeekController.ts`, `usePreviewVisibilityLifecycle.ts`, `usePreviewAudioSession.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/components/TurtleVideo.tsx`
- **内容**（13-108 の静止フレーム式ディゾルブをユーザー要望で置換）:
  - ディゾルブ = 次クリップが d 秒早く始まるオーバーラップ。総再生時間は d 秒短くなる。フェード(黒/白)は従来どおり時間不変のディップ。
  - タイムライン計算は `transitionTimeline.ts` が単一ソース: ranges / totalDuration / active 判定（オーバーラップ窓は後のクリップ優先）/ cursor 前進量。`calculateTotalDuration`（mediaStore）もここへ委譲。**トランジション未使用時は逐次加算と完全一致**（テスト保証）。
  - エンジン renderFrame: overlap 窓で前クリップを peer として「inactive 分岐の先頭で特別処理」（描画継続・play 継続・音声クロスフェードアウト、通常の pause/prewarm をスキップ）。アクティブ（次クリップ）は draw alpha と音量に crossIn を乗算。
  - seek controller / visibility lifecycle の `accumulatedTime += item.duration` は `getTimelineAdvanceForItem(items, items.indexOf(item))` へ置換（境界の累積ズレ防止。overlap 窓の一致判定は先勝ち=前クリップで許容）。
  - export 音声は ranges の start でスケジュールし、overlap 区間に линеramp のクロスフェードエンベロープを追加（プレビューと聴感一致）。
  - overlap は双方クリップに 0.15 秒残すようクランプ。iOS はトランジション無視の逐次のまま（ディゾルブ入りプロジェクトは終端が短縮ぶん切れる縮退・要 iOS 展開時対応）。
- **注意**: renderFrame の peer 処理は「id === overlapPeerId」のときだけ走る完全付加パス。トランジションなしでは activeId 選択含め従来と同一挙動になることを崩さない。

### 13-110. トランジション/タイミング打ちの UI 仕上げとヘルプ更新

- **ファイル**: `src/components/sections/ClipsSection.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/constants/sectionHelp.ts`
- **内容**:
  - トランジションコネクタはカード間で上下対称の余白（py-0.5 + mt-1.5）。下カードに密着していたのは意図ではなく余白調整漏れ。
  - タイミング打ち連続モードに間隔設定（なし/200ms/カスタム 0〜10 秒）。「区切って次へ」= 現在キャプションの終了を打ち、次の開始は終了+間隔（開始が終了を追い越す場合は表示 0.5 秒を自動確保）。
  - 打鍵バーの再生/一時停止ボタンは PreviewSection と同一仕様（rounded-full bg-white/20 + fill-current）。
  - まとめて入力の ？ヘルプは他モーダルヘルプと同様の閉じ方（アンバー枠 + 右上 X）。
  - sectionHelp.ts に Android/PC 版機能を追記（clips: コピー/トランジション、bgm: 複数BGM、narration: コピー、caption: まとめて入力・タイミング打ち・まとめてずらす・フォント/カスタム値）。新規ヘルプ項目は visuals 省略可。

### 13-111. 複数BGM/ディゾルブ/一括編集まわりの5件の不具合修正（二重再生・描画順・先頭動画・スタイルずれ・小粒）

- **ファイル**: `src/stores/audioStore.ts`, `src/components/TurtleVideo.tsx`, `src/utils/transitionTimeline.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/components/sections/CaptionSection.tsx`
- **問題と対策**:
  - **BGM二重再生**: 保存時に iOS/旧版互換で bgmClips の 1 曲目を `deriveLegacyBgmMirror()` でレガシー `bgm` にミラー保存するため、復元後は `bgm`（ミラー）と `bgmClips` が併存し、standard では 1 曲目がミラー経路とクリップ経路の両方で再生されていた（プレビュー/エクスポート共通）。→ `migrateLegacyBgmToClips()` を「bgmClips がある場合はミラー bgm を破棄（URL がクリップと非共有なら revoke）」に拡張し、TurtleVideo の移行 effect も `bgmClips.length === 0` 条件を外して bgm があれば常に呼ぶ（iOS はミラーが本体なので従来どおり effect 自体をスキップ）。
  - **並べ替え後のディゾルブ描画順逆転**: renderFrame の要素ループが `Object.keys(mediaElementsRef.current)`（マウント順）だったため、クリップ上下移動後は peer（前クリップ、α=1.0）が active（次クリップ、crossIn α）より後に描かれて被さることがあった。→ `currentItems`（タイムライン配列順）でループし、peer→active の描画順を常に保証。
  - **metadata未確定の先頭動画スキップ**: `findActiveTimelineItemWithTransitions()` の後勝ちループが、duration=0 の動画の match を後続クリップで上書きしていた（旧 `findActiveTimelineItem` は先勝ち return で優先）。→ duration=0 の動画が range.start±EPSILON に一致したら即 return する先勝ちへ復元（トランジション未使用時も同関数を通るため必須）。
  - **まとめて編集の行削除でスタイルずれ**: 反映時の id 引き継ぎが単純な行番号マッチングで、行削除で以降の個別スタイルが 1 つ隣へずれた。→ `assignBulkCaptionIds()`（captionBulkInput.ts）を新設。「未編集行（テキスト+0.1秒丸め時間が一致）」を順序保持アンカーにし、アンカー間はテキスト一致優先→残りを位置順で対応付け。行削除は破棄、文言/時間変更は id 維持、行挿入は新規になる。
  - **小粒**: CaptionSection の一括シフト長押しタイマーにアンマウント時クリーンアップ（useEffect）を追加。renderFrame の `computeTransitionTimelineRanges()` 二重計算を 1 回に統合し、結果を `findActiveTimelineItemWithTransitions()` の第4引数（precomputedRanges）へ渡す形に変更（GC 負荷軽減）。
- **注意**:
  - `bgm` と `bgmClips` の併存は「復元直後の一時状態」のみが正。standard で bgm を再生経路に足す変更をする場合はミラー破棄の移行を壊さないこと。iOS(apple-safari) は逆にミラー bgm が唯一の BGM ソース。
  - renderFrame の要素ループ順は描画仕様（peer 下層 → active 上層）を担っている。Object.keys 系の反復へ戻さない。
  - `findActiveTimelineItemWithTransitions` の duration=0 先勝ちは playbackTimeline と同一規約。後勝ちはオーバーラップ窓（duration>0 同士）にのみ適用する。

### 13-112. BGM区間表示 / 時分割キャプション / 個別設定同等化 / 出力品質設定 / 1080pエクスポート安定化

- **ファイル**: `src/components/sections/BgmClipList.tsx`, `src/utils/captionTimeline.ts`, `src/components/media/CaptionItem.tsx`, `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionSettingsModal.tsx`, `src/utils/captionStyle.ts`, `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/stores/canvasStore.ts`, `src/components/modals/SettingsModal.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/types/webcodecs.d.ts`
- **内容**:
  - **BGM再生区間表示**: BGM クリップカードに「♪ 再生区間: 開始 〜 終了」を常時表示。実効末尾が totalDuration を超える場合は「動画末尾超え」警告を出す。
  - **時分割キャプション（複数行の順次表示）**: キャプション text に改行が含まれる場合、カードの表示時間 [startTime, endTime) を行ごとの**文字数比**で自動配分し 1 行ずつ順次表示する。純ロジックは `captionTimeline.ts`（`resolveSequentialCaptionSegments` / `resolveCaptionDisplayText`）、描画は renderFrame の glyph text 置換のみ（プレビュー/エクスポート共通）。フェードはカード全体に従来どおり適用。CaptionItem は textarea 編集（Ctrl+Enter 確定）+ 行別時間の一覧 + 「時分割 N行」バッジ。**まとめて入力/編集との往復はカード内改行を `⏎` マーカーに畳んで 1 行 = 1 カードを維持**（`encodeSequentialLinesForBulkText` / `decodeSequentialLinesFromBulkText`）。新しい Caption フィールドは追加していない（text の改行が唯一のソース）。
  - **個別設定の一括設定同等化**: `Caption.overrideFontSizeCustom`（px）/ `overridePositionCustom`（%XY）を追加し、解決優先度は「個別カスタム > 個別プリセット > 一括カスタム > 一括プリセット」（`captionStyle.ts` 単一ソース、テストあり）。CaptionSettingsModal にカスタムサイズ/位置 UI と Local Font Access のローカルフォント読み込みを追加（standard 限定、iOS はプリセットのみ）。シリアライズは projectStore / indexedDB 両方に追加済み。
  - **プレビュー BGM/ナレーションのフェード堅牢化**: processNarrationClip で gainNode が無い（AudioContext 再生成後の `createMediaElementSource` 再作成は必ず失敗する等）場合、フェード込み音量を `element.volume` に直接反映する native フォールバックを追加。element.volume はソースノード経由の出力にも作用する。
  - **出力品質設定**: `canvasStore.exportQuality`（auto/fhd/hd、localStorage `turtle-video-export-quality` 永続化）。auto=先頭動画基準（従来・上限 1920×1080）、fhd=1920×1080 固定、hd=1280×720 固定。`resolveExportCanvasSize()` が単一ソース。設定 UI は SettingsModal の設定タブ。プレビューサイズには影響しない。
  - **1080p ロング動画のエクスポートハング対策**: `videoEncoder.encode()` にバックプレッシャー制御を追加。リアルタイム供給（TrackProcessor）は HARD 上限（90 フレーム ≈3 秒）でフレーム破棄して realtime 進行を維持（出力時間は不変・count ベース CFR なので供給減と同じ扱い）、末尾補完ループは SOFT 上限（30）で `dequeue` イベント待ち。破棄数は 5 秒スロットルで warn ログ + flush 時サマリー。`webcodecs.d.ts` に `encodeQueueSize` / `dequeue` を追加。
- **注意**:
  - 時分割キャプションの行区切りは「text 内の改行」が唯一のソース。まとめて編集経由では必ず ⏎ マーカー経由で往復させること（生の改行を混ぜると 1 行 = 1 カードの前提が壊れる）。
  - キャプションの新 override フィールドを追加する場合は types / indexedDB / projectStore serialize/deserialize / captionStyle 解決 / モーダル UI / バッジ判定（CaptionItem の hasOverride）を揃って更新する。
  - エクスポートのフレーム破棄は「エンコーダ飽和時のみ」の安全弁。SOFT/HARD 上限を下げすぎると通常書き出しでもフレームが欠け、上げすぎるとメモリ暴走に戻る。

### 13-113. 時分割キャプションの拡張（空行区切り入力 / フェード適用単位 / 行間隔）

- **ファイル**: `src/utils/captionTimeline.ts`, `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/components/media/CaptionItem.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`
- **内容**（13-112 の時分割キャプションを機能拡張）:
  - **まとめて入力の「区切り方」トグル**: 「1行=1カード」（従来）/「空行で区切る（時分割）」。後者は `collapseBlankLineBlocks()` が空行区切りのブロックを ⏎ 結合の 1 行へ畳んでから既存の `parseBulkCaptionInput()` に通す（時間記法はブロック 1 行目/最終行に付けたまま解釈される）。割付プレビューは時分割カードに「時分割」バッジ + ⏎ 区切り表示。
  - **時間配分の行数加重**: `planBulkCaptions()` は時分割カード（text に改行）を表示行数で加重する。fixed = fixedDurationSec × 行数、even = 行数比で分配（`countSequentialLines()`）。単一行のみの場合は従来と完全一致（テスト保証）。
  - **フェード適用単位** `Caption.sequentialFadeMode`（'card' 既定 / 'line'）: 'line' は各行区間の頭/尻でフェードし、行区間が短い場合はフェード時間を按分クランプ。renderFrame のフェード基準区間（fadeBasisStart/End）を displaySegment に切り替えるだけで、フェード ON/OFF・時間は既存の個別/一括設定に従う。
  - **行の間隔** `Caption.sequentialGapSec`（0〜5 秒・既定 0）: 行間に無表示のギャップを挟む。`resolveSequentialCaptionSegments()` が間隔を確保してから文字数比配分し、収まらない場合は各行の最低表示 0.1 秒を守る範囲へ自動縮小。ギャップ中は `resolveCaptionDisplaySegment()` が null を返し、エンジンは描画をスキップする。
  - **UI**: 個別設定モーダルに「時分割設定」セクション（フェード: カード全体/行ごと、行の間隔: なし/200ms/カスタム）。時分割カードのみ表示。
  - **追加欄の識別**: 通常の入力欄の直上に「単発キャプション」の見出しを表示し、まとめて入力・時分割操作と区別する。
  - 「単発キャプション」の見出し色は、既存のキャプション見出しと同じオレンジ系で揃える。
- **注意**:
  - エンジンの caption 描画は `resolveCaptionDisplaySegment()` が唯一の入口（text 直接参照へ戻さない）。null はギャップ中の正常値。
  - 「1行あたりの表示時間」の意味は「画面に表示される 1 行あたり」。planBulkCaptions の加重を外すと時分割カードだけ極端に早送りになる。
  - sequentialFadeMode / sequentialGapSec は既定値のとき undefined で保存する（'card'/0 を明示保存しない）。

### 13-114. 出力品質の解像度は Canvas リサイズ後の実寸を muxer / VideoEncoder へ渡す

- **ファイル**: `src/stores/canvasStore.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/canvasStore.test.ts`
- **問題**:
  - export 開始前のプレビュー Canvas 寸法（通常 1280×720）を先にローカル変数へ保持し、その後 Canvas だけを FHD（1920×1080）へ変更すると、MP4 muxer と `VideoEncoder.configure()` は古い 1280×720 のままになる。
  - この状態では設定 UI と Canvas は FHD を示していても、生成ファイルのプロパティは HD になり、入力フレームとエンコーダー設定の寸法不一致によって環境依存のスケーリング不安定も起こり得る。
- **対策**:
  - `applyExportCanvasSize()` で Canvas の `width` / `height` を目標値へ変更し、変更後の実寸を同じ呼び出しから返す。
  - muxer、`VideoEncoder.configure()`、ビットレート計算、MediaRecorder 設定、診断ログはすべて返された同一の `width` / `height` を使う。
  - standard と apple-safari の WebCodecs fallback の両方で同じ契約を維持する。
- **注意**:
  - Canvas の `width` / `height` 変更は描画バッファをクリアする。リサイズ後にエクスポート描画ループが再描画する既存順序を維持する。
  - エンコーダー寸法を export mode へ切り替える前に読み取らない。品質モード追加・変更時は、ストアの解決値だけでなくエンコーダーへ渡る最終実寸までテストする。

### 13-115. 標準エクスポートは高解像度負荷で遅れた Canvas 取得をその場で CFR 補完し、MP4 実解像度を保存前に検証する

- **ファイル**: `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/utils/exportTimeline.ts`, `src/utils/mp4Duration.ts`, `src/test/exportTimeline.test.ts`, `src/test/mp4Duration.test.ts`
- **実測した問題**:
  - 127.1 秒の添付出力は自動/FHD指定とも実ファイルが 1280×720 で、黒区間は自動が 100.53 秒付近、FHDが 64.53 秒付近から末尾まで連続していた。
  - standard の manual Canvas 取得は 1 poll につき 1 フレームへ固定されていたため、同じメインスレッド上の 1080p 描画で timer が約 15fps まで遅れてもタイムラインだけは実時間の 30fps で進行し、不足した約半分を終了時の黒い Canvas で補完していた。
- **対策**:
  - standard 経路では `pendingFrameCount` を encoder queue の残容量（HARD 上限 90）まで 1 poll 内で CFR 補完する。通常時は 1 枚、描画遅延時だけ複数枚となり、未処理フレームを末尾へ持ち越さない。
  - `resolveExportCanvasFrameBurstCount()` は `maxFramesPerPoll` 省略時に従来の 1 枚制限を維持し、apple-safari 経路へ standard の catch-up 方針を波及させない。
  - MP4 の `tkhd`（16.16 fixed-point）から video track の実 width/height を読み戻し、設定したエクスポート寸法と一致しない場合は成功扱いにせずエラーにする。standard と apple-safari の WebCodecs 経路で共通の保存前ガードとする。
- **注意**:
  - catch-up は encoder queue の空き以内に限定し、1080p ロング動画向けのバックプレッシャー上限を迂回しない。
  - 負荷で描画 callback 自体が 30fps 未満になった区間は同一 Canvas の CFR 複製を含むが、タイムライン尺を末尾の単一フレームへ偏らせるより時間位置と音声同期を優先する。
  - 出力寸法検証は muxer 設定値ではなく完成 MP4 の track header を根拠にする。検証不能または不一致のファイルをユーザーへ渡さない。

### 13-116. PC の静止画エクスポートは Canvas 描画時刻を VideoEncoder のフレーム投入へ同期する

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/utils/exportTimeline.ts`, `src/test/standardPreviewEngine.test.tsx`, `src/test/exportTimeline.test.ts`
- **実測した問題**:
  - 7.5 秒・fadeOut 1 秒の添付 FHD 出力は総尺と 1920×1080 を満たした一方、輝度低下が約 5.47 秒、ほぼ黒が約 5.8 秒から始まり、6.5 秒から始まるべきフェードが約 1 秒早かった。
  - BGM は OfflineAudioContext で総尺どおり生成されるが、画像・キャプション・フェードは壁時計で進むため、PC の 1080p Canvas 描画が 30fps に追いつかないと映像時刻だけ先行した。
  - 13-115 の catch-up は不足フレームへ同じ時点の Canvas を複製するため映像尺は直るが、重い描画で先行したフェード画像を過去の CFR timestamp へ複製し、終端には黒い最終 Canvas が残る。
- **対策**:
  - standard の「静止画だけ・先頭から」の export に限り、壁時計ではなく `VideoEncoder.encode()` へ正常投入したフレーム数から次の Canvas 描画時刻を決める。
  - 同じ投入数の待機中は 1080p Canvas を再描画せず、投入が 1 枚進んだ次の rAF で次時刻を描く。各 Canvas 描画と CFR フレーム投入を 1 対 1 に保つ。
  - `output` callback 完了待ちは H.264 の内部バッファリングで停止し得るため使わない。投入後の同期通知と encoder queue の既存バックプレッシャーを組み合わせる。
  - 動画を含む export、途中時刻からの開始、通常 preview、apple-safari 経路は従来の壁時計方式を維持する。
- **注意**:
  - 静止画 export の進行基準を再び壁時計へ戻したり、1 回の描画から複数 timestamp を生成すると、画像・キャプション・フェードが BGM より早く終わる問題が再発する。
  - 7.5 秒・30fps の回帰テストでは、195 枚投入時が約 6.5 秒、225 枚投入後だけが完了条件であることを確認する。

### 13-117. まとめて入力の可逆モード変換 / 個別設定クリア / 音声終了位置のプレビュー反映

- **ファイル**: `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/utils/captionIndividualSettings.ts`, `src/components/media/CaptionItem.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/stores/audioStore.ts`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`
- **内容**:
  - **まとめて入力3モード**: `line`（1行カード）/ `hybrid`（通常行はカード、`+ ` 行だけ直前カードの時分割）/ `block`（空行区切り）。`convertBulkCaptionTextMode()` が切替時に入力欄自体を変換し、block→line では内部行を独立カードへ展開、line→block ではカード間へ空行を補って意図しない全行結合を防ぐ。既存 `⏎` は後方互換入力として解釈するが、新UIでは表示・入力させない。
  - **時分割のスマホ入力**: hybrid を既定にし、「時分割行を追加」でカーソル行の次へ `+ ` 行を挿入。通常カードと時分割カードを同じ入力内で混在できる。
  - **時間記法だけ除去**: `stripBulkCaptionTimeNotations()` は有効な前置/後置 `[開始-終了]` のみを除去し、文章・空行・`+ ` 構造・通常の角括弧を維持する。
  - **個別設定クリア**: `captionIndividualSettings.ts` が個別設定バッジ判定と全クリア対象の単一ソース。本文/開始/終了/カード本来の fade 値は残し、override と sequential 固有設定だけを undefined に戻す。
  - **音声のタイムライン終了調整**: `resolveAudioClipEndAtTimelineTime()` が `trimEnd = trimStart + (timelineEnd - startTime)` の座標変換を担当。BGM/ナレーションとも現在のプレビュー位置を開始・終了へ反映できる。`resolveAudioClipFitToTimelineEnd()` はBGMが動画末尾を超える場合はトリムし、短い場合は実効長を保って後ろへ移動する。
- **注意**:
  - `Caption.text` 内の実改行が時分割の保存上の唯一のソースである契約は不変。`+ ` / `⏎` / 空行はまとめて入力UI内の一時記法で、反映時は必ず実改行へ正規化する。
  - まとめて入力モードをUI stateだけ切り替えない。表示テキストを変換しないと、旧モードの構造が新モードでも残る回帰が再発する。
  - 音声の現在位置はタイムライン時刻、trimEnd は音源内時刻。両者を直接代入せず、startTime と trimStart のオフセットを必ず考慮する。
  - BGM末尾フィットは選択クリップだけを変更し、`bgm` / `bgmClips` の互換ミラー契約には触れない。

### 13-118. 出力解像度検証の緩和（検証不能で書き出しを破棄しない）

- **ファイル**: `src/utils/exportTimeline.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/exportTimeline.test.ts`
- **問題**:
  - 13-115 で追加した mux 後の解像度検証（フルHD/HD/自動モード対応時）が「`inspectMp4Durations` が解像度を読み取れない（null）」ケースも `throw` していたため、生成 MP4 自体は正しくても検証不能を理由に完成した書き出しごと破棄され、**エクスポートが全くできなくなる**回帰につながっていた。旧コードは `!muxDurationSummary || videoWidth !== width || videoHeight !== height` を無条件で失敗にしていた。
- **対策**:
  - 判定を純ロジック `resolveExportResolutionVerdict()`（`exportTimeline.ts`）へ切り出し、3値で扱う: `match`（一致・正常）/ `mismatch`（実解像度が確実に食い違う→失敗）/ `unverified`（解像度を読み取れない→**書き出しは継続し警告に留める**）。
  - エンコーダー / muxer には常に設定済みの width/height が入るため、パーサー側の限界（null）を根拠に良好な書き出しを捨てない。`mismatch`（実値が読めて食い違う）だけを `throw` にする。
  - standard / apple-safari の両フレーバーで同一の判定関数を共有。duration 差分検査は `muxDurationSummary` が非 null のときだけ実行するようガードを追加。
- **注意**:
  - 解像度検証を再び「読み取れない=失敗」に戻さない。tkhd を読めない正常ファイルでも書き出しを通す契約が回帰防止の要点。
  - duration 差分の ±1ms hard-throw（`DURATION_DIFF_THRESHOLD_US`）は本対応の対象外で従来どおり。ここを触る場合は AAC プライミング遅延で audio track が伸びる実測を確認する。
  - 実解像度が確実に食い違う `mismatch` は引き続き失敗にする（不正ファイルはユーザーへ渡さない 13-115 の意図を維持）。

### 13-119. フレーム駆動エクスポートの停滞ウォッチドッグ（「書き出し準備中」ハング対策）

- **ファイル**: `src/utils/exportTimeline.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/exportTimeline.test.ts`
- **問題**:
  - 13-116 で導入した「画像のみ export のフレーム駆動ペーシング」（`shouldUseFrameDrivenExportPacing`）は、VideoEncoder へのフレーム投入が進まないとタイムラインも進まない設計。何らかの理由（エンコーダーがエラー状態へ落ちる、投入が始まらない等）で `submitted` が増えないと、`currentTime` が 0 秒付近から進まず、UI が「書き出し準備中…（N秒経過）」のまま永久にハングする（`exportPhase` は `currentTime` の前進でしか rendering へ遷移しないため）。短い動画でも数分止まる症状。**画像のみ構成で発生**。
- **対策**:
  - 純ロジック `evaluateFrameDrivenExportStall()`（`exportTimeline.ts`）を追加。最後に `submitted` が増えてから `FRAME_DRIVEN_EXPORT_STALL_TIMEOUT_MS`(=2000ms) を超えて停滞したら `stalled=true` を返す。
  - preview loop はフレーム駆動待機の直前でウォッチドッグを評価し、停滞検知時は `frameDrivenExportForcedWallClockRef` を立てて**壁時計ペーシングへフォールバック**する。壁時計は投入数に依存しないため、以後タイムラインは必ず前進し、終端で `completeWebCodecsExport()` に到達して正常完了またはエラーで確実に終わる。フォールバック時は `startTimeRef` を投入済みフレーム分だけ巻き戻して連続させる。
  - フォールバック用フラグ/停滞計測 ref は export 開始（`startEngine` の isExportMode 分岐）・`onAudioPreRenderComplete`・`stopAll` の各所でリセットする。
  - 併せて VideoEncoder の `error` コールバックを `console.error` だけでなく logStore へ記録し、投入停止の根因（エンコーダー障害）を診断可能にした。
- **注意**:
  - ウォッチドッグは 2 秒の「投入ゼロ前進」でだけ発火する安全弁。正常なフレーム駆動進行（1 投入ごとに前進）には一切干渉しない（既存の画像のみ回帰テストが緑のまま）。
  - 停滞閾値を短くしすぎると、重い 1080p 描画で一時的に投入が遅れただけでも壁時計へ落ちてしまう。フレーム駆動の同期性が壊れない範囲で調整する。
  - フォールバック後にフレーム駆動へ戻さない（1 回の export セッション内は片道）。復帰させると再度停滞し得る。

### 13-120. エクスポート終端で現在時刻を総尺へスナップ（「0:04 / 0:05」表示ズレ対策）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **問題**:
  - standard の export 終端（`loop` 内 `clampedElapsed >= totalDuration` 分岐）は `completeWebCodecsExport()` を呼ぶだけで `currentTime` を更新せず、最後に描画した「最終フレーム開始時刻」（例 5秒/150fの frame149 = 4.966s）で止まっていた。
  - `formatTime()` は `Math.floor` 秒表示のため、`4.966s` は `0:04`、総尺 `5.0s` は `0:05` となり、シークバーは右端なのに「**0:04 / 0:05**」と 1 秒ズレて見えた。preview 終端（`finalizePreviewAtTimelineEnd`）は総尺へスナップ済み、apple-safari の export 終端も `setCurrentTime(totalDuration)` 済みで、**standard の export 終端だけが未スナップ**だった。
- **対策**:
  - standard の export 終端分岐で `completeWebCodecsExport()`（/ `completePreviewCacheExport()`）呼び出し前に `currentTimeRef.current = totalDuration; setCurrentTime(totalDuration)` を実行し、他経路（preview / apple-safari）と表示を揃える。
- **影響確認**:
  - **エクスポート済みファイルの尺には影響しない**。映像は `expectedVideoFrames` 全数（150枚）をエンコードし、最終フレームの `duration` は `getExportFrameTiming` で `exportDurationUs` まで延長されるため、MP4 の video track / container 尺は総尺どおり（13-115 の保存前検証も通過）。本件は **UI 表示のみ**の修正。
- **注意**:
  - スナップは終端到達時（`clampedElapsed >= totalDuration`）にだけ行う。途中フレームの時刻計算（フレーム駆動 timestamp）には手を入れない。
  - export 完了後の `stopAll()` は currentTime をリセットしないため、スナップした総尺表示は保持される。

### 13-121. エクスポート中に BGM/ナレーションがスピーカーから聞こえる問題（native 音声漏れ）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardExportNativeAudioSilence.test.ts`
- **問題**:
  - PC(standard) のエクスポートでは、出力音声を OfflineAudioContext（`offlineRenderAudio`）で**別途生成**して AudioEncoder に供給する（`webCodecsAudioCaptureStrategy='pre-rendered'`）。一方で render loop は export 中もライブの BGM/ナレーション `<audio>` 要素を `.play()` する。
  - ライブ要素は export 中に WebAudio ソースノードを作らない（`ensurePreviewAudioGainNode` は `if (!_isExporting && !hasAudioNode)` でのみ生成）。ソースノードが無いと要素のスピーカー出力が横取りされず、PC ポリシー（`muteNativeMediaDuringExportWhenAudioRouted=false`）では `applyPreviewAudioOutputState` が `muted=false / volume=1` にしていたため、**export 中に BGM がスピーカーから漏れて聞こえていた**。加えて 13-112 の narration フェード native フォールバック（`element.volume = vol`）も export 中に音を出していた。
  - **出力ファイルの音声には無関係**（file の音声は OfflineAudioContext 由来）。あくまで「作成中にスピーカーから聞こえるだけ」の副作用。
- **対策**:
  - `applyPreviewAudioOutputState` に「export 中 + webaudio モード + WebAudio ノード無し」= キャプチャ対象外の要素は必ず `muted=true / volume=0` にするガード（`shouldSilenceUncapturedDuringExport`）を追加。
  - narration の native フォールバックも `element.volume = _isExporting ? 0 : ...` にして export 中は無音化。
  - `applyPreviewAudioOutputState` を `export` し、モック要素での回帰テストを追加。
- **注意**:
  - **出力音声には触れない**。OfflineAudioContext のミックス（BGM/ナレーション/動画音声）はそのままファイルへ入る。無音化するのは「キャプチャされないライブ要素」だけ。
  - script-processor フォールバック（offline 失敗時のライブ捕捉）は WebAudio グラフ（ソースノード有り）から拾うため、ソースノード**無し**要素の無音化は捕捉に影響しない。
  - Android は既存の `muteNativeMediaDuringExportWhenAudioRouted=isAndroid=true` で従来から無音。iOS Safari は別フレーバーで本変更の対象外。

### 13-122. 縦画面（9:16）出力対応（アスペクト比の向き切替）

- **ファイル**: `src/stores/canvasStore.ts`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/common/MiniPreview.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/test/canvasStore.test.ts`
- **内容**:
  - **向き（aspectRatio）を canvasStore に追加**: `'landscape'(16:9・既定) | 'portrait'(9:16)`。`setAspectRatio()` でプレビュー/エクスポート寸法を再計算。`getTargetAspect()` が単一ソース。寸法算出（`computeCanvasSizeFromSource` / `resolveExportCanvasSize`）に `aspectRatio` 引数（既定 landscape で後方互換）を追加し、`FIXED_EXPORT_SIZES` を向き別（portrait fhd=1080×1920 / hd=720×1280）に拡張。**canvasStore が唯一の寸法ソース**なので、プレビュー/カード/エクスポートは width/height を読むだけで自動追従する。
  - **cover 配置（縦フレームを埋める）**: 縦(9:16)モードでは横素材を「縦幅を合わせ左右カット」で初期配置する。純ロジック `resolveMediaBaseScale({..., mode})`（`canvasStore.ts`）を追加し、描画側は `mode = canvas.height > canvas.width ? 'cover' : 'contain'` で分岐。横(16:9)は従来どおり contain で**1px も挙動を変えない**。scale(拡大)/positionX/Y(XY) は baseScale に乗るだけで不変。standard は主描画＋peer/dissolve の2箇所、apple-safari は1箇所、MiniPreview（ミニ枠も向きで 96×54⇄54×96 に）を差し替え。
  - **UI トグル**: 「動画・画像」セクションのタイトルバー（ClipsSection）に横/縦セグメントトグル（`RectangleHorizontal`/`RectangleVertical`）。`useCanvasStore` の `aspectRatio`/`setAspectRatio` に接続。
  - **プレビュー枠**: PreviewSection の canvas ラッパを向きで切替（横=`aspect-video`、縦=`aspect-[9/16]` + `max-h-[70vh]` 中央）。
  - **永続化（per-project）**: `ProjectData.aspectRatio?`（任意・旧データは landscape 後方互換）。projectStore の save は `useCanvasStore.getState().aspectRatio` を書き出し、`loadProjectFromSlot` は `setAspectRatio(data.aspectRatio ?? 'landscape')` で復元（メディア反映前に向きを確定）。useAutoSave の変更検知ハッシュに `aspectRatio` を追加。exportQuality（localStorage・per-user）とは独立。
  - **エクスポート**: `beginExportMode()` が返す exportWidth/exportHeight に自動追従するため export エンジンは変更不要。13-114/13-115 の実寸受け渡し・保存前解像度検証は縦寸法でもそのまま通る（縦の tkhd も既存パーサで OK）。
- **注意**:
  - **landscape の挙動は完全不変**（cover は canvas が縦のときだけ、寸法既定は landscape）。既存 16:9 プロジェクトへ影響なし（canvasStore.test.ts の landscape 期待値が回帰ガード）。
  - 描画の向き判定は Canvas 実寸（`height > width`）を根拠にする。store の aspectRatio と Canvas 実寸は常に整合（縦モードは必ず w<h を返す）。
  - 向き切替時に XY/scale の値は保持する（枠が変わるので見え方は変わるが値は壊さない）。cover 既定で横素材は左右カットになり、左右調整だけで収まる想定。
  - 新 override 的フィールドと同様、`aspectRatio` は types/indexedDB/projectStore(save+load)/useAutoSave ハッシュを揃って更新する。

### 13-123. クリップ単位の90度回転（縦横入れ替え・0/90/180/270巡回）

- **ファイル**: `src/utils/canvas.ts`, `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/utils/media.ts`, `src/hooks/useMediaItems.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/media/ClipItem.tsx`, `src/components/common/MiniPreview.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/test/canvasRotation.test.ts`, `src/test/stores/mediaStore.test.ts`
- **内容**:
  - **要件**: 「位置・サイズ調整」パネル内に「回転」を追加。縦撮り動画が横になっている等を素早く直す用途。ボタン1回で 90°→180°→270°→0° を巡回（スライダー微調整はしない）。画像・動画どちらも、カード単位で対応。
  - **データモデル**: `MediaItem.rotation?: number`（90度単位・時計回り。**任意**で旧データは 0 とみなす）。`SerializedMediaItem.rotation?` も追加。新規作成の既定は 0（`media.ts` / `useMediaItems.ts`）。projectStore の save/load は `normalizeRotation()` を通して 0/90/180/270 に丸めて往復。
  - **純ロジックは canvas.ts に集約**（フレーバー中立・共有 util）: `normalizeRotation(x)` は任意値（負値/360超/端数/NaN/undefined）を 0/90/180/270 へ丸める。`getNextRotation(x)` は次角へ1段。`resolveRotatedFitDimensions(w,h,rot)` は 90/270 のとき w/h を入れ替えて返す。**回転時は fit 計算に入れ替え後寸法を渡す**のが要（cover/contain が回転後も成立）。
  - **描画（13-122 と同じ4サイトを差し替え）**: standard 主描画＋dissolve/peer、apple-safari 主描画、MiniPreview。各サイトで `resolveRotatedFitDimensions` を `resolveMediaBaseScale` に渡し、`ctx.translate` 後・`ctx.scale` 前に `ctx.rotate((deg*π)/180)`（deg=0 のときは rotate を呼ばず従来と完全一致）。**export はこれら preview Canvas を captureStream するため描画変更は export へ自動波及**（export エンジンは無変更）。
  - **ストア/配線**: `mediaStore.rotateClip(id)`（`getNextRotation`）と `resetTransform(id,'rotation')` を追加（reset の type を `'scale'|'x'|'y'|'rotation'` へ拡張）。TurtleVideo に `handleRotateMedia`（`pausePreviewBeforeEdit('rotate-media')` 経由）を追加し、ClipsSection→ClipItem へ `onRotate`/`onRotateMedia` を伝搬。ClipItem のパネル末尾（縦方向スライダーとミニプレビューの間）に「回転: N°」表示＋リセット＋「90°回転」ボタン（`RotateCw`）を配置。
  - **Android preview cache 署名**: `androidPreviewCache.ts` の cache-key スナップショットに `rotation` を追加（回転変更でキャッシュが正しく無効化される。現状 `ENABLE_ANDROID_PREVIEW_CACHE=false` だが署名の正しさとして先行対応）。
- **注意**:
  - **rotation=0（既定）では描画は 1px も変わらない**（rotate を呼ばない分岐 + fit 寸法も非入れ替え）。既存プロジェクト・全既存テストに影響なし。
  - `rotation` は 13-122 の `aspectRatio` と同様「types / indexedDB / projectStore(save+load, normalize往復) / 既定値(media.ts, useMediaItems.ts) / androidPreviewCache 署名」を**揃って**更新するのが定石。片方だけだと保存往復や Android 経路で欠落する。
  - 回転の純ロジックは必ず `canvas.ts` の共有 helper を通す（フレーバー物理分離のため描画コードは4箇所に重複。角度計算をインライン化すると preview/export/MiniPreview/トランジションで挙動が食い違う）。回帰ガードは `canvasRotation.test.ts`（純ロジック不変条件）＋ `mediaStore.test.ts`（巡回とリセット）。
  - 90/270 回転は scale/positionX/Y と直交（回転はキャンバス中心基準で XY 移動より前に適用され、baseScale に乗るだけ）。ユーザーは回転→必要なら scale/XY で微調整の想定。

### 13-124. ナレーションの音量波形表示＋無音区切り自動検出トリミング（standard 限定）

- **ファイル**: `src/utils/audioWaveform.ts`, `src/hooks/useNarrationWaveform.ts`, `src/components/media/NarrationWaveform.tsx`, `src/components/sections/NarrationSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/audioWaveform.test.ts`
- **要件**: ナレーションは文の区切りで音量が落ちるので、その位置で区切って使いたい。トリミング設定に音量波形を静的表示し、どこでトリムしようとしているかを ⇔（開始/終了カーソル）で可視化。さらに周囲より明らかに音量が落ちた「間」を自動検出し、タップで「開始に/終了に」トリム反映できるようにする。
- **アーキテクチャ（純ロジック / デコード / 描画 を分離）**:
  - **純ロジック `audioWaveform.ts`**（AudioBuffer 非依存でテスト可能）: `computeWaveformPeaks(pcm, buckets)`（バケット単位の最大絶対振幅・正規化しない＝相対音量をそのまま見せる）、`detectSilenceSplitPoints(pcm, opts)`（窓 RMS→auto しきい値=平均RMS×0.35 未満の連続窓を無音ラン化→`minSilenceSec` 未満と端マージン内を除外→多すぎる場合は「間が長い順」に上限 24 へ絞り時刻昇順で返す）、`mixToMono(channels)`。
  - **デコード hook `useNarrationWaveform.ts`**（standard 限定）: `clip.file`(File) 優先、無ければ `blobUrl/url` を fetch→**専用 AudioContext**（再生用と分離。resume/suspend 非干渉）で `decodeAudioData`→peaks/split をモジュール Map にキャッシュ（キー = id+size+lastModified+duration+src。AI 再生成やファイル差し替えで自動失効）。`enabled=false`（パネル閉/iOS）ではデコードしない。失敗時 `status='error'`。
  - **描画 `NarrationWaveform.tsx`**（memo 化）: Canvas に波形（トリム範囲内=インディゴ／外=グレー、振幅は sqrt で小音量も視認可）＋トリム範囲ハイライト＋無音候補の黄縦線＋トリム開始(緑)/終了(赤)カーソルを描画。ResizeObserver で幅追従・dpr 対応（上限2）。無音候補は当たり判定を広げた透明ボタンで、タップで「開始に/終了に」小パネルを出す。値反映は既存の `onUpdateTrimStart/End(clip.id, String(sec))`（audioStore.updateNarrationTrim）を**そのまま再利用**（新規ストア配線なし）。
  - **配線**: `NarrationSection` のトリムパネル先頭に `!isIosSafari` 条件で差し込むだけ（`usePlatformCapabilities().isIosSafari` は既存）。
- **決定事項（ユーザー確認済み）**: ①分割候補は既存 trimStart/trimEnd を動かす方式（クリップ複製しない）。②standard フレーバー（Android/PC）限定。iOS Safari は従来 UI のまま（decodeAudioData がビデオ以外でも失敗しうるため。横断注意点の Safari Export 参照）。
- **注意**:
  - 波形は**トリムパネルを開いたときだけ**デコード（`enabled=isTrimOpen && !isIosSafari`）。閉じている間・iOS では一切デコードせず、既存挙動に影響なし。
  - 専用 decode AudioContext はモジュールに 1 個だけ遅延生成（ブラウザの同時 AudioContext 上限対策）。再生用 `useAudioContext` とは別物なので、波形デコードが再生の AudioSession に干渉しない。
  - decodeAudioData 失敗（未対応コーデック等）は `status='error'` で**波形を出さず静かに従来スライダーだけ残す**（ユーザー操作は止めない）。
  - しきい値は auto（平均 RMS 比）既定。固定 threshold も渡せる。無音検出のパラメータ（窓幅/最小継続/端マージン/上限）は `SilenceDetectionOptions` に集約し、回帰は `audioWaveform.test.ts`（区切り検出・端除外・短い谷無視・完全無音・上限で長い間優先）で固定。
  - ObjectURL は新規作成しない（File.arrayBuffer 優先、fetch のレスポンスも URL を作らない）ため解放対象なし。

### 13-125. キャプションまとめて入力モーダルを下部モーダル共通挙動へ統一（上部スワイプ閉じ＋戻るキー閉じ＋閉じるボタン明確化）

- **ファイル**: `src/components/modals/CaptionBulkAddModal.tsx`, `src/test/captionBulkAddModal.test.tsx`, `src/test/modalHistoryStability.test.tsx`
- **問題**: スマホで下から出る「キャプションをまとめて入力/編集」モーダルだけが、他の設定系モーダル（SettingsModal 等）と挙動が揃っておらず、①下スワイプで閉じられない ②端末の戻る操作で閉じられない ③閉じる × ボタンが素っ気なく気づきにくい、という差があった。
- **対策**（横断的注意点「下部モーダル」に準拠。ただし本モーダルは長文 textarea を持つ特殊事情がある）:
  - **上部（ヘッダー領域）だけを下スワイプで閉じる**: SettingsModal はシート全体に touch ハンドラを付け `scrollTop<=0` を条件に閉じるが、CaptionBulkAddModal は **ドラッグハンドル＋ヘッダーを包む上部 div にだけ** `onTouchStart/Move/End/Cancel` を付ける。これによりコンテンツ内の textarea スクロール／編集ジェスチャーと一切競合しない（ユーザー要望「画面上部だけを下スワイプで閉じる」に一致）。判定は「縦優位の下方向 72px 超」。
  - **戻るキー閉じ**: 他モーダルと同じ `history.pushState({__captionBulkModal: id})` ＋ `popstate` 方式。クリーンアップ時は自分の state が先頭のときだけ `history.back()`（多重 pop 回避）。`onClose` は ref 経由参照で、親再描画では effect を再実行しない（依存配列 `[]`）。
  - **ドラッグハンドル**: モバイルのみ `md:hidden` の丸バーをヘッダー上に追加（他シートと同じ見た目）。
  - **閉じるボタン**: 素の `hover:bg-gray-700` から SettingsModal と同じ枠付きスタイル（`border border-gray-600/80 bg-gray-800/80 ...`）＋ `aria-label="閉じる"`／`title="閉じる"` に変更し視認性を上げる。
- **注意**:
  - スワイプ判定を**ヘッダー領域限定**にするのが肝。シート全体に付けると textarea や各種操作と競合する（この差が SettingsModal 実装との意図的な違い）。
  - 回帰ガード: `modalHistoryStability.test.tsx` に「親再描画で history.back を呼ばない」「popstate で閉じる」、`captionBulkAddModal.test.tsx` に「閉じるボタンで onClose」を追加。
  - 他の下から出るモーダル（AiModal/SaveLoadModal/SectionHelp 等）は既に同挙動。まだ揃っていない下部モーダルがあれば同パターンで統一する（将来的には共通フックへ抽出する余地あり。現状は各モーダル内インライン実装が既定）。
  - **13-214 で SettingsModal も同じヘッダー限定へ揃えた**。上の「SettingsModal はシート全体 + `scrollTop<=0`」は当時の差分説明。現行は CaptionBulkAddModal と同じ上部バー限定。

### 13-126. 最近追加機能の品質監査（波形の非同期競合・自動保存差分・一括モーダルA11y）

- **ファイル**: `src/hooks/useNarrationWaveform.ts`, `src/hooks/useAutoSave.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/test/useNarrationWaveform.test.tsx`, `src/test/useAutoSave.test.tsx`, `src/test/captionBulkAddModal.test.tsx`, `vite.config.ts`
- **波形デコードの競合修正**:
  - `useNarrationWaveform` のキャンセル状態は複数 effect で共有する ref にしない。クリップ A の cleanup 後、クリップ B の effect が ref を `false` に戻すと、遅れて完了した A が B の波形を上書きできるため、**effect ごとのローカル `cancelled` フラグ**を使う。
  - 回帰テストは「A を開始→B へ切替→B を先に完了→A を後から完了」の順序を明示的に作り、最終表示が B のままであることを固定する。波形上の無音候補はトリム操作へ直結するため、単なる表示ずれではなく誤トリム防止のガードでもある。
- **自動保存の変更検知**:
  - プロジェクトへ保存するフィールドを追加したら、保存/読込だけでなく `useAutoSave.computeHash` も同時に更新する。今回 `MediaItem.rotation` と `Caption.overrideFontSizeCustom` / `overridePositionCustom` / `sequentialFadeMode` / `sequentialGapSec` の欠落を補完した。
  - 定期保存は現状 `force=true` だが、手動実行や将来の非強制経路でも正しく差分検知できることをテストする。`undefined` は旧データと同じ既定値になる表現へ正規化する。
- **一括モーダルのUI/UX**:
  - シート本体に `role="dialog"` / `aria-modal="true"` / 見出しとの `aria-labelledby` を付け、Escape でも閉じられるようにする。右上の閉じる操作はモバイルで 44px のタップ領域を確保する。
  - 戻るキー用 history state と Escape は独立した入口だが、どちらも最新の `onCloseRef` を呼ぶ。親の再描画でリスナーや history state を積み直さない。
- **テスト実行安定性**:
  - jsdom の重量UIテストを多数並列実行すると、単独では1秒前後のテストでも既定5秒を超えることがある。`testTimeout=15_000` とし、実処理の無限待ちを許さず、負荷による誤失敗だけを吸収する。
  - 監査時の最終確認は `npm run quality:gate`（全テスト・lint・production build）を通す。今回の基準値は 71 test files / 653 tests。
- **監査後も残る既知制約**:
  - 13-109 のとおり、standard でディゾルブを設定したプロジェクトを iOS フレーバーで開くと、共有 `totalDuration` はオーバーラップ分だけ短い一方、iOS 描画は逐次再生のため終端が切れる。iOS 側の総尺だけ伸ばすとキャプション・音声の時刻契約も変わるため、既存の安定した preview/export へ混ぜず、フレーバー別タイムライン方針と実機受け入れ条件を決めて別対応する。

### 13-127. クリップ単位の動画・画像ぼかし（0〜30pxスライダー）

- **ファイル**: `src/types/index.ts`, `src/utils/canvas.ts`, `src/utils/indexedDB.ts`, `src/utils/media.ts`, `src/hooks/useAutoSave.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/components/media/ClipItem.tsx`, `src/components/common/MiniPreview.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`
- **データ契約**:
  - `MediaItem.blur?: number` は1080p基準のpx値。0〜30へ `normalizeMediaBlur()` で正規化し、未定義の旧プロジェクトは0（ぼかしなし）として読み込む。
  - 新規カードは `blur: 0`。保存/読込、IndexedDB型、自動保存ハッシュ、Android preview cache署名を必ず同時に更新する。
- **UI/UX**:
  - 各カードの「位置・サイズ・回転・ぼかし調整」内に、`SwipeProtectedSlider`（0〜30、1刻み）と個別リセットを配置する。0は数値でなく「なし」と表示し、左右に「くっきり」「強くぼかす」の意味ラベルを置く。
  - `SwipeProtectedSlider` は `ariaLabel` を受け取り、ぼかしスライダーを支援技術から識別できるようにする。変更時は他のtransformと同様にプレビューを安全に一時停止し、生成済み出力を無効化する。
- **描画とエクスポート**:
  - `resolveMediaBlurFilter(blur, canvasWidth, canvasHeight)` が1080p基準値をCanvas実寸へ比例変換する。横/縦とも長辺1920・短辺1080を基準とし、FHD横/縦は同じ見た目、HD・ミニプレビューは解像度比で縮小する。
  - 描画サイトは standard 主描画＋終端freeze＋dissolve peer、apple-safari主描画、MiniPreview。`ctx.save()` 内で `ctx.filter` を設定し、`ctx.restore()` 後に明示的に `ctx.filter='none'` へ戻す。これを怠ると次カード、字幕、枠線までぼける。
  - エクスポートはpreview Canvasを収録する既存設計のため、別の書き出し処理へfilterを重複追加しない。standard/Apple Safariの共通描画テストで、draw時のfilter値と描画後の解除を固定する。
- **回帰ガード**:
  - `mediaBlur.test.ts`（正規化・横縦/FHD/HD/ミニ縮尺）、`mediaStore.test.ts`（カード単位更新・上限下限・単独リセット）、`projectStoreSave.test.ts`（フレーバー間保存往復と旧データ既定値）、`useAutoSave.test.tsx`、`androidPreviewCache.test.ts`、両preview engineテスト、`clipsSectionPicker.test.tsx`でカバーする。

### 13-128. まとめて編集の時分割解除保証とカーソル位置分割

- **ファイル**: `src/utils/captionBulkInput.ts`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/test/captionBulkInput.test.ts`, `src/test/captionBulkAddModal.test.tsx`
- **問題**:
  - 既存の時間付き時分割カードをまとめて編集し、継続行の `+ ` を削除しても、利用者からは元カード配下の時分割として残るように見えるケースがあった。時間記法・モード正規化・ID引継ぎを別々に追う必要があり、契約を固定するUI回帰テストも無かった。
  - 「時分割行を追加」はカーソルのある行末へ空の `+ ` 行を挿入しており、カーソル位置から後半の文章を移せなかった。DOM更新後のスクロール復元もなく、長文入力欄が上へ戻っていた。
- **対策**:
  - `parseBulkCaptionText(input, mode)` を表示モード込みの単一解析入口にする。hybridでは時間記法の有無に関係なく、物理行先頭に `+ ` がある場合だけ直前カードの継続行とし、`+ ` を外した行は必ず別カードとして計画・反映する。
  - `insertSequentialLineAtCursor()` を純ロジック化し、`前半｜後半` を `前半\n+ 後半` へ変換する。文章は削除せず、返した `cursor` を使って `+ ` 直後へキャレットを復元する。
  - モード変換が必要な場合は、カーソルより前の部分も同じ変換へ通した長さからhybrid上の分割位置を求める。入力欄を一度も触っていない場合だけ末尾追加へフォールバックする。
  - React更新後の `requestAnimationFrame` でtextareaへフォーカスと選択位置を戻し、`scrollTop = scrollHeight` で長文入力の下部を表示する。
- **回帰ガード**:
  - 時間付き親行の `+ ` 削除が2カード（元IDを維持する1件＋新規1件）になること、後続の `+ ` は新しい直前カードへ属すること、カーソル分割後の全文・キャレット・下部スクロールをpure/UI両テストで固定する。

### 13-129. まとめて入力モーダルのStrictMode即時クローズ防止

- **ファイル**: `src/components/modals/CaptionBulkAddModal.tsx`, `src/test/modalHistoryStability.test.tsx`
- **原因**: React StrictMode の開発時 effect 再実行（setup→cleanup→setup）で、最初の cleanup が同期的に `history.back()` を呼んでいた。ブラウザの `popstate` は遅れて届くため、2回目の setup が登録したリスナーが古い戻るイベントを受け、開いた直後に `onClose` を実行していた。
- **対策**:
  - effect 世代番号を持ち、cleanup の履歴復元判断を microtask まで遅延する。直後に再 setup された世代の cleanup は何もしない。
  - StrictMode の2回目の setup では、先頭にある自分の `__captionBulkModal` stateを再利用し、同じモーダルの履歴を二重に積まない。
  - 実際のアンマウントでは世代が変わらないため、自分の state が先頭の場合だけ従来どおり `history.back()` する。端末の戻る操作による `popstate` 閉じも維持する。
- **回帰ガード**: `StrictMode` でモーダルを描画し、`history.back()` が非同期 `popstate` を発生させる実ブラウザ相当の条件でも、表示直後に閉じず履歴を戻さないことを固定する。

### 13-130. 画像端が黒くなるぼかしの均一平均化

- **ファイル**: `src/utils/canvas.ts`, `src/components/common/MiniPreview.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/test/mediaBlur.test.ts`, `src/test/standardPreviewEngine.test.tsx`, `src/test/appleSafariPreviewEngineBoundary.test.tsx`
- **原因**: `CanvasRenderingContext2D.filter = blur(...)` は画像の境界外を透明ピクセルとしてサンプリングする。黒背景へ合成すると画像端が暗くにじみ、透明余白を持つPNG・contain配置・強いぼかしほど目立つ。Safari系ではCanvas filter自体の互換性差もある。
- **対策**:
  - 画像はCanvas filterを使わず、素材の範囲内だけを一時Canvasへ縮小描画し、元の表示サイズへ高品質補間で拡大する。素材内の画素を全体に均一平均化するため、素材外の黒背景をぼかしへ混ぜない。
  - 平均化用Canvasは素材オブジェクト単位でWeakMap再利用し、ぼかし強度と実描画scaleから縮小寸法を決める（最大縮小率32）。カード単位の0〜30設定、1080p基準の見た目は維持する。
  - standardの動画は従来のCanvas filterを維持する。動画フレームは通常不透明で品質面の利点があり、終端freezeも同じ経路を保つ。Apple SafariとMiniPreviewは画像・動画ともfilter非依存の平均化方式にし、互換性を優先する。
  - standard/Apple Safariのexportはpreview Canvasを収録するため、この描画変更がそのまま書き出しへ反映される。別export処理へ重複実装しない。
- **回帰ガード**: ぼかしpx換算・平均化Canvas寸法・素材とは別の縮小Canvasを描画元にすること・描画後もfilterが`none`であることをpure/両preview engineテストで固定する。13-127の「全素材をfilterで描く」記述は本項で画像とSafari経路について置き換える。

### 13-131. キャプションの縁幅・縁色・文字本体色の一括設定UI

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/captionStore.ts`, `src/utils/captionStyle.ts`, `src/constants/sectionHelp.ts`, `src/test/captionStyleControls.test.tsx`, `src/test/captionGlyphStyle.test.ts`, `src/test/captionStyle.test.ts`, `src/test/stores/captionStore.test.ts`
- **既存契約**: `CaptionSettings`、IndexedDB保存形式、projectStore、自動保存ハッシュ、standard/Apple Safariのキャプション描画には `fontColor` / `strokeColor` / `strokeWidth` が既に存在していた。新フィールドや描画分岐は追加せず、欠けていたUI配線を既存setterへ接続することでpreview/exportの安定経路を維持する。
- **UI/UX**:
  - 一括スタイル設定の「字体」とその端末フォント読込導線の直下へ、「文字の縁・色」グループを配置する。調整順は **縁の幅 → 縁の色 → 文字本体** とし、その後に位置・ぼかしが続く。字体と文字装飾が連続し、縁関連の2項目も隣接するため認知負荷が小さい。
  - 縁幅は1080p基準で0〜20px、0.5px刻み。モバイル誤操作防止の `SwipeProtectedSlider` と数値入力を同期し、どちらからも設定できる。setterと保存復元の両方で `clampCaptionStrokeWidth()` を通す。
  - 縁色・文字本体色はネイティブカラーピッカーと16進数テキスト入力を併設する。`#RGB` / `#RRGGBB` を受け付け、確定時に大文字6桁へ正規化。不正な途中入力は赤枠で示し、blur時に直前値へ戻す。Enter確定・Escape取消・ARIAラベル・ロック時disabledに対応する。
  - 新規プロジェクト／全リセット時の既定は `fontColor=#FFFFFF`（白い文字本体）、`strokeColor=#000000`（黒い縁）、`strokeWidth=2`。既存保存データに色がある場合はその値を維持する。
- **描画・保存注意**:
  - `createCaptionGlyphCanvas()` はstrokeを先、その上にfillを描き、`lineWidth = strokeWidth * 2` とする既存契約。UI表示の「縁幅」は片側の太さであり、このCanvas契約を変えない。
  - exportはpreview Canvasを収録するため、UIから既存settingsを更新すれば両フレーバーの書き出しへ自動反映される。exportエンジンへ色・幅処理を重複追加しない。
- **回帰ガード**: UI配置順、スライダー／数値入力、カラーピッカー／16進数入力、ロック状態、幅クランプ、既定色、Canvasのstroke→fill描画順と色・lineWidthをテストする。

### 13-132. キャプション詳細設定の段階開示・音声件数・視覚ヘルプ

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/test/captionStyleControls.test.tsx`, `src/test/bgmSectionCount.test.tsx`, `src/test/narrationSectionOfflineMode.test.tsx`, `src/test/sectionHelp.test.ts`
- **段階開示の規約**:
  - キャプションの「スタイル/フェード一括設定」と、その中の「文字の縁・色」は初期状態を閉じる。閉じている間だけタイトル右側へ `（開いて設定）` を表示し、開いた後は非表示にする。開状態は内容と下向きシェブロンで十分伝わるため、`（設定を閉じる）` は追加しない。
  - 補助文言は `aria-hidden` とし、ボタンのアクセシブル名を実際のタイトルから変えない。ボタンには `aria-expanded` / `aria-controls` を付け、キーボード・支援技術でも状態を判定できるようにする。
  - 「文字の縁・色」は字体と端末フォント導線の直下に維持する。設定内容の順序（縁の幅→縁の色→文字本体）、既定値、preview/exportへ流れる既存設定契約は13-131から変更しない。
- **件数表示**:
  - キャプションに合わせ、BGMとナレーションも登録済みのときだけタイトル右側へ `(n件)` を表示する。BGMはstandardの `bgmClips.length`、Apple Safariの単一BGMは `bgm ? 1 : 0` を使い、フレーバーごとのデータ契約を混在させない。
  - 件数は配列・既存値から描画時に導出し、重複するローカル状態を持たない。
- **ヘルプ規約**:
  - 実UIの表記（`スタイル/フェード一括設定`、`文字の縁・色`、`① まとめて入力・編集`、`② タイミング打ち`、`早める`、`遅らせる` 等）をそのまま使い、別名・旧名を作らない。
  - 新しい操作は文章だけで済ませず、`SectionHelpVisualId` と `renderVisualToken()` に実ボタンの色・枠・アイコン・ラベルを模した見本を追加する。BGM/ナレーション件数、コピー、キャプションの2段アコーディオン、縁幅・色、まとめて入力、タイミング打ち、一括シフト、カスタムフォント導線を視覚化する。
- **回帰ガード**: 閉状態だけに補助文言が出ること、二段目を開くまで縁・色入力がDOMへ出ないこと、BGM/ナレーションが `(n件)` を表示すること、最近追加したヘルプ項目が視覚トークンを持つことを固定する。表示専用変更なのでpreview/export描画処理へ分岐を追加しない。

### 13-133. キャプション個別設定の縁幅・色・ぼかし同等化

- **ファイル**: `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/utils/captionStyle.ts`, `src/utils/captionIndividualSettings.ts`, `src/components/common/CaptionColorField.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/components/media/CaptionItem.tsx`, `src/components/sections/CaptionSection.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`
- **データ契約**:
  - `Caption.overrideFontColor` / `overrideStrokeColor` / `overrideStrokeWidth` / `overrideBlur` はカード単位の任意上書き。`undefined` は一括設定の継承を表し、0pxの縁・0のぼかしも有効な個別値なので判定はtruthyではなく `!= null` を使う。
  - 保存・読込、IndexedDB型、自動保存ハッシュ、Android preview cache署名、個別設定バッジと「この個別設定をクリア」を同時に更新する。旧保存データは全フィールドが未定義なので、見た目を変えず一括設定へフォールバックする。
- **単一解決経路**:
  - `resolveCaptionGlyphStyle(caption, settings)` が文字本体色・縁色・縁幅・ぼかしの「個別値 > 一括値」を解決する。縁幅は0〜20px・0.5px刻み、ぼかしは0〜5px・0.1px刻みへ正規化する。
  - standard / Apple Safari の両preview engineは同じ解決結果を使う。exportはpreview Canvasを収録する既存WYSIWYG経路なので、export engineへ重複分岐を追加しない。凍結済み `src/components/turtle-video/usePreviewEngine.ts` は変更しない。
- **UI/UX**:
  - `CaptionSettingsModal` は一括設定と同じ順序（サイズ→字体→文字の縁・色→位置→ぼかし→フェード）にする。「文字の縁・色」は初期閉状態で、閉じている間だけ `（開いて設定）` を表示する。
  - 未設定時は一括設定の実効値を入力欄へ表示し、操作した項目だけ個別上書きにする。「文字の縁・色を一括設定に戻す」「ぼかしを一括設定に戻す」で部分解除でき、従来の「この個別設定をクリア」では全個別値を解除する。
  - 色入力は一括・個別で共通の `CaptionColorField` を使い、カラーピッカー、`#RGB` / `#RRGGBB`、Enter確定、Escape取消、不正値復元の挙動を揃える。ID/ARIA接頭辞を分け、背後の一括設定DOMとIDが重複しないようにする。
- **回帰ガード**: アコーディオン初期状態、継承値表示、個別値更新・部分解除、全解除、純解決ロジック、保存往復、自動保存差分、cache key、ヘルプをテストする。全体品質ゲートで両preview/export回帰を確認する。

### 13-134. キャプション一括移動をプレビュー現在位置へ整列

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/test/captionStyleControls.test.tsx`, `src/test/sectionHelp.test.ts`
- **操作契約**:
  - 「すべてのカード」では先頭カード、「指定カード以降」では指定カードの `startTime` を基準にし、プレビュー現在位置との差分を0.1秒単位で既存の `shiftCaptions(deltaSec, fromIndex)` へ渡す。
  - 終了位置、各カードの表示時間、カード間隔は差分移動で自動的に維持する。動画・ナレーション・BGMのストアやタイムラインには波及させない。
  - プレビュー現在位置への整列を主操作、従来の秒数入力と「早める」「遅らせる」を微調整として併存させる。すでに一致している場合はボタンを無効化し、実行前の移動差分と実行結果をテキスト／`aria-live`で示す。
- **回帰ガード**: 全カードと指定カード以降の正負差分、同一時刻のno-op、従来の秒数移動、ヘルプ上のキャプション限定説明をテストする。既存のプレビュー停止ラッパーを経由し、preview/exportエンジンや保存形式へ新しい分岐を追加しない。

### 13-135. エクスポート終了時のCanvasキャプチャトラック解放（プレビュー破損対策・Issue #209）

- **ファイル**: `src/utils/exportTimeline.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/stopCanvasCaptureStream.test.ts`
- **問題**: WebCodecs export は共有プレビュー Canvas から `canvas.captureStream()` でフレームを吸い出すが、`canvasStream` を **内側スコープの局所変数**で保持し、停止処理が **成功パスの try 内**にしか無かった。中断・失敗・例外・unmount では停止漏れとなり、停止したはずのキャプチャトラックが Canvas に紐づいたまま残留。以降の通常プレビューでカクつき・黒フレーム・静止画化（スライダーだけ進む）を招いた。PC/スマホ双方で再現し、停止・再生を繰り返しても復旧しなかった。
- **対策**:
  - 純ヘルパー `stopCanvasCaptureStream(stream)` を **フレーバー中立の `utils/exportTimeline.ts`** に追加（null 安全・冪等・各 `track.stop` を個別 catch）。standard / apple-safari の両 export engine から共有 import（フレーバー境界を越えない）。
  - 局所変数 `canvasStream` を廃止し、`canvasCaptureStreamRef` に昇格。内側スコープ外（`stopExport` / 終端 `finally`）からも解放できるようにする。
  - `releaseCanvasCaptureStream()`（ref を読み → クリア → `stopCanvasCaptureStream`）を **成功パス・終端 `finally`・`stopExport`（中断/complete）** の全経路で呼び、成功／中断／失敗／unmount のどの終了経路でも必ずトラックを停止する。
  - iOS Safari の MediaRecorder 経路（`iosSafariMediaRecorder.ts`）は既に `cleanupStreams()` を onstop/onerror/abort watchdog の全経路で呼んでおり変更不要。
- **注意**:
  - 出力 MP4 の中身は不変（停止処理はキャプチャ完了後の解放のみ、映像/音声生成へ非干渉）。凍結済み `src/components/turtle-video/usePreviewEngine.ts` は変更しない。
  - 今後 export に新しいキャプチャストリームや早期 return / throw 経路を足す場合は、必ず `releaseCanvasCaptureStream()` が全終了経路を通ることを確認する（局所変数での stop 限定に戻さない）。
  - [[export-recovery-2026-07-20]] の一連の export 復旧対応と同系統。プレビュー破損の再発時はまず本項と canvasStream 解放経路を確認する。

### 13-136. エクスポート後プレビューの黒フレーム点滅＝ended video の逆方向シーク未 settle（Issue #209 追加対応）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/test/strandedPreviewVideoReset.test.ts`
- **問題（13-135 の Canvas トラック解放だけでは残った本命症状）**:
  - 実機ログで、エクスポート直後のプレビュー再生中に active video が **`readyState:1, seeking:true` のまま**張り付き、`active video frame hold` を毎フレーム出し続け、約500msごとに黒フレームが点滅した（PC/Chromium で再現）。
  - 原因: エクスポートは active video を**終端まで再生**するため、要素が `ended`（readyState 4・currentTime≒尺末）で残る。次のプレビュー開始 warmup で先頭へ `currentTime` を巻き戻しても、Chrome は ended 由来の readyState 4 を一瞬保持したまま逆方向シークを走らせる。warmup は当時 `readyState === 0` のときしか `load()` せず、readyState 4 では **preflight が「準備済み」と早期判定**→ループ開始後にシークが未 settle のまま `play()` とドリフト補正シークが競合し、シークが完了せず readyState が 1 へ落ちて黒フレーム点滅になる。
- **対策**:
  - warmup の `load()` 条件を `shouldResetStrandedPreviewVideo({ readyState, ended, currentTime, warmupTargetTime })` に置換。`readyState===0` に加え、**`ended` もしくは warmup 目標を 0.5s 超で先行**している「取り残し」を検知したら `load()` で decoder を一度クリーンにリセットしてから warmup シークを待つ。これにより loop 開始時に drift≈0・readyState≥2 が保証され、`play()` が traction を得て毎フレーム再シーク（thrash）が起きない。
  - standard は純ロジック `shouldResetStrandedPreviewVideo`（`usePreviewEngine.ts` から export・テスト可能）に集約。apple-safari は同等条件をフレーバー内にインライン（クロス import はフレーバー境界違反のため不可）。
- **注意**:
  - 通常の warmup シーク幅（±0.2s 程度）や健全な準備済み video では発火しない（既存の開始挙動・尺・出力へ非干渉）。
  - `load()` は readyState を 0 に落とす破壊的操作だが、直後の warmup await（`loadeddata`/`canplay`/`seeked`）が正しく readyState≥2 まで待つため、開始がわずかに遅れるだけで絵は安定する。
  - 13-135（Canvas キャプチャトラックの全経路解放）と本項はセット。エクスポート後プレビュー破損の再発時は、まず active video が `ended`/`seeking` で張り付いていないかログで確認する（`active video frame hold` の `readyState`/`seeking`）。[[export-recovery-2026-07-20]]

### 13-137. エクスポート後プレビューの黒フレーム点滅＝再生中 active video のデコード停止を検知して load() 復旧（Issue #209 本命）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/strandedPreviewVideoReset.test.ts`
- **確定した症状（実機ログ）**:
  - エクスポート後のプレビューで active video が **`readyState:1, seeking:true, ended:false` のまま張り付く**。`videoCT`（要素の currentTime）は wall-clock と ほぼ 1:1 で進む（＝再生クロックは動く）のに、描画可能フレーム（readyState≥2）が来ず `active video frame hold` を出し続け、約500msごとに黒フレームが点滅する。PC/Chromium(Edge) で確定再現。
  - 13-136 の `ended` 取り残しリセットは発火せず（preflight は readyState 4・currentTime≒0 で健全に見える）、stall は**再生開始後**に発生する。correction seek は `!isVideoSeeking` ガードで再代入せず、play ブロックは `paused` 要求で対象外＝ループは何も再シークしていない。Chromium 側で seek が settle せず decoder が wedge した状態。
- **対策（純ロジック＋ループ内復旧）**:
  - `shouldRecoverDecodeStalledActiveVideo({ isActivePlaying, isExporting, isUserSeeking, hasError, readyState, seeking, nowMs, stallSinceMs, lastRecoverAtMs })` を追加。`readyState<=1 && seeking` が **300ms 継続**し、かつ前回復旧から **1200ms** 空いているときだけ true。export / user seek / error / 非再生は対象外。
  - renderFrame の active video 分岐で stall 継続時刻（`videoDecodeStallSinceRef`）を追跡し、判定成立時に `videoEl.load()` + 目標時刻へ reseek して decoder をリセット。`preview.decodeStall.recover` を warn ログ。二重 load 防止のため `videoRecoveryAttemptsRef` も同時刻でスタンプ。`stopAll` で両 ref をクリア。
- **注意**:
  - 復旧は「stall を一定時間確認してから」なので、正常な短時間 seek（`seeked` 待ち）を誤って壊さない。`load()` は decoder wedge に対する正しいリセットであり、盲目的な再生ボタン強制リロードとは異なる。
  - 300ms 猶予のため初回にわずかな黒が出てから復旧する。将来 export 終了時点で participating video を先回りリセットできれば flicker ゼロ化できるが、通常 stop/play の再デコード遅延を招かないよう export 経路限定にすること。
  - apple-safari 側は本症状の再現報告が無いため未適用（iOS の delicate な audio/video 経路への波及を避ける）。再現したら同じ純ロジックをフレーバー内へインライン移植する（クロス import 不可）。
  - 13-135（Canvas トラック解放）・13-136（ended リセット）とセット。[[export-recovery-2026-07-20]] [[android-preview-blackout-seek-stall]] と同系統の seek-stall。

### 13-138. エクスポート後プレビュー黒点滅の決定打＝export→preview 遷移で video decoder を先回りリセット（Issue #209）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/strandedPreviewVideoReset.test.ts`
- **背景**: 13-137 の「再生中 stall 検知→復旧」だけでは実機で `preview.decodeStall.recover` が**発火せず**点滅が残った（loop の到達パス差 / RAF 実効レートの影響で反応が遅い/取りこぼす）。stall を待って治すのではなく、**wedge が起きる前に確実に潰す**設計へ変更。
- **確定挙動（実機ログ）**: エクスポート後の通常プレビューで、`preview.preflight.ready` が `activeVideoReadyState:4 / preseekWaitMs:null`（＝健全に見えて待たない）→ 再生開始後に active video が `readyState:1, seeking:true, ended:false` で固着、`videoCT` は進むのに描画フレームが来ず約500msごとに黒点滅。共有 `<video>` 要素の decoder がエクスポートで wedge した状態。
- **対策（主・決定打）**:
  - `exportRanSinceLastPreviewRef` を追加。`startEngine` の export 分岐で **true** を立てる。
  - `startEngine` の **通常プレビュー分岐（`!isExportMode`）で、フラグが立っていれば participating video を `pause()`+`load()`** で decoder ごとリセットし、フラグを落とす（`preview.postExport.videoDecoderReset` ログ）。以降 preflight/warmup が readyState 0 から正しく `loadeddata/canplay/seeked` を待つため、ループ開始時にはクリーンな decoder になっている。
  - 通常の stop/play・export 経路では実行しない（毎回の再デコード遅延を避ける）。
- **対策（副・保険）**: 13-137 の stall 検知＋`load()`復旧は残すが、**確実に到達する boundary/hold 判定パス（pass1）へ移設**（描画/再生パス pass2 依存をやめた）。純ロジックは `shouldRecoverDecodeStalledActiveVideo`（`readyState<=1 && seeking` が 300ms 継続・throttle 1200ms）。`stopAll` で stall 用 ref をクリア。
- **注意**:
  - `load()` は破壊的（readyState→0）だが、直後の warmup await が readyState≥2 まで待つので開始が僅かに遅れるだけで絵は安定する。出力 MP4・尺には非干渉。
  - フラグはエクスポート開始〜次の通常プレビュー開始まで保持。間の複数 `stopAll` では消えない（`stopAll` は当フラグを触らない）。
  - apple-safari は本症状の再現報告が無いため未適用。再現したら同じ「export→preview 遷移リセット」をフレーバー内へ移植する。
  - 13-135/13-136/13-137 とセット。[[export-recovery-2026-07-20]] [[android-preview-blackout-seek-stall]]。

### 13-139. エクスポート後プレビュー再発対策＝完了即時 decoder リセット + await load + 描画不能 stall 拡張（Issue #209 再発）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/TurtleVideo.tsx`, `src/test/strandedPreviewVideoReset.test.ts`
- **再発要因（13-135〜138 後も残った穴）**:
  1. **load() が fire-and-forget**: 次プレビュー開始時に `pause()+load()` するだけで metadata/seek を待たず、直後の currentTime 代入が無視され seek-stall が再発。
  2. **復旧が「次の再生」依存**: export 完了後のスクラブ/静止プレビューではリセットが走らず、壊れた decoder のまま。
  3. **export 終端〜finalize 中も video 再生継続**: mux 完了まで ended 残留と decoder 圧迫が進む。
  4. **export 中断 (停止ボタン) が stopAll しない**: media が再生したまま残る。
  5. **stall 判定が狭い**: `readyState<=1 && seeking` 以外の paused 残留 / 寸法0 では「静止画のままスライダーだけ進む」が復旧されない。
  6. **audio routing が export のまま**: stopAll 後も gain が masterDest 接続のまま残ることがある。
- **対策**:
  - `resetSharedPreviewVideoElement()`: `load()` → metadata 待ち → target seek → drawable 待ちを **await**（純関数として export・テスト可能）。
  - `startEngine` の post-export 分岐で全 video を **Promise.all で await** してから warmup/再生へ進む。
  - export 成功/失敗コールバックで **即時** `configureAudioRouting(false)` + decoder リセット + 現在位置の paused 再描画（次 play を待たない）。
  - export タイムライン終端で complete 前に全 media を pause（stopAll は呼ばない＝user cancel 汚染を避ける）。
  - `handleStop` の export 中断経路でも `stopAll()` を呼び media を止める。
  - `stopAll` で export 後は gain を `ctx.destination` へ戻す。
  - stall を `isActiveVideoUndrawableForStall`（readyState 不足 / seeking / 寸法0 / paused）へ拡張。load 後の reseek は loadedmetadata 待ち。
- **注意**:
  - 出力 MP4 には非干渉。通常 stop/play では await リセットしない（export 後フラグ時のみ）。
  - apple-safari は本再発の主対象外。standard に閉じる。
  - 13-135〜138 とセット。実機では export 完了後すぐ再生・シーク・停止→再生を確認する。

### 13-140. エクスポート後黒点滅のログ根拠修正＝guard 即 clear 禁止 + hard src 再設定 + 描画不能 hold の黒クリア抑止（Issue #209 再発・2026-07-24 ログ）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/strandedPreviewVideoReset.test.ts`, `Docs/2026-07-24-previewlog.log`
- **実機ログで確定した事実**（Edge/Chrome PC）:
  1. export 完了で `preview.postExport.videoDecoderReset`（eager）は発火する。
  2. しかしフラグを即 `false` にしていたため、数秒後の play で **startEngine 再 reset が走らない**。
  3. `preview.preflight.ready` は `activeVideoReadyState:4 / activeTrimDrift:0` と健全に見える。
  4. 再生約 1 秒後から `active video frame hold` が連発し、**`readyState:1, seeking:true`** のまま `videoCT` が wall-clock と並走（描画不能・黒点滅）。
  5. `preview.decodeStall.recover` は **1 度も出ない**（load のみ復旧・play 再要求が wedge を悪化）。
- **対策**:
  - **post-export guard**: `exportRanSinceLastPreviewRef` は eager/startEngine では落とさない。**描画可能フレームが連続 N 回**（`POST_EXPORT_DRAWABLE_FRAMES_TO_CLEAR_GUARD`）して初めて `preview.postExport.guardCleared`。
  - **hard reset**: `resetSharedPreviewVideoElement(..., 'hard')` が src を外して再設定し decoder を作り直す。startEngine / export 完了コールバックは hard を await。
  - **再生中復旧**: undrawable 継続で `kickHardResetPreviewVideoElement` + `preview.decodeStall.recover`（INFO）。hard 直後は play を 350ms 抑止。seeking 固着中は play しない。
  - **黒クリア抑止**: post-export guard 中の holdFrame では PC でも canvas 黒クリアを抑止（直前 endClear 黒の保持＝黒点滅を防ぐ）。
- **注意**:
  - 検証時は **ハードリロード**（Service Worker キャッシュ回避）を推奨。
  - 再発時は `preview.postExport.videoDecoderReset`（phase/mode）、`preview.decodeStall.recover`、`preview.postExport.guardCleared` の有無を確認。
  - 13-135〜139 とセット。

### 13-141. エクスポート後プレビュー破損の根治＝MediaResourceLoader remount（Issue #209 / previewlog2）【実機確認済み】

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/turtle-video/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/test/strandedPreviewVideoReset.test.ts`, `Docs/2026-07-24-previewlog2.log`
- **症状**（PC Edge/Chrome・Android でも同系統）:
  - 動画ファイル作成（export）の **成功 / 失敗 / 中断（停止）のいずれの後も**、通常プレビューが壊れる。
  - 典型: 黒フレーム点滅・カクつき・**映像が静止したままスライダーだけ進む**。停止→再生を繰り返しても復旧しない。
- **bisect 知見**:
  - `403c281`（v5.1.0）までは動作。
  - `f0041e8`（v5.2.0 iOS baseline）時点で既に再現。
  - iOS/Android 対応とキャンバス 720p/1080p 分離（`5742123` 付近）以降、**preview と export が同一の共有 `<video>` / Canvas を消費する経路**が本命。古いコミットへの全面ロールバックは仕様差が大きく危険。現代コードへ「要素を作り直す」だけを移植するのが正しい。
- **根因（要約）**:
  - export は共有プレビューの `<video>` を終端まで seek/play し、WebCodecs 側は `canvas.captureStream()` で同じ Canvas を吸い出す。
  - 終了後も **同じ HTMLVideoElement インスタンス**を次のプレビューで再利用する。
  - Chromium 系では、この要素の内部 decoder が **表面的には健全に見えても内部 wedge** することがある（`readyState` が一瞬 4 でも、直後に `readyState:1 + seeking:true` で固着し、`videoCT` だけ wall-clock と並走）。
  - **同一 DOM 上で `load()` や src の付け外しをしても、wedge した decoder を完全には捨て切れない**ケースがある（previewlog2 で確定）。

#### なぜ今までの試行ではダメだったか（13-135〜140）

段階的に対策を積んだが、いずれも **「同じ HTMLVideoElement を直して使う」前提**だったため、decoder wedge の再発を止め切れなかった。

| 段階 | やったこと | 効いた部分 | ダメだった理由 |
|------|------------|------------|----------------|
| **13-135** | export 終了全経路で `canvas.captureStream()` トラックを `stop()` | キャプチャトラック残留による Canvas 汚染の一因を除去 | トラック解放だけでは **video 要素側の decoder wedge** は直らない。点滅・静止の本命が残る |
| **13-136** | warmup で `ended` / 大幅先行 currentTime を検知して `load()` | export 直後に ended のまま先頭へ巻き戻す典型ケースを改善 | preflight が健全（readyState 4・currentTime≈0）に見えるケースでは発火せず。**再生開始後**に wedge する経路を拾えない |
| **13-137** | 再生中 `readyState<=1 && seeking` を 300ms 監視して `load()` 復旧 | 理論上は stall を自己回復できる | 実機では `preview.decodeStall.recover` が**発火しない/遅い**。RAF 経路差で取りこぼし。復旧しても同じ要素に再 wedge |
| **13-138** | export→次 preview で participating video を先回り `pause()+load()` | 「次 play まで待つ」穴を減らし、preflight 前にリセット意図を入れた | fire-and-forget の `load()` だと metadata/seek を待たず、直後の currentTime 代入が無視され seek-stall が再発 |
| **13-139** | `load()` を await・export 完了即時リセット・stall 判定拡張・export 中断で stopAll | 中断経路・スクラブ経路・狭い stall 判定の穴を塞いだ | **同一要素上の awaited load** でも Chromium の wedge が残るケースあり |
| **13-140** | hard src 再設定 + guard を drawable 連続 N フレームまで落とさない + hold 中の黒クリア抑止 | 偽の「健全 readyState 4」でガードを即 clear する問題を修正。一瞬の drawable で安心しなくなる | **previewlog2**: hard reset は `result=ready` を返しても、約 0.5 秒後に `readyState:1+seeking` で再 wedge。**同一 DOM 上の src 付け外しでは内部 decoder を捨て切れない** |
| （共通） | 黒クリア抑止・holdFrame・stall 閾値調整などの見た目/タイミング緩和 | 症状を弱く見せることはある | **壊れた要素を使い続ける限り**、スライダー進行と映像停止の乖離は再発する |

**失敗パターンの共通点**:
1. **表面指標が嘘をつく** — preflight の `readyState:4` / hard reset の `ready` は「今フレームが取れるかも」であって「今後も decoder が健全」ではない。
2. **短い偽 drawable でガードを外す** — 連続 8 フレーム（~80ms）程度では、直後の再 wedge を防げない（→ 45 フレームへ引き上げ）。
3. **要素を殺さず直そうとする** — `load()` / hard src / reseek / play 再要求は、wedge した Chromium decoder に対して不十分なことがある。play 連打はむしろ悪化し得る。
4. **export 終了経路の一部だけ直す** — 成功パスだけ直しても、中断・失敗後に同じ共有要素が残れば再発する。

#### なぜ remount ならうまくいったか

- **方針転換**: 壊れた decoder を「直す」のではなく、**MediaResourceLoader を `reloadKey++` で unmount/remount し、新しい `<video>` DOM を割り当てる**。
- 新しい要素には export で疲弊した decoder 状態が引き継がれない。metadata 取得 → trimStart へ seek → その後に warmup/play する。
- remount 前に **全 `MediaElementSource` / gain を detach** する（`createMediaElementSource` は要素に 1 回制約。古い要素のノードを残したまま DOM を捨てると音声経路が破綻する）。
- export 成功 / 失敗 / 中断（停止）/ 次の preview `startEngine` の**全経路**で remount を要求し、`postExportNeedsRemountRef` が落ちるまで post-export guard を clear しない。
- drawable 連続要件を **45 フレーム**（`POST_EXPORT_DRAWABLE_FRAMES_TO_CLEAR_GUARD`）にし、短い偽 drawable での早期 clear を防ぐ。
- remount 未配線時のみ hard reset をフォールバック。再生中 stall は hard kick + ユニークログ（保険）。

```
export 終了（成功/失敗/中断）
  → detach MediaElementSource
  → reloadKey++（MediaResourceLoader remount）
  → 新 <video> が mediaElementsRef に載るまで待つ
  → trimStart へ seek
  → 連続 drawable を確認してから post-export guard を clear
  → 通常 preview へ復帰
```

#### 実装の要点

- `TurtleVideo.remountSharedPreviewMedia()`: pause → audio detach → `setReloadKey` → metadata 待ち → trimStart seek。ログ `preview.postExport.mediaRemount.wait`。
- standard `usePreviewEngine`: `postExportNeedsRemountRef` / `exportRanSinceLastPreviewRef`。export 開始で立て、remount 成功後に落とす。`waitForSharedPreviewMediaRemount` はテスト可能な純 helper。
- `UsePreviewEngineParams.remountSharedPreviewMedia?` は base / standard / apple-safari で optional 契約を揃え、PreviewRuntime の型不一致を防ぐ。
- MediaResourceLoader は `key={reloadKey}` で丸ごと再生成。

#### 実機確認

- **2026-07 時点で実機確認済み**（ユーザー確認）: remount 経路導入後、export 後のプレビュー破損（黒点滅・静止＋スライダー進行）が解消。
- 検証時は **ハードリロード**推奨（Service Worker キャッシュ回避）。
- 再発調査ログ: `preview.postExport.mediaRemount` / `mediaRemount.wait` の `result=ready`、`preview.postExport.guardCleared`、`active video frame hold` の再発有無。

#### 注意

- 出力 MP4 の中身には非干渉（解放・要素再生成は export 完了後の preview 復帰専用）。
- 403c281 への全面ロールバックはしない。remount のみを現代コードへ移植する方針を維持する。
- 通常の stop/play では remount しない（export 後フラグ時のみ。毎回の再マウントは開始遅延と音声再 attach コストが増える）。
- apple-safari は optional 契約のみ（本症状の主対象は standard / PC・Android）。再現したら同じ remount をフレーバー内で有効化する。
- 13-135〜140 の解放・stall・hard reset は **保険・補助**として残し、本命は remount。再発時はまず「同一要素を直し続けていないか」を疑う。
- [[export-recovery-2026-07-20]] と同系統。Issue #209。

### 13-142. プレビュー現在位置から動画の開始・終了トリミングを設定（Issue #207）

- **ファイル**: src/utils/media.ts, src/components/media/ClipItem.tsx, src/components/sections/ClipsSection.tsx, src/components/TurtleVideo.tsx, src/constants/sectionHelp.ts, src/test/media.test.ts
- **要件**: プレビューで映像を確認しながら、現在位置を動画クリップのトリミング開始点 / 終了点へ反映したい。再トリミングでも元動画 0 秒基準へ戻らず、現在の有効区間を基準に計算する。
- **計算契約**:
  - 元動画上の時刻: sourcePosition = sourceTrimStart + previewPosition（previewPosition はクリップ表示区間先頭からの相対秒）
  - 開始点設定: newTrimStart = sourcePosition, newTrimEnd は据え置き
  - 終了点設定: newTrimEnd = sourcePosition, newTrimStart は据え置き
  - 最低尺 MIN_VIDEO_TRIM_DURATION_SEC（0.1秒）未満・範囲外は null（ボタン disabled。勝手にクランプしない）
- **実装**:
  - 純ロジック computeVideoTrimFromPreviewPosition / canSetVideoTrimFromPreviewPosition を media.ts に追加（テスト済み）
  - ClipItem のトリム UI に BGM/ナレーションと同系の「プレビュー位置を反映: 開始 / 終了」ボタン
  - handleSetVideoTrimFromCurrent は再生を一時停止し、updateVideoTrim で totalDuration を再計算、タイムライン位置を新範囲内へ補正（開始点→クリップ先頭、終了点→終端直前）、video 要素も source 時刻へシークして renderFrame を即時反映
- **注意**:
  - 既存のスライダー/数値入力によるトリム経路は維持（今回は「現在位置から設定」を追加）
  - 表示上の相対時刻と元動画上の絶対時刻を混同しない。再トリム時に trimStart を無視して 0 から計算しない
  - プレビューとエクスポートは同じ trimStart/trimEnd を参照する既存契約のまま

### 13-143. 動画尺変更に合わせた BGM 有効区間の自動調整（Issue #206）+ ON/OFF

- **ファイル**: src/stores/audioStore.ts, BgmClipList, projectStore/indexedDB, preview/export, useAutoSave, tests
- **既定**: bgmAutoAdjustToTimeline = true（動画尺連動 ON）
- **ON**: resolveBgmClipsEffectivePlayback の末尾合わせ（中間は設定維持・末尾は D へ短縮/延長）
- **OFF**: 各クリップ独立の min(設定終端, D) のみ。末尾延長しない（「ここからここまで」固定用）
- **UI**: BGM リスト上部に「動画尺に合わせて自動調整」チェック（ON/OFF バッジ）。ロック中は変更不可
- **永続化**: ProjectData.bgmAutoAdjustToTimeline（任意・旧データは true）。save/load/autoSave ハッシュに含む
- **注意**: 設定値自体は ON/OFF どちらでも尺変更で書き換えない。プレビュー=エクスポート同一契約

### 13-144. 動画サムネイルの自動設定・手動設定切替（Issue #208）

- **ファイル**: `src/utils/media.ts`, `src/types/index.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/common/ClipThumbnail.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`
- **要件**: 動画クリップごとにサムネイルを **自動**（有効開始+0.2秒）または **手動**（プレビュー現在フレーム）で切り替え、何度でも往復できる。
- **データ契約**:
  - `MediaItem.thumbnailMode?: 'auto' | 'manual'`（旧データは auto）
  - `MediaItem.thumbnailSourceTime?: number`（**元動画上の絶対秒**。トリム後の相対時刻ではない）
  - 画像クリップは未使用。永続化・autoSave ハッシュ・シリアライズを揃えて更新する。
- **計算契約（純ロジック `media.ts`）**:
  - 自動: `sourceTrimStart + 0.2`（有効尺 ≤0.2s なら中央）。終端そのものにはしない。
  - 手動: `sourceTime = sourceTrimStart + previewPosition`（クリップ表示区間内のときのみ）
  - トリム後: 手動が範囲外なら auto へフォールバックし再計算。範囲内なら manual 維持。
  - 再試行候補: 主時刻 → +0.1/+0.3 → 開始+0.2/0.3/0.5 → 中央（いずれも有効範囲内）
- **UI**: 動画カードのトリミング欄にモード表示（自動/手動）、「現在のフレームをサムネイルに設定」「再設定」「自動設定に戻す」。プレビューがそのクリップ区間内にないときは設定ボタン disabled。
- **非同期**: サムネイル画像自体はストアに持たず、`ClipThumbnail` が `sourceTime` 変更で再生成。effect の `cancelled` で古い生成結果を破棄（mode/時刻のレースは store 側の最新値のみが正）。
- **注意**:
  - 先頭 0 秒固定のサムネは黒フレームになりやすいため、自動は常に +0.2s（トリム有無を問わず同じルール）。
  - 手動設定失敗時は mode を manual に確定しない（`setVideoThumbnailManual` が false）。
  - iOS Safari の offscreen DOM + prime 再生（13-65）は維持し、`sourceTime` シーク後も同じ経路で描画する。

### 13-145. プロジェクト全体ポスター（プレビュー UI）とエクスプローラーサムネの責務分離

- **ファイル**: `src/stores/mediaStore.ts`, `src/utils/media.ts`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/media/ClipItem.tsx`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/constants/sectionHelp.ts`
- **調査結果（ユーザー報告: 手動設定してもエクスプローラーの大アイコンが変わらない）**:
  1. Issue #208 の実装は **編集 UI 用**（クリップ一覧の小サムネ / 後にプロジェクトポスター）であり、**export の MP4 コンテナへポスターフレームや cover メタデータを一切書き込んでいない**。
  2. `mp4-muxer` は映像・音声チャンクのみを mux する。`fastStart: 'in-memory'` はあるが、Windows シェルが読む「代表フレーム指定」ではない。
  3. Windows エクスプローラーの動画サムネイルは **OS（Media Foundation 等）が再生ストリームから独自にフレームを抽出**して生成する。ブラウザからの通常 MP4 書き出しでは、ユーザー指定フレームをエクスプローラーに強制できない。
  4. クリップ単位の手動設定は「複数クリップを1本に合成した完成動画」の代表フレームというユーザー意図ともズレていた。
- **対策（アプリ内 UX）**:
  - **プロジェクト全体ポスター**を `mediaStore` に追加: `projectPosterMode` / `projectPosterTimelineTime` / `projectPosterDataUrl`（小さい JPEG）。
  - 設定 UI を **プレビューセクション**へ移動（合成後タイムラインの現在フレームをキャプチャ）。
  - 小さい画像プレビュー + **自動/手動バッジ + タイムライン時刻**を常時表示。
  - クリップカード側の手動設定 UI は撤去。リスト用 `ClipThumbnail` はクリップ自動位置（開始+0.2s）のみ。
  - 永続化: `ProjectData.projectPoster*`、autoSave ハッシュ、restore 第3引数。
- **注意**: ポスター dataUrl は表示用の縮小 JPEG。フル解像度 PNG を毎保存しない。

### 13-146. 動画サムネイルの標準手法（cover art + 先頭キーフレーム）を export へ接続【成功事例・ユーザー確認済み】

- **ファイル**: `src/utils/mp4CoverArt.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/components/sections/PreviewSection.tsx`, `src/stores/mediaStore.ts`, `src/test/mp4CoverArt.test.ts`
- **Issue**: #208（プロジェクト全体ポスター）+ エクスプローラー等で手動設定フレームがサムネとして出ない問題
- **汎用的な仕組み（業界標準の 2 系統）**:
  1. **Cover art（コンテナメタデータ）**: MP4 の `moov/udta/meta/ilst/covr` に JPEG を格納。FFmpeg の attached_pic / TagEditor と同系統。プレイヤーや一部ビューアが「動画サムネイル」として読む。
  2. **先頭キーフレーム（映像トラック）**: Windows エクスプローラー等のシェルはメタデータより **映像ストリームのフレーム抽出**を優先することが多い。先頭が黒だと別位置を探すため、先頭 IDR を意図した画像にすると効く場合がある。
- **失敗→成功の経緯**:
  - 当初はアプリ内 UI（クリップ一覧 / プレビュー小画像）だけに mode・時刻・dataUrl を持たせ、**export の MP4 には何も書いていなかった**。
  - そのため「手動設定したのにエクスプローラーの大アイコンが変わらない」は、設定ミスではなく **ファイル側にサムネ情報が無い**ことが原因だった。
  - 標準手法どおり **① covr 埋め込み + ② 先頭キーフレーム差し替え** を WebCodecs finalize 後／encode 時に接続した。
- **実装**:
  - `injectMp4CoverArt` / `injectMp4CoverArtFromDataUrl`: finalize 後の ArrayBuffer に covr を挿入し、moov 肥大分だけ `stco/co64` を補正。
  - `createExportVideoFrame`: frameIndex===0 のときポスター ImageBitmap をエクスポート解像度へ cover 配置してキーフレーム化。
  - `ExportAudioSources.coverArtJpegDataUrl` に `projectPosterDataUrl` を渡し、standard / apple-safari の WebCodecs 完了時に埋め込み。
  - UI はプレビュー下でプロジェクト全体ポスターを自動/手動設定（複数クリップ合成後のタイムライン基準）。
  - ポスター JPEG は最大 1280px・品質 0.88（UI と export 共用）。
- **成功確認（2026-07・ユーザー実機）**:
  - プレビューで手動設定 → **再書き出し** → ダウンロードした MP4 をエクスプローラー等で確認し、**選択したフレームが動画サムネイルとして表示されること**を確認済み。
  - 「凄いよこれもできた」として成功事例に記録する。
- **運用上の必須手順**:
  1. プレビュー位置を決める
  2. 「現在のフレームをサムネイルに設定」（小プレビュー + 手動バッジ）
  3. **その後に「動画ファイルを作成」**（古いファイルは更新されない）
- **注意**:
  - OS/ビューアによっては cover art を無視し、動画途中フレームをアイコンにする場合がある。その場合も先頭キーフレーム差し替えが補助になる。
  - エクスプローラーのサムネキャッシュが古いと古いまま見えることがある（フォルダ更新・キャッシュクリア）。
  - MediaRecorder のみの経路（稀）では covr 注入は WebCodecs finalize 側と同等に揃えること。
  - 回帰時は「UI だけ直して export に載せない」再発を疑う（13-145 の責務分離と本項をセットで読む）。


### 13-147. エクスポートで映像だけが早く終了して黒画面になる＝フレーム投入を「描画実績」へ同期（Issue #215）

- **ファイル**: `src/utils/exportTimeline.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/test/exportTimeline.test.ts`
- **症状**: プレビュー 20 秒のプロジェクトを書き出すと、出力ファイルの尺は 20 秒なのに**映像だけ約 17 秒で終わって黒画面**になり、ナレーションだけが最後まで続く。映像が早送りされたように見える。毎回は再現せず、**初回書き出しで出やすい／再書き出しすると直る**。
- **原因（standard / Canvas 直接キャプチャ経路）**:
  - export の描画は render loop（`requestAnimationFrame`）上で走るが、映像フレームの投入上限 `getTargetVideoFrameCount()` は**壁時計由来のタイムライン時刻**から `floor(t * FPS) + 1` で算出していた。
  - 1080p や初回書き出し（デコード未ウォーム・JIT / GPU パイプライン未最適化）では rAF が 30fps を割り込む。壁時計は減速しないため「時刻は 17s まで進んだ＝510 フレーム投入してよい」と判断され、**実際には描かれていない時刻の分まで同じ Canvas を複製投入**する。
  - 結果、映像トラックだけが `expectedVideoFrames` へ早く到達してループが `break` し、以降は映像が無いまま（黒画面）、オフラインでプリレンダリング済みの音声だけが総尺まで流れる。音声は rAF に依存しないため尺が縮まない＝AV ズレとして観測される。
  - 再書き出しで直るのは、2 回目以降はデコードキャッシュ（`audioDecodeCache`）とパイプラインが温まり rAF が 30fps を維持できるため。
- **対策**:
  - `resolveExportVideoFrameBudget()`（純ロジック）を追加し、投入上限を**「render loop が実際に描画したフレーム番号 + 1」**に固定する。描画が遅れれば投入も遅れ、映像時刻と出力フレームが 1:1 で対応する。
  - render loop 側は `renderFrame()` 実行直後に `exportRenderedFrameIndexRef` へ描画済みフレーム番号を記録し、`ExportAudioSources.getRenderedVideoFrameIndex` で export へ公開する。
  - 終端は従来どおり `forceToEnd`（`completionRequested`）で総フレーム数まで一括許可し、**出力尺は総尺のまま維持**する（映像を短くしない）。
  - 描画実績が取れない場合のみ描画済み時刻から換算し、まだ 1 フレームも描いていない間は先頭フレームだけを許可する。
- **注意**:
  - 投入上限を再び「壁時計時刻」基準へ戻さない。壁時計は rAF の遅延を吸収しないため本不具合が再発する。
  - `forceToEnd` の末尾補完は尺合わせの生命線。ここを削ると今度は**出力尺自体**が短くなる。
  - 静止画のみのフレーム駆動ペーシング（13 系 / `shouldUseFrameDrivenExportPacing`）とは別経路。あちらは投入数がタイムラインを駆動する逆向きの関係なので混同しない。
  - `videoCaptureStartedAtMs` による壁時計フォールバックは standard / apple-safari とも本対応で廃止済み。復活させないこと。
  - **standard と apple-safari の両フレーバーに同一の欠陥があったため両方修正している**（`useManualCanvasFrames = true` で同じ Canvas 直接キャプチャ経路を通る）。片方だけ直すと iOS 側で再発する。standard は描画フレーム番号を、apple-safari は描画済み時刻をフレーム番号へ換算して報告する。
  - 実機確認は未実施（PC / スマートフォン、動画1本・複数動画・動画+画像、ナレーション/BGM 有無の組み合わせ）。
- **後日補足（2026-07-27）**:
  - 本項は「rAF描画が壁時計に追いつかない」場合の対策。rAFが約60fpsでも、VideoEncoderの実消化が30fps未満でキューが飽和すると同じ「早送り+後半黒画面」が発生する別経路が判明した。
  - 後者は13-153のbackpressure同期で解消し、Windows 11 / Edge 150の元再現プロジェクトでユーザー実機確認済み。見た目が同じでも、rAF間隔と`videoEncoder.encodeQueueSize`で原因を切り分けること。

### 13-148. 【未対応・調査済み】エクスポート動画が「一瞬詰まって→飛ぶ」＝壁時計タイムライン + 同一Canvasの重複投入

- **ファイル（原因箇所）**: `src/flavors/standard/preview/usePreviewEngine.ts`（`exportFrameIndex` の算出）, `src/flavors/standard/export/exportEngine.ts`（`processVideoWithCanvasFrames` の burst ループ）
- **症状（ユーザー報告 2026-07-25）**: エクスポートした動画が、度々**一瞬詰まったように止まってから飛ぶように早送り**になる。全体の再生時間には大きく影響しない。Issue #215（映像が早く終わり黒画面）とは**別現象**。
- **メカニズム（2 つが同時に起きる）**:
  1. **content jump（飛び）**: export の render loop は `exportFrameIndex = floor(clampedElapsed * FPS)` と**壁時計**でタイムライン位置を決める。rAF が GC / デコードで 150ms 止まると、壁時計は 4〜5 フレーム進むため、render loop はその間のタイムライン位置を**まるごと描かずに飛ばす**。
  2. **freeze（詰まり）**: `processVideoWithCanvasFrames` の burst ループ（`for (let i = 0; i < framesToEncode; i++)`）は**同期ループで、途中に await が無い**ため render loop が割り込めない。`createExportVideoFrame(canvas, ...)` は都度 Canvas をスナップショットするが、中身は変わらないので**バイト同一のフレームが連番タイムスタンプで複数枚**出力される。
  - つまり「同じ絵が N 枚（詰まり）→ 内容が N フレーム分ワープ（早送り）」となる。総フレーム数は `expectedVideoFrames` に一致するため**尺は変わらない**（報告と一致）。
- **シミュレーション実測（20秒/30fps、120フレームごとに150msストール）**:
  - 現状（壁時計）: content jump 9 回 / 最大ギャップ 5 フレーム / 重複バースト 9 回（最大 5 枚）
  - フレーム数駆動（`submittedFrameCount / FPS`）へ変更した場合: jump 0 回・重複 0 枚（600/600 フレームは維持）
- **burst 上限に注意**: `resolveExportCanvasFrameBurstCount` の上限は encoder queue の空き＝最大 `VIDEO_ENCODE_QUEUE_HARD_LIMIT`(90) で、理論上 **1 バーストで 3 秒分の同一フレーム**が出得る。
- **対応方針の候補と制約**:
  - 本命は「タイムライン時刻をフレーム数駆動へ寄せる」（`resolveFrameDrivenExportTimeSec` は既に存在するが `shouldUseFrameDrivenExportPacing` で**静止画のみ**に限定されている）。
  - ただし `export-quality-regression-2026-03-27.md` に、**動画で描画済み時刻ベース pacing を採用したらカクつきが悪化して差し戻した**履歴がある（`holdFrame` 発生時に export 時刻が止まるため）。同じ轍を踏まないこと。
  - 代替案として「描画が進んでいない間は新規フレームを投入しない（重複投入だけ抑制）」もあるが、これは詰まりのみ緩和し content jump は残る**部分対策**。
- **現状の判断（2026-07-25）**: Issue #215 の修正で投入上限が「描画実績 + 1」になり、壁時計先行による大量重複は構造的に減っている。**まず #215 を実機確認し、この吃音がどの程度残るかを測ってから**次の手を決める（複数変更の同時投入は 2026-03-27 の切り分け困難を再来させるため避ける）。
- **後日結果（2026-07-27）**:
  - 動画export全体のフレーム駆動化は、`<video>`のnative実時間再生と競合して連続seekを起こすため不採用のまま維持する。
  - 実際のEncoderキュー飽和区間だけ壁時計と`<video>`を同時停止する13-153で、早送り・後半黒画面はユーザー実機上で完全解消した。
  - 本項のcontent jump一般論は診断背景として残すが、今後の実装入口は13-153とポストモーテムを優先する。

### 13-149. エクスポート中は「現在位置に先頭を合わせる」の時刻表示を凍結する（Issue #216）

- **ファイル**: `src/utils/captionTimeline.ts`, `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/test/captionTimeline.test.ts`, `src/test/captionStyleControls.test.tsx`
- **問題**: 「キャプションの時間をまとめてずらす」内の「現在位置（0:08.3）に先頭を合わせる」表示は `currentTime` を 0.1 秒刻みで表示する。エクスポート中は render loop が `currentTime` をフレームごとに更新するため、表示が細かく切り替わってチラつき内容を確認しづらい。
- **対策**:
  - `resolveShiftAlignmentTarget()` を `captionTimeline.ts` へ純関数として切り出す（0.1 秒量子化・負値と非有限値は 0）。表示と適用で同じ値を使う。
  - `CaptionSection` に任意 prop `isExporting` を追加。`isExporting === false` のときだけ ref へ最新値を書き込み、`true` の間は ref の値を表示する。**表示項目は消さず、エクスポート開始直前の値を維持**する。
  - `TurtleVideo` から `isExporting={isProcessing}`（`useUIStore` の `isProcessing`）を渡す。
- **なぜ ref か**: `isProcessing` は完了・中断・失敗のすべての経路で `false` へ戻る（export callback / `stopExport` / エラー経路）ため、**復帰処理を個別に書かなくても自動でライブ更新へ戻る**。追加の state や effect を持たないので、凍結解除の取りこぼしが構造的に起きない。
- **注意**:
  - 凍結するのは**この整列表示だけ**。タイミング打ち（`stampNow`）、キャプション追加時の開始位置、`CaptionItem` / `CaptionBulkAddModal` へ渡す `currentTime` は従来どおりライブ値を使う（エクスポート中はそもそも操作しないが、prop を一括で凍結すると通常操作に波及する）。
  - `useEffect` の依存にある `shiftAlignmentTarget` も凍結値になるため、エクスポート中は `shiftAlignmentFeedback` の不要なクリアが走らない（意図どおり）。
  - `isExporting` は任意 prop（既定 `false`）。既存テストや他の呼び出し元へ影響しない。
- **テスト**: 凍結・非消失・終了後の復帰・通常プレビュー時の更新・一括移動機能の維持を `captionStyleControls.test.tsx` で網羅。修正を戻すと 3 件が落ちることを確認済み（回帰検知が効く）。

### 13-150. 設定アコーディオン見出しのカード化と「（開いて設定）」表示の全体統一（Issue #214）

- **ファイル**: `src/components/common/SettingsAccordionHeader.tsx`（新規）, `src/components/media/ClipItem.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/test/settingsAccordionHeader.test.tsx`
- **問題**: ナレーションのトリミング設定・BGM のトリミング/フェード設定・クリップの調整/音量フェード設定は「矢印 + テキスト」だけの素の開閉ボタンで、閉じた状態では設定項目だと気付きにくかった。一方でキャプションの「スタイル/フェード一括設定」「文字の縁・色」だけが枠付きカード + 「（開いて設定）」の段階開示になっており、アプリ内で見た目のルールが割れていた。
- **対策**:
  - 共通コンポーネント `SettingsAccordionHeader`（`React.memo`）を新設し、キャプション側の既存デザインを唯一の実装として抽出する。見出しは `w-full` のボタンで、左に任意アイコン + 設定名、閉じているときだけ `（開いて設定）`（`aria-hidden`）、右に `ChevronDown`/`ChevronRight` を出す。
  - 呼び出し側は `rounded-lg border border-gray-700/70 bg-gray-900/30` のカード枠で「見出し + 展開部」を包み、展開部には `border-t border-gray-700/60` を付けて見出しと本文を仕切る。展開部には `controlsId` と同じ `id` を必ず付与する（`aria-controls` の解決先）。
  - 対象は 8 箇所: ナレーション トリミング設定 / BGM トリミング設定・フェード設定 / クリップ 位置・サイズ・回転・ぼかし調整・音量(フェード)設定 / キャプション スタイル・フェード一括設定・文字の縁・色 / キャプション個別設定モーダルの文字の縁・色。既存の 3 箇所は共通コンポーネントへ差し替え、実装の重複を解消した。
  - **並び順**: BGM は「音量設定 → トリミング設定 → フェード設定」、ナレーションは「音量設定 → トリミング設定」に統一する（ユーザー指摘により音量を先頭へ移動）。音量は常時表示の 1 行コントロール、トリミング/フェードは折りたたみカードなので、よく触る音量を上に置く。
- **注意**:
  - **表示のみの変更**であり、開閉 state の持ち方（`openTrimMap` / `openFadeMap` / `v.isTransformOpen` / `isSettingsOpen` / `showStyleSettings` 等）と設定値の保存動作は一切変えていない。今後の変更でも state を共通コンポーネント側へ引き上げないこと（クリップ単位の Map 管理や store 由来の値が混在しているため）。
  - `disabled`（ロック中）は `disabled:hover:` を明示的に打ち消しており、ロック中に見出しがホバーで白くならない。ロック挙動を変えるときはここも合わせる。
  - `controlsId` はクリップ単位のアコーディオンでは必ず `clip.id` / `v.id` を含めて一意にする。同一 id が複数出ると `aria-controls` が壊れる。
  - 新しいアコーディオンを追加するときは素の `<button>` + Chevron を書かず、必ず本コンポーネントを使う。
- **テスト**: `settingsAccordionHeader.test.tsx` で「閉じているときだけ（開いて設定）が出る」「`aria-expanded` が開閉に追従する」「見出し全体のクリックで開閉が通知される」「`disabled` 時は発火しない」を共通コンポーネント単体で、加えて BGM（トリミング/フェード）とナレーション（トリミング）の実利用箇所で `aria-controls` の解決先が実在することまで検証する。

### 13-151. キャプションとは別管理の動画タイトル（Issue #211）

- **ファイル**: `src/types/index.ts`, `src/utils/videoTitle.ts`（新規）, `src/stores/captionStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/turtle-video/previewCacheContract.ts`, `src/components/turtle-video/usePreviewEngine.ts`（契約シグネチャのみ）, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/components/sections/VideoTitleSettingsPanel.tsx`（新規）, `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/constants/sectionHelp.ts`, `src/test/videoTitle.test.ts`, `src/test/videoTitleDraw.test.ts`, `src/test/videoTitleSettingsPanel.test.tsx`, `src/test/stores/captionStore.test.ts`
- **要件**: 動画タイトルを通常キャプションとは**別データ**として持つ。UI はキャプションカテゴリ先頭付近のアコーディオンで**初期状態は閉じる**。既定は中央・通常キャプションより大きい文字。表示開始/終了時間、フォント、文字色、背景、位置、サイズを調整でき、キャプション一覧や時分割カードとは混在させない。
- **データ設計**:
  - `VideoTitleSettings` は `Caption[]` とは独立した**単一オブジェクト**で `captionStore.title` に置く。`captions` 配列には一切入れない（`addCaption` / `replaceCaptions` / `shiftCaptions` / `clearAllCaptions` はタイトルに触らない）。
  - **サイズ・字体・縁幅はキャプションと完全に同じ体系**にする（プリセット `CaptionSize` + `fontSizeCustom`、縁幅は `captionStyle.ts` の clamp を再利用）。タイトル専用の数値レンジを作らないこと。既定は `xlarge`(148px) で medium(80px) より大きいことをテストで固定している。
  - **既定値**: 表示は 0〜4 秒、**開始フェード OFF / 終了フェード ON 1 秒**（頭からフル表示し、終わりだけなじませる）。背景の帯は OFF、角丸は 16px @1080p。
  - setter は `updateTitle`（部分更新・数値クランプ）/ `setTitleRange`（開始終了の逆転防止 + `totalDuration` 収め）/ `resetTitle` の 3 本のみ。フィールドごとの setter は作らない（項目が多く増えるため）。
- **リアルタイム反映（重要な落とし穴）**: 描画自体は `videoTitleRef` から読むが、**`videoTitle` を「値」としてもエンジンへ渡し、`renderFrame` の `useCallback` 依存に入れる**こと。ref だけだと再レンダーが起きず、**停止中のプレビューへ編集が反映されない**（キャプションが `captions` / `captionSettings` を値でも受け取っているのと同じ理由）。standard / apple-safari の両方で必要。回帰は `videoTitleLivePreview.test.tsx` が検知する（依存から外すと両フレーバーで落ちる）。
  - このテストを書くときは **videoTitle 以外の依存をすべて同一参照に固定**すること。`captions: []` のように毎回新しい配列を渡すと renderFrame が常に作り直され、依存を外しても素通りするザルなテストになる。
- **描画（preview = export の担保）**:
  - `utils/videoTitle.ts` の `drawVideoTitleFrame(ctx, title, timeSec)` が**唯一の描画実装**で、standard / apple-safari **両フレーバーのエンジンが同じ関数を呼ぶ**。export は preview の `drawFrame` を再利用しているため、この 1 関数で「エクスポート結果がプレビューと一致する」が構造的に成立する。**フレーバー側に描画ロジックをコピーしないこと**。
  - キャプションと同じ 1080p 基準スケール（短辺 / 1080 で按分。詳細は 13-160）。サイズ・縁幅・余白・ぼかしすべてに掛ける。
  - 文字は `createCaptionGlyphCanvas` で stroke+fill を 1 枚に不透明合成してから単一 `globalAlpha` で転写（フェード時に輪郭だけ残る現象の回避。13-131 と同じ理由）。
  - **キャプションの後**（＝最前面）に描く。複数行は中央揃えで同時に全行を積み、**時分割はしない**（キャプションとの機能差別化）。
  - 背景の帯は任意。`backgroundOpacity === 0` では何も打たない。角丸（`backgroundRadius`）指定時は `roundRect`、0 のときは従来どおり `fillRect`。**角丸半径も 1080p 基準でスケール**し、帯の短辺の半分でクランプする。`roundRect` 未対応環境では角丸なしへフォールバックする。
  - 主タイトルとサブタイトルの背景帯は `VideoTitleSettings` の共通設定だけで管理する。両方ある場合は各行のグリフ実測幅の最大値と両ブロックの合計高さから**1 枚だけ**帯を先に描き、文字描画時は個別の帯を抑止する。片方だけのときも共通設定を使う。旧保存データの `subtitle.background*` は正規化時に除去し、復元後の主・サブの文字スタイルには混ぜない。
- **保存経路（4 箇所すべて更新が必須）**:
  1. `indexedDB.ts`: `SerializedVideoTitleSettings` + `ProjectData.videoTitle?`（**任意**。旧データは undefined）
  2. `projectStore.ts`: 手動/自動の**両方**の save で `videoTitle: useCaptionStore.getState().title` を書く。呼び出し側の位置引数を増やさず、`bgmAutoAdjustToTimeline` / `aspectRatio` / `projectPoster*` と同じ「保存時にストアから直接読む」方式を踏襲した。load では `normalizeVideoTitleSettings(data.videoTitle)` で既定値へフォールバック。
  3. `useAutoSave.ts`: 変更検知ハッシュへ `JSON.stringify(videoTitle)` を追加（入れないとタイトル変更が自動保存されない）。
  4. `androidPreviewCache.ts` + `previewCacheContract.ts`: キャッシュキーへ全フィールドを含める（**入れないと Android でタイトル変更がプレビューへ反映されない**＝焼き込み済み動画が再利用されてしまう）。
- **「中身なし」判定の拡張**: `projectStore.saveProjectAuto` と `useAutoSave.performAutoSave` の空プロジェクト早期 return に `videoTitle.text.trim()` を追加した。タイトルだけ入力した状態でも保存されるようにするため。片方だけ直すと「ハッシュは変わるが保存されない」不整合になるので**必ず両方**直す。
- **凍結レガシーとの関係**: `PreviewRuntime` の型は `typeof usePreviewEngine`（= 凍結済み `src/components/turtle-video/usePreviewEngine.ts`）を参照しているため、契約を通すには**その凍結ファイルの `UsePreviewEngineParams` にもフィールドを追加**する必要がある。追加するのは型シグネチャだけで、凍結実装の描画は変更しない（コメントで明示済み）。フレーバーへ新しい ref を渡すときは毎回この 3 ファイル（契約 + standard + apple-safari）が揃っているか確認する。
- **注意**:
  - apple-safari は拡張フォント（standard 限定）を持たないが、`drawVideoTitleFrame` は `resolveCaptionFontFamily()` を通すため未知値は sans-serif へフォールバックする（13-103 と同じ扱い）。iOS で描画不能にはならない。
  - 位置カスタム（XY %）は standard 限定 UI だが、**描画は両フレーバー共通**。iOS で開いた既存プロジェクトのカスタム位置も正しく描かれる。
  - `restoreFromSave` の第 4 引数 `title` は任意。省略呼び出し（旧テスト・旧コード）でも既定値になるので後方互換。
- **UI 構成（既存との統一を優先）**: `タイトル文字 → 開始/終了 → プレビュー位置を反映 → スタイル設定（アコーディオン）→ フェード → リセット`。
  - 開始/終了は **`CaptionItem` と同じ操作感**（スライダー + 数値入力 + `MapPin` の「プレビュー位置を反映: [開始][終了]」）。スライダー上限は `totalDuration || 60`、反映可否も `Math.round(currentTime*10)/10` で同じ判定にする。
  - 見た目（サイズ/字体/位置/縁・色/背景の帯）は**「スタイル設定」アコーディオンへ集約**し、`SettingsAccordionHeader` を使った入れ子アコーディオンにする（13-150 の統一ルールに従う）。初期状態は閉じる。
  - **サイズと字体の UI は共通コンポーネントへ 1 本化**した: `common/CaptionFontSizeField.tsx`（小/中/大/特大 + カスタム数値）と `common/CaptionFontStyleField.tsx`（固定ボタン + 「その他▾」+ PC の全フォント読み込み）。キャプションの一括設定とタイトルの両方がこれを使う。**片方だけ独自実装に戻さないこと**（見た目が割れる）。
  - 端末フォント（Local Font Access API）の一覧は `CaptionSection` が state を持ち、キャプションとタイトルへ props で配る。**1 回の読み込みで両方に反映**される。
  - 同一画面に 2 つ並ぶため、共通コンポーネントは `idPrefix`（`caption` / `video-title`）で input/select の id を一意化する。
  - 背景の帯には角丸（`backgroundRadius`）もスライダー + 数値で用意する。ラベルはキャプション側と区別するため「**タイトル背景の帯**」とする。
  - 背景帯の UI は主・サブの各文字スタイルアコーディオンの外に1箇所だけ置き、両方を囲むことと長い方の幅に合わせることを説明する。
  - 一括設定のアコーディオン名は「**キャプション スタイル/フェードの一括設定**」（タイトル側の「スタイル設定」と取り違えないようにするため）。
  - 既定の縁幅はキャプション 4px / タイトル 5px（タイトルは文字が大きいぶん太くする）。
  - **入れ子アコーディオンのテストでは見出し名の正規表現に `^` を付ける**こと。`/タイトル/` は「タイトル」「タイトル設定をリセット」の両方に当たるため `getByRole` が曖昧エラーになる。
- **一括シフト UI（Issue #216 の後継）**: 「現在位置に先頭を合わせる」ボタンの文言に**時刻を含めない**。含めると再生中・エクスポート中に 0.1 秒ごとに文字が変わってチラつき、ボタン幅も大きく必要になる。時刻は下の `aria-live` 説明文だけで伝える（凍結ロジック自体は 13-149 のまま維持し、テストも説明文側で検証する）。ブロック全体は「キャプションカードをまとめて移動」の見出し付き枠で囲み、カード移動機能であることを示す。
- **テスト**: `videoTitle.test.ts`（既定値・clamp・時間正規化・フェード按分・旧データ補完）、`videoTitleDraw.test.ts`（**720p/1080p でフレーム内比率が一致すること**＝WYSIWYG、非表示条件、複数行、背景帯、単一 alpha 転写）、`videoTitleSettingsPanel.test.tsx`（先頭配置・初期は閉・キャプション setter を呼ばない・ロック）、`captionStore.test.ts`（キャプション操作でタイトルが変わらない相互独立性）。

### 13-152. プロジェクトサムネイル設定の段階的開示

- **ファイル**: `src/components/sections/PreviewSection.tsx`, `src/test/previewSectionActionButtons.test.tsx`
- **問題**: プロジェクト全体のサムネイル設定は利用頻度が低い一方、プレビュー直下で説明文・画像・操作ボタンを常時表示していたため、主要な再生・書き出し操作より画面上の存在感が強くなっていた。
- **対策**:
  - `SettingsAccordionHeader` を使った初期状態が閉じた「動画出力オプション」へ格納し、出力内容・キャプション形式と同じアコーディオンに統合する。
  - 展開後の「サムネイル設定」見出し横へ、現在のモード（自動 / 手動）と設定時刻を表示する。
  - MP4 への反映方法を説明する長文は削除し、展開部にはサムネイル画像と既存の設定操作だけを残す。
- **注意**: `projectPosterMode` / `projectPosterTimelineTime` / `projectPosterDataUrl` の保存契約、手動設定・自動復帰コールバック、export への cover art / 先頭キーフレーム反映には手を加えない。生成済み `exportUrl` がある間は、生成物と設定の不一致を防ぐためサムネイル操作もロックする。
- **テスト**: `previewSectionActionButtons.test.tsx` で初期閉状態、統合後にサムネイルと出力内容が同時に表示されること、自動/手動と時刻、手動設定操作、自動設定へ戻す操作、生成済み時のロックを確認する。

### 13-153. 動画エクスポートは VideoEncoder backpressure 中だけ壁時計と video を同時停止する

- **ファイル**: `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/test/standardPreviewEngine.test.tsx`
- **実測した問題**:
  - HD/30fps・39.64秒（画像4秒 + 動画35.64秒）の出力で、映像内容だけが約24秒で素材末尾へ到達し、以降は黒画面、音声とMP4のCFR timestampは39.64秒まで正常だった。
  - rAFは約60fps、Canvas描画と`VideoEncoder.encode()`呼び出し自体も軽い一方、完了直前の`videoEncoder.encodeQueueSize`はHARD上限90に対して89だった。
  - エンコーダーの実消化が30fpsを下回ると、直接Canvas経路はキュー上限で新規投入だけを止めるが、壁時計タイムラインと`<video>`は実時間で進み続けていた。タイムライン終端時に未投入だった約15秒分を、既に素材末尾へ到達した黒いCanvasで補完したため、コンテナ時刻だけ正常な早送り+黒画面になった。
  - 直接Canvas経路の完了後補完は`tailFilledFrames`を加算していなかったため、実際には大量補完していても`tailFilledFrames: 0`と誤診されていた。
- **対策**:
  - キューがHARD上限へ達した場合、SOFT上限までdrainする間だけ`onVideoEncoderBackpressureChange(true)`を通知する。
  - preview engineは通知中、共有`<video>`をpauseし、rAFは維持したままタイムライン更新とCanvas描画を止める。drain完了時は待機時間を`startTimeRef`へ加算して壁時計の原点を繰り下げ、連続したタイムライン位置から既存の動画再生経路で再開する。
  - 通知は動画を含むstandard exportだけに限定する。画像のみexportの既存フレーム駆動ペーシング、apple-safari flavor、通常previewには波及させない。
  - 直接Canvas経路でも完了要求後に投入した枚数を`tailFilledFrames`へ加算し、同じ誤診を防ぐ。
- **既往対策との違い**:
  - 動画export全体を投入枚数駆動へ変えない。通常時は既存の壁時計+native video再生を維持し、エンコーダーが実際に飽和した区間だけ両方を同時停止する。
  - `video.currentTime`を毎フレーム巻き戻す方式ではないため、`needsCorrection`による連続seek・再バッファの悪循環を作らない。
- **実機成功確認（2026-07-27）**:
  - Windows 11 / Edge 150 / HD 30fps / 画像4秒+動画35.64秒（総尺39.64秒）の元再現プロジェクトで再エクスポートし、ユーザーから「完全に対応できた」と確認済み。
  - 自動テスト950件、lintエラー0、TypeScript + Vite本番ビルド成功も確認済み。
- **詳細な経緯**:
  - 失敗した3方式、診断上の誤読、成功理由、今後の不変条件、再発時の診断順序は [export-video-backpressure-postmortem-2026-07-27.md](export-video-backpressure-postmortem-2026-07-27.md) を参照。
- **注意**:
  - backpressure時にエンコーダーだけを待たせる実装へ戻さない。CFRの枚数・timestampが正常でも、各スロットへ描かれた映像内容だけが先行する。
  - pause解除時に待機時間を`startTimeRef`から除外しないと、再開直後にタイムラインが待機秒数ぶんジャンプする。
  - rAF自体は止めない。停止・中断・セッション世代変更へ応答できる状態を維持する。

### 13-154. タイミング打ちの移動操作はモバイルで専用1行グリッドへ固定する

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/test/captionStampSilenceNav.test.tsx`
- **問題**: タイミング打ちバーのモード切替と「無音区間：前へ / -1s / 再生 / +1s / 無音区間：次へ」を同じ`flex-wrap`へ個別配置していたため、スマートフォンの横幅では「次へ」だけが次行へ落ち、前後移動の対応関係が崩れていた。
- **対策**:
  - モバイルでは5操作を`grid-cols-[minmax(0,1fr)_auto_auto_auto_minmax(0,1fr)]`の専用行へまとめ、左右の無音区間移動を可変幅、中央3操作を内容幅として必ず1行に収める。
  - モバイルの可視ラベルは二重Chevron付きの「前」「次」へ短縮し、`aria-label`は「無音区間：前へ / 次へ」のまま維持する。`md`以上では従来の完全なラベルとflex配置へ戻す。
  - 専用行は`basis-full`でモード切替から分離する。個別ボタンを親の`flex-wrap`へ戻さない。
- **テスト**: `captionStampSilenceNav.test.tsx`で、5操作が同じ専用コンテナ内にあり、モバイル用固定5列グリッドを持つことを検証する。既存の順序・移動方向・無効化・±1秒操作も維持する。

### 13-155. プロジェクトサムネイルは生成時の動画形式を保存し、比率不一致を自動へ戻す（Issue #212）

- **ファイル**: `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **データ契約**:
  - `projectPosterAspectRatio: 'landscape' | 'portrait'` をポスター生成時に更新し、手動/自動保存の両方・読込結果・`restoreFromSave`・自動保存ハッシュへ通す。
  - 旧保存データで向きが未定義の場合は、保存されているプロジェクトの `aspectRatio` と同じ向きとして補完する。
- **向き変更時**:
  - `ClipsSection` から直接 `canvasStore.setAspectRatio` を呼ばず、`TurtleVideo` の統合ハンドラを通す。
  - 手動ポスターの生成時向きと変更後の向きが異なる場合は、即座に `auto` へ戻して画像をクリアし、トーストで理由を通知する。
  - 自動モードも古い比率の画像を残さず、新しい Canvas 寸法で先頭付近（約0.2秒）を再描画・再取得する。
  - 2段の `requestAnimationFrame` キャプチャは世代番号で保護し、向きの連打・全クリア・プロジェクト読込後に古いキャプチャ結果を反映しない。
- **読込時**:
  - 保存された手動ポスター向きとプロジェクト向きが不一致なら、読込結果を `auto`・画像なしへ正規化する。UI 操作を経由しない不整合データも残さない。
  - 自動ポスター画像も保存向きが不一致なら破棄し、復元後の自動取得対象とする。
- **UI**:
  - ポスター枠は横 `16:9` / 縦 `9:16` を生成時向きから切り替える。画像だけ `object-contain` にして横長の固定枠へ押し込まない。
  - 見出しの「自動／手動」表示は常時維持し、形式変更による自動復帰が閉じた状態でも分かるようにする。
  - ミニ画面は `projectPosterDataUrl` があれば自動/手動とも表示する（13-167）。画像が無いときだけ「未表示」。
- **テスト**: `mediaStore.test.ts`（不一致リセット・一致時維持・自動再取得待ち）、`projectStoreSave.test.ts`（縦手動ポスターの保存復元・不整合読込）、`previewSectionActionButtons.test.tsx`（9:16枠）、`clipsSectionPicker.test.tsx`（向き変更コールバック）で回帰を検知する。

### 13-167. 自動プロジェクトポスターは先頭付近の内容変更に追従する

- **ファイル**: `src/utils/media.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/PreviewSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/media.test.ts`, `src/test/previewSectionActionButtons.test.tsx`
- **問題**:
  - プロジェクト全体サムネイルが「自動」でも、キャプチャ済み `projectPosterDataUrl` が固定のままだった。
  - 画像追加・並び替えで先頭付近の映像が変わっても、UI と export（cover art / 先頭キーフレーム）が以前の先頭フレームを使い続けた。
- **対策**:
  - 純ロジック `buildAutoProjectPosterContentKey()` で並び・尺・トリム・見た目調整・アスペクト比の指紋を作る。
  - `projectPosterMode === 'auto'` のとき、指紋が変わったら約 150ms 後にタイムライン先頭付近（約 0.2 秒）を再描画・再キャプチャする。
  - 再生中・書き出し中は再キャプチャを保留し、停止後に同じ指紋差分で再試行する。
  - キャプチャ中はプレビュー再生位置を恒久的に動かさない（一時描画後に元時刻へ戻す）。
  - 手動モードは触らない。ミニ画面は dataUrl があるとき自動/手動とも表示する。
- **注意**:
  - 音量・ミュート・フェードなど見た目に無関係な更新では指紋を変えない（無駄な再キャプチャ防止）。
  - 世代番号 `projectPosterCaptureGenerationRef` で向き変更・全クリア・読込・手動再設定とのレースを破棄する。
  - 動画メタデータ未確定で duration=0 の間は総尺が伸びた時点で再度指紋が変わるため、確定後に取り直される。
  - **13-168 で「rAF 2 回だけで撮る」実装は撤去済み**。黒サムネの原因になった。

### 13-168. 自動ポスターのキャプチャはシーク完了待ち＋黒フレーム検証を必ず通す

- **ファイル**: `src/utils/media.ts`, `src/utils/index.ts`, `src/components/TurtleVideo.tsx`, `src/test/media.test.ts`
- **問題**（13-167 の退行。「自動だと黒画像、手動なら正常」）:
  - **原因1: シーク完了を待っていなかった**。13-167 の再キャプチャは `renderFrame(autoTime)` の後 rAF 1 回（約16ms）でキャプチャしていた。
    `renderFrame` は video 要素へ `currentTime = targetTime` を"要求"するだけで、シーク完了は非同期（数十〜数百ms）。
    preview engine の描画条件は `readyState >= 2 && !seeking`（`usePreviewEngine.ts` の `canDrawVideo` / 要素描画分岐）なので、
    **シーク中は描画がスキップされ、直前に黒クリアされた canvas をそのまま撮っていた**。
  - **原因2: 自動位置が先頭強制黒クリア帯に入りうる**。`usePreviewEngine.ts` の
    `shouldForceStartClear = isNearTimelineStart(time <= 0.05) && (!isActivePlaying && !isPlayingRef.current)` は
    `holdFrame` を上書きして必ず黒クリアする。`computeAutoProjectPosterTimelineTime()` は総尺が短いと 0.05 以下を返すため、
    **キャプチャ対象時刻がクリア帯に入り確実に黒**になっていた。
  - 手動設定が常に成功するのは「ユーザーが既に見ている＝シーク完了済み・描画済み」フレームを撮るだけでシーク待ちが不要なため。
- **対策**:
  - `resolveAutoProjectPosterCaptureTime()`（純ロジック）: 表示上の自動時刻が `PREVIEW_START_CLEAR_ZONE_SEC`(=0.05) 以下なら、
    キャプチャ時刻だけクリア帯の外（+0.01）へ押し出す。総尺は越えない。**表示用の `computeAutoProjectPosterTimelineTime()` は変更しない**。
  - `isRgbaBufferEffectivelyBlank()`（純ロジック）/ `isCanvasEffectivelyBlank()`: 32x32 へ縮小して輝度を走査し黒フレームを検知。
    しきい値 `BLANK_FRAME_LUMINANCE_THRESHOLD`(=12) は低めにして意図的な暗所を弾かない。
    **alpha=0 のみ（＝ラスタライズされていない）は判定不能として false**（jsdom で全 canvas が黒扱いになるのを防ぐ）。
  - キャプチャ手順を「初期遅延 150ms → `renderFrame` → **アクティブ要素が描画可能になるまでポーリング待ち（最大2.5秒）** →
    rAF 2 回 → 黒検証 → 黒なら最大3回撮り直し」へ変更。
  - **全試行で黒だった場合は既存画像を維持して黒で上書きしない**（`logWarn` を残す）。
  - 自動追従 effect と「自動設定に戻す」ボタン（`handleResetProjectPosterToAuto`）の**両方**に同じ待ち＋検証を適用。
- **注意**:
  - `resolveActivePosterMediaElement()` は並び替え直後を考慮し、id ではなく **`mediaTimelineRanges` から時刻で**アクティブ要素を解決する。
  - `isPosterMediaElementDrawable()` の条件は preview engine の `canDrawVideo` と揃える。片方だけ変えない。
  - 待ちループ・rAF は effect cleanup で必ず解除し、世代番号と `disposed` の二重ガードでレースを破棄する。
  - 黒判定は「上書きを見送る」保守的な用途にのみ使う。黒判定を根拠に再生や export の挙動を変えない。

### 13-169. export の負荷軽減は「駆動方式」ではなく VideoEncoder の configure 交渉で行う

- **ファイル**: `src/utils/videoEncoderConfig.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/videoEncoderConfig.test.ts`
- **背景**: 現行の export 方式（壁時計 dilation + native 連続再生 + backpressure + 末尾補完）は
  **ユーザー実機で「今までで一番良い」と確認済み**。途中で詰まっても復帰して正常な動画が出る点が評価されている。
  一方で「重くなりすぎると復帰しきれない」ため、**リカバリ機構を弱めずに素の負荷を下げる**必要があった。
- **なぜ configure なのか**: 従来 `videoEncoder.configure()` は `codec/width/height/bitrate/framerate` の
  最小構成のみで、`hardwareAcceleration` も `latencyMode` も未指定だった（＝ブラウザ既定任せ）。
  ここは**フレーム供給のタイミングに一切関与しない**ため、13-166 / 13-153 の不変条件を壊さずに効かせられる唯一の余地。
- **対策**:
  - `resolveVideoEncoderConfig()` が `VideoEncoder.isConfigSupported()` で候補を順に検証し、最初に通ったものを採用する。
  - 候補順: `prefer-hardware`（GPU/専用エンコーダ優先 + `avc:{format:'avc'}`）→ `no-preference` → **baseline**。
  - **baseline は現行と完全に同一**。未対応環境・`isConfigSupported` 非搭載・例外発生のいずれでも baseline へ落ちるので挙動不変。
  - `configure()` が交渉済み設定を弾いた場合も try/catch で baseline を再投入する（二重の砦）。
  - 採用結果は `variant` / `negotiated` としてログに残し、実機で効いたか診断できるようにする。
- **効果の考え方**: `prefer-hardware` が通れば H.264 エンコードが専用エンコーダに載り CPU 負荷が下がる。
  これは**フレーム投入のタイミングを一切変えない**（同じ枚数を同じ順序で投げ、消化が速くなるだけ）。
- **⚠ `latencyMode:'quality'` は採用しない（検討したが却下。戻さないこと）**:
  - 「内部バッファリングで負荷スパイクを吸収できる」という発想は一見正しいが、**このプロジェクトでは危険**。
  - backpressure（13-153 / postmortem 2026-07-27）は **`encodeQueueSize` を唯一のトリガー**として
    壁時計タイムラインと `<video>` を同時停止する。これが「3つの時計を同じ区間だけ止める」成功の核心。
  - `latencyMode:'quality'` はエンコーダに出力を溜め込む自由を与えるため、**`encodeQueueSize` が実消化を
    反映しなくなる恐れ**がある → backpressure の検知遅れ → **「映像内容だけ遅れて後半が黒」**（2026-07-27 実機再現症状）の再発条件。
  - **13-116 が既に**「`output` callback 完了待ちは **H.264 の内部バッファリングで停止し得る**ため使わない」と警告済み。
    内部バッファリングはこのプロジェクトで一度否定された挙動であり、名前を変えて再導入しない。
  - 回帰テスト `videoEncoderConfig.test.ts` に「どの候補でも `latencyMode` を指定しない」を固定。
- **注意（最重要）**:
  - **駆動方式には絶対に触れない**。壁時計 dilation・`playbackRate=1`・連続 seek 禁止・backpressure・末尾補完はそのまま。
    「重いから」を理由に seek 駆動やフレーム投入駆動へ戻さない（13-166 / 13-153 / postmortem 2026-07-27 の教訓）。
  - `VIDEO_ENCODE_QUEUE_SOFT_LIMIT`(30) / `HARD_LIMIT`(90) は**触っていない**。ここを緩めると
    メモリ枯渇によるハングが再発しうる。リカバリ性はユーザーが最も評価している点なので弱めない。
  - bitrate（`computeExportVideoBitrate`: 1080p で 12Mbps）も**変えていない**。画質は現状維持。
  - 変更は standard に閉じる。apple-safari も同じ最小 configure だが、**別途実機検証してから**適用する。
- **対象プラットフォーム**（`resolveAppFlavor`: `isIosSafari ? 'apple-safari' : 'standard'`）:
  - **PC（Windows/Mac Chrome・Edge）と Android は standard** → 今回の変更対象。
    Android も SoC のハードウェア H.264 エンコーダを持つため `prefer-hardware` は有効になりうる（PC 専用の話ではない）。
  - **iPhone / iPad Safari は apple-safari** → 今回は未変更。iOS は VideoToolbox が既定でハードウェア寄りに動くため
    元々の効き幅が小さい可能性があり、実機検証なしに触らない（13-166 の「根拠なく apple-safari へコピーしない」に従う）。
- **未検証**: 実機での速度改善幅は未計測。ログの `variant` が `prefer-hardware` になるかがまず確認点。
  Android 実機でも同様に確認する。

### 13-156. カードとは独立した範囲指定ウォーターマーク（Issue #210）

- **ファイル**: `src/types/index.ts`, `src/stores/overlayStore.ts`, `src/utils/watermarkOverlay.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/hooks/usePreventUnload.ts`, `src/components/sections/OverlaySection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/turtle-video/previewCacheContract.ts`, `src/components/turtle-video/usePreviewEngine.ts`（契約シグネチャのみ）, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, 関連テスト
- **データ契約**:
  - `WatermarkOverlay` は `MediaItem[]` へ入れず、`overlayStore.watermark` に 1 件だけ保持する。開始・終了はプロジェクト時間であり、カード境界やトランジションの有無に依存しない。
  - `enabled=false` は描画だけを止め、画像 `File` / Object URL と位置・倍率・透過度・回転・マスク形状/サイズ・周辺ぼかしを保持する。画像の削除とは区別する。
  - 数値は `normalizeWatermarkOverlay()` / `normalizeWatermarkRange()` でクランプする。位置 0〜100%、自然画像サイズ基準の倍率 0.1〜3 倍、不透明度 0〜1、回転 -180〜180°、マスクサイズ 5〜100%、周辺ぼかし 0〜40px @1080p。
  - 既定は X/Y 50%（中央）、倍率 1、透過なし（opacity 1）、回転 0°、四角マスク 100%、周辺ぼかし 0。各見た目項目は UI の `RotateCcw` から個別に戻せる。
- **描画契約（preview = export）**:
  - `drawWatermarkOverlayFrame()` が唯一の描画実装。standard / apple-safari の両 flavor が同じ関数を呼ぶ。export は preview の `drawFrame` を再利用するため WYSIWYG が構造的に成立する。
  - **改訂（13-242）**: 重ね順は 映像 → ウォーターマーク → キャプション。キャプション・タイトルの後に描く旧契約は廃止。
  - 円形は中央 cover、角丸は短辺比率の角丸、周辺ぼかしはパディング付き一時 Canvas のマスク alpha を blur して `destination-in` 合成する。`maskSize` でマスク境界を画像外周より内側へ縮められるため、外周へ当たらず自然なフェザーを作れる。処理済み Canvas は画像と設定キーで 1 件キャッシュし、毎フレームの再生成を避ける。
  - `watermarkOverlay` は ref だけでなく値としてもエンジンへ渡し、`renderFrame` の依存に含める。停止中に設定を変えた際の再描画を維持する。
- **保存・メモリ管理**:
  - `ProjectData.watermarkOverlay?` は旧データ互換の任意フィールド。Object URL は保存せず、ファイル名・MIME・`ArrayBuffer` と全調整値を保存する。
  - 画像の置換・削除・復元・全クリアでは必ず古い Object URL を解放する。手動/自動保存、自動保存ハッシュ、「中身なし」判定、離脱防止を同時に更新する。
  - Android preview cache は現在無効だが、将来の再有効化に備えてキャッシュキーへ画像メタデータと全調整値を含める。
- **UI / テスト**:
  - `OverlaySection` は独立カテゴリーにせず、`ClipsSection.watermarkPanel` として「動画・画像」のカード一覧先頭へ置く。初期状態は閉じ、アイコンなしの「ウォーターマーク」文字見出しだけを表示する。
  - PNG / JPEG / WebP の選択、表示切替、開始・終了、位置 XY、倍率、透過度、回転、マスク形状/サイズ、周辺ぼかしを提供する。数値項目は `SwipeProtectedSlider` + 数値入力を同期し、「プレビュー位置を反映」は他カードと同じ UI を使う。
  - 位置の簡単設定は `左下 → 右下 → 中央 → 左上 → 右上` の順。通常の四隅は左右 `9/91%`、上下 `15/85%` を基準とする。`resolveWatermarkPresetPosition()` は自然画像サイズ、倍率、マスクサイズ、回転後のバウンディングボックス、周辺ぼかしも確認し、大きな画像だけ可視領域の 87.5% 以上が残る位置まで中央側へ補正する。
  - 数値項目は縦長化を避け、`ラベル + リセット / スライダー / 数値入力` の 1 行グリッドにする。リセットはラベル直後へ統一し、既定値でも無効化せず `text-gray-200` で見える状態を保つ。ラベル列は最長ラベルが収まる幅（狭幅 5rem / `sm` 以上 5.75rem）、数値入力は表示値と単位が収まる幅（狭幅 5rem / `sm` 以上 5.5rem）に抑え、残りをスライダーの操作幅へ割り当てる。簡単設定の区切り線はボタン群の下へ置く。
  - `watermarkOverlay.test.ts`, `overlayStore.test.ts`, `overlaySection.test.tsx`, `projectStoreSave.test.ts` で時間範囲、描画条件、Object URL 解放、UI、保存復元、旧データ補完を固定する。

### 13-157. AIナレーション原稿から個別編集可能な通常キャプションカードを生成（Issue #213）

> **13-360・13-361 で置き換え済み**: 文字数比の配分と近くの無音への吸着（`buildNarrationCaptionPlan` / `snapNarrationCaptionPlanToSilences`）は廃止した。0.3 秒の基準・前後 0.1 秒の余韻・波形解析の共有は引き継いでいる。

- **ファイル**: `src/utils/narrationCaptionPlan.ts`, `src/hooks/useNarrationWaveform.ts`, `src/utils/audioWaveform.ts`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/test/narrationCaptionPlan.test.ts`, `src/test/useNarrationWaveform.test.tsx`, `src/test/narrationSectionOfflineMode.test.tsx`
- **設計判断**:
  - 既存の時分割キャプションは、1カード内の改行行を文字数比で順次表示する方式で、各行の開始・終了を個別編集できない。Issue #213 は生成後の文字列と開始・終了を区間ごとに微調整するため、**通常キャプションカードを複数生成**する。
  - 原稿の単一ソースは `NarrationClip.aiScript` のまま保持する。キャプション生成用には空白だけを正規化し、原稿自体は変更しない。
- **分割・時間配分**:
  - 改行のない長文も句点・読点等の自然な区切りを優先し、既定20文字程度で分割する。短すぎる末尾は前区間へ統合する。
  - ナレーションの設定尺ではなく `resolveEffectiveAudioClipPlayback()` の実効再生区間を使い、動画終端で切れる音声へキャプションだけがはみ出さないようにする。
  - まず各カードを文字数比で全実効区間へ隙間・重複なく配分する。短い音声では最小0.6秒を下回る細分化を結合する。この結果が波形解析に依存しない必須フォールバックとなる。
  - standard版では対象ナレーション単体を `detectSilenceSplitPoints()` で解析する。検出は既存どおり0.12秒以上とし、文字数比の内部境界から1.25秒以内にある最寄りの無音区間を選ぶ。同距離なら長い無音を優先し、各カードの最小0.6秒を壊す候補、実効トリム外の候補、先頭・末尾候補は採用しない。
  - **検出基準と字幕非表示基準を分ける**。0.3秒未満の短い無音は字幕を消さず、無音中央で前後カードを連続切り替えする。0.3秒以上では、前カードを `silence.start + 0.1秒` まで残し、次カードを `silence.end - 0.1秒` から先行表示する。残った中央部分だけ、どのカードにも含まれない字幕非表示ギャップにする。
  - 0.3秒の無音なら中央0.1秒、0.4秒なら中央0.2秒が字幕なしになる。無音が短く前後0.1秒を確保できない場合は中央切り替えへ安全に戻すため、極端に短い空白やカード逆転は発生しない。
  - 無音候補の開始・中央・終了は音源内時刻なので、それぞれ `timelineStart + (sourceTime - trimStart)` でタイムラインへ写像する。解析失敗・候補なし・解析中の音源差し替え・apple-safari版では隙間のない文字数比をそのまま使う。
- **波形解析の共有**:
  - `analyzeNarrationWaveform()` を波形パネルとキャプション生成の共有入口とし、モジュールキャッシュに加えて進行中Promiseも共有する。同じ音源を同時に開いても二重デコードしない。
  - 専用の遅延生成 `AudioContext` を使い、再生用AudioContextのresume/suspendへ干渉しない。Object URLも新規作成しない。iPhone/iPad Safariでは従来どおり波形デコードを実行しない。
- **UI / 既存機能の再利用**:
  - 保持原稿があるAIナレーションカード内に「キャプションカードを追加」を表示する。ナレーションまたはキャプションのロック中は無効化し、解析中は対象ボタンを「無音区間を解析中…」へ切り替えて二重実行を防ぐ。
  - 追加は既存 `captionStore.addCaptions()` を使うため、個別編集、まとめて入力・編集、タイミング打ち、プレビュー/書き出し、手動/自動保存の契約を変更しない。新しい永続化フィールドや描画分岐は追加しない。
- **回帰ガード**: 長文分割、原文保持、文字数比フォールバック時の区間全体被覆と境界連続性、短尺時の結合、0.3秒未満は中央で連続切り替えになること、0.3秒以上は前後0.1秒を除いた中央だけ非表示になること、遠すぎる候補と最小表示時間違反の除外、トリム後の開始・中央・終了時刻の写像、非同期デコードの競合防止、ボタンの実行とロック状態をテストする。

### 13-158. 機能追加時はセクションヘルプの本文と操作見本を実画面へ同期する

- **ファイル**: `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/modals/SaveLoadModal.tsx`, `src/test/sectionHelp.test.ts`, `src/test/sectionHelpModal.test.tsx`
- **設計判断**:
  - カテゴリー別ヘルプの本文は `sectionHelp.ts`、ボタン・波形・アコーディオン等の視覚見本は `SectionHelpModal.tsx` の `SectionHelpVisualId` ごとの描画へ分離する。機能追加時はこの2か所を対で更新し、文章だけの案内にしない。
  - 視覚見本のラベルは実画面の文言をそのまま使う。説明を補う時刻や状態はボタン本文へ混在させず、実画面と同様に補足行・状態ラベルとして分離する。
  - 横16:9／縦9:16、ウォーターマーク、トランジション、プレビュー位置の開始・終了反映、90°回転、BGM自動調整、ナレーション波形、動画タイトル、全体波形・無音移動、サムネイル設定は、それぞれ専用の視覚見本を持たせる。
  - 設定と保存・読込のモーダル内ヘルプは別データ源なので、オフラインモード、出力品質、ログ、手動更新、自動保存の再始動、失敗時の復旧操作まで同時に見直す。
- **回帰ガード**:
  - `sectionHelp.test.ts` で最近追加した機能に対応する視覚トークンが存在することを固定する。
  - `sectionHelpModal.test.tsx` で現行の実画面ラベルが表示され、廃止した旧ラベルが残らないことを確認する。項目見出しと操作見本に同じ文言がある場合は複数表示を許容する。

### 13-159. ヘルプの長文は導入文・箇条書き・要点カード・比較表へ分解する

- **ファイル**: `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/test/sectionHelp.test.ts`, `src/test/sectionHelpModal.test.tsx`
- **問題**:
  - 機能追加に合わせて説明を一文へ追記し続けると、内容が正しくても情報の区切りが見えず、特にモバイルで読み飛ばしやすくなる。
- **対策**:
  - `description` は最初に読む短い導入文とし、操作や条件は `bullets`、用語ごとの要点は `facts`、ON/OFFなどの比較は `comparison`、重要な補足は `note` へ分ける。
  - `SectionHelpModal` は箇条書きを意味的な `ul`、要点を `dl`、比較を見出し付きの `table` で描画する。モバイルでは折り返して一列、幅がある画面では要点カードを二列表示する。
  - 操作ボタンや波形などの `visuals` は従来どおり残し、文章構造と視覚見本の両方で理解できるようにする。
- **回帰ガード**:
  - 全項目の `description` を140文字以内に固定し、詳しい内容が構造化フィールドへ分離されていることをテストする。
  - BGMのON/OFF比較がアクセシブルな表として描画され、波形の要点・箇条書きが適切なHTML要素になることをコンポーネントテストで確認する。

### 13-162. AIナレーションの場面指定と原稿内区間語り口調（単一入力欄）

- **ファイル**: `src/utils/narrationDelivery.ts`, `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/uiStore.ts`, `src/stores/audioStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/test/narrationDelivery.test.ts`
- **要件**:
  - 全体の場面・状況を指定できる
  - 原稿は1つの入力欄で一括編集したまま、指定した文章まとまりごとに語り口調を変えられる
  - よく使う語り口調は少数プリセット、それ以外は自由入力
- **設計**:
  - 入力欄分割はしない。語り口調は可視マーカー `《明るく》…《/》` / `《コミカルな声で》…《/》`（**コロン接頭は付けない**）。旧原稿の `《:…》` は読込互換のみ。
  - 場面は `aiNarrationScene`（プリセット値 or 自由文）。旧 `aiVoiceStyle` は場面未設定時のフォールバック。
  - TTS プロンプトは公式の **Scene / Sample Context / 短い [tag] 本文** 形式:
    ```
    Scene
    The Corporate Studio.
    Sample Context
    Instructional E-learning. Measured pacing...
    [informative] Welcome... [instruction] In this section... [reminder] Before we begin...
    ```
  - **audio tags は 1 語中心の短い英語**（公式例どおり）。長文の演技指示を `[...]` に入れない。
    - プリセット: `bright` / `calm` / `clear` / `soft` / `emphasize`
    - 自由入力: `toEnglishAudioTag()` で `comical` / `whispers` 等へマップ（未知は `expressive`）
  - 場面プリセットは UI 用日本語 + TTS 用短い `sceneEn` / `styleEn` / `pacingEn`。保存は `scene` + `sampleContext` の JSON。
  - `buildTaggedNarrationBody` は公式と同じインライン `[tag] text [tag] text`。
  - 選択範囲/キャレットの語り口調解除は `unwrapRangeTone`。「すべて外す」も維持。
  - キャプション生成は `stripDeliveryMarkers()` 後の平文のみ。
- **UI/UX（スマホ）**:
  - Step2: 語り口調チップ + 「選択の語り口を外す」。
  - Step3: 場面プリセット（Scene/Sample Context プレビュー表示）→ 声。
- **注意**:
  - UI の《語り口》と TTS の短い `[tag]` は別物。API 直前に変換する。
  - タグ直前に「角括弧は読み上げない」1 行のみ付与（公式の指示文読み上げ防止）。
  - スタイル付きプロンプト拒否時は `TurtleVideo.generateSpeech` の素原稿リトライを維持（13-2）。

### 13-161. AIナレーションの声は Gemini TTS 公式 30 声に合わせる

- **ファイル**: `src/types/index.ts`, `src/constants/index.ts`, `src/components/modals/AiModal.tsx`, `src/test/voiceOptions.test.ts`
- **調査結果**（Google AI for Developers / speech-generation、2026-07 時点）:
  - Gemini TTS の prebuilt voice は **30 声**。`voice_name` と英語 trait が公式に定義されている。
  - 旧実装は 5 声（Aoede / Kore / Puck / Fenrir / Charon）のみで、特徴説明も公式と不一致（例: Aoede を「親しみやすい標準」としていたが公式は **Breezy**）。
  - 性別は Gemini API の voice 一覧には無いが、**Cloud Text-to-Speech の Gemini-TTS Voice options 表**に Female/Male がある（女性 14 / 男性 16）。
- **対策**:
  - `VOICE_OPTIONS` は公式 30 声。保持するのは `id`/`label`（voice_name）、`traitEn`/`desc`（公式 trait）、`gender`（Cloud TTS Female/Male）のみ。
  - 年齢層・詳細な利用シーン説明など、公式にない推測フィールドは載せない。
  - AI モーダルは「すべて／女性／男性」の性別フィルタのみ。セレクト表示は `【女性】Aoede — 軽やか（Breezy）`。
  - フィルタ外の選択中声は `resolveVoiceSelectOptions` で先頭に残す。
  - `voiceOptions.test.ts` で公式 30 声・性別・trait・推測フィールド非存在を回帰固定。
- **注意**:
  - API へ渡すのは従来どおり `prebuiltVoiceConfig.voiceName`。
  - アプリ内サンプル再生は未実装。試聴は AI Studio リンクへ誘導。
  - 公式 trait / 性別表が更新されたら `VOICE_OPTIONS` とテストの `OFFICIAL_VOICES` をセットで直す。

### 13-160. 動画タイトルのぼかしと縦画面（9:16）キャプション配置の調整

- **ファイル**: `src/types/index.ts`, `src/utils/captionStyle.ts`, `src/utils/videoTitle.ts`, `src/stores/captionStore.ts`, `src/components/sections/VideoTitleSettingsPanel.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/constants/sectionHelp.ts`, 関連テスト
- **タイトルぼかし**:
  - `VideoTitleSettings.blur`（0〜5px @1080p・0.1 刻み）を追加。既定 0。キャプションの `CaptionSettings.blur` と同じ範囲・単位。
  - UI はタイトル「スタイル設定」内の文字色の直後にスライダー（キャプション一括設定と同じ操作感）。
  - 描画は `drawVideoTitleFrame` が単一ソース。通常は `ctx.filter = blur(...)`、iOS Safari 等は `useBlurFallback` でキャプションと同じ多重描画。
  - 旧保存データ（blur 未定義）は `normalizeVideoTitleSettings` で 0 に補完。`updateTitle` / Android cache key にも含める。
- **縦画面の文字サイズ**:
  - 旧実装は `canvas.height / 1080` でスケールしていたため、縦 FHD（1080×1920）では約 1.78 倍になり文字が大きすぎた。
  - `resolveCaptionLayoutScale(width, height)` が**短辺 / 1080** を返す。横 16:9 は従来どおり高さ基準と一致し、縦 9:16 は幅基準で横と同程度になる。
  - standard / apple-safari のキャプション描画と `drawVideoTitleFrame` の両方で共有する。
- **縦画面の下部位置**:
  - `CAPTION_PORTRAIT_BOTTOM_Y_PERCENT = 80`（テキスト中心）。`resolveCaptionAnchor` / `resolveVideoTitleAnchor` の下部プリセット、および apple-safari の簡易位置計算で使用。
  - 横画面の下部は従来どおり端寄り（padding + fontSize/2）。カスタム XY はユーザー指定を優先。
- **注意**:
  - スケール基準を再び「高さのみ」へ戻すと縦画面の文字肥大が再発する。
  - タイトルぼかしをエンジン側に複製せず、`drawVideoTitleFrame` に閉じる（preview = export の担保）。
  - 既存プロジェクトの下部プリセットは縦切替時に自動で 80% へ寄る（カスタム位置は変更しない）。


### 13-163. キャプション背景の帯（タイトル背景帯と同系統）

- **ファイル**: `src/types/index.ts`, `src/utils/captionStyle.ts`, `src/stores/captionStore.ts`, `src/utils/indexedDB.ts`, `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/test/captionBackground.test.ts`
- **要件**: キャプションにもタイトル同様の「背景の帯」を付けられる。既定は OFF。有効時は文字の実寸をカバーする黒透過帯。
- **設計**:
  - `CaptionSettings` に `backgroundEnabled` / `backgroundColor` / `backgroundOpacity` / `backgroundRadius`（既定: OFF / `#000000` / 0.45 / 16）。
  - 描画は `drawCaptionBackgroundBand()` が単一ソース（standard / apple-safari 共通）。グリフ Canvas の幅・高さ + fontSize 比例余白で帯サイズを決める。
  - UI は一括スタイル内「キャプション背景の帯」チェック。ON 時のみ色・濃さ・角丸を表示（タイトル帯と同じ操作感）。
  - 旧保存データは restore 時に既定 OFF で補完。autoSave は `JSON.stringify(captionSettings)` で自動検知。
- **注意**: 帯は文字の下に敷き、文字フェード α に乗算する。個別カード override は今回未対応（一括設定のみ）。

### 13-164. タイミング打ちの無音ナビに「読みやすい位置へ自動調整」（既定 ON）

- **ファイル**: `src/utils/timelineWaveform.ts`, `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/timelineWaveform.test.ts`, `src/test/captionStampSilenceNav.test.tsx`
- **要件**: 無音区間ナビで開始・終了にぴったり合わせるだけでなく、ナレーション→キャプション生成と同じ読み疲れ防止ルールを適用する。既定は **ON**。exact にしたいときだけ OFF。
- **ルール**（`narrationCaptionPlan` の無音吸着と同じ定数）:
  - `SILENCE_SEEK_MIN_FOR_GAP_SEC = 0.3` / `SILENCE_SEEK_EDGE_PADDING_SEC = 0.1`
  - 短い無音（0.3 秒未満）: 中央 1 点だけ → キャプション間に隙間を作らない
  - 長い無音: 終了用 = 無音開始 +0.1 秒、開始用 = 無音終了 −0.1 秒 → 発話後の余韻・次発話前の先行表示
  - 動画の先頭（0）・末尾は常に exact（調整しない）
- **実装**:
  - 純関数 `resolveSilenceSeekTargets` / `collectSeekBoundaries(..., adjustMode)` / `findAdjacentSilenceBoundary(..., adjustMode)` に `exact | comfortable` を追加。
  - タイミング打ちバーにチェック「読みやすい位置へ自動調整」（セッション state・永続化なし・**初期 true**）。OFF 時だけ exact。
  - 波形下の無音ナビは常に exact。タイミング打ちだけが comfortable を既定にする。
- **UX**: チェックは無音トランスポート直下。ON（既定）で打鍵すると読みやすい位置がそのままキャプション時刻になる。無音ぴったりへ合わせたいときだけ OFF。
- **注意**: 余白ルールを変えるときは narrationCaptionPlan の定数と揃える。波形ナビへ comfortable を広げない（聴き比べ用は exact が必要）。

### 13-166. 動画カード倍速再生（1x / 2x / 4x / 8x）と速度バッジ【standard 限定】

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/types/index.ts`, `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/flavors/standard/preview/*`, `src/flavors/standard/export/exportEngine.ts`, `Docs/specs/clip/2026-08-01_video-playback-speed.md`, `src/test/playbackSpeed.test.ts`
- **対象 flavor**: **standard（Android/PC）のみ**。`ClipsSection` は `usePlatformCapabilities().isIosSafari` が true のとき再生速度コールバックを渡さず UI を出さない（トランジション・簡単コピーと同型のゲート）。
- **データ契約**:
  - `MediaItem.playbackSpeed?: 1|2|4|8`（未定義=1）。画像は未使用。
  - `item.duration` は **タイムライン尺** = `(trimEnd-trimStart)/speed`。ソース時刻 = `trimStart + localTime * speed`。
  - バッジ: `showSpeedBadge` / `speedBadgeLabelStyle`（`ja` 既定 = 「2倍速」/ `en` = 「2x」）/ 位置 X|Y%。`speed>1` かつ表示 ON のときだけ描画。
  - UI はカード最下部の「再生速度」アコーディオン（初期閉じ・アイコンなし・「（開いて設定）」）。
  - 旧データは speed=1・バッジ OFF・ja。復元時は trim+speed から duration を再計算。
- **プレビュー/エクスポート（standard）**:
  - `resolveVideoSourceTime` を seek・再生・safe end に使用。
  - **プレビュー映像**は `playbackRate=speed` + `preservesPitch` の連続再生（壁時計=タイムライン）。
  - **エクスポート映像（倍速）**は **wall dilation**（2026-08 確定・**ユーザー実機で成功確認済み**）:
    1. 共有 `<video>` は **常に `playbackRate=1` で連続再生**（native decode が追いつく速度）。
    2. export ループのタイムラインは **壁時計 Δt / speed** で進める（`resolveExportTimelineWallDivisorForItem` + `wallDeltaToExportTimelineDelta`、`exportTimelineSecRef`）。ソース 16s・4x なら**実時間約 16s** かけてタイムライン 4s 分を描画する（待ちは長いが中身は最後まで動く）。
    3. ソース時刻契約は不変: `sourceTime = trimStart + localTimeline * speed`。rate=1 と dilation が揃うため correction seek は稀。
  - **採用しない方式**（実機で破綻済み・再導入禁止）:
    - `playbackRate=speed` の連続再生のみ: デコード遅れでソース終端まで届かず**途中切れ**。
    - paused + 毎フレーム seek 駆動: 連続 seek で**静止画化**（13-153 / [[export-video-backpressure-postmortem-2026-07-27]] と同系）。
  - **エクスポート音声（倍速）**は一時 `<video>` の `preservesPitch` + `playbackRate` で PCM キャプチャ（`capturePitchPreservedSpeedAudio`）。失敗時のみ rate フォールバック。準備にソース尺ぶんの実時間がかかる。
  - ミュートは既存 `isMuted`。`drawSpeedBadgeFrame` は最前面。
- **なぜ wall dilation が効くか（要点）**:
  - 出力の「速さ」は **video.playbackRate ではなくタイムライン時計側**で表現する。デコーダは常に 1x 連続再生のまま、壁時間だけソース尺ぶん使って全区間をスキャンする。
  - 数式: `localTimeline = wall / speed` かつ `source = trimStart + localTimeline * speed` ⇒ `source ≈ trimStart + wall`。1x 再生と一致するため seek 連打が不要。
  - 詳細な失敗経緯・不変条件・再発診断は [export-speed-video-wall-dilation-postmortem-2026-08-01.md](export-speed-video-wall-dilation-postmortem-2026-08-01.md) を参照。
- **注意**:
  - iOS 向けに UI を解放しない。iOS 展開時は apple-safari の preview/export 検証と UI ゲート解除が必要。
  - キャプション/ナレ/タイトル/透かしの絶対時刻は第1版では自動比例しない（尺短縮時は手動調整）。
  - スロー（1未満）は型に入れない。
  - BGM の動画尺連動は `totalDuration` 変化に既存どおり追従。
  - 倍速 export を `playbackRate=speed` のみ、または毎フレーム seek 駆動へ**絶対に戻さない**。
  - backpressure 再開時は `exportLastWallNowMsRef` も更新し、待機時間を timeline に混ぜない。
  - プレビューの rate=speed と export の rate=1+dilation は**意図的に別経路**。無理に一本化しない。

### 13-165. ウォーターマークフェード / キャプション一括削除 / 動画一括ミュート

- **ファイル**: `src/types/index.ts`, `src/utils/watermarkOverlay.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/components/sections/OverlaySection.tsx`, `src/stores/mediaStore.ts`, `src/stores/captionStore.ts`（既存 `clearAllCaptions`）, `src/components/sections/ClipsSection.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **ウォーターマークフェード**:
  - `WatermarkOverlay` に `fadeIn` / `fadeOut` / `fadeInDuration` / `fadeOutDuration` を追加（動画クリップと同じ 0.5 / 1 / 2 秒ステップ）。旧データは OFF / 1 秒へ補完。
  - `calculateWatermarkFadeAlpha()` が表示範囲内のローカル時刻で線形フェードし、イン＋アウトが範囲より長いときは按分する。`drawWatermarkOverlayFrame` は `opacity * fadeAlpha` を `globalAlpha` に乗算する（preview = export 共通経路）。
  - 保存・自動保存ハッシュ・Android preview cache 署名・OverlaySection UI を同時更新する。
- **キャプション一括削除**:
  - セクションヘッダー（表示アイコンと鍵のあいだ）にゴミ箱ボタンを追加。`window.confirm` で件数付き確認し、OK 時のみ既存 `clearAllCaptions()` を呼ぶ。0 件・ロック中は disabled。動画タイトルは削除しない。
- **動画一括ミュート**:
  - `mediaStore.setAllVideosMuted(muted)` が `type === 'video'` の `isMuted` だけを一括更新（画像は対象外）。
  - 当初は「動画・画像」タイトル横の Volume2/VolumeX アイコンだった。**13-211 でヘッダーボタンは廃止**し、一括音設定内の「一括ミュート」チェックへ移した。
  - 各カードの個別ミュートと同じ `isMuted` を触るため、プレビュー/export の既存音声経路へそのまま効く。
- **回帰ガード**: `watermarkOverlay.test.ts`（正規化・フェード按分・描画 alpha）、`overlaySection.test.tsx`、`mediaStore.test.ts`、`clipsSectionPicker.test.tsx`、`captionStyleControls.test.tsx`（confirm OK/Cancel）。

### 13-168. キャプションのみ出力（Issue #114）— 透過 WebM/黒背景/キー用 + SRT/VTT【standard】

- **ファイル**: `Docs/specs/preview-export/2026-08-01_issue-114-caption-layer-export.md`, `src/types/index.ts`, `src/utils/captionLayerExport.ts`, `src/utils/captionSubtitle.ts`, `src/utils/captionLayerRender.ts`, `src/flavors/standard/export/captionLayerOfflineEncode.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/captionLayerExport.test.ts`, `src/test/captionSubtitle.test.ts`, `src/test/captionLayerRender.test.ts`
- **要件（Issue #114 + プロユース補完）**:
  - ベース映像を再圧縮せず、他ソフトで合成できるキャプションレイヤーだけを書き出す。
  - 受け入れ: UI に「キャプションのみ」、出力にベース映像なし、alpha または黒背景。
  - 追加: 汎用字幕 SRT / WebVTT。動画タイトルはレイヤー動画に含め、字幕キューからは除外（通常キャプションのみ）。
- **設計**:
  - `ExportContentMode`: `composite`（既定・完成焼き込み）/ `caption-layer`。
  - `CaptionLayerVideoFormat`: `black-matte-mp4`（既定）/ `luminance-key-mp4`（黒背景+白文字）/ `alpha-webm`（透過・失敗時は黒背景へフォールバック）。
  - **オフライン encode**: `<video>` 再生・音声プリレンダ不要。`frameIndex/FPS` で `drawCaptionLayerFrame` → WebCodecs MP4（映像のみ）または MediaRecorder WebM。
  - **キャプション輪郭の高品質化**: キャプション単独 export だけは stroke + fill のグリフを 2 倍解像度のオフスクリーン Canvas へ描き、`imageSmoothingQuality='high'` で論理サイズへ縮小転写する。通常 preview/composite の見た目は変更しない。同一グリフは export セッション内でキャッシュし、毎フレームの高解像度 Canvas 再生成・GC による録画揺れを防ぐ。
  - **圧縮品質**: 文字と透過境界は圧縮劣化が目立つため、caption-layer の MP4/WebM は通常 export の 2 倍ビットレートを要求し、MediaStreamTrack の `contentHint='detail'` を設定する。
  - レイヤーに含める: 通常キャプション + 動画タイトル。含めない: ベース映像、トランジション、WM、倍速バッジ、音声。
  - 字幕: `resolveSequentialCaptionSegments` と同じ時分割でキュー展開。スタイルは捨てる。
  - UI は Preview の「動画出力オプション」アコーディオンへサムネイル設定とともに格納する。出力内容・キャプション形式は standard のみで、セッション state としてプロジェクト保存しない。
  - 用語は、装飾して動画へ描画する文字を「キャプション」、SRT/VTT成果物だけを「字幕ファイル」と呼ぶ。「テロップ」はユーザー向けUIで使わない。
  - キャプションが0件なら「キャプションのみ」を理由付き disabled にする。選択後に全削除された場合は、生成済みURLがない時点で `composite` へ戻す。生成済みURLがある間はダウンロード名・形式を壊さないため選択状態を保持する。
  - 形式の表示順は利用頻度を優先して、透過 WebM → 黒背景 MP4 → 白文字キー用 MP4。既定値の黒背景MP4と非対応時フォールバックは維持する。
  - `exportUrl` が存在して緑のダウンロードボタンを表示している間は、出力内容・形式・字幕同時出力・サムネイルを disabled にする。設定を変えるには停止または再生で生成済み URL を解除する。
  - 標準的な MP4（H.264）は alpha を保持できないため、背景透過は WebM のみ。MP4 は黒背景または白文字キー用として UI 上でも明示する。
  - 補足文はモバイルでも1行程度で読める短文にする。字幕ファイルの単独ダウンロードは字幕設定カード内へ置き、主操作列を増やさない。
  - 説明は「何を出力するか」「どの合成に使うか」「字幕をどこで使えるか」のいずれかを一文で示し、用途を判断できる情報量にする。
  - apple-safari は第6引数 `StartExportOptions` を無視（未対応）。完成動画経路は不変。
- **注意**:
  - 既定 composite の startEngine 経路・backpressure・尺合わせを caption-layer 分岐で壊さない。
  - alpha WebM は環境差が大きい。非対応/失敗時は必ず黒背景 MP4 へ落とす。
  - 高解像度グリフ倍率は `1〜3` にクランプする。倍率を上げる場合は画質だけでなく Canvas 上限・メモリ・MediaRecorder の実時間フレーム供給も確認する。
  - ObjectURL は中断時に revoke。キャンバス寸法は export 後に preview サイズへ戻す。
  - プレビュー再生は常に完成合成のまま（編集確認用）。キャプションのみは書き出し時だけ。

### 13-169. スマホの動画・画像一覧は標準カード1件 + トランジションを確認できる高さにする

- **ファイル**: `src/components/sections/ClipsSection.tsx`, `src/test/clipsSectionPicker.test.tsx`
- **問題**: モバイルの一覧上限 `max-h-75`（300px）では、標準状態のクリップカード下部と次のトランジション操作が同時に見えず、一覧内スクロールが増えていた。
- **対策**: モバイル上限を `max-h-[min(32rem,72svh)]` とし、最大512pxまで広げつつ、低い端末では画面高の72%に抑える。PCの `lg:max-h-128` は変更しない。
- **注意**: ナレーション一覧は従来の300pxを維持する。カード自体の展開状態やstandard限定トランジションのflavor境界は変更しない。
- **テスト**: `clipsSectionPicker.test.tsx` でモバイル上限とPC上限の両クラスを固定する。

### 13-170. プレビューの連続画像カードはシークバー上で濃淡と境界を表示する

- **ファイル**: `src/components/sections/PreviewSection.tsx`, `src/test/previewSectionActionButtons.test.tsx`
- **問題**: 画像カードが連続すると、各区間が同じオレンジ色になり、プレビューのシークバー上でカード境界を判別しにくい。
- **対策**: 画像区間の出現順で `bg-yellow-600` / `bg-orange-500` を交互に適用し、暗い右境界線も付ける。動画区間の青系交互表示は維持する。
- **テスト**: 連続画像3区間がオレンジ系2色で交互に表示されることを `previewSectionActionButtons.test.tsx` で確認する。

### 13-171. v5.3 後の新機能UIは Apple Safari へ公開しない

- **目的**: 今回の機能追加対象は Android / PC（`standard`）。`apple-safari` は v5.3 時点の既存同等機能と安定動作を優先し、新機能を中途半端に操作できる状態へしない。
- **UI capability の単一窓口**: `src/app/appFlavorUi.ts` の `getAppFlavorUiCapabilities(appFlavor)` で、出力品質、縦横比、現在位置からのトリム、素材回転、素材ぼかし、一括ミュート、ウォーターマーク、AI原稿からのキャプション生成、動画タイトル、キャプションの縁・色・個別ぼかし・背景、一括削除、プロジェクトポスターを `standard` 限定にする。
- **操作経路も閉じる**: `ClipItem` の新機能コールバックは optional とし、`apple-safari` では回転・ぼかし・現在位置トリムのコールバック自体を渡さない。単なる CSS 非表示にはしない。
- **Apple の副作用を止める**: Apple では自動プロジェクトポスターのキャプチャを実行せず、MP4 書き出しにもカバーアートを渡さない。隠れたUIのために Canvas を一時移動・再描画しない。
- **互換性**: 共有の型・保存スキーマ・中立な既定値は維持する。flavor 分離のためだけに保存契約を分岐させない。
- **ヘルプ**: `sectionHelp.ts` も Apple では非表示機能の項目を除外し、位置・サイズ、従来トリム、キャプションの既存設定だけを案内する。
- **回帰ガード**: `appleSafariFlavorRegression.test.ts` で capability がすべて false であること、`clipsSectionPicker.test.tsx` で回転・素材ぼかし・ウォーターマーク等が描画されないこと、`captionStyleControls.test.tsx` と `sectionHelp.test.ts` で字幕UIとヘルプの境界を固定する。

### 13-172. プレビュー音声の経路ラッチ（音量を頻繁に変えるとカクつく不具合）

- **ファイル**: `src/flavors/standard/preview/previewPlatform.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/TurtleVideo.tsx`, `src/test/standardPreviewVolumeRouting.test.ts`
- **問題**: プレビュー再生中に動画の音量を 100% / 250% / 60% のようにアグレッシブかつ頻繁に変更すると、再生がカクつく。単発の変更では出ず、100% を跨いで往復するほど悪化する。
- **原因（2つの複合）**:
  - **経路の張り替え（主因）**: 13-108 の増幅対応で、動画音声は基準音量 >100% のとき `webaudio`、100% 以下は `native` に振り分けていた。100% を跨ぐたびに rAF ループ内で `ensureAudioNodeForElement()` と `detachAudioNode()` が往復する。`createMediaElementSource()` は同一要素に 1 回しか呼べない不可逆操作で、`disconnect()` してもブラウザ内部の「WebAudio 接続済み」状態は解除されない。往復のたびにメディアパイプラインが再構成されデコードが停止する。
  - **スライダーごとの pause（増幅要因）**: 音量更新が `withPreviewPause` に包まれ、`pause()` + `cancelAnimationFrame()` を実行していた。音量スライダーは `onChange` を連続発火する（step 0.05・デバウンスなし）ため、ドラッグ中は 1 目盛ごとに pause 連打になっていた。
- **対策**:
  - **経路ラッチ**: `getPreviewAudioOutputMode()` で `hasAudioNode` が真なら常に `webaudio` を返す。一度ノードを持った要素は native へ戻さない。100% 以下も gain で正確に表現できるため音量の正しさは保たれる。
  - rAF ループ（`usePreviewEngine`）内の `detachAudioNode()` 呼び出しを削除。ホットパスで経路を剥がさない。要素差し替え・アンマウント時のクリーンアップは従来どおり `usePreviewAudioSession` が担当する。
  - `withoutPreviewPause()` を追加し、動画・BGM・ナレーションの音量ハンドラをこちらへ移行。`clearGeneratedExport()` は従来どおり呼び、生成済みエクスポートと編集内容の乖離は防ぐ。
- **注意**:
  - **増幅を一度も使わないプロジェクトの挙動は不変**。`hasAudioNode` が偽のままなので native 経路で始まり、ノードは作られない。ラッチが効くのは増幅で一度 webaudio に昇格した要素だけ。
  - rAF ループ内で `detachAudioNode()` を復活させないこと。音量・フェード・ミュートはすべて gain で表現する（`effectiveGain`）。
  - 音量のような連続値スライダーに `withPreviewPause` を使わない。トグルや単発確定の操作（ミュート、フェードON/OFF）は従来どおり pause してよい。
  - `apple-safari` 側の `previewPlatform.ts` は未変更（iOS は元から複数音源で webaudio に寄せる方針のため往復が起きにくい）。iOS 展開時は同じラッチが必要か要検証。
- **テスト**: `standardPreviewVolumeRouting.test.ts` の `route latching` で、100% を跨ぐスイープ（1.0→2.5→0.6→1.8→0.3→2.0→1.0）で経路が揺れないこと、ノード保持時は 0% / 100% でも native へ戻らないこと、増幅なしスイープが native のままであることを固定する。

### 13-173. BGM / ナレーション設定も再生を止めずリアルタイム反映する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/standardPreviewVolumeRouting.test.ts`
- **経緯**: 13-172 で動画音量を「再生したまま調整できる」ようにした挙動が好評だったため、BGM / ナレーション設定にも同じ操作感を展開する。
- **対応（`withoutPreviewPause` / `clearGeneratedExport` へ移行した連続値スライダー）**:
  - BGM: 開始位置（startPoint）、遅延（delay）、フェードイン/アウト長
  - ナレーション: 開始位置（startTime）、トリム開始/終了
  - 音量（動画 / BGM / ナレーション）は 13-172 で移行済み
- **一時停止を維持するもの**（単発確定・構造変更のため連打にならない）: ミュート切替、フェード ON/OFF チェックボックス、ロック切替、削除、並べ替え、「現在位置を開始/終了に」ボタン。
- **BGM / ナレーションに動画と同じカクつき問題はない（確認済み）**:
  - `getPreviewAudioOutputMode()` は `sourceType === 'audio'` を音量に関係なく常に `webaudio` で返すため、動画で問題になった native <-> webaudio の往復（`createMediaElementSource` の attach/detach）が構造的に発生しない。
  - `processAudioTrack` / `processNarrationClip` は `ensurePreviewAudioGainNode()` でノードを一度作るのみで、rAF ループ内に detach 経路がない。
  - 音量は `setTargetAtTime`（BGM/ナレーションは時定数 0.1）で平滑化され、`clampPreviewAudioGain()` が 0〜2.5 にクランプする。250% + フェード同時でも NaN / Infinity / 上限超えは出ない。
- **注意**:
  - 音声トラックの `sourceType='audio'` 即 webaudio 分岐を「単独音源なら native」等に最適化しないこと。動画側で起きた経路往復のカクつきを音声にも持ち込むことになる。
  - 開始位置・トリムを再生中に動かしても、`renderFrame` が毎フレーム `trackTime` / `sourceTime` を再計算して追従する（許容ずれを超えたときだけ `currentTime` を補正）。ハンドラ側で seek を書かないこと。
- **テスト**: `standardPreviewVolumeRouting.test.ts` の `BGM / narration are immune to volume-driven route churn` で、音量 0〜250% × ノード有無 × 音源数の全組合せが webaudio 固定であること、100% を跨ぐスイープで経路が 1 種類のままであること、増幅 + フェード同時でも gain が有限かつ 0〜2.5 に収まることを固定する。

### 13-174. 複数BGM（BgmClipList）の連続値スライダーも一時停止しない（13-173 の抜け）

- **ファイル**: `src/components/sections/BgmClipList.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/TurtleVideo.tsx`, `src/test/bgmClipList.test.tsx`
- **問題**: 13-173 で BGM 設定をリアルタイム化したはずが、**実際の複数BGM UI では音量スライダーを動かすとプレビューが止まったまま**だった。
- **原因（対応漏れ）**: 13-173 で直したのは `TurtleVideo.tsx` 側の**レガシー単一BGM**用ハンドラ（`handleUpdateBgmVolume` 等）。画面に出ている複数BGMカードは `BgmClipList` が `useAudioStore` を直接呼ぶ別経路で、独自の `withEdit` ラッパー経由で `onBeforeEdit` → `pausePreviewBeforeEdit` を実行していた。`TurtleVideo.tsx` だけを見ると直ったように見えるのが罠。
- **対策**:
  - `BgmClipList` に `onBeforeContinuousEdit` プロップと `withContinuousEdit` ラッパーを追加し、`withEdit`（一時停止あり）と使い分ける。
  - 連続値へ移行: 音量、開始位置（スライダー + 数値入力）、トリム開始/終了（スライダー + 数値入力）、フェードイン/アウト長。
  - 一時停止のまま: ミュート、フェード ON/OFF、自動調整チェックボックス、移動/複製/削除、「開始/終了」「設定を末尾に固定」、音量リセットボタン。
  - `BgmSection` は `onBeforeBgmClipContinuousEdit` で中継し、`TurtleVideo` の `clearGeneratedExportForContinuousEdit`（一時停止せずエクスポート破棄のみ）へ接続する。
- **注意**:
  - **子コンポーネントがストアを直接呼ぶ UI は、親のハンドラを直しても効かない**。音量・トリム等の操作感を変えるときは `onBeforeEdit` 相当のプロップを受け取る子（現状 `BgmClipList`）も必ず確認する。
  - レガシー単一BGM UI（`isMultiBgm === false`、iOS Safari 用）と複数BGM UI は別経路。standard では通常 `BgmClipList` の方が表示される。
- **テスト**: `bgmClipList.test.tsx` の `continuous sliders keep the preview playing` で、音量スライダーを 195%→60%→250% とドラッグしても `onBeforeEdit`（一時停止）が呼ばれず `onBeforeContinuousEdit` だけが発火すること、ミュートボタンは従来どおり `onBeforeEdit` を呼ぶことを固定する。

### 13-175. 著作権表示の整備（LICENSE / ファイルヘッダ / 配布物バナー）

- **ファイル**: `LICENSE`, `package.json`, `vite.config.ts`, `src/**/*.{ts,tsx}`（75件のヘッダ追記 + 6件の新規ヘッダ）
- **目的**: 著作者であることの証跡をコードとビルド成果物に残す。ライセンス違反時の立証材料とする。
- **やったこと**:
  - **LICENSE**: GPL-3.0 の逐語コピーのみで**著作権者名がどこにも無かった**ため、冒頭に `Turtle Video / Copyright (C) 2026 safubuki (Turtle Village)` と GPL 標準の適用文（"How to Apply These Terms" 相当）を追記。GPL は著作権者名の明示を前提とするため、これが最大の欠落だった。
  - **package.json**: 空だった `author` に `safubuki (Turtle Village)` を設定（`license: GPL-3.0` は既存）。
  - **ファイルヘッダ**: 既存の `@author Turtle Village` を持つ 75 ファイルへ `@copyright` / `@license GPL-3.0-or-later` を追記。ヘッダが無かった主要エンジン 6 ファイル（standard / apple-safari の usePreviewEngine・usePreviewSeekController・usePreviewAudioSession）には `@file` 付きの完全なヘッダを新規付与。
  - **配布物バナー**: ミニファイでコメントが消え `dist` に著作権表示が一切残らなかったため、`vite.config.ts` に `build.rollupOptions.output.banner`（`/*! ... */`）と `esbuild.legalComments: 'inline'` を設定。**両方必要**（banner だけでは esbuild が除去する）。全チャンクに表示が載ることを確認済み。
- **注意**:
  - 変更は**全て純粋な追記**（`git diff --numstat` で deletions=0 / insertions=202 を確認）。関数名・識別子は一切変更していない。
  - **関数名への接頭語付与（`turtle_` 等）は採用しない**。識別子は `indexedDB.ts` の永続化、autoSave のハッシュキー、ストアのアクション名など保存契約を跨ぐため、リネームは保存済みプロジェクトの読込を壊すリスクがある。かつ find-replace で容易に除去できるため証拠としても弱い。
  - `legalComments: 'inline'` は法的コメントの保持のみを行う設定で、実行時の挙動やバンドルサイズの本質には影響しない。
  - 実務上もっとも強い証跡は **git 履歴（署名付きタイムスタンプ + リモートの独立記録）** であり、コード内マーカーはその補助という位置づけ。
- **検証**: テスト 1185 件全合格 / 型チェック・ビルド成功 / lint は変更前後で同一（71 problems・2 errors はいずれも `narrationDelivery.ts` の既存 no-useless-escape）。

### 13-176. エンドロール（クリップ後に続くロゴ表示）とタイムライン尺の二分化

- **ファイル**: `src/types/index.ts`, `src/utils/endrollOverlay.ts`(新規), `src/utils/watermarkOverlay.ts`, `src/stores/overlayStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/hooks/export-strategies/types.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/components/sections/OverlaySection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`
- **仕様書**: `Docs/specs/logo/2026-08-08_endroll-logo.md`
- **機能**: ウォーターマーク（映像に重ねる）は従来どおり維持し、**動画の後に単色背景 + ロゴを続ける**エンドロールを追加（standard 限定）。長さ 0.5〜30 秒、背景は黒/白/カスタム（既定 黒）。
- **最重要: `totalDuration` の意味を二分した**
  - `clipsDuration` … クリップだけの尺（＝従来の `mediaStore.totalDuration`）。**クリップの active 判定・キャプション・ナレーション**に使う。
  - `totalDuration` … `clipsDuration + エンドロール尺`。**シークバー範囲・再生終了判定・エクスポート尺・BGM の末尾フェード/自動尺合わせ**に使う。
  - `TurtleVideo` で `const totalDuration = clipsDuration + endrollDuration` を算出し、配下へは従来どおり `totalDuration` を渡す。クリップ配置用途だけ `clipsDurationRef` を追加して差し替えた（46 ファイルの大半は「出力全体」の意味だったため、この向きが最小変更）。
  - **不変条件**: `getEndrollDuration()` は無効・画像なしなら 0 を返す。0 のとき `totalDuration === clipsDuration` となり既存挙動と完全一致。`endrollTimeline.test.ts` がこれを固定する。
- **描画**: `drawLogoImageFrame()`（watermarkOverlay.ts）をウォーターマーク／エンドロール共通のコアとして切り出し、見た目を完全一致させた。エンドロールは背景を全面塗りしてからロゴを合成し、**クリップ由来の合成をすべて覆う形で最後に描く**。区間中はキャプション・ウォーターマーク・倍速バッジを描かない。preview / export とも同じ `drawEndrollFrame()` を使う。
- **音声**: エンドロール区間も **BGM は流し続ける**（早期 return せず描画だけ差し替えるのが要点）。ナレーションは鳴らさない。オプション「エンドロール中に BGM を徐々に消す」は `resolveBgmEndrollFadeGain()` で `clipsDuration`→`totalDuration` を線形に 0 へ。既存の末尾フェードとは独立で、乗算により早く消える方が実効になる。**BGM 未設定時は UI をグレーアウト無効**。export 側も同じ区間・同じ線形カーブを `linearRampToValueAtTime` で再現する。
- **UI**: アコーディオンを「ウォーターマーク」→「**ロゴ表示**」に改称し、タブで切替。スライダー等の操作 UI は 1 セットだけ持ち、`active` / `updateActive` で**書き込み先だけを切り替える**。タブには設定状態（未設定=「指定なし」/ 設定済=サムネイル）を表示。画像・設定は両者で完全に独立。
- **注意**:
  - **rAF ループ内でエンドロールを早期 return しない**。return すると後段の BGM 処理を飛ばして音が止まる（実装中に踏んだ）。
  - ウォーターマークの表示範囲の上限は `clipsDuration`（エンドロール区間にウォーターマークは出さないため）。
  - `supportsEndroll` フラグは**作っていない**。`OverlaySection` ごと `supportsWatermark`（standard 限定）で gate されるため、フラグを増やすと二重管理になる。
  - アコーディオン名を変えたら `sectionHelp.ts` の **apple-safari 用 `hiddenTitles`** も必ず追随させる（旧タイトルのままだと Apple に非対応機能のヘルプが出る。実装中に踏んだ）。
  - autoSave ハッシュへの `endroll` 追加は必須（漏れると「設定したのに保存されない」）。
  - `OverlaySection` はタブにもロゴのサムネイルを出すため、テストで `container.querySelector('img')` は先頭のタブ画像を拾う。設定カード側は `data-testid="logo-preview"` で取る。
- **テスト**: `endrollOverlay.test.ts`（正規化・尺 0 条件・背景色・フェード・BGM フェード）、`endrollTimeline.test.ts`（**無効時の尺不変**・12+5=17）、`endrollPersistence.test.ts`（ウォーターマークと混ざらない・旧データ既定値）、`overlaySection.test.tsx`（タブで書き込み先が変わる・BGM 無しでグレーアウト）。
- **状態**: 実装・自動テストは完了。**実機確認（Android / PC）は未実施**。

### 13-177. canvas へ焼き込む要素は再描画 effect の依存に必ず入れる（ロゴのリアルタイム反映）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: ウォーターマーク／エンドロールのパラメータ（位置・倍率・透過度・回転・マスク・フェード・背景色・長さ）を変えても停止中のプレビューが更新されず、**シークバーを一度触るまで反映されない**。
- **原因**: キャプション用の再描画 effect（`renderFrame(currentTimeRef.current, false)` を rAF で呼ぶ）の依存配列が `[captions, captionSettings, videoTitle, ...]` のままで、`watermarkOverlay` / `endrollOverlay` が入っていなかった。ref は更新されるが**再描画の契機が無い**ため、次に何かが描画を起こすまで古い画のままになる。
- **対策**:
  - 再描画 effect の依存に `watermarkOverlay` と `endrollOverlay` を追加。
  - `endrollOverlayRef` の同期を `useEffect` から**レンダー中の代入**へ移動（`watermarkOverlayRef` と同じ扱い）。effect 内で代入すると effect の実行順に依存し、再描画時に 1 フレーム古い値を読むことがある。
- **注意**:
  - **canvas へ焼き込む要素を新規に足したら、必ずこの effect の依存へ追加する**。ref を更新するだけでは反映されない。対象はキャプション・タイトル・ウォーターマーク・エンドロールなど。
  - ref を「最新値の参照用」に使う場合、その ref を読む再描画をトリガーする責務は別途必要。ref の更新自体は再レンダーも再描画も起こさない。
  - この effect は `TurtleVideo.tsx`（両フレーバー共通）にあるため、修正は standard / apple-safari の両方に効く。
- **テスト**: `overlayPreviewRefresh.test.tsx` で、`updateWatermark` / `updateEndroll` の各パラメータ変更ごとに `renderFrame` の呼び出しが増えることを確認する（依存配列を元に戻すと 3 件とも失敗することを検証済み）。

### 13-178. ウォーターマークの表示範囲を「本編のみ / 全編」で選べるようにする

- **ファイル**: `src/types/index.ts`, `src/utils/watermarkOverlay.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/sections/OverlaySection.tsx`, `src/constants/sectionHelp.ts`
- **内容**: `WatermarkOverlay.scope`（`'main' | 'full'`）を追加。「表示する時間」の「プレビュー位置を反映」の下に選択 UI を置く。
- **ラベル**: 「表示範囲」（秒＝いつ出すか）と新設の区間選択が紛らわしかったため、前者を **「表示する時間」**、後者を **「表示する区間」** に改称して意味を分離した。ヘルプ・テストの記述も追随済み。
  - `main`（**既定**）: 本編のみ。表示範囲の上限は `clipsDuration`。エンドロールにはロゴを出さない。
  - `full`: エンドロールを含む全編。上限が `totalDuration` まで伸びる。
- **描画**: エンドロール描画は背景を全面塗りするため、`full` のウォーターマークは**エンドロールを描いた後に重ねる**（前に描くと隠れる）。`main` のときは従来どおりエンドロール区間で描かない。
- **範囲の追従**: 全編へ切り替えた瞬間に終了を `totalDuration` まで自動で伸ばす。本編へ戻すときは、はみ出した終了を `clipsDuration` へ切り詰める。同じ値の選び直しでは何も更新しない。
- **注意**:
  - **旧データ（`scope` 無し）は `'main'` へ正規化**されるため、既存プロジェクトの見た目は変わらない。エンドロール未設定なら `clipsDuration === totalDuration` で両者は同義。
  - 表示範囲のクランプ上限は UI 側が `scope` から決めて `onSetRange(..., limit)` へ渡す契約。`normalizeWatermarkRange` は渡された上限に従うだけ。
  - `scope` は保存対象。`SerializedWatermarkOverlay` と autoSave ハッシュの両方に追加済み（どちらか漏らすと保存されない）。
  - エクスポートはプレビューの `renderFrame` を共有するため追加対応は不要。
- **テスト**: `watermarkOverlay.test.ts`（旧データ既定・不正値の丸め・上限クランプ）、`overlaySection.test.tsx`（既定は本編のみ・全編で終了を伸ばす・本編へ戻すと切り詰める・同値なら無更新・エンドロールタブには出さない）。

### 13-179. エンドロール表示中は自動サムネイルのキャプチャを見送る（チラつき対策・**13-181 で一般化**）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: プレビューをエンドロール位置に置いたまま、動画・画像カードのサイズ（`scale`）等を変えると、**エンドロール画面が一瞬チラつき、そのカードの映像が瞬間的に見えてしまう**。
- **原因**: 自動プロジェクトポスター（13-167）のキャプチャは「**本物のプレビュー canvas へタイムライン先頭付近を描いて撮り、元の位置へ描き直す**」方式。`scale` は `buildAutoProjectPosterContentKey` に含まれる（＝見た目が変わったらサムネを撮り直す、意図どおりの設計）ため、エンドロール閲覧中でもキャプチャが走り、「先頭を描く → 元へ戻す」の中間フレームが見えていた。
- **対策**: `isPreviewInEndroll`（`endrollDuration > 0 && currentTime >= clipsDuration`）を導出し、真のときはキャプチャ effect を早期 return で見送る。
  - **`contentKey` を進めずに return する**のがポイント。次に本編へ戻った時点で差分が残っているため、キャプチャがやり直される（撮り逃しにならない）。
  - 同じ理由で `isPreviewInEndroll` を**依存配列にも入れる**。入れないと区間を抜けても effect が再評価されず、見送ったまま永久に撮られない。
  - `currentTime` そのものを依存にしない（毎フレーム再実行になる）。boolean 化して出入りの瞬間だけ反応させる。
- **注意**:
  - 手動サムネ（「現在位置を反映」）は**現在位置をそのまま描く**ためチラつかない。ガード不要。
  - この方式の自動キャプチャは、他にも「見えてはいけない画面」を表示中は見送る必要がある。将来モーダル等でプレビューを占有する機能を足す場合は同様の判定を足すこと。
- **テスト**: `overlayPreviewRefresh.test.tsx` の「エンドロール表示中は自動サムネイルのキャプチャを見送る」。エンドロール位置で `updateScale` しても `renderFrame` が先頭付近（time < 1）で呼ばれないことを確認する（ガードを外すと失敗することを検証済み）。

### 13-180. シークバーの色帯を実タイムライン基準にする（ディゾルブの重なり＝紫 / エンドロール区間）

- **ファイル**: `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/test/previewSectionActionButtons.test.tsx`, `src/test/endrollTimeline.test.ts`
- **問題**: 5秒 + 5秒 を 1 秒ディゾルブすると本編は 9 秒になるが、**シークバーの色帯は 5+5=10 秒ぶんのまま**で実尺と食い違って見えた。
- **原因**: 色帯が `flex` + `width: item.duration / totalDuration` の**単純な並べ方**だった。ディゾルブは「次クリップが d 秒早く始まる」オーバーラップなので、duration をそのまま並べると重なりが表現できず、常に合計が 100% を占めてしまう。
  - **尺計算そのものは正しかった**（`calculateTotalDurationWithTransitions` が 9 秒、エンドロール 5 秒込みで 14 秒を返す）。バグは表示だけ。
- **対策**:
  - 色帯を `computeTransitionTimelineRanges()` の**実レンジ（start/end）から絶対配置**（`position: absolute` + `left`/`width`）で描く。これで 2 本目が 1 秒前倒しになり、実尺と一致する。
  - **重なり区間は紫（`bg-purple-500`）**で最前面に重ねて描き、トランジションのイメージカラーで「重ねたぶん縮んでいる」ことを示す。
  - **エンドロール区間はスレート（`bg-slate-500`）**でクリップと区別。`clipsDuration` を prop で受け取って境界を決める。
- **注意**:
  - 色帯に新しい要素を足すときは `flex` の並べ方へ戻さないこと。オーバーラップを表現できなくなる。
  - テストは DOM 構造ではなく `data-testid="preview-timeline-bar"` を使う（クラス名でのセレクタはレイアウト変更で壊れた）。
- **テスト**: `previewSectionActionButtons.test.tsx` の「シークバーの区間表示」で、ディゾルブ時の前倒し配置・紫帯の位置と幅・ディゾルブ無しなら紫が出ない・エンドロール帯（9秒+5秒=14秒）を固定。`endrollTimeline.test.ts` で 5+5-1=9 秒、+エンドロール 5 秒 = 14 秒の算術を固定。

### 13-181. 自動サムネイルの撮影フレームを画面に出さない（拡大縮小時のチラつき）

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: 動画・画像の拡大率（`scale`）を変えるとプレビューが一瞬チラつき、**調整前（等倍相当）の映像や別の時刻のフレームが瞬間的に見える**。エンドロール限定だと思って 13-179 でガードしたが、**本編を表示中でも同じ現象が起きる**（表示位置が 6.33 秒でも、撮影用の 0.2 秒付近が一瞬見える）。
- **原因**: 自動プロジェクトポスターのキャプチャが
  1. `renderFrame(autoTime)` で撮影用フレームを描く
  2. **`await nextFrame()` で待つ ← ここでブラウザがその画を描画してしまう**
  3. 読み取る
  4. あとから表示位置へ描き戻す

  という順序だった。2 の await が「見せてはいけない中間フレーム」を実際に画面へ出していた。
- **対策**: **1 つの rAF コールバック内で「描く → 読む → 表示位置へ描き戻す」まで同期的に完了させる**。
  途中に await を挟まないため、ブラウザは復帰後の状態しか描画しない。
  - `captureOnce()` を rAF 内の同期処理へ書き換え、`nextFrame()` は廃止。
  - シーク促進のための `renderFrame(autoTime)` にも、**直後に `renderFrame(previousTime)` を同期で続ける**。
- **注意**:
  - **canvas を一時的に別状態へ描くときは、await を挟む前に必ず元へ戻す**。これが本件の一般則。
    「あとで戻すから大丈夫」は成立しない（await の時点で描画される）。
  - `isCanvasEffectivelyBlank()` / `createPosterDataUrlFromCanvas()` はどちらも内部で同期的に
    オフスクリーンへコピーするため、rAF 内から安全に呼べる。
  - 13-179 のエンドロールガードは残してある（無駄な撮影を避ける意味はある）が、
    チラつき対策としてはこちらが本命。
- **テスト**: `overlayPreviewRefresh.test.tsx` の「自動サムネイルのキャプチャはプレビューへ漏れない」。
  `renderFrame` の呼び出し列を見て、**撮影時刻（0〜1秒）の直後が必ず別時刻になっている**ことを検証する
  （復帰の描き戻しを外すと失敗することを確認済み）。「最後の呼び出しが表示位置か」だけでは
  リトライループの都合で偶然通ってしまい、バグを検出できなかった。

### 13-182. 位置調整 UI を「中央原点・上が＋」の共通座標系へ統一

- **ファイル**: `src/utils/centerOriginPosition.ts`(新規), `src/components/media/ClipItem.tsx`, `src/components/sections/OverlaySection.tsx`, `src/components/common/CaptionPositionField.tsx`, `src/constants/sectionHelp.ts`
- **問題**: 動画・画像 / ロゴ / キャプションで位置指定の操作性がバラバラだった。
  | | 単位 | 原点 | Y の向き |
  |---|---|---|---|
  | 動画・画像 | px（±canvas幅） | 中央 | 下が＋ |
  | ロゴ | %（0〜100） | 左上 | 下が＋ |
  | キャプション | %（0〜100） | 左上 | 下が＋ |
  加えて「左上原点・下が＋」は直感に反する（数値を増やすと下がる）。
- **対策**: **UI の表示・入力だけ**を「画面中央 = 0 / 横は右が＋ / 縦は上が＋ / -100〜+100%」へ統一。
  - 変換は `centerOriginPosition.ts` に集約: `fromTopLeftPercent` / `toTopLeftPercent`（ロゴ・字幕用）、`fromCenterPixels` / `toCenterPixels`（動画・画像用）。
  - ラベルも「横 (右+)」「縦 (上+)」に統一して向きを明示。
- **重要: 保存形式は一切変えていない**。
  - 型・`Serialized*`・IndexedDB の値は従来のまま（ロゴ/字幕は左上原点 %、動画・画像は px）。
  - 保存形式ごと変えると旧プロジェクトの見た目が崩れるリスクがあるため、意図的に変換層で吸収する方式を選んだ。
  - 描画側（renderFrame / drawLogoImageFrame など）も**一切変更していない**。
- **注意**:
  - **往復（保存値 → 表示 → 保存）で値が変わらないこと**が生命線。ここが崩れるとスライダーを触るたびに素材がじわじわ動く。`centerOriginPosition.test.ts` の「既存プロジェクトの位置が変わらない」で固定している。
  - 符号反転で `-0` が出るため、`clampCenterOrigin` / `roundCenterOrigin` の両方で `0` へ正規化している（入力欄に「-0」と出さない）。
  - 新しく位置系 UI を足すときは、生の保存値を直接スライダーへ繋がず必ずこの変換を通すこと。
  - `resetTransform`（動画・画像のリセット）は px 0 = 中央 0 なので変換不要。
- **テスト**: `centerOriginPosition.test.ts`（変換・往復・三者の向きが揃うこと・0除算）、`captionIndividualSharedFields.test.tsx` と `overlaySection.test.tsx` は新座標系での入出力へ更新。

### 13-183. キャプションのプリセット→カスタム引き継ぎ / 位置表示の丸め / 時刻表示の桁溢れ

3 件の UI 修正。

**(1) キャプション: プリセットからカスタムへ位置を引き継ぐ**
- **ファイル**: `src/utils/captionStyle.ts`, `src/components/common/CaptionPositionField.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`
- **問題**: 「下部」に合わせてから「カスタム」を押すと、既定値（中央寄り）へ飛んでしまい、下部を基準に微調整できなかった（ロゴ側は引き継げていた）。
- **対策**: `resolveCaptionPresetAsCustomPercent(position, layout)` を追加し、プリセットの描画位置を `resolveCaptionAnchor`（描画の単一ソース）経由で % 化する。`CaptionPositionField` に任意の `resolvePresetAsCustom` prop を足し、カスタム切替時にその値を初期値として渡す。未指定なら従来どおり既定値。
- **注意**: `padding = 50 * (canvasHeight/1080)`、fontSize も同じ captionScale を掛ける（preview の renderFrame と同一の導出式に揃えること。ずれるとプリセットとカスタムで位置が飛ぶ）。個別設定は「一括を継承」があるため `caption.overridePosition ?? settings.position` を実効プリセットとして使う。

**(2) 動画・画像の位置表示が小数だらけ**
- **ファイル**: `src/utils/centerOriginPosition.ts`, `src/components/common/MiniPreview.tsx`
- **問題**: `X: -179.20000000000002` のような表示。13-182 の中央原点 % → px 変換で浮動小数の端数が保存値に入っていた。
- **対策**: `toCenterPixels()` で px を整数へ丸める（1px 未満に意味がないため）。ミニプレビューの表示側でも `Math.round` する。

**(3) 時刻表示が "0:00.100" と 3 桁になる**
- **ファイル**: `src/utils/format.ts`
- **問題**: `formatTimeCentiseconds` が `(seconds % 1)` を丸めていたため、0.9999 秒で cs=100 となり **3 桁表示 + 秒の繰り上がり消失**（"0:00.100"）。エクスポート開始直後の 0 秒付近で顕在化。
- **対策**: **全体を 1/100 秒へ量子化してから**分・秒・1/100 秒へ分解する（`totalCs = floor(round(seconds*1000)/10)`）。59.9999 → `1:00.00` と分へも正しく繰り上がる。
- **注意**: 「端数を丸めてから桁を切り出す」順序が要点。剰余で先に分解すると必ず境界で溢れる。
- **テスト**: `format.test.ts` に繰り上がりケースと「常に `m:ss.cc`」の形式検証を追加（旧実装で 2 件とも失敗することを確認済み）。

### 13-184. エンドロール BGM フェードが書き出し・波形へ反映されない（渡し漏れ）

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/utils/timelineWaveform.ts`, `src/hooks/useTimelineWaveform.ts`
- **問題**:
  1. **書き出したファイルで BGM が消えない**。プレビューでは正しくフェードするのに、MP4 では音量そのまま。
  2. プレビューの**音量波形が細くならない**（設定と見た目が食い違う）。
- **原因**:
  1. `usePreviewEngine` には export audio sources を組み立てる箇所が **2 か所**ある（プレビューキャッシュ生成用 と 本番の `startWebCodecsExport` 用）。13-176 で**前者にだけ** `clipsDuration` / `endrollBgmFadeOut` を渡しており、本番の書き出しには届いていなかった。export エンジン側のエンベロープ実装自体は正しかった。
  2. 波形合成 `composeTimelinePcm()` はクリップ相対のフェードしか掛けておらず、エンドロール区間の減衰を知らなかった。
- **対策**:
  - 本番の `startWebCodecsExport` 呼び出しにも同じ 2 フィールドを渡す。
  - `composeTimelinePcm` / `buildTimelineWaveform` に任意の `endrollBgmFade: { fadeStartSec }` を追加し、**BGM の placement にだけ**線形減衰を掛ける（ナレーション・動画音声は対象外）。`useTimelineWaveform` が overlayStore から算出して渡し、`placementSignature` にも含めて設定変更で作り直す。
- **注意**:
  - **export audio sources は 2 か所ある**。エクスポートに関わるフィールドを足したら両方へ渡すこと（片方だけだと「プレビューでは効くのに書き出しでは効かない」になる）。
  - 波形は BGM だけが対象。`placement.kind === 'bgm'` で判定する。
  - OFF・エンドロール削除（画像なし）・範囲外の `fadeStartSec` はいずれも無効化され、従来どおりの波形・音声に戻る。
- **テスト**: `endrollOverlay.test.ts` の「プレビューと書き出しの BGM フェードが一致する」で両者のカーブが同一であること・OFF/削除時に減衰しないことを固定。`timelineWaveform.test.ts` の「エンドロール区間の BGM フェード」で波形の減衰・ナレーション非対象・無効時の不変を固定。

### 13-185. エンドロール区間のナレーション打ち切りを書き出しにも入れる

- **ファイル**: `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/endrollBgmAutoAdjust.test.ts`(新規)
- **仕様（確定）**: エンドロール区間では **BGM は流し続け、ナレーションは鳴らさない**。
  ナレーションを被せるオプションは**作らない**（実運用でエンドロール中に語りを入れる場面がほぼ無いため）。
- **問題**: 13-176 でプレビューの描画ループにだけ抑止を入れており、**書き出しには入っていなかった**。
  配置計算 `resolvePipelineClipEffectivePlayback` は totalDuration（エンドロール込み）基準なので、
  ナレーションはエンドロールへ跨がって配置される。結果「プレビューでは切れるのに書き出しでは鳴る」。
- **対策**: export 側に `endrollNarrationCutoff`（= clipsDuration）を追加し、
  ナレーションの `playDuration` を本編末尾でクランプする。開始が cutoff 以降なら丸ごとスキップ。
  BGM クリップは同じ経路を通るため `isBgmClipId()` で対象外にする。
- **BGM 自動調整との関係（確認済み・正常）**: 末尾合わせの基準は `totalDuration`。
  自動調整 ON なら BGM はエンドロール終端まで伸び、音源が足りなければそこで終わる。
  複数 BGM では末尾クリップだけが対象。OFF なら設定どおり（エンドロールでは鳴らない）。
- **注意**:
  - `clipsDuration` は BGM フェードのオプションとは独立に**常に**渡すこと。
    ナレーション打ち切りはフェード OFF でも必要。
  - エンドロール関連で「片側だけ実装」が繰り返し起きている（13-184 の BGM フェードも同型）。
    プレビューへ入れたら**必ず export にも同じ抑止／エンベロープを入れる**。
- **テスト**: `endrollBgmAutoAdjust.test.ts`。BGM 自動調整 5 件（延長・音源不足・OFF・エンドロール無効・複数BGM）と、
  ナレーション打ち切り 4 件（跨がりを本編末尾で切る・エンドロール開始後は鳴らさない・本編内は不変・エンドロール無効時は不変）。

### 13-186.【失敗・差し戻し済み】export での次動画プリバッファ拡大は全体のフレームレートを落とす

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/previewPlatform.ts`, `src/test/standardPreviewStallRecovery.test.ts`
- **元の症状**: 2 本の動画をつないだとき、**プレビューは滑らかなのに書き出した MP4 だけ**つなぎ目で数フレーム飛んだようにカクつく。
- **調査で分かったこと（事実として有効）**:
  - 「video→video 境界で次動画を `preload='auto'` + `trimStart` 待機させる」処理が
    `isStandardLivePreviewPlayback`（`!_isExporting` を含む）で **preview 限定**にゲートされている。
  - そのため書き出しでは境界で次動画が未デコードになり、待つあいだ壁時計だけが進んで
    `exportFrameIndex = floor(elapsed * FPS)` が飛ぶ。**つなぎ目カクつきの直接原因はこれ**。
- **試した対策と結果（❌ 差し戻し）**: ゲートから `isExporting` を外し export でも準備するようにした。
  → **動画全体の実効フレームレートが目に見えて低下**（ユーザー実機で明確に悪化）。つなぎ目より全体の劣化が大きい。
  - **理由**: export 中は VideoEncoder への投入と Canvas 転送で帯域・CPU を使い切っている。
    そこへ次動画のデコードを常時走らせると、**現在描画中のフレーム生成そのものが遅くなる**。
    境界の数フレームを救うために全体を犠牲にする取引になっていた。
- **禁止事項（再発防止）**:
  - **export 中に追加のデコード・prefetch を常時走らせる方向へ戻さないこと**。
    `shouldPrebufferNextVideoAtBoundary` に `isExporting: true` を通す変更は同じ劣化を招く。
  - 併せて棄却済み（シミュレーション検証）:
    - タイムラインのフレーム駆動化 → `holdFrame` で時計が止まり [[export-quality-regression-2026-03-27]] を再来。
    - 1 ティックの進みフレーム数クランプ → **落ちるフレーム総数は変わらない**（22→22、飛びが分散するだけ）。上限 1 は映像が早く終わる。
- **現状**: ゲートは preview 限定のまま（＝従来どおり）。**つなぎ目のカクつきは未解決**。
  次に試すなら「常時デコード」ではなく、**境界直前の短時間だけ**・**1 本だけ**準備するなど
  追加負荷を時間的に限定する方向が候補。ただし export の帯域はすでに飽和している前提で慎重に測ること。
- **テスト**: `standardPreviewStallRecovery.test.ts` の `shouldPrebufferNextVideoAtBoundary` で
  **export では false** を固定（誤って再拡大したら落ちる）。


### 13-187. standard export の video→video 境界は active decode 待ちの間だけ時計を止める

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/previewPlatform.ts`, `src/test/standardPreviewEngine.test.tsx`, `src/test/standardPreviewStallRecovery.test.ts`
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari runtime と shared contract は変更しない。
- **元の症状**: 2 本の動画をつないだ MP4 で、全体尺は正しいままつなぎ目だけ数フレーム飛ぶ。preview は滑らか。13-186 の export 常時プリバッファは全体 FPS を落としたため差し戻し済み。
- **対策**:
  - 次動画は従来どおり inactive 中は `preload='metadata'` のままにし、export 中の追加 decode / prefetch を現在動画と並走させない。
  - video→video の次動画が active 化した先頭 0.5 秒以内で、現在フレームが未デコード（`readyState < 2` / `seeking` / 寸法0）または target source time と未同期なら、**その境界でだけ** `exportTimelineSecRef` を固定する。
  - 固定中も rAF と `renderFrame` は維持し、active 動画の `play()`・必要時1回だけの trimStart 合わせを進める。一方、未描画の `exportFrameIndex` は `exportRenderedFrameIndexRef` / `createRenderedFrameTracker` へ公開しないため、Encoder は同じ Canvas の先行複製を行わない。
  - CFR の整数 microsecond 丸めを考慮し、境界時刻以上になる最初の `getExportFrameTiming()` slot を固定先にする（30fps・5.000秒境界では index 150 が 4.999950秒、次動画の最初の slot は index 151）。
  - 描画可能かつ同期済みになったら同じ slot を1回公開して再開し、その境界を処理済みにして再停止しない。decoder error は待たず、その他の固着は5秒 timeoutで従来挙動へ戻して無限停止を防ぐ。
- **守る不変条件**:
  - 動画 export 全体をフレーム駆動化しない。通常区間は既存の native 1x 連続再生 + wall dilation（13-166）を維持する。
  - VideoEncoder backpressure の pause/resume（13-153）を変更しない。
  - export 中の次動画常時 prefetch を再導入しない。境界待ちと全体フレームレートの両方を実機比較する。
- **自動テスト**:
  - 境界直前 index 149 → 境界直前 CFR slot 150 → 次動画先頭 151 → 152 が、未デコード待ち1秒を挟んでも `renderSkipCount=0` / `skippedFrames=0` で連番になることを確認。
  - 待機中も次動画の `preload` が `metadata` のままであること、通常 preview / image→video / 境界窓外へ波及しないこと、5秒 timeoutを確認。
  - `npm run test:run`: 1295件成功、`npm run typecheck` / `npm run build` 成功。
- **実機確認（必須）**: 同じ素材・同じ出力設定で、(1) video→video のつなぎ目に欠落がないこと、(2) 動画全体の実効フレームレートが13-186差し戻し前の品質を維持することを両方確認する。完了ログの `renderSkipCount` / `skippedFrames` / `distinctRenderedFrames` と `standard.export.timeline.videoBoundaryPaused/Resumed/Timeout` を併せて採取する。


### 13-188.【実動画再調査】export 開始 video も future data 待ちで時計を止める

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/previewPlatform.ts`, `src/test/standardPreviewEngine.test.tsx`, `src/test/standardPreviewStallRecovery.test.ts`
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari runtime、shared contract、export engine は変更しない。
- **13-187 後も残った症状**: 次動画の active decode 待ちを入れても、実機 MP4 の video→video 境界で小さなフレーム飛びが残った。全体品質の低下は見られなかった。
- **提供動画の全フレーム比較（2026-08-10）**:
  - Filmora: 20.000秒 / 24fps / 480フレーム。Turtle Video: 20.010秒 / 30fps / 601フレーム。
  - Turtle frame 300（10.000秒）は Filmora frame 235（9.792秒相当）、次の Turtle frame 301（10.033秒）は Filmora frame 240（10.000秒相当）へ対応した。Filmora frame 236〜239 相当の約4フレームを1回でまたいでいた。
  - Turtle 境界の隣接フレーム差分 MAE は 9.067、全体 p95 は 4.466。通常上位5%の約2倍の変化として計測できた。
  - 33.333ms 全フレーム freeze 解析では Filmora に該当なし、Turtle に 0.067〜0.267秒（7 samples）の静止区間を検出した。
  - 内容照合では1本目が Filmora より約0.19〜0.23秒遅れたまま進み、2本目は約0.02〜0.07秒差へ戻る。したがって残存原因は「次動画先頭の欠落」だけでなく、**最初の video が HAVE_CURRENT_DATA の段階で export 時計と同時開始され、native play の立ち上がり中に時計だけ約0.2秒先行したこと**。境界で2本目を正しい先頭へ合わせると、未再生だった1本目末尾が飛んで見える。
- **追加対策**:
  - 13-187 の境界限定 stall をタイムライン先頭の video にも適用する。
  - video head は描画可能な `HAVE_CURRENT_DATA(2)` だけで再開せず、将来フレームを持つ `HAVE_FUTURE_DATA(3)`、`paused=false`、`seeking=false`、寸法あり、target 同期を満たすまでだけ `exportTimelineSecRef` を固定する。
  - decoder が温まる間に target から外れた場合は、温まった後に1回だけ anchor target へ戻す。毎フレーム seek は行わない。
  - active 動画の `play()` だけを進め、inactive 動画は従来どおり `preload='metadata'`。常時追加 decode / prefetch は再導入しない。
  - play failure、素材 error、5秒 timeout は従来経路へフォールバックし、無限停止させない。
- **回帰テスト**:
  - export 先頭 video を `readyState=2` のまま200ms進めても timeline/frame index が0に固定され、`readyState=3` 後に index 0→1を `renderSkipCount=0` / `skippedFrames=0` で公開する。
  - video→video 境界も `readyState=3` まで待ち、既存の index 149→150→151→152 と `preload='metadata'` を維持する。
- **実機再検証（必須）**: 同じ2素材で再出力し、冒頭0.067〜0.267秒の静止区間が消えること、10秒境界で Filmora frame 236〜239 相当をまたがないこと、全体の滑らかさが悪化しないことを同時に確認する。


### 13-189.【実機成功確認済み】video→video export 境界対策の完了条件とデグレ確認

- **実機確認結果（2026-08-10）**: ユーザーが 13-188 適用後に同じ再現条件で再書き出しし、**10秒付近のvideo→video境界カクつきが解消**したことを確認した。13-186 の失敗時に発生した**動画全体の品質低下も見られない**。13-187 + 13-188 の組み合わせを現行の成功実装とする。
- **成功理由**:
  - inactive動画は `preload='metadata'` のままなので、Encoder/Canvasと次動画の常時デコードを競合させない。
  - export開始videoとvideo→video先頭が `HAVE_FUTURE_DATA(3)` へ入るまで、その短い区間だけexport時計を止める。
  - 通常区間は実機実績のあるnative 1x連続再生 + wall dilationを維持し、全体をフレーム駆動化しない。
- **将来の変更で守る不変条件**:
  - export中の次動画常時prefetch、毎フレームseek、動画export全体のframe-count駆動、1tickクランプを再導入しない。
  - `HAVE_CURRENT_DATA(2)` だけでvideo head待機を解除しない。`HAVE_FUTURE_DATA(3)`、非paused、非seeking、寸法、target同期を一体で扱う。
  - backpressure pause/resume（13-153）と倍速wall dilation（13-166）を別責務として維持する。
  - standard限定を維持し、apple-safariへ根拠なくコピーしない。
- **最小の実機デグレ確認（関連変更ごとに必須）**:
  1. **冒頭**: 最初の0.0〜0.3秒に静止、黒、同一フレームの長い保持がない。
  2. **境界**: 動きが連続する2動画をトランジションなしで接続し、境界の前後0.3秒を通常再生とコマ送りで見て、飛び・重複・黒フレームがない。
  3. **全体品質**: 冒頭から末尾まで通して見て、境界改善と引き換えの全体FPS低下、周期的なカクつき、後半の静止/黒画面がない。
  4. **尺と音声**: MP4総尺がタイムラインと一致し、境界前後および末尾で映像と音声がずれない。
  5. **書き出し後preview**: 完了直後に通常previewを再生し、黒点滅・静止・音漏れ・再生不能がない。
- **推奨マトリクス（リリース前またはexport基盤変更時）**:
  - 出力: HD / FHD、短尺 / 30秒以上。
  - 素材fps: 24 / 30 / 60fpsのうち入手できる組み合わせ。
  - trim: 先頭videoのtrimStart=0 / 0より大きい、次videoのtrimStart=0 / 0より大きい。
  - 速度: 1xを必須、2x以上を1ケース（wall dilation回帰）。
  - 並び: video→videoを必須、image→videoも1ケース（対象外経路への波及確認）。
  - 負荷: FHDまたは長尺でEncoder backpressureが発生し得るケースを1本。
- **ログ・自動検証**:
  - `standard.export.timeline.videoBoundaryPaused` と `...Resumed` が `boundaryKind='export-start'` / `'video-to-video'` で対応し、通常素材で `...Timeout` / `...Cancelled` が出ない。
  - 完了時の `renderSkipCount` / `skippedFrames` が0を理想とし、少なくとも基準出力より増えていない。`distinctRenderedFrames` が期待総フレームから不自然に欠けない。
  - 自動回帰は `standardPreviewEngine.test.tsx`、`standardPreviewStallRecovery.test.ts`、`standardFlavorRegression.test.ts`、`exportTimeline.test.ts`を最低限実行し、リリース前は `npm run test:run`、`npm run typecheck`、`npm run build`を実行する。

### 13-190. プレビュー背面は常に黒（終端ガードで前フレームを残さない）

- **ファイル**: `src/utils/previewCanvasClear.ts`（新規）, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/test/previewCanvasClear.test.ts`（新規）
- **問題**:
  - タイムライン**終端付近で停止したまま**クリップの位置・拡大を編集すると、ずらして空いた領域に**前フレームの映像が残った**。期待は黒。
  - 原因は黒クリアの抑止条件。`shouldGuardNearEnd`（停止中かつ終端0.1秒以内）と `shouldGuardAfterFinalize`（ファイナライズ直後かつ停止中）が成立すると `fillRect` による黒クリアごと止まり、**canvas に残った前フレームの上へ移動後のクリップが重ね描き**されていた。
  - 終端ガードの本来の目的は「**描くものが無い**フレームで黒を出して点滅させない」ことであり、描画対象があるフレームまで止める必要はなかった。
- **対策**:
  - クリア判定を純粋関数 `shouldClearPreviewCanvas()` へ集約し、standard / apple-safari の両フレーバーから共通利用する（判定の二重管理を防ぐ）。
  - **描画対象クリップがある（`activeIndex !== -1`）かつ `holdFrame` でも `holdAtTimelineEnd` でもない**フレームでは、終端ガードより黒クリアを優先する。
  - hold 系の抑止（Android の `suppressAndroidPreviewClear`、export 直後の `suppressPostExportHoldClear`、`holdFrame`）は**従来どおり最優先で維持**する。これらは前フレーム保持が目的なのでクリアしてはならない。
  - `forceStartClear` / `blackoutFadeTail` の優先順も従来のまま（hold 抑止 → 強制クリア → holdFrame → 描画対象 → 終端ガード）。
- **注意**:
  - 「背面には常に黒。動画・画像を残さない」が仕様。ずらした領域へ別クリップが見える状態は**不具合**であり、余分な描画は負荷にもなる。
  - 終端ガードを**描画対象があるフレームへ再び広げない**こと。広げると本不具合が再発する。
  - 逆に hold 系の抑止を外すと、Android のブラックアウト（13-x の hold 対策）や export 直後の黒点滅が再発するため、`shouldClearPreviewCanvas()` の早期 return 順序を変えない。
  - apple-safari には Android / post-export の hold 抑止が無いため、該当引数は `false` 固定で渡す。フレーバー固有の抑止条件を共通関数側へ持ち込まない。
  - 自動回帰は `previewCanvasClear.test.ts`（13ケース）で固定。前フレーム保持の各ケースと、終端ガード下でもクリアされることの両方を検証している。

### 13-191. standard export は `latencyMode=realtime` を明示し、VideoEncoder の周期的な処理待ちを減らす

- **ファイル**: `src/utils/videoEncoderConfig.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/videoEncoderConfig.test.ts`
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari runtime、壁時計 dilation、native 1x 連続再生、backpressure pause/resume、queue 上限、bitrate は変更しない。
- **実機ログで確認した問題（2026-08-10 / Windows 11 / Edge 151 / HD 30fps）**:
  - 84.36秒・2531フレームのexportで、`encodeQueueSize` が90へ達して30までdrainする停止が20回発生した。停止は合計58.07秒（平均2.90秒、最大3.59秒）で、映像処理全体は143.84秒だった。
  - Canvas描画は平均1.43ms、`VideoEncoder.encode()` 呼び出しは平均0.02ms、rAFは平均16.83msであり、メインスレッド描画ではなく**非同期VideoEncoder処理**がボトルネックだった。
  - `prefer-hardware` は交渉成功していたが `latencyMode` は未指定だった。WebCodecs仕様の既定値は `quality` であり、従来コメントの「未指定=realtime相当」は誤りだった。
- **対策**:
  - 設定候補を `prefer-hardware + realtime` → `no-preference + realtime` → 従来の `prefer-hardware` → 従来の `no-preference` → baseline の順に交渉する。
  - `realtime` が未対応でも従来候補を残す。`isConfigSupported()` の正規化結果が明示値を省略しても、候補へマージして `realtime` / AVCC 指定を失わない。
  - 採用した `latencyMode` を設定ログへ追加する。backpressure停止回数・合計/最大停止時間を `[DIAG-ENCODER-PRESSURE]` へ記録し、同期APIの処理時間だけを見て「healthy」と誤診しない。
  - flush後に投入フレーム数と出力チャンク数を比較し、`realtime` 実装がフレームを落とした場合は `[DIAG-7b] VideoEncoder 出力フレーム欠落を検出` を残す。
- **守る不変条件**:
  - `latencyMode:'quality'` を明示しない。**未指定も仕様上はquality**なので、低遅延を意図する候補では必ず `realtime` を明示する。
  - 速度改善を理由に動画export全体のフレーム駆動化、毎フレームseek、次動画常時prefetch、1tickクランプを再導入しない。
  - queue 30/90、bitrate、CFR timestamp、動画と時計を同時停止する13-153の安全弁を弱めない。
  - `realtime` は低遅延優先のヒントなので、実機再検証では処理時間だけでなく `outputGap=0`、冒頭・境界・全体の滑らかさ、後半黒画面なしを同時に確認する。

### 13-192. standard export の WebCodecs encoder は全終了経路で明示解放し、次回 export へ持ち越さない

- **ファイル**: `src/utils/webCodecsEncoderLifecycle.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/webCodecsEncoderLifecycle.test.ts`
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari runtime、動画タイムライン、native 1x 連続再生、backpressure の queue 30/90、bitrate、CFR timestamp は変更しない。
- **2回目以降の実機ログで確認した問題（2026-08-10 / Windows 11 / Edge 151 / HD 30fps）**:
  - 13-191 適用後も、84.36秒・2531フレームの2回目以降のexportで backpressure 待機が18回、合計54.65秒、最大3.63秒発生し、映像処理全体は139.76秒だった。`prefer-hardware + realtime` の交渉は成功し、`outputGap=0` でも、周期停止は十分には解消していなかった。
  - 通常の standard export は `VideoEncoder` / `AudioEncoder` を生成して flush していたが、成功・失敗・中断のいずれでも `close()` せず、終端 `finally` には「GCに任せる」と記載されていた。キャプション専用 offline encode は既に明示 close しており、通常経路だけ寿命管理が欠けていた。
  - 未close encoder は codec system resources を次回開始まで保持し得る。さらに encoder の output callback が muxer と完成出力バッファを参照するため、前回セッションが回収されるまで次回の encoder と資源競合する。ブラウザ再読込後の初回は良いが、同一画面の2回目以降で悪化する再現条件と一致する。
- **対策**:
  - active な video/audio encoder と所有 `exportSessionId` を ref へ保持し、成功・失敗・中断の全経路から `closeWebCodecsEncoderSafely()` で明示解放する。
  - user cancel / supersede / unmount 系は abort 後に即時 close する。終端 `finally` でも必ず close し、呼び出しは冪等にする。
  - 古いセッションの遅延 `finally` が新しいセッションを閉じないよう、`session-finally` では `exportSessionId` の所有権が一致する場合だけ解放する。新規 encoder 作成前に残留があれば防御的に解放する。
  - `[DIAG-ENCODER-LIFECYCLE] WebCodecs encoderを解放` に reason と video/audio の close status を記録する。正常完了では `reason='session-finally'`、両方 `closed`（既にブラウザ側で閉じていれば `already-closed`）を期待する。
- **添付MP4の判定**:
  - 映像2531フレーム・音声3955チャンク、映像84.359392秒・音声84.359396秒で A/V 尺は一致し、ログも `outputGap=0`、末尾補完0、backpressure drop 0。backpressure の18停止時刻と、フレーム解析で見つかった静止区間は大半が一致せず、周期停止がそのまま出力MP4へ焼き込まれた証拠はない。
  - 41〜44秒台の静止検出は1〜1.5秒の短尺セグメント境界群、80〜82秒台の同一フレーム列は終盤素材内に集中している。出力全体の周期停止とは区別して扱う。
- **守る不変条件**:
  - 再実行速度改善を理由に、動画export全体のフレーム駆動化、毎フレームseek、次動画常時prefetch、1tickクランプを再導入しない。
  - close は必ず flush/finalize の完了後、または abort 後に行う。正常処理中の encoder を先に閉じて出力チャンクを欠落させない。
  - 実機再検証は同じプロジェクトを**画面再読込なしで最低3回連続export**し、各回の `[DIAG-ENCODER-PRESSURE]`、`[DIAG-ENCODER-LIFECYCLE]`、`[DIAG-7b] outputGap`、MP4のA/V尺、冒頭・境界・後半の滑らかさを比較する。
- **自動回帰**: lifecycle 7ケースを含む `npm run test:run` 1331件、`npm run typecheck`、`npm run build` が成功。lint は既存の `src/utils/narrationDelivery.ts` の `no-useless-escape` 2件で失敗し、今回差分の新規エラーはない。

### 13-193. standard export はプリレンダリング音声を完全排出してから映像タイムラインを開始する

- **ファイル**: `src/utils/webCodecsEncoderLifecycle.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/webCodecsEncoderLifecycle.test.ts`
- **対象 flavor**: **standard（Android / PC）のプリレンダリング音声パスのみ**。apple-safari、live audio fallback、動画タイムライン、native 1x 連続再生、queue 30/90、bitrate、CFR timestamp は変更しない。
- **13-192 後の実機ログで確定した残存問題（2026-08-10 / Windows 11 / Edge 151 / HD 30fps）**:
  - encoder の明示解放は正常に働き、同じ84.36秒・2531フレームの処理待ちは **18回 / 合計54.65秒 / 139.76秒** から **3回 / 合計8.55秒 / 93.04秒** まで改善した。完了時は video/audio とも `closed` であり、残存症状を前回encoderの持ち越しだけで説明してはならない。
  - `feedPreRenderedAudio()` は989個の `AudioData` を同期投入し、直後の `AudioEncoder.encodeQueueSize` は984だった。その出力は3,955 AAC chunkとなり、12:49:30.576〜12:49:34.186の約3.6秒間、映像ループと同時に main thread 上の output callback / muxer追加 / 診断ログを実行していた。
  - 添付MP4の30fps全フレーム解析では、**1.367〜1.467秒、1.667〜1.767秒、2.033〜2.133秒** に連続同一フレームを検出し、直後の隣接画面差分は前回出力の約2倍まで跳ねた。ユーザーが見た「一瞬止まり、その後早送りに見える」と一致する。
  - `[DIAG-215]` は `distinctRenderedFrames=2531` / `renderSkipCount=0` を healthy と判定したが、これは timeline の frame index が連番だったという意味にすぎない。`HTMLVideoElement` のデコード画面だけが止まったまま Canvas を連番で取り込むケースは検出できない。
- **根本原因**:
  - `offlineAudioDone=true` は音声データを **AudioEncoderへ投入し終えた時点**で立てており、エンコード出力の完了を意味していなかった。
  - その状態で `onAudioPreRenderComplete` が映像ループを開始するため、音声3,955 callbackと動画のdecode / Canvas draw / VideoEncoderが競合した。rAF自体は約60fpsで動いても、参照元videoの画だけが止まり、同一画の連続と後続内容へのジャンプがMP4へ焼き込まれた。初期VideoEncoder queueも膨らみ、冒頭側のbackpressure停止へつながった。
- **対策**:
  - プリレンダリング音声をfeedした直後に `AudioEncoder.flush()` を待ち、全output callbackとmuxer追加が完了してから `offlineAudioDone=true` / `onAudioPreRenderComplete` へ進む。
  - flush待機は `AbortSignal` とraceし、cancel / supersede / unmount時に待ち続けない。キャンセル以外のflush失敗は握り潰さずexport失敗として伝える。
  - `standard.export.audioPreRenderDrained` に排出時間、output chunk/bytes、queue sizeを記録する。正常時は映像開始前に `encodeQueueSize=0` を期待する。
  - 音声output中の進捗ログを50 chunkごとから500 chunkごとへ減らし、診断可能性を残しながら高頻度のstore/console更新を抑える。最終のchunk数・bytes・A/V終端診断は従来どおり残す。
- **守る不変条件**:
  - backpressureは映像欠落を防ぐ安全弁なので、停止を隠すためにqueue 30/90やtimeline/video同時pauseを外さない。本対策はqueueへ到達する前の音声・映像競合を除く。
  - 音声のサンプル数、128kbps AAC設定、終端clamp、映像30fps、6Mbps等の解像度別bitrate、CFR timestampを変更しない。
  - `shouldPreRenderAudio` がfalseのtrack-processor / script-processor経路を事前flushしない。これらは映像と同時に音声を取得する必要がある。
  - 診断でframe indexが連番でも出力内容が滑らかとは限らない。実害報告時はMP4の全フレーム差分も確認する。
- **自動回帰**: 音声flush完了まで境界を解放しないこと、未完了flushをabortできること、非abortエラーを伝播することを `webCodecsEncoderLifecycle.test.ts` で固定。エクスポート周辺113テスト、全1334テスト、`npm run typecheck`、`npm run build` が成功。lintは既存の `src/utils/narrationDelivery.ts` の `no-useless-escape` 2件だけで失敗し、今回差分の新規エラーはない。
- **実機再検証（必須）**: 同一プロジェクトを画面再読込なしで最低3回連続exportし、各回で (1) `standard.export.audioPreRenderDrained` が `[DIAG-READY]` より前かつqueue 0、(2) `[DIAG-ENCODER-PRESSURE]` の回数・合計停止時間が基準3回/8.55秒以下、(3) MP4冒頭0〜3秒に上記の連続同一フレームと直後ジャンプがない、(4) `outputGap=0`、2531フレーム、A/V終端差1ms以内を確認する。

### 13-194. standard export のプリレンダリング音声は映像を完全排出した後にencodeする

- **ファイル**: `src/utils/webCodecsEncoderLifecycle.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/webCodecsEncoderLifecycle.test.ts`
- **対象 flavor**: **standard（Android / PC）のプリレンダリング音声パスのみ**。apple-safari、track-processor / script-processor、プレビュー、動画タイムライン、native 1x連続再生、queue 30/90、bitrate、CFR timestampは変更しない。
- **13-193 の実機評価（2026-08-10 / Windows 11 / Edge 151 / HD 30fps）**:
  - 音声を映像前に完全排出した出力MP4は、映像2531フレーム・音声3955チャンク、A/Vとも84.359秒、`outputGap=0`を維持した。全フレーム解析でも13-193以前にあった冒頭1〜2秒台の短い同一フレーム列が消え、**出力動画の冒頭乱れには効果があった**。
  - 一方、VideoEncoderのconfigureから映像開始までが0.409秒から5.917秒へ延びた。backpressureは13-192直後の3回 / 合計8.55秒から15回 / 合計42.38秒へ悪化し、実効映像処理は27.2fpsから19.8fps、全体は93.04秒から127.83秒になった。
  - Canvas描画平均1.47ms、`VideoEncoder.encode()`平均0.01ms、rAF平均59.73fpsで、同期描画やプレビューloopではなく非同期VideoEncoder排出が待ち時間の実体だった。したがってqueue閾値を広げても総処理時間は短くならず、メモリとフレーム欠落リスクだけが増える。
- **根本原因と判断**:
  - 13-193は音声と映像の同時実行を止めた点は正しかったが、**configured済みVideoEncoderを長尺音声のAAC encode / muxer処理中に数秒idleへ置く順序**が性能を後退させた。
  - 音声・映像の並走へ戻すと出力動画の冒頭乱れが再発し得るため、直列化は維持し、順序だけを「映像→音声」へ変更する。音声bufferのOfflineAudioContext生成は従来どおり映像開始前に完了させる。
- **対策**:
  - `ensurePreRenderedAudioBuffer()` の結果を保持し、映像loop開始前にはAudioEncoderへ投入しない。VideoEncoderは準備直後から連続稼働させる。
  - 映像フレームを全投入後、`VideoEncoder.flush()`で全output callback / muxer追加を完了してから、保持した音声bufferを`feedPreRenderedAudio()`へ渡し、続けて`AudioEncoder.flush()`する。
  - `runVideoThenAudioEncoderPhases()`で **video flush → audio feed → audio flush** の順序とAbortSignalを共通化する。`standard.export.audioPreRenderDeferred` / `standard.export.videoPhaseDrained` / `standard.export.audioPreRenderDrained`で実機上の各境界を診断できるようにする。
- **品質・デグレ防止**:
  - MP4 muxerへ渡す映像・音声chunkの内容、timestamp、bitrate、サンプル数、終端clamp / paddingは変更しない。トラック間の投入順だけを変え、各encoderをflushしてから次フェーズへ進むため、並走時の参照元video停止を再発させない。
  - 長尺音声のAAC処理は映像完了後に数秒まとまって見える可能性がある。これは周期停止ではなくファイル確定前の直列音声処理であり、出力URLができるまでは既存UIの「保存ファイル作成中」を維持する。
  - VideoEncoder単体の実効性能が30fps未満の端末では、フレーム欠落を防ぐbackpressure待機が残り得る。その場合は品質を守るための端末依存待機として扱い、queue 30/90、timeline/video同時pause、bitrateを速度目的で弱めない。
- **自動回帰**: video flush完了前にaudio feedしないこと、audio flush完了前に次へ進まないことを含むlifecycle 11ケース、エクスポート・プレビュー周辺114テスト、全1335テスト、`npm run typecheck`、`npm run build`が成功。lintは既存の`src/utils/narrationDelivery.ts`の`no-useless-escape` 2件だけで失敗し、今回差分の新規errorはない。
- **実機再検証（必須）**: 同一プロジェクトを画面再読込なしで最低3回連続exportする。(1) `audioPreRenderDeferred`が`[DIAG-READY]`より前、(2) `videoPhaseDrained`が`[DIAG-4]`より前、(3) `[DIAG-ENCODER-PRESSURE]`の回数・合計停止時間が15回 / 42.38秒から減る、(4) `outputGap=0`、2531フレーム、A/V終端差1ms以内、(5) MP4冒頭・境界・後半の滑らかさを確認する。単体VideoEncoderでも15回前後の待機が残る場合は、現行画質とフレーム完全性を保つ範囲の追加最適化余地は小さいと判断する。

### 13-195. export後の共有media再マウントは旧DOM参照を破棄し、post-export preview guardを次回exportへ持ち込まない

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/turtle-video/mediaRemount.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/mediaRemount.test.ts`, `src/test/strandedPreviewVideoReset.test.ts`, `src/test/turtleVideoExportWiring.test.tsx`
- **対象 flavor**: 主因はstandardのPC連続export。共有mediaの再マウント境界は`TurtleVideo`にあるため、通常プレビュー停止とapple-safari固有exportを変えない条件を守る。
- **13-194 後の実機評価（2026-08-11 / Windows 11 / Edge 151 / HD 30fps / 3回目）**:
  - `audioPreRenderDeferred` → 映像 → `videoPhaseDrained` → 音声feed/flushの順序は正しく、映像2531フレーム・音声3955チャンク、A/Vとも84.359秒、`outputGap=0`だった。前回の音声・映像競合へは戻っていない。
  - backpressureは9回 / 合計24.384秒 / 最大3.543秒まで減ったが、`[DIAG-215]`は`submittedFrameCount=2531`, `distinctRenderedFrames=2357`, `duplicateSubmissionCount=174`, `effectiveRenderFps=20.17`を記録した。全フレーム解析でも9.567〜12.000秒の約2.43秒を含む静止区間があり、出力フレーム数が連番でも参照元videoの内容停止は残っていた。
  - export完了時の`preview.postExport.mediaRemount.wait result=ready`は01:17:17.453に出た一方、新しい12個のvideoのロード完了は01:17:17.911〜18.234だった。待機処理がReact commit前の**古い`mediaElementsRef`**（readyState済み）を見て、約0.46秒早く偽のreadyを返していた。
- **根本原因**:
  - `setReloadKey()`前に旧mediaをpauseしても`mediaElementsRef.current`を空にしていなかったため、再マウント待機が新DOMではなく旧DOMのreadyStateで成立した。結果として完了直後の復旧が実質未完了のまま次回exportへ進み得た。
  - `exportRanSinceLastPreviewRef`はexport後の通常プレビューを保護するguardだが、`canRequestPlay`で`_isExporting`を除外していなかった。2回目以降のexportでもreadyState 1のvideoに対する`play()`を抑止し、参照元画面の停止と連続同一フレームを助長した。
  - 生成済みexportを停止ボタンで閉じる経路はURL/UIだけを消し、共有decoderを明示的には初回相当へ戻していなかった。
- **対策**:
  - `releaseSharedMediaElementsForRemount()`で旧video/audioをpauseし、`mediaElementsRef.current`を空registryへ差し替えてから`setReloadKey()`する。待機はReactが登録した新DOM要素だけを対象にし、metadata取得後に各`trimStart`へseekする。
  - post-export guardによるplay抑止は`!isExporting`の通常プレビューだけに限定する。guard自体と「45 drawable frame後にclear」は維持し、プレビューのdecoder wedge対策を弱めない。
  - 停止ボタンでは、生成済み`exportUrl`があった場合だけ共有mediaを再マウントする。通常プレビューの停止では再マウントせず、既存要素・キャッシュを再利用する。export完了直後の既存eager remountも同じ修正版を通るため、停止ボタンを押さず連続exportする経路も復旧対象になる。
  - `preview.postExport.mediaRemount.wait`へ`previousElementCount`, `pausedMediaCount`, `durationMs`を追加し、旧要素解放と新要素待機を実機ログで判別できるようにする。
- **守る不変条件**:
  - 映像30fps、解像度別bitrate、CFR timestamp、queue 30/90、backpressure時のtimeline/video同時pause、映像→音声flush順、MP4 muxer入力は変更しない。速度目的でフレーム欠落や画質低下を許容しない。
  - 通常プレビューの停止・再生ではmediaを再マウントしない。export完了、export中断、生成済みexportを停止で閉じる場合だけdecoderを作り直す。
  - 再マウント完了判定より前に旧registryを必ず空にする。旧要素のreadyStateを新要素のreadyとして流用しない。
- **自動回帰**: 旧video/audioの停止と空registryへの差し替え、preview時のguard維持とexport時の除外、生成済みexport停止時だけの再マウントを含む対象91テスト、全1341テスト、`npm run typecheck`、`npm run build`が成功。lintは既存の`src/utils/narrationDelivery.ts`の`no-useless-escape` 2件だけで失敗し、今回差分の新規errorはない。
- **実機再検証（必須）**: 同一プロジェクトを画面再読込なしで最低3回連続exportする。各回で (1) 新videoロード後に`mediaRemount.wait result=ready`となり`previousElementCount`と`durationMs`が記録される、(2) 2・3回目の`play()失敗`と`duplicateSubmissionCount`が再発しない、(3) backpressure回数・合計停止時間が3回を通じて悪化しない、(4) `outputGap=0`、2531フレーム、A/V終端差1ms以内、(5) MP4の9.5〜12秒を含む全区間に意図しない静止と直後ジャンプがないことを確認する。

### 13-196. 連続exportに残る周期停止はVideoEncoderの持続処理性能による品質保護待機として扱う

- **対象 flavor**: standard（Windows / Android）。映像30fps、解像度別bitrate、CFR timestamp、queue 30/90、backpressure時のtimeline/video同時pauseを維持する。
- **13-195 後の実機評価（2026-08-11 / Surface / Windows 11 / Edge 151 / HD 30fps / 約19.51秒）**:
  - 動画2本だけの短い構成でも3回連続exportで再現したため、タイムラインの長さ・素材数・複雑さは主因ではない。
  - 1回目は586フレームを26.28秒で処理し、backpressureは1回 / 合計2.678秒 / 実効22.47fpsだった。2・3回目は各約32.14秒、4回 / 合計約11.1秒 / 実効18.31fpsでほぼ一致した。
  - 各停止はVideoEncoder queueが90へ達した時点で始まり、30まで排出した約2.7〜2.8秒後に再開していた。`prefer-hardware-realtime`、`latencyMode=realtime`の交渉は成功し、`VideoEncoder.encode()`呼出しとCanvas描画は軽いため、待ち時間の実体は非同期VideoEncoderの持続処理性能である。
  - JS heapは約18MB / limit約4.19GBで余裕があり、メモリ枯渇ではない。完了・生成済みexport停止後のmedia再マウントはいずれも約40〜42msで新要素readyまで完了し、encoderも各sessionでvideo/audioともcloseされた。2・3回目が同じ待機量なので、前回decoder/encoderの未解放は残存原因ではない。
- **完成MP4の判定**:
  - 3本とも映像586フレーム、H.264 Main、1280x720、30fps、尺19.510秒で、AAC音声尺も一致した。`outputGap=0`、末尾補完0、backpressure drop 0を維持した。
  - mux後の`[DIAG-FPS]`は`expectedFrameRate=30`と`actualMuxFrameRate`を比較する。これは固定30fps出力の検証専用で、素材FPSの選択には使わない。
  - 30fps相当の全フレーム解析（586サンプル、freeze threshold 0.001、最小0.1秒）で意図しない同一フレーム停止は3本とも検出されなかった。したがってexport中の停止は完成動画へ焼き込まれず、フレームを欠落させないためにtimelineと参照元videoを同時停止した結果である。
- **判断**:
  - 現行の画質・30fps・フレーム完全性を固定したまま、アプリ側だけでこの待機を確実に短縮できる根拠はない。端末のcodec処理が30fps未満なら、リアルタイム供給との速度差は必ずどこかで待つ必要がある。
  - queue上限を広げても同じ排出待ちがflush時へ移るだけで総時間は短くならず、GPUメモリ使用量と欠落・ハングの危険が増える。queue上限を下げると停止回数だけ増える。
  - backpressure中にtimelineだけ進める、videoだけ再生する、フレームを破棄する、末尾Canvasで不足分を埋める変更は禁止。過去の「停止後に早送りに見える」「同一フレーム」「後半黒画面」を再発させる。
  - fps・解像度・bitrate低下、software encoder優先、GOP延長は速度改善候補になり得るが、画質・圧縮特性・シーク性または端末別性能が変わる。実機比較と明示的な速度優先オプションなしに既定値へ導入しない。
  - 端末側ではAC接続、Windowsの高性能寄り電源モード、Edgeのハードウェアアクセラレーション有効、Surface/Windows Update経由のGPUドライバー更新、GPU負荷の高いアプリ終了を試せる。ただしアプリは特定端末の設定変更を自動実行しない。
- **今後の再調査条件**:
  - 同じ端末・同じ素材・同じ設定で、`effectiveRenderFps`またはbackpressure合計時間が本基準よりさらに悪化した場合に再調査する。まずencoder config、queue 90→30の各停止時間、outputGap、drop、tail fill、media remount、encoder closeを比較する。
  - 速度改善を実装する場合は、hardware / software encoderを同一端末で複数回測定し、同一30fps・解像度・bitrateで完成MP4の全フレーム、A/V尺、冒頭・境界・後半、シーク性まで比較してから選択する。

### 13-197. 再生中にトランジション設定を開く・変更する前に通常プレビューを一時停止する

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/sections/ClipsSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipsSectionPicker.test.tsx`
- **対象 flavor**: クリップ間トランジションを提供するstandard（Android / PC）の通常プレビューのみ。apple-safari、standard export、トランジション描画・音声合成・保存形式は変更しない。
- **問題**: 通常プレビュー再生中に「トランジション」を開いてディゾルブ等を設定すると、プレビューが止まらないまま完全な黒画面になり得た。
- **根本原因**:
  - `ClipsSection` のトランジション操作だけが `useMediaStore.updateMediaItem()` を直接呼び、`TurtleVideo` の `pausePreviewBeforeEdit()` を通っていなかった。
  - ディゾルブは重なり時間ぶん `totalDuration` と `timelineRanges` を変える。旧境界で進行中のrequestAnimationFrameループへ新しい区間を同時反映すると、active clipと参照mediaの対応が一時的に外れ、描画対象のない黒フレームが継続し得る。
- **対策**:
  - `ClipsSection` に `onBeforeTransitionEdit` を渡し、トランジション設定を開く直前に既存の `pausePreviewBeforeEdit('edit-clip-transition')` を実行する。
  - 設定パネルを開いたまま再生を再開する経路もあるため、「なし」・種類・時間の各変更直前にも同じ停止処理を実行する。閉じるだけの操作では停止しない。
  - 停止後のstore更新、ディゾルブのオーバーラップ計算、フェード、プレビュー描画、export描画は従来実装を維持する。
- **守る不変条件**:
  - タイムライン境界や総尺を変更する単発操作は、進行中の通常プレビューループを止めてから更新する。トランジションUIからstoreを直接更新する場合もこの編集前フックを迂回しない。
  - 音量など連続値のリアルタイム調整へ一律に停止処理を広げない。13-172〜13-174のスライダー操作方針を維持する。
  - ディゾルブは重なり時間ぶん総尺を短縮し、フェードは総尺を変えない。コメント、ヘルプ、タイムライン実装をこの規約と一致させる。
- **自動回帰**: 設定を開く時、種類を選ぶ時、時間を変える時に編集前停止を要求する2ケースを追加。対象76テスト、全1,344テスト、`npm run typecheck`、`npm run build`が成功。

### 13-198. 実機再確認で周期停止の改善を確認し、export最終診断を実ファイル基準へ揃える

- **ファイル**: `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`
- **追加実機確認（2026-08-11 / Surface / Edge 151 / 24fps素材2本 / HD 30fps出力 / 19.51秒）**:
  - 3回連続exportのbackpressureは0回 / 0回 / 1回（2.786秒）。13-196時点の1回 / 4回 / 4回から大幅改善し、周期的な停止は再現しなかった。
  - 3回目も586投入=586出力、distinct 586、outputGap=0、重複投入0、末尾補完0、drop0、A/V/container差0ms。encoder closeとmedia remount（41ms）も正常。
  - 添付1回目・3回目を全586フレーム解析し、黒区間・0.1秒以上のfreezeは0件。両者のフレーム差分統計はほぼ同じで、音声PCM hashも一致した。
  - 24fps素材を固定30fpsへ出すため孤立した同一内容フレームは不可避だが、長い停止や累積ずれではない。以前差し戻した素材fps可変化は再導入しない。
- **判断**:
  - 3回目の単発2.786秒待ちはVideoEncoderの一時的な処理性能差。品質安全弁が正しく働き出力に焼き付いていないため、queue 30/90、bitrate、30fps、backpressure同期を変更しない。
  - 速度目的の追加変更は品質と引き換えになるため実施しない。
- **診断修正**:
  - standardで誤ってiOS Safari向けと表示していたCanvas直接キャプチャログをstandard表記へ修正。
  - `[DIAG-9]`の`fileSizeBytes`をcover art追加後のBlobサイズへ変更し、追加前サイズは`muxedFileSizeBytes`、適用有無は`coverArtInjected`へ分離。出力バイト列やencode順は変更しない。
- **自動回帰**: export関連100件、全1,344件、typecheck、build成功。ESLint新規errorなし。


### 13-199. クリップ拡大率 400% 上限とカードミニサムネの安定表示

- **ファイル**: `src/constants/index.ts`, `src/utils/media.ts`, `src/hooks/useMediaItems.ts`, `src/components/media/ClipItem.tsx`, `src/components/common/ClipThumbnail.tsx`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`, `src/test/clipThumbnail.test.tsx`, `spec.md`
- **拡大率**:
  - `MAX_SCALE` を `3.0` → `4.0`（400%）へ変更。`MIN_SCALE` は 0.5 のまま。
  - UI スライダー、`validateScale`、`useMediaItems.updateMediaScale`、mediaStore のクランプが同じ定数を参照するよう揃え、経路ごとの上限ズレを防ぐ。
  - 既に 300% 以下のプロジェクトは見た目不変。400% 超は 4.0 にクランプ。
- **カードミニサムネ（稀に非表示）の原因と対策**:
  - **原因1**: シーク未完了の黒フレームを `drawImage` 成功として確定し、暗いカード背景上で「消えた」ように見えた。
  - **原因2**: `videoWidth/Height === 0` のまま描画失敗し、フォールバックまたは透明状態が残った（特に動画）。
  - **原因3**: 非 iOS で video を DOM 外のまま描画すると、一部コーデック・同時デコード競合でフレームが取れないことがあった（iOS は 13-65 で DOM 配置済み）。
  - **対策**:
    - 描画成功後に `isCanvasEffectivelyBlank()` で黒判定し、黒なら次のシーク候補へフォールバック。
    - `videoWidth/Height > 0` になるまで待機（最大約 1.2s）。
    - **全環境**で一時 DOM 配置（opacity 0.01）。iOS の prime `play()` は従来どおり iOS 限定。
    - 全候補失敗時は video 要素を作り直して 1 回だけ再試行（同時デコード競合向け）。
    - 画像は `Image` 失敗時に `createImageBitmap` へフォールバック。
  - ObjectURL は確定後・cleanup で必ず `revoke`。一時 video は `pause` + DOM 解除。
- **注意**:
  - 13-65 の「DOM 配置は iOS 限定」は本項で **DOM 配置は全環境・prime 再生のみ iOS** に更新する。
  - 意図的な暗所サムネを誤って黒扱いしすぎないよう、黒判定しきい値はプロジェクトポスターと同系（`BLANK_FRAME_LUMINANCE_THRESHOLD=12`）を共用。
  - 拡大率の上限を変えるときは constants / validateScale / UI / テスト / spec を同時更新する。

### 13-200. カードミニサムネのホバー/タップ拡大表示

- **ファイル**: `src/components/common/ClipThumbnail.tsx`, `src/test/clipThumbnail.test.tsx`
- **要件**: クリップカード左上のミニサムネ（48×28）を、PC ではマウスオーバーで少し拡大して確認でき、スマホではタップで拡大表示できる。
- **設計判断（モバイルのベストプラクティス）**:
  - ホバーが無いタッチ端末では **タップ → ライトボックス（半透明オーバーレイ + 中央拡大 + 閉じる）** が最も発見しやすく誤操作が少ない。
  - 長押しはコンテキストメニューやスクロールと競合しやすいため採用しない。
  - 端末判定は UA ではなく `matchMedia('(hover: hover) and (pointer: fine)')`。精密ポインタ + ホバー可能なときだけホバー拡大、それ以外はタップライトボックス。
- **実装**:
  - サムネ描画成功時に `canvas.toDataURL('image/jpeg', 0.92)` で拡大用スナップショットを保持（再デコード不要・ObjectURL 追加なし）。
  - 親の `overflow-hidden` で切れないよう、拡大 UI は `createPortal(..., document.body)` + `position: fixed`。
  - **PC**: ホバー/フォーカスで約 240×140 の浮き出しプレビュー（viewport 内へクランプ、下に収まらなければ上へ）。クリックではライトボックスを開かない。
  - **スマホ**: タップでライトボックス。背景タップ・×・Escape で閉じる。`useDisableBodyScroll` で背景スクロールを抑止。
  - トリガーは `button`。`stopPropagation` でカード操作と干渉しない。`p-1 -m-1` でタップ領域をわずかに拡大。
- **注意**:
  - 13-199 のキャプチャ安定化（黒判定・DOM 配置・再試行）はそのまま維持。拡大 UI は描画結果のスナップショットだけを使う。
  - 未描画（`ready=false` / スナップショット失敗）の間はボタンを disabled にし、空の拡大を出さない。
  - プレビュー再生・export 経路には波及させない。

### 13-201. カードミニサムネ拡大表示のキャプチャ解像度を上げる

- **ファイル**: `src/components/common/ClipThumbnail.tsx`, `src/test/clipThumbnail.test.tsx`
- **問題**: 拡大プレビューが 48×28 のスナップショットを引き伸ばしていたため、内容が判別できなかった。
- **対策**:
  - カード上の**表示サイズ**は従来どおり 48×28（CSS）。
  - 内部 canvas は **336×196**（12:7）でフレームをキャプチャし、ホバー/ライトボックス用 `toDataURL` も同じ高解像度を使う。
  - 一時 video の offscreen 配置サイズもキャプチャ解像度に合わせ、デコード画質を確保する。
- **注意**: フルHD までは取らない（メモリ・同時デコード負荷とのバランス）。識別できれば十分という方針。

### 13-203. エクスポート中のシークつまみは波形バーと同じ百分率で描く

- **ファイル**: `src/utils/timelineWaveform.ts`, `src/components/sections/PreviewSection.tsx`, `src/components/media/TimelineWaveform.tsx`, 関連テスト
- **問題**: プレビューではカスタム白い丸つまみ（`left: percent% - 10px`）と波形の現在位置バー（`left: percent%`）が一直線。エクスポート中だけカスタムつまみを隠し、かつ `input[type=range]:disabled { opacity: 0.5 }` が透明ヒット領域の `opacity-0` を上書きしていた。見えていたのはネイティブ range つまみで、端で半幅ぶん内側へ動くため、後半ほど波形バーが丸の右へずれた。出力 MP4 とプレビュー再生の位置は正しかった（表示だけ）。
- **対策**:
  - `resolveTimelinePlayheadPercent()` をシークバーと波形で共有し、時刻 t は常に幅の `t / totalDuration` に置く。
  - エクスポート中も同じカスタムつまみを出す。ネイティブ range は inline `opacity: 0` で disabled 時も隠す。
- **注意**:
  - グローバルな `input[type=range]:disabled` の半透明は音量・トリム用。プレビューの透明ヒット領域へ適用しない。
  - ネイティブ range のつまみ座標へ波形を合わせない。端インセットが入り、後半のずれが再発する。
- **回帰ガード**: 百分率の純ロジック、エクスポート中のつまみ位置と range 非表示、波形バーの同一百分率をテストする。

### 13-202. 一括ミュートが有効なときは後から追加した動画もミュートを継承する

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/constants/sectionHelp.ts`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`, `src/test/sectionHelp.test.ts`
- **問題**: 一括ミュートは独立フラグではなく「全動画がミュート」の導出状態。追加動画は `createMediaItem` で `isMuted: false` 固定だったため、一括ミュート ON のあとに動画を足すと新しい動画だけ音が出て、ヘッダーの一括ミュート表示も OFF に戻っていた。
- **対策**:
  - `areAllExistingVideosMuted()` / `applyBulkMuteToAddedMediaItems()` を `media.ts` に追加する。既存動画が1本以上あり、すべてミュートのときだけ追加動画へ `isMuted: true` を継承する。
  - `mediaStore.addMediaItems` は作成後にこの helper を通す。画像は対象外。既存動画が無い／1本でも解除されている場合は従来どおりミュート解除のまま追加する。
  - 保存スキーマや個別ミュート・プレビュー/export 音声経路は変えない。既存の `isMuted` を触るだけなので、プレビューと書き出しの両方にそのまま効く。
- **注意**:
  - 当初は独立フラグを追加せず、UI の ON 条件と追加時の継承条件を「全動画ミュート」導出で一致させた。
  - **13-212 で契約を更新**: クリップ 0 件でも先に ON できる独立フラグ `bulkVideoMuted`（BGM/ナレーションも同様）を追加した。導出条件はフラグ無し時の継承と旧保存補完に残す。
  - 複製（`duplicateMediaItem`）は元クリップの `isMuted` をコピーするので対象外。
  - 一括ミュートを解除したあとに追加した動画はミュートしない。
- **回帰ガード**: 純ロジックと store の追加経路、ヘルプ文言をテストする。

### 13-204.【実機成功確認済み】standard export は提示フレームに合わせてスロットを確定し、encode はスナップショットから行う

- **ファイル**: `src/utils/exportTimeline.ts`, `src/utils/exportFrameSnapshot.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/utils/mp4CoverArt.ts`, 関連テスト
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari runtime、壁時計 dilation、native 1x 連続再生、backpressure pause/resume、queue 30/90、bitrate、CFR 30fps、`latencyMode` は変更しない。
- **背景**:
  - プレビューは `requestAnimationFrame` でディスプレイ更新（多くの環境で約 60Hz）へ描画する。素材が 30fps でも、同じ画が 2 回提示されるため元動画やプレビューより滑らかに見えやすい。
  - export は固定 30fps CFR。品質（尺・A/V 一致・欠落なし）は安定しているが、スロット先頭でまだ次のデコード画が来ていない瞬間を焼いたり、encode poll が次スロットの live Canvas を前の timestamp へ載せたりすると、同じ 30fps でも元動画より段差が目立つ。
- **対策（駆動方式は維持したままの付加）**:
  - `resolveExportCanvasCaptureDecision()` がスロット公開を決める。同じ index は再利用。動画で提示フレームがまだ変わっていない連続スロットは **1 rAF だけ**見送る。見送りは 1 回までで、時計は止めない。
  - クリップ終端（`ended` または `currentTime >= trimEnd - 1/FPS`）では新しい提示は来ないため、最終画を残スロットへ載せる。
  - 提示 ID は `requestVideoFrameCallback` の `presentedFrames` を優先し、無いときは `currentTime` を 1ms に丸める。
  - 公開した index の Canvas を最大 3 枚のリングへコピーし、`getRenderedExportFrameSource()` 経由で encode する。poll が遅れても次スロットの画を混ぜない。
  - export 描画中だけ `imageSmoothingQuality='high'`。`VideoFrame` は不透明 Canvas なので `alpha: 'discard'`。
- **採用しないもの（再導入禁止）**:
  - 動画 export 全体のフレーム駆動化、毎フレーム seek、`playbackRate=speed`、描画直後の同期 encode、VFR、export 中の次動画常時 prefetch、1 tick クランプ、queue 30/90・bitrate・出力 fps の変更、`latencyMode:'quality'`、素材 fps への出力合わせ。
- **自動回帰**: `exportTimeline.test.ts`（capture 判定）、`exportFrameSnapshot.test.ts`、`standardPreviewEngine.test.tsx`（同じ画の 1 rAF 見送りと video→video 連番）。
- **実機成功確認（2026-08-17）**:
  - ユーザーが同じ 30fps 素材で再書き出しし、**「劇的に改善した」「スムーズになった」**と確認済み。
  - 品質側（尺・A/V 一致・欠落なし・壁時計 + native 1x + CFR + backpressure）は維持したまま、体感の滑らかさだけが上がった。
- **なぜ劇的に効いたか（本命）**:
  - 出力はもともと正しい 30fps CFR で、フレーム欠落や bitrate 不足が主因ではなかった。
  - 体感カクつきの実体は **「正しい時刻に、古い／同じ／次スロットの画が入る」** ことだった。スロット開始直後はデコーダがまだ次の提示をしておらず、同じ絵が 2 枚続いてから跳ぶ（hold → hold → jump）。目はこのリズムを「元の 30fps より粗い」と読む。
  - 加えて encode poll は live Canvas を後から読むため、次 rAF が先に上書きすると **前の timestamp に次スロットの画素** が載る。これも同じ「止まって飛ぶ」見え方になる。
  - 13-204 は最大 1 rAF だけ新しい提示を待ち、その Canvas を凍結コピーして encode する。各 30fps スロットが **新しい・時刻の合う一枚** になり、重複とレースが消える。駆動時計・queue・bitrate は触っていないので、過去に品質を悪化させた変更とは別系統。
- **副次効果**: export 中の `imageSmoothingQuality='high'` と `VideoFrame` の `alpha:'discard'` は輪郭と圧縮の小さな助け。体感の主役は提示合わせ＋スナップショット。
- **注意**:
  - 効果が出たからといって見送りを 2 rAF 以上に延ばしたり、提示待ちで壁時計を止めたりしない。時計停止は 13-153 / 13-187 / 13-188 の限定区間だけ。
  - クリップ終端の即キャプチャを外すと、同じ `currentTime` の最終スロットが公開されず連番が欠ける。
  - 滑らかさ改善を理由に、13-204 が禁止した駆動変更へ戻さない。

### 13-205. 縦向きキャプションミニプレビューのPCサイズ制御

- **ファイル**: `src/components/common/CaptionMiniPreview.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, 関連テスト
- **問題**: 縦向きプロジェクトのミニプレビューは一括設定欄で親幅いっぱいに広がり、個別設定モーダルでもPCでは大きくなりやすいため、設定画面の表示領域を占有しすぎていた。
- **対策**:
  - 縦向きプロジェクトでは共通の `max-w-[clamp(12rem,24dvh,18rem)]` を使い、幅を192〜288pxに制限する。画面高に応じて縮小し、元の一括設定欄の表示幅に対しておよそ半分を目安にする。
  - 一括設定欄と個別設定モーダルの両方へ適用する。横向きプロジェクトは一括設定欄を全幅、個別設定モーダルを `max-w-sm` のまま維持する。
- **回帰ガード**: 縦向きで共通の幅クラスが付くこと、横向きで従来幅が維持されることを `captionStyleControls.test.tsx` と `captionSettingsModal.test.tsx` で確認する。

### 13-206. 動画速度 0.1 刻みスライダー / 一括音量 / 音量平滑化

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/utils/mediaVolume.ts`, `src/utils/videoAudioLoudness.ts`, `src/hooks/useVideoAudioNormalize.ts`, `src/stores/mediaStore.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/components/sections/ClipsSection.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, 関連テスト
- **対象 flavor**: **standard（Android / PC）**。UI は `supportsClipAudioSettings` / 既存の倍速ゲート。apple-safari では音設定アコーディオンと速度 UI を出さない。保存スキーマは additive。
- **再生速度**:
  - `VideoPlaybackSpeed` は `number`（0.1〜8.0・0.1刻み）。旧 1/2/4/8 はそのまま読める。
  - UI はトリミングと同じ `NumericSliderField`（スライダー + −/+ + 数値）。等倍/0.5/2/4/8 のショートカットも残す。
  - タイムライン尺は従来どおり `(trimEnd-trimStart)/speed`。
  - **export 倍速（speed>1）**: 13-166 の wall dilation（rate=1）を維持。**再導入禁止**（rate=speed 連続 / 毎フレーム seek）。
  - **export スロー（speed<1）**: 映像は `playbackRate=speed`、壁時計 divisor=1。dilation すると出力フレームが不足する。**音声は 13-237 でキャプチャ+遅延整合が第一経路**（13-236 の WSOLA 第一経路は音質退行のため改訂。キャプチャ失敗時のみ WSOLA）。
  - バッジは `showSpeedBadge` かつ等倍以外（スロー含む）。文言は 0.1 単位（例: 1.5倍速 / 0.5x）。
- **一括音量**:
  - `mediaStore.bulkVideoVolumeEnabled` / `bulkVideoVolume`。チェック ON で全動画の `volume` を揃え、追加動画も継承する。
  - ON 中はカード側スライダーを無効化。OFF にしても値は残す。個別操作をすると一括は解除。
- **平滑化（ノーマライズ）**:
  - `videoAudioNormalizeEnabled` + カードの `audioNormalizeEnabled` / `audioNormalizeGain`。
  - トリム区間 RMS の幾何平均へ揃える。無音・解析失敗はゲイン 1。2 本未満では変更なし。
  - 実効音量は `resolveMediaPlaybackVolume` = `clamp(volume * gain, 0, 2.5)`。preview / export / 波形で共有。
  - アコーディオンと各カードに「平滑化 +3.2 dB」などの補正表示を出す。
- **注意**:
  - 倍速 export を rate=speed や seek 駆動へ戻さない（13-166）。スローだけ native rate を使う。
  - 音量スライダーは 13-172 どおり `withoutPreviewPause`。速度スライダーも連続値なので一時停止しない。
  - 保存・自動保存ハッシュ・Android preview cache 署名へ一括フラグとゲインを含める。
  - apple-safari へ UI を出さない（13-171）。共有スキーマだけ互換。

### 13-207. 音量揃えの合わせ方（平均 / 一番大きい音）と再生速度下限 0.5 倍

- **ファイル**: `src/utils/videoAudioLoudness.ts`, `src/utils/playbackSpeed.ts`, `src/hooks/useVideoAudioNormalize.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/components/media/ClipItem.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-206 どおり UI 非表示。保存スキーマは additive。
- **背景**:
  - 平均 RMS（幾何平均）へ揃えると、極端に小さいクリップが複数あるとき目標が下がり、大きい音のクリップまで下げられる。
  - 「平滑化」「標準化」はユーザー向け表現として紛らわしい。平滑化は時系列のならし、標準化は統計の z-score を連想しやすい。一般的な DAW / NLE では loudness matching / normalize に相当し、UI は「音量を揃える」が適切。
- **音量揃えモード**:
  - `VideoAudioNormalizeMode` = `mean` | `loudest`。未保存・不正値は `mean`。
  - `mean`: 計測可能な参加クリップの幾何平均 RMS を目標。小さい音は上げ、大きい音は下げる。
  - `loudest`: 計測可能な参加クリップの最大 RMS を目標。小さい音だけ上げ、一番大きい音のゲインは 1。
  - 計測可能が 2 本未満、無音、対象外はゲイン 1。ゲインは 0.25〜4 倍にクランプ。
  - UI: チェック「音量を揃える」。方式は「平均に揃える」「一番大きい音に合わせる」。カードは `揃え ±N dB`。
- **再生速度**:
  - `MIN_VIDEO_PLAYBACK_SPEED = 0.5`。上限 8.0、刻み 0.1 は維持。
  - 保存済み 0.1〜0.4 は読込時に 0.5 へクランプ（タイムライン尺が変わる）。
  - export 倍速の wall dilation / スローの native `playbackRate` は 13-166 / 13-206 のまま。
- **永続化**: `videoAudioNormalizeMode` を IndexedDB / 手動・自動保存 / `restoreFromSave` / autoSave ハッシュへ追加。旧データは `mean`。
- **注意**:
  - `loudest` は小さいクリップを平均より強く上げるため、上限 4 倍（約 +12 dB）に当たりやすい。クリップは対象外にできる。
  - 13-206 の一括音量・WebAudio GainNode・`withoutPreviewPause`・flavor ゲートは維持する。
  - ユーザー向け文言に「平滑化」「標準化」を戻さない。ヘルプではノーマライズ相当であることを「音量を揃える」で案内する。
  - **13-208 で UI のファイル毎チェック（対象外）は廃止**。ストアの `setVideoAudioNormalizeParticipating` は互換のため残すが、現行 UI / 解析 hook は全動画を対象にする。

### 13-208. 音量揃えはファイル一覧表示のみ。一括音量・音量揃えは 3本→1本 / 全クリアでも維持し、追加時に引き継ぐ

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/hooks/useVideoAudioNormalize.ts`, `src/stores/mediaStore.ts`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipAudioSettingsPanel.test.tsx`, `src/test/stores/mediaStore.test.ts`, `src/test/sectionHelp.test.ts`
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-206 どおり音設定 UI 非表示。保存スキーマは additive のまま。
- **問題**:
  - 「音量を揃える」のファイル行に個別チェックがあり、全動画を揃える意図と合わず操作が増えていた。
  - 動画を 3 本から 1 本へ減らす、または全クリアすると、一括音量 / 音量揃えが無効化されて見え、再追加時に設定が引き継がれなかった。
- **対策**:
  - ファイル行は表示専用（ファイル名 + `揃え ±dB`）。個別チェックは出さない。マスターの「一括音量設定」「音量を揃える」だけを操作する。
  - `useVideoAudioNormalize` は登録中の全動画を `participating: true` として計測する。旧保存の `audioNormalizeEnabled: false` も現行 UI では対象外にしない。
  - `removeMediaItem` / `clearAllMedia` は `bulkVideoVolumeEnabled` / `bulkVideoVolume` / `videoAudioNormalizeEnabled` / `videoAudioNormalizeMode` をリセットしない。動画 0 本でもマスターチェックは操作可能（ロック時のみ disabled）。一括スライダーは動画が無いときだけ disabled。
  - 再追加時は既存どおり `applyBulkVolumeToAddedMediaItems` で一括音量を継承し、音量揃え ON なら hook が再計測して揃え直す。
- **注意**:
  - 13-207 の「クリップは対象外にできる」は本項で UI 契約を更新する。個別オプトアウト UI を戻さない。
  - 一括ミュート（13-202）と同じく「設定 ON のあいだは追加動画へ適用する」。件数 1 本や空リストを理由にフラグを落とさない。
  - 13-206 の WebAudio GainNode・`withoutPreviewPause`・flavor ゲート・保存スキーマは維持する。

### 13-211. 一括音設定の文言統一・一括ミュート移動・BGM/ナレーション展開・PC幅固定

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/audioStore.ts`, `src/hooks/useVideoAudioNormalize.ts`, `src/flavors/standard/preview/*`, `src/flavors/standard/export/exportEngine.ts`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-206 どおり一括音設定 UI 非表示。保存スキーマは additive。
- **UI**:
  - アコーディオン名を「音設定」→「一括音設定」へ変更。
  - 説明文はすべて `text-[10px] leading-relaxed` に揃える。
  - 揃え方ボタンは「平均に揃える」「最大に揃える」（同じ「揃える」で短く統一）。
  - 動画・画像ヘッダーのスピーカー一括ミュートは削除し、一括音設定内の「一括ミュート」チェックへ移す。
- **BGM / ナレーション**:
  - 同じ一括音設定（ミュート / 一括音量 / 音量揃え）を各カテゴリ先頭へ追加する。効く範囲はそのカテゴリだけ。
  - `audioStore` に一括音量・音量揃えフラグを持ち、追加時に継承する。全クリアしてもフラグは残す（13-208 と同じ）。
  - 実効音量は `resolveMediaPlaybackVolume`（volume × 揃えゲイン、ミュート時 0）。standard の preview / export / 波形へ適用。
- **PC幅**:
  - 長い BGM ファイル名で左カラム全体が広がらないよう、`lg:grid-cols-[minmax(0,1fr)_585px]` とタイトルの `min-w-0 flex-1 truncate` を付ける。
- **注意**:
  - 一括ミュートの継承は、当初は「既存クリップが1本以上あり、すべてミュート」の導出だけだった。**13-212 で `bulk*Muted` 独立フラグを追加**し、クリップ 0 件でも先に ON できる。導出条件はフラグ無し時と旧保存補完に残す。
  - apple-safari へ UI を出さない。共有スキーマの `audioNormalizeGain` と bulk フラグは旧データで未定義なら OFF / 1。

### 13-209. 音量揃えのファイル一覧は約5件まで表示し、残りはスクロールする

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipAudioSettingsPanel.test.tsx`, `src/test/sectionHelp.test.ts`
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-206 どおり音設定 UI 非表示。
- **問題**: 音量揃え ON のとき、登録ファイルが増えると一覧が縦に伸びて音設定パネルが長くなりすぎる。
- **対策**:
  - 合わせ方ボタンと説明は固定し、ファイル行だけを `overflow-y-auto custom-scrollbar` にする。
  - 表示件数は約 5 件（`CLIP_AUDIO_NORMALIZE_VISIBLE_FILE_COUNT`）。高さは `max-h-[calc(5*2.125rem+4*0.375rem)]`。
  - DOM には全ファイルを残し、見切れ分だけスクロールする。個別チェックは出さない（13-208）。
- **注意**:
  - 件数上限でファイルを間引かない。揃え対象は全動画のまま。
  - 親のクリップ一覧スクロールと競合しすぎないよう `overscroll-contain` を付ける。
  - 13-208 の維持・引き継ぎ契約と flavor ゲートは変えない。

### 13-210. 速度バッジは等倍でもチェックでき、四隅は角から9%内側

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/components/media/ClipItem.tsx`, `src/constants/sectionHelp.ts`, `src/test/playbackSpeed.test.ts`, `src/test/clipItemSpeedBadge.test.tsx`, `src/test/sectionHelp.test.ts`
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-166 どおり速度 UI 非表示。保存スキーマは additive のまま。
- **問題**:
  - 等倍だと「プレビュー/書き出しに速度を表示」が disabled で、チェックしてから倍速へ変えられなかった。
  - 右上・左上の既定 Y が 12% で、横方向の 9% 余白と角までの距離が揃っていなかった。
- **対策**:
  - チェックはロック時以外いつでも操作できる。`showSpeedBadge` が ON なら等倍でも位置・文言 UI を出す。
  - **描画は従来どおり等倍では出さない**（`shouldDrawSpeedBadge`。映像に「1倍速」と出すのは不自然なため）。速度を変えるとチェック済みならそのまま出る。
  - 四隅プリセットと未指定時の既定を `SPEED_BADGE_CORNER_INSET_PERCENT = 9` に統一（右上 `{x:91,y:9}`、左上 `{9,9}`、左下 `{9,91}`、右下 `{91,91}`）。
  - 保存済みの独自座標は変えない。プリセットを押し直したときだけ新しい余白へ寄る。
- **注意**:
  - UI のチェック可否と Canvas 描画条件を混ぜない。等倍でチェックできるようにしたからといって「1倍速」バッジを描かない。
  - export の wall dilation / native slow / フレーバーゲートは 13-166 / 13-206 のまま。
  - ClipItem の位置フォールバックは `DEFAULT_SPEED_BADGE_POSITION` を使い、91/12 を直書きしない。

### 13-212. 一括ミュートはクリップ未登録でも先に ON でき、追加直後から無音になる

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/stores/audioStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: **standard（Android / PC）**。apple-safari は 13-206 / 13-171 どおり一括音設定 UI 非表示。保存スキーマは additive。
- **問題**:
  - 13-202 / 13-211 の一括ミュートは「既存クリップが1本以上あり、すべてミュート」の導出だけだった。
  - 動画・BGM・ナレーションが 0 件だと導出は false になり、チェックを入れても追加時に音が出た。空リストではチェック自体がすぐ OFF に戻って見えた。
- **対策**:
  - `bulkVideoMuted` / `bulkBgmMuted` / `bulkNarrationMuted` をストアと `ProjectData` に追加する。空リストでも `setAll*Muted(true)` でフラグだけ立てられる。
  - 追加時の継承は `flag || 既存がすべてミュート`。フラグ ON なら新規クリップへすぐ `isMuted: true` を書く（動画は video のみ、画像は対象外）。
  - UI のチェック表示も同じ合成（フラグ OR 導出）。個別ミュート操作はフラグを落とす。全クリアはフラグを残す（一括音量と同じ）。
  - 旧保存（フィールド無し）は `resolveSavedBulkMuted()` で既存クリップの全ミュートから補完する。空リストの旧データは false。
- **注意**:
  - 13-202 の「独立フラグは追加しない」は本項で更新する。導出条件は互換のため残し、空リストの事前設定はフラグが担う。
  - 複製は元クリップの `isMuted` をコピーする契約のまま（一括フラグ経由ではない）。
  - apple-safari へ UI を出さない。共有スキーマの未定義は OFF。
- **回帰ガード**: 空リストで先に ON → 追加直後ミュート、個別操作でフラグ解除、全クリア後もフラグ維持、旧保存補完、ヘルプ文言をテストする。

### 13-213. ロゴ画像（ウォーターマーク / エンドロール）は選択直後にスナップショットし、動画と同じく保存できるようにする

- **ファイル**: `src/utils/media.ts`, `src/types/index.ts`, `src/utils/watermarkOverlay.ts`, `src/utils/endrollOverlay.ts`, `src/stores/overlayStore.ts`, `src/stores/projectStore.ts`, `src/components/TurtleVideo.tsx`, `src/hooks/useAutoSave.ts`, `src/hooks/usePreventUnload.ts`, `src/components/modals/SaveLoadModal.tsx`, 関連テスト
- **対象 flavor**: UI は `supportsWatermark`（standard 限定）。**保存スキーマは共有**なので apple-safari で読んでもクラッシュしない。保存経路を flavor 分岐しない。
- **問題**:
  - 動画クリップは `createMediaItem` で選択直後に `File → ArrayBuffer` をコピーする（13-71）。ロゴは後から追加された独立要素で、プレビュー用 Object URL だけを作り、**保存時にピッカー由来 File を再読込**していた。
  - Android ギャラリーの File はプレビュー直後は読めても、手動保存の時点では `arrayBuffer()` / blob URL fetch が失敗することがある。そのとき「保存に失敗しました」で弾かれる。
  - 型コメントは「保存時は fileData から再生成」だったが、オーバーレイ側にランタイム `fileData` が無かった。
  - 空プロジェクト判定がエンドロール画像を見ていなかったため、エンドロールだけ（またはタイトルだけ）だと自動保存スキップ・手動保存ボタン disabled になり、「保存できない」ように見えた。
- **対策**:
  - `snapshotLogoImageFile()` で選択直後にメモリ上の File と `fileData` を作る。`arrayBuffer` 失敗時は一時 Object URL + fetch。空 MIME は拡張子から `image/png` / `image/jpeg` / `image/webp` を補う。
  - `WatermarkOverlay.fileData` / `EndrollOverlay.fileData` をランタイム保持。serialize は `fileData` を優先し、無いときだけ File 再読込へフォールバック。
  - `saveProjectAuto` / `useAutoSave` / `SaveLoadModal.hasCurrentData` / `usePreventUnload` の「中身あり」にエンドロール画像を含める。
  - シリアライズ失敗の分類に「ロゴ画像 / ウォーターマーク / エンドロール」を含め、素材読み込み失敗として案内する。
- **注意**:
  - ロゴは `MediaItem[]` に入れない（13-156 / 13-176）。保存は `ProjectData.watermarkOverlay` / `endrollOverlay` の `fileData`。
  - 見た目変更（位置・透過など）で `fileData` を捨てない。画像削除時だけ捨てる。
  - IndexedDB の容量不足（巨大 PNG）は本項の対象外。13-71 の quota 復旧を使う。
- **回帰ガード**: `media.test.ts`（MIME/拡張子・snapshot）、`overlayStore.test.ts`（fileData 保持と削除）、`projectStoreSave.test.ts`（fileData 優先で File 再読込しない・エンドロールのみでも自動保存する）。

### 13-214. 設定モーダルの下スワイプ閉じは上部バーだけに限定する

- **ファイル**: `src/components/modals/SettingsModal.tsx`, `src/test/modalBackdropBehavior.test.tsx`
- **問題**:
  - スマホの設定シートは全体に下スワイプ閉じを付け、`scrollTop<=0` なら本文でも閉じていた。
  - ヘルプ／変更履歴は別スクロール領域なのに、下にあるタブの `scrollTop` を見ていたため、本文を下へスクロールしただけでモーダルが閉じていた。
- **対策**:
  - CaptionBulkAddModal（13-125）と同じく、**ドラッグハンドル＋ヘッダー**にだけ touch ハンドラを付ける。
  - ヘルプ／変更履歴／タブ本文は下スワイプで閉じない。閉じる操作は上部バーの縦下スワイプ（72px超）か ×／戻るキー。
- **注意**:
  - シート全体へ touch ハンドラを戻すと、スクロール可能な情報パネルで再発する。
  - タブバーは閉じ判定に含めない（上部バー＝ハンドル＋タイトル行）。
- **回帰ガード**: ヘルプ本文・履歴本文の下スワイプでは閉じないこと、上部バーの下スワイプでは閉じることを `modalBackdropBehavior.test.tsx` で固定する。

### 13-215. 設定アコーディオン見出しの文字サイズ拡大とキャプション一括設定の短縮

- **ファイル**: `src/components/common/SettingsAccordionHeader.tsx`, `src/components/sections/CaptionSection.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `src/test/settingsAccordionHeader.test.tsx`, `src/test/captionStyleControls.test.tsx`, `src/test/sectionHelp.test.ts`, `src/test/sectionHelpModal.test.tsx`
- **対象 flavor**: **shared UI**（ロゴ表示・一括音設定・タイトル・キャプション一括など、`SettingsAccordionHeader` を使う全箇所）。standard / apple-safari とも同じ見出し。preview / export / 保存契約は非対象。
- **問題**:
  - 閉じたアコーディオン見出しが `text-[10px] md:text-xs` で小さく、ロゴ表示・一括音設定・タイトルなどが読みづらかった。
  - 一方で「キャプション スタイル/フェードの一括設定」は長く、文字を大きくするとスマホ幅で見切れや不自然な折り返しが起きやすい。
- **対策**:
  - 共通見出しを `text-xs md:text-sm`（12px / 14px）へ一段上げる。補助「（開いて設定）」は `text-[10px] md:text-xs`。
  - 設定名は `whitespace-nowrap` のまま（13-17 の日本語途中改行防止）。狭い幅では補助文言だけ `flex-wrap` で次行へ落とす。
  - キャプション一括の見出しを「キャプション スタイル/フェード一括設定」へ短縮（「の」を除く）。タイトル側の「スタイル設定」との取り違え防止（13-151）は維持する。
  - ヘルプ本文・視覚見本・apple-safari のタイトル照合も同じ表記・同じ文字サイズへ同期する（13-132 / 13-158）。
- **注意**:
  - 見出しをさらに長文化する場合は、モバイル約 320px で nowrap が収まるか確認する。補助文言の折り返しを先に使い、日本語タイトルの途中改行へ戻さない。
  - 新しいアコーディオンは素の `<button>` 見出しを増やさず、必ず `SettingsAccordionHeader` を使う（13-150）。
- **回帰ガード**: 見出しクラスと短縮タイトルを `settingsAccordionHeader.test.tsx` / `captionStyleControls.test.tsx` / `sectionHelp.test.ts` / `sectionHelpModal.test.tsx` で固定する。

### 13-216. アコーディオン見出しを「キャプション 一括設定」「音 一括設定」へ揃える

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, 関連テスト
- **対象 flavor**: **shared UI**。見出し文言は両 flavor 共通。音 一括設定パネル自体は 13-206 / 13-211 どおり standard のみ表示。preview / export / 保存契約は非対象。
- **問題**:
  - 13-215 の「キャプション スタイル/フェード一括設定」でもスマホで改行が入った。
  - 「一括音設定」と「キャプション 一括設定」で語順が揺れ、同じ「まとめて設定する」操作だと分かりにくかった。
- **対策**:
  - キャプション側見出しを「**キャプション 一括設定**」へ短縮。タイトル側の「スタイル設定」との取り違え防止（13-151）は「キャプション」を残して維持する。
  - 音側見出しを「**音 一括設定**」へ変更し、`対象 + 一括設定` の語順に揃える。
  - ヘルプ項目名・本文の引用・apple-safari の `hiddenTitles`・視覚見本も同じ表記へ同期する（13-132 / 13-158 / 13-176）。
- **注意**:
  - 見出しを再び「スタイル/フェード」まで戻すとスマホ改行が再発する。機能の内訳は開いた中身とヘルプ本文で案内する。
  - 「一括音量設定」「一括ミュート」などパネル内の操作名は変えない。
- **回帰ガード**: `captionStyleControls.test.tsx` / `clipAudioSettingsPanel.test.tsx` / `sectionHelp.test.ts` / `sectionHelpModal.test.tsx` / `videoTitleSettingsPanel.test.tsx` で実画面ラベルを固定する。

### 13-217. 音 一括設定のチェック説明を短縮し、ロゴミニビューは表示領域だけ枠で囲む

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/components/common/LogoMiniPreview.tsx`, `src/test/clipAudioSettingsPanel.test.tsx`, `src/test/logoMiniPreview.test.tsx`
- **対象 flavor**: **shared UI**。音 一括設定パネル自体は 13-206 / 13-211 どおり standard のみ表示。ロゴミニビューは OverlaySection（`supportsWatermark`）経由。preview / export / 保存契約は非対象。
- **問題**:
  - 一括ミュート / 一括音量 / 音量揃えの説明が、継承や個別スライダー無効化まで一文に含めて長く、スマホの設定欄で読みづらかった。
  - ロゴミニビューはキャンバスと「エンドロールの見た目を確認」を同じ黒枠に入れていたため、実際の表示領域の端が分からず位置合わせしにくかった。
- **対策**:
  - チェック説明を短くする。ミュートは「チェックを入れると、すべての動画/BGM/ナレーションをミュートします。」、音量は「チェックを入れると、同じ値に揃えます。」、揃えは「チェックを入れると、音の大小を揃えます。」。追加時の継承など詳細はヘルプ本文のまま。
  - ミニビューの枠（`border-gray-400`、`data-testid="logo-mini-preview-frame"`）はキャンバスだけに付ける。補足文は枠の外へ出す。
- **注意**:
  - 「すべての」は従来どおりひらがな。ユーザー例の「全ての」へ戻さない。
  - キャプション側ミニプレビュー（`CaptionMiniPreview`）は今回対象外。同じ枠＋補足の構造だが、ロゴ位置合わせの問題は OverlaySection 側。
  - アコーディオン見出し「音 一括設定」は 13-216 のまま。文言再検討は見出し変更時にヘルプ・hiddenTitles も同期する（13-132 / 13-158 / 13-176）。
- **回帰ガード**: `clipAudioSettingsPanel.test.tsx` で短縮後の 3 行を、`logoMiniPreview.test.tsx` で枠がキャンバスだけを囲むことを固定する。

### 13-218. アコーディオン見出しを「音声 一括設定」へ変更

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipAudioSettingsPanel.test.tsx`, `src/test/sectionHelp.test.ts`
- **対象 flavor**: **shared UI**。見出し文言は両 flavor 共通。パネル自体は 13-206 / 13-211 どおり standard のみ表示。preview / export / 保存契約は非対象。
- **問題**:
  - 13-216 の「音 一括設定」は `キャプション 一括設定` と語順は揃うが、「音」だけだとカテゴリ名として途切れ、パネル内の「一括音量設定」とも紛らわしかった。
  - 「音量 一括設定」は個別音量・一括音量と被り、ミュート／音量揃えまで含む操作名として狭い。
- **対策**:
  - 見出しを「**音声 一括設定**」へ変更する。`対象 + 一括設定` の語順は維持し、キャプション側と対になる。
  - ヘルプ項目名・本文の引用・apple-safari の `hiddenTitles` も同じ表記へ同期する（13-132 / 13-158 / 13-176）。
- **注意**:
  - 「一括音量設定」「一括ミュート」などパネル内の操作名は変えない。
  - 見出しを再び「音 一括設定」や「一括音設定」へ戻すと、キャプション側との語順／粒度が割れる。
- **回帰ガード**: `clipAudioSettingsPanel.test.tsx` / `sectionHelp.test.ts` で実画面ラベルを固定する。

### 13-219. 一括音量 / 音量揃えのチェック説明を「まとめて設定」と「音量を揃える」で区別する

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/test/clipAudioSettingsPanel.test.tsx`
- **対象 flavor**: **shared UI**。パネル自体は 13-206 / 13-211 どおり standard のみ表示。preview / export / 保存契約は非対象。
- **問題**:
  - 13-217 の短縮文「同じ値に揃えます」「音の大小を揃えます」は短すぎて、一括音量（スライダー値をまとめて設定）と音量揃え（大きさの差を揃える）の違いが分かりにくかった。
- **対策**:
  - 一括音量: 「チェックを入れると、すべての動画/BGM/ナレーションの音量をまとめて設定します。」
  - 音量揃え: 「チェックを入れると、すべての動画/BGM/ナレーションの音量を揃えます。」
  - ミュート説明と「チェックを入れると、」の語頭は維持する。継承・個別スライダー無効化はヘルプ本文のまま。
- **注意**:
  - 「すべての」はひらがなのまま。ユーザー例の「全ての」へ戻さない（13-217）。
  - 説明は 1 行想定。継承やスライダー無効化まで戻すと複数行になる。
  - アコーディオン見出し「音声 一括設定」とパネル内操作名は 13-218 のまま。
- **回帰ガード**: `clipAudioSettingsPanel.test.tsx` で動画・BGM の 2 行を固定する。

### 13-220. プレビュー再生バーはトランジションの影響範囲と強さをグラデーション表示する

- **ファイル**: `src/components/sections/PreviewSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/previewSectionActionButtons.test.tsx`
- **対象 flavor**: トランジション機能を提供する **standard（Android / PC）**。preview / export / 保存契約は変更しない。
- **問題**:
  - ディゾルブだけが重なり区間を単色の紫で示し、フェード（黒／白）の影響範囲は再生バーに出ていなかった。
  - 単色表示では、トランジションの影響がどこで強く、どこで弱くなるかを読み取れなかった。
- **対策**:
  - `computeTransitionTimelineRanges()` の実レンジを使い、ディゾルブは実オーバーラップ区間、フェードはクリップ境界の前後 `duration / 2` 秒を表示する。
  - ディゾルブは両端の薄い紫から中央の濃い紫へ、フェードは両端の薄い紫からクリップ境界の実色（黒／白）へ変わるグラデーションにする。通常は境界が中央、短いクリップで表示範囲が切れる場合は最大効果点を実境界へ寄せる。
  - ベースのクリップ帯だけ従来の `opacity-60` を維持し、トランジション帯は不透明度を落とさず、黒／白の最大効果点を判別できるようにする。
  - 各帯へ `data-transition-type` と読み上げラベルを付け、DOM テストで種類・位置・幅・グラデーションを固定する。
- **注意**:
  - フェード範囲をディゾルブの overlap 検出から導出しない。フェードは総尺を変えないため、必ず境界前後へ半分ずつ配分する。
  - ディゾルブを単色へ戻すと強度が読めなくなる。中央を黒／白にしない（ディゾルブは色板へのフェードではない）。
  - タイムライン計算を独自の duration 累積へ戻さず、`transitionTimeline.ts` を単一ソースとして維持する。
- **回帰ガード**: `previewSectionActionButtons.test.tsx` で、ディゾルブの実 overlap、黒／白フェードの境界前後範囲、短いクリップでの最大効果点、トランジション無し時の非表示を固定する。

### 13-221. チェック項目はフェード設定と同じ文字スケール・補足コントラストへ統一する

- **ファイル**: `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/sections/OverlaySection.tsx`, 関連テスト
- **対象 flavor**: **shared UI**。各機能の表示可否は既存 capabilities のまま。操作・状態・保存・preview / export 契約は変更しない。
- **問題**:
  - 「音声 一括設定」の一括ミュート／一括音量／音量揃えは固定 11px、説明は固定 10px + `text-gray-500` で、PC表示のフェード項目（12px）より小さく暗かった。
  - 黒帯除去、速度バッジ、個別キャプション設定、字幕保存、エンドロール BGM など一部チェック項目にも、PCで 10px 以下の文言・補足が残っていた。
- **対策**:
  - チェック項目の基準をフェード設定と同じ `text-[10px] md:text-xs`（10px / 12px）に揃える。
  - 主ラベルは既存の明るい `text-gray-200` / `text-gray-300` を維持し、補足文は `text-gray-400` へ上げる。`gray-400` on `gray-900` は WCAG 2.2 6.99:1、従来の `gray-500` は 3.67:1。
  - 一括音量適用中の案内も動画・BGM・ナレーションで同じ文字スケールへ統一する。
- **注意**:
  - チェックボックス本体の操作、accent 色、disabled 条件、ラベルクリック領域は変えない。
  - 補助バッジや数値など役割の異なる小要素まで一律に拡大せず、チェック操作のラベルと説明を対象にする。
  - 新しいチェック項目は、特別な高密度UIでない限り `text-[10px] md:text-xs` を使う。小さい補足文に `text-gray-500` 以下を使わない。
- **回帰ガード**: `clipAudioSettingsPanel.test.tsx` / `clipItemSpeedBadge.test.tsx` でラベルと説明のレスポンシブ文字サイズ・色を固定する。

### 13-222. キャプション個別設定のカスタム位置を2段化し、補足文を可読化する

- **ファイル**: `src/components/common/NumericSliderField.tsx`, `src/components/common/CaptionPositionField.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/test/captionIndividualSharedFields.test.tsx`, `src/test/captionSettingsModal.test.tsx`
- **対象 flavor**: **shared UI**。standard / apple-safari 共通のコンポーネントだが、カスタム位置は既存 capabilities どおり standard のみ表示。位置データ・保存・preview / export 契約は変更しない。
- **問題**:
  - 個別設定モーダルのカスタム位置は、横/縦ラベル・スライダー・−・数値・＋・% を1行へ詰め込んでいたため、幅の狭いモーダルでステッパーと単位が重なった。
  - 個別設定内の補足文と「一括設定に戻す」操作が固定 9px + `text-gray-500` で、暗い背景上では小さく読みづらかった。
- **対策**:
  - `NumericSliderField` に既定値 `inline` の `layout` を追加し、`stacked` では1段目を「ラベル＋スライダー」、2段目を「−・数値・＋・単位」とする。個別設定の `CaptionPositionField compact` だけ stacked を使い、横幅を奪い合わない構造にする。
  - カスタム位置の軸ラベルと補足文を `text-gray-400` へ上げる。モーダル内の説明・リセット操作・節見出しは `text-[10px] md:text-xs`（10px / 12px）へ揃え、説明文には `leading-relaxed` を付ける。
- **注意**:
  - `NumericSliderField` の既定 `inline` を変えない。一括キャプション設定や他の数値スライダーまで2段化すると画面密度と既存配置が変わる。
  - 重なり対策を input 幅の縮小だけで済ませない。−/+ のタッチ領域と数値の判読性を維持し、compact では行を分けて幅を確保する。
  - 補足文を再び 9px / `text-gray-500` 以下へ戻さない。本文より控えめにするときも、10px（PC 12px）と `gray-400` を下限とする。
- **回帰ガード**: `captionIndividualSharedFields.test.tsx` で stacked の grid / 2段目配置を、`captionSettingsModal.test.tsx` で代表的な補足文の文字サイズ・コントラストを固定する。

### 13-223. キャプション文字揃えを一括・個別設定と全描画経路へ追加する

- **ファイル**: `src/types/index.ts`, `src/utils/captionStyle.ts`, `src/components/common/CaptionTextAlignField.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/captionStore.ts`, `src/utils/indexedDB.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/utils/captionIndividualSettings.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/utils/captionLayerRender.ts`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: **shared UI / shared data**。standard と apple-safari の通常 preview / export に反映し、standard のキャプション単独出力と Android preview cache にも反映する。
- **UI/UX判断**:
  - 設定順は **サイズ → 字体 → 文字の縁・色 → 揃え → 位置**。見た目（字体・色）を整えてからレイアウト（揃え・位置）を決める流れにし、関連する「揃え」と「位置」は隣接させる。両者を別の行として明示することで、「左揃え」と「画面左へ移動」の取り違えも防ぐ。
  - 一括・個別は `CaptionTextAlignField` を共有する。選択肢は左揃え／中揃え／右揃え。個別設定だけ先頭にデフォルト（一括設定を継承）を追加し、狭幅では既定／左／中／右の短縮表示、読み上げ名は正式名称を維持する。
- **データ契約**:
  - `CaptionSettings.textAlign?: CaptionTextAlign` と `Caption.overrideTextAlign?: CaptionTextAlign`。現行の既定は `center`。旧保存データや不正値は `normalizeCaptionTextAlign()` で中揃えへ補完し、従来の見た目を変えない。
  - 個別値の `undefined` は一括設定の継承。個別設定バッジ・一括クリア・SerializedCaption・自動保存ハッシュ・Android cache key を同時に更新する。
- **描画契約**:
  - プリセット位置では左揃え＝左安全余白、中揃え＝画面中央、右揃え＝右安全余白を基準線とする。カスタム XY では指定 X を基準線とし、左右揃えでも自由配置を維持する。
  - キャプションは stroke / fill を中央原点のオフスクリーン Canvas へ先に合成するため、メイン `ctx.textAlign` を切り替えない。`resolveCaptionGlyphCenterX()` がグリフ幅の半分を補正して転写中心を決め、背景帯とぼかし多重描画も同じ中心 X を使う。
  - apple-safari は既存仕様どおりカスタム XY を使わないが、左右の安全余白を基準とした文字揃えは反映する。standard は一括／個別カスタム X を尊重する。
- **注意**:
  - `center` の中心 X と既定値を変更しない。旧プロジェクト、未指定のテストfixture、既存の中央キャプションはピクセル位置を維持する。
  - 描画経路を追加・分岐するときは standard preview、apple-safari preview、`captionLayerRender` の3経路を同時に更新する。どれかだけ直すとプレビュー／通常出力／キャプション単独出力で位置がずれる。
- **回帰ガード**: `captionStyle.test.ts` で安全余白・中央・カスタム X の座標を、`captionStyleControls.test.tsx` / `captionIndividualSharedFields.test.tsx` で配置順と操作を、`captionStore.test.ts` / `projectStoreSave.test.ts` / `captionIndividualSettings.test.ts` / `androidPreviewCache.test.ts` で既定・保存往復・クリア・キャッシュ無効化を固定する。

### 13-224. BGMの現在位置反映を配置移動から音源トリミングへ修正する

- **ファイル**: `src/stores/audioStore.ts`, `src/components/sections/BgmClipList.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `Docs/specs/caption/2026-07-20_caption-audio-timeline-usability.md`, 関連テスト
- **問題**: BGMカードの「プレビュー位置を反映 → 開始」が `updateBgmClipStartTime(currentTime)` を呼び、聞いている音源位置の頭出しではなく、BGM全体のタイムライン配置開始を移動していた。終了だけはタイムラインから `trimEnd` へ変換していたため、開始／終了で操作対象も不統一だった。
- **対策**:
  - `resolveAudioClipSourceTimeAtTimelineTime()` で、タイムライン現在時刻を実効再生中の音源内時刻へ変換する。末尾BGMの自動延長中も `effectiveTrimEnd` までを実際の再生範囲として扱う。
  - `setBgmClipTrimAtSourceTime()` で音源内時刻を `trimStart` / `trimEnd` へ適用し、`startTime` は変更しない。開始が既存終了を越える場合だけ最小再生尺を確保するため終了も広げる。
  - 操作ボタンは「トリミング設定」内へ移し、「現在のBGM位置を反映 → 開始に設定／終了に設定」と明記する。対象BGMの有効再生区間外では無効化する。
- **注意**: BGMの `currentTime` はプロジェクト時刻であり、音源内時刻ではない。`trimStart + (currentTime - startTime)` の変換を省略しない。ナレーションの既存タイムライン開始／終了反映は別仕様なので変更しない。
- **回帰ガード**: `audioStore.test.ts` で通常区間・自動延長区間の座標変換と配置開始不変を、`bgmClipList.test.tsx` でアコーディオン内の操作、音源位置表示、区間外無効化を固定する。

### 13-225. PCの連続トリミング中は波形とクリップサムネイルを維持してレイアウトを安定させる

- **ファイル**: `src/hooks/useTimelineWaveform.ts`, `src/components/common/ClipThumbnail.tsx`, `src/test/useTimelineWaveformState.test.ts`, `src/test/clipThumbnail.test.tsx`
- **対象 flavor**: 波形を表示する **standard（Android / PC）** と shared のクリップカード。preview / export / 保存契約は変更しない。
- **問題**:
  - 動画トリムのスライダーを連続変更すると波形再生成が `loading → loading` で続き、2回目の更新で完成済み `peaks` を捨てていた。波形と無音ナビゲーションの高さが消えるため、PCの右プレビュー下部が操作中に上下へ跳ねていた。
  - クリップサムネイルもトリム値のたびに可視状態を解除し、表示中の Canvas へ黒背景を描きながら新しい動画フレームを探索していたため、カード左上が黒く点滅し、不要なデコーダ生成も連続していた。
- **対策**:
  - `useTimelineWaveform` は React state の直前状態ではなく `lastReadyRef` を基準に loading データを作り、何回再生成要求が続いても完成済み波形と表示高を維持する。再生成中は既存どおり波形上の「解析中…」だけを更新する。
  - `ClipThumbnail` は source/range の変更を160msデバウンスし、操作が一段落した値だけを再キャプチャする。新しいフレームは裏側の Canvas へ描き、完成後に表示 Canvas へ一括転送する stale-while-revalidate とする。
- **注意**:
  - 波形の loading 判定を `prev.status === 'ready'` だけへ戻さない。連続入力の2回目は `prev.status === 'loading'` なので、保持済み波形が消える。
  - サムネイル再生成開始時に `ready=false` / `previewSrc=null` を設定したり、表示 Canvas を作業領域として使ったりしない。トリム操作中の黒点滅が再発する。
  - 再解析・再キャプチャ自体は必要。無効化せず、デバウンスと旧表示保持で操作中の負荷・視覚変動だけを抑える。
- **回帰ガード**: `useTimelineWaveformState.test.ts` で連続 loading 時の peaks / silences 保持を、`clipThumbnail.test.tsx` で連続3更新中の表示維持と再キャプチャ1回への集約を固定する。

### 13-226. standard preview のわずかなカクつきは UI 時刻の毎 rAF 公開と字幕グリフ再生成を間引いて抑える

- **ファイル**: `src/utils/previewUiTime.ts`, `src/utils/canvas.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/TurtleVideo.tsx`, `src/test/previewUiTime.test.ts`, `src/test/captionGlyphStyle.test.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: **standard（Android / PC）の通常プレビューのみ**。apple-safari runtime、export 駆動、壁時計 dilation、native 1x 連続再生、backpressure、queue 30/90、bitrate、CFR 30fps は変更しない。
- **問題**: プレビュー再生中に動画がわずかにカクつくことがある。Canvas / `<video>` は既に rAF（多くは約 60Hz）で進んでいるのに、同じ頻度で Zustand の `currentTime` を更新するとシークバー・波形・キャプション一覧まで毎フレーム再描画される。加えて字幕・タイトルのオフスクリーングリフ Canvas を毎フレーム作り直すと GC がメインスレッドを止める。
- **対策**:
  - 再生時計は従来どおり `currentTimeRef` を毎 rAF 更新する。`video.currentTime` の補正シークも、Canvas の `renderFrame` も間引かない。
  - UI 公開だけ `shouldPublishPreviewUiTime()` で間引く。初回 / `force` / 0.2 秒以上のジャンプは即公開、通常は 50ms（約 20Hz）。export loop は `force: true` で毎フレーム公開を維持する（13-16 の進捗検知、13-120 の終端スナップを壊さない）。
  - `stopAll` / 終端 finalize / 再生開始 / ループが再生状態でないとき / `pausePreviewBeforeEdit` では `setCurrentTime(currentTimeRef.current)` を flush し、停止直後のシークバーが最大 50ms 遅れたまま残らないようにする。
  - `getOrCreateCaptionGlyphCanvas()` にセッション LRU（上限 64）を追加し、standard preview の字幕と動画タイトルが同一キーを再利用する。上限超過時は最古 1 件だけ捨て、描画中に Map 全体を `clear` しない。キャプション単独 export の既存セッションキャッシュも同じ helper を使う。
- **採用しないもの（再導入禁止）**:
  - preview 再生時計の間引き、`video.currentTime` の毎フレーム seek、rAF 内 `detachAudioNode()`（13-172）、export のフレーム駆動化 / 次動画常時 prefetch / 1 tick クランプ / `playbackRate=speed` / `latencyMode:'quality'`（13-166 / 13-186 / 13-204）。
  - 凍結レガシー（`src/components/turtle-video/usePreview*` / `src/utils/previewPlatform.ts` / `src/utils/iosSafariAudio.ts`）の編集。
  - 根拠のない apple-safari へのコピー。iOS 側に同症状の再現報告が無い。
- **注意**:
  - Ref + State 並行（10-3）は維持する。間引くのは UI state だけで、loop が読む時刻は ref が正。
  - 音量スライダーの経路ラッチ（13-172）や連続値の `withoutPreviewPause`（13-173 / 13-174）とは別系統。こちらは「再生中の毎フレーム React 再描画」側。
  - MiniPreview の約 15fps スロットル（6-3）と同じ考え方で、本編 Canvas の描画レートは落とさない。
- **回帰ガード**: `previewUiTime.test.ts` で初回 / force / 間隔内間引き / ジャンプ即公開、`captionGlyphStyle.test.ts` で同一キー再利用と LRU 上限、`standardPreviewEngine.test.tsx` で preview は UI 時刻を rAF ごとに更新せず `currentTimeRef` だけ進め、stopAll で flush、export は間引かないことを固定する。

### 13-227. 数値スライダーの並びは「数値 → スライダー → −/+」に統一し、＋操作で現在値を指で隠さない。−/+ は長押しで徐々に加速する

- **ファイル**: `src/components/common/NumericStepperInput.tsx`, `src/components/common/NumericSliderField.tsx`, `src/utils/holdToRepeat.ts`, `src/hooks/useHoldToRepeat.ts`, `src/components/sections/OverlaySection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/constants/sectionHelp.ts`, `src/test/numericSliderField.test.tsx`, `src/test/holdToRepeat.test.ts`, `src/test/captionIndividualSharedFields.test.tsx`, `src/test/overlaySection.test.tsx`
- **対象 flavor**: **shared UI**（standard / apple-safari 共通）。`NumericSliderField` / `NumericStepperInput` を使う全スライダー（トリム、音量、位置、速度など）。値の保存・preview / export 契約は変更しない。
- **問題**:
  - スマホでトリム秒数やキャプションサイズなどを −/+ で微調整すると、従来の「−・数値・＋」配置では特に ＋ を押した親指が数値欄を隠す。スライダーを左、数値を右に置く並びでも同じ。PC だけ別レイアウトにすると操作の学習が分かれる。
  - −/+ は都度タップしないと値が変わらず、大きく動かすときに連打が必要だった。
- **UX判断**: ユーザー案の **数値テキストボックス → スライダー → −/+** を採用する。読み取り（現在値）を左、粗い調整を中央、細かい増減を右へ分ける。＋ は数値から最も遠いので指で隠れない。PC も同じ並びにし、端末で並びが変わらない。
- **対策**:
  - `NumericStepperInput` の並びを **数値（＋単位）→ 任意の `afterValue` → −/+** にする。スライダーを持つ行は `afterValue` にスライダーを渡す。
  - `NumericSliderField` の inline は同じ順。`stacked`（狭いキャプション位置モーダル）は 1 段目「ラベル＋スライダー」、2 段目は数値を左・−/+ を右へ離す（`justify-between`）。13-222 の「2 段目は −・数値・＋・単位」は本項で置き換える。
  - Overlay の `NumericControl`、ナレーション開始位置も `afterValue` で同じ順にする。キャプション一括シフトの秒数、まとめて入力の「1行あたりの表示時間」も数値＋単位の右へ −/+ を置く。
  - `hideInput`（見出し側に値があるフル幅スライダー）は従来どおり `[スライダー][−][+]`。数値欄が無いので指隠れの対象外。
  - 単発の tap / click / キーボード操作は従来どおり `click` で 1 ステップ。
  - 長押しは 400ms 後から繰り返しを始め、間隔を 180ms → 48ms へ smoothstep で縮める。急加速しない。
  - 離す・pointercancel・タブ非表示で停止する。繰り返し開始後の click は二重増減しない。
  - 長押し開始前に 12px 以上動いたらスクロールとみなして繰り返しを始めない（スライダーのスワイプ保護とは別系統）。
  - 値の進行はセッション内の current を使い、再レンダー待ちで同じ値を何度も書かない。上限/下限で停止する。
- **注意**:
  - 新しい数値＋スライダー＋−/+ は素の − 数値 ＋ を書かず、必ず `NumericSliderField` / `NumericStepperInput` を使う。独自に組む場合も数値を −/+ の左へ離す。
  - 並びだけ変える。ドラフト入力・確定時クランプ・タップ全選択・`SwipeProtectedSlider` のスワイプ保護は維持する。
  - フェード秒数のようなスライダーのみ（数値欄なし）や、単位付き数値だけの項目は対象外。
  - キャプション一括シフトの −/+ は別実装（固定 100ms）のまま。スライダー共通部品だけを変える。
  - pointer capture は使わない。スクロールジェスチャをボタンが奪わない。
  - 大きな移動はスライダー本体や数値入力を使う。−/+ の加速は微調整の連打を省く用途。
- **回帰ガード**: `numericSliderField.test.tsx` で inline の DOM 順と stacked の 2 段目、hideInput の単発クリック、長押し加速を固定する。`overlaySection.test.tsx` でロゴ位置、`captionIndividualSharedFields.test.tsx` で compact 位置の `justify-between`。`holdToRepeat.test.ts` で加速カーブ、短押し 1 ステップ、長押し開始と停止、click 二重発火防止、移動キャンセル、上限停止を固定する。

### 13-228. 画像の表示時間は 0.1 秒単位

- **ファイル**: `src/constants/index.ts`, `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/components/media/ClipItem.tsx`, `src/components/TurtleVideo.tsx`, `src/hooks/useMediaItems.ts`, `src/constants/sectionHelp.ts`, `spec.md`
- **対象 flavor**: **shared UI / shared schema**。画像クリップの表示時間は両 flavor 共通。preview / export エンジンは変更しない（尺は `item.duration` を読む既存契約のまま）。
- **問題**: 画像の表示時間スライダーと −/+ が 0.5 秒刻みで、短いカットを細かく合わせにくかった。
- **対策**:
  - `IMAGE_DURATION_STEP = 0.1` を追加し、`ClipItem` の表示時間 `NumericSliderField` が同じ定数を使う。
  - 範囲は従来どおり 0.5〜60 秒（最小は 0.5 のまま。フェード 0.5/1/2 や再生速度下限 0.5 とは別契約）。
  - `normalizeImageDuration()` が 0.1 秒へ丸め、下限 0.5 / 上限 60 へクランプする。store と UI ハンドラで共有する。
- **注意**:
  - キャプション一括入力の「1 行あたり表示秒数」やフェード秒数は 0.5 刻みのまま。画像クリップの表示時間だけを変える。
  - UI の max を 30 秒へ戻さない。仕様と定数は 60 秒。
- **回帰ガード**: `normalizeImageDuration`、store の 0.1 秒反映、スライダー step/min/max と −/+ 1 回が 0.1 秒、ヘルプの「0.1秒単位」をテストする。

### 13-229. キャプション終了はタイムライン実尺へ吸着する

- **ファイル**: `src/utils/captionTimeline.ts`, `src/components/common/NumericStepperInput.tsx`, `src/components/media/CaptionItem.tsx`, `src/components/sections/CaptionSection.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/utils/captionLayerRender.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/constants/sectionHelp.ts`
- **対象 flavor**: **shared UI / shared schema**。描画は standard / apple-safari の両 preview と standard のキャプション単独出力。
- **問題**: キャプションの開始/終了は 0.1 秒刻み。動画尺が 7.04 秒のような端数だと、終了 7.0 で末尾約 0.04 秒だけキャプションが消える。スライダー `max` は実尺なのに、小数 1 桁丸めで 7.04 が 7.0 に戻っていた。＋も 7.1 → 7.04 → 7.0 と同じ。
- **対策**:
  - 通常操作は 0.1 秒のまま。
  - `clampValue` は上限・下限そのものを step 格子外でも残す（右端ドラッグと＋の突き当たり）。
  - `snapTimeToTimelineEnd` / `resolveCaptionEndTimeInput` が、最後の 0.1 秒格子より先だけ実尺へ吸着する（7.00 は 7.00、7.01〜7.04 と右端は 7.04）。
  - 「プレビュー位置を反映: 終了」も同じ関数を使う。
  - 終了が実尺まで届いているときは `[start, end)` でも最終フレームを描く。
- **注意**:
  - キャプション全体を 0.01 秒刻みにしない。
  - 動画タイトルの `normalizeVideoTitleRange` は従来どおり 0.1 秒量子化。今回はキャプション終了だけ。
  - 7.03 のような途中値を自由入力できるようにしない（0.1 へ丸める）。
- **回帰ガード**: 吸着純ロジック、最終フレーム inclusive、＋が 7.04 を残すこと、ヘルプの実尺案内をテストする。

### 13-230. キャプション終了の表示桁はプレビューと同じ 1/100 秒にし、スライダー右端で実尺へ届ける

- **ファイル**: `src/utils/format.ts`, `src/utils/captionTimeline.ts`, `src/components/media/CaptionItem.tsx`
- **問題**:
  - ＋で末尾へ吸着したあと、数値欄が `7.0416` のように生の float を出してプレビューの `0:07.04` と桁が食い違った。
  - 終了スライダーの step が 0.1 のままだと、max 7.04 までの端数は幅の 0.6% 程度しかなく、ドラッグでは 7.0 で止まって実尺へ届かなかった。
- **対策**:
  - `quantizeTimeToCentiseconds()` を `formatTimeCentiseconds` と同じ計算にし、吸着先・スライダー max・表示を 7.04 に揃える。
  - 終了スライダーだけ `step=0.01`（プレビューと同じ 1/100 秒）、−/+ は従来どおり 0.1 秒。右端が 7.04 の実ステップになる。
  - 終了 7.04 は実尺 7.0416 の最終フレームも覆う。
- **注意**: 開始スライダーの 0.1 秒刻みと、キャプション全体の 0.01 秒編集化は変えない。
- **回帰ガード**: 7.0416 → 7.04、スライダー max/step、数値欄 7.04、右端ドラッグをテストする。

### 13-231. キャプション終了の − は実尺端数から 0.1 秒格子へ戻し、0 以外は小数を揃える

- **ファイル**: `src/utils/captionTimeline.ts`, `src/components/common/NumericStepperInput.tsx`, `src/components/common/NumericSliderField.tsx`, `src/components/media/CaptionItem.tsx`
- **問題**:
  - 15.04 でマイナスすると 14.9 になり、直前の 15.0 を飛ばして違和感があった。
  - 14 のように切りの良い数が整数表示になり、14.9 / 15.04 と桁が揃わなかった。0 まで 0.0 にすると冗長。
- **対策**:
  - `stepCaptionEndTime` は実尺端数（15.04）からのマイナスを最後の 0.1 秒格子（15.0）へ戻す。その次が 14.9。
  - `formatCaptionTimeInput` は 0 → `0`、0.1 秒格子 → `14.0` / `14.9`、端数実尺 → `15.04`。
- **注意**: 表示フォーマットはキャプションの開始/終了だけ。他の NumericSliderField は type=number のまま。
- **回帰ガード**: 15.04 − → 15.0、表示 `0` / `14.0` / `15.04` をテストする。

### 13-232. 動画・BGM・ナレーションのトリム終了もキャプションと同じ終端吸着と桁揃え

- **ファイル**: `src/utils/timeStepperInput.ts`（新規）, `src/utils/captionTimeline.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`
- **問題**: キャプションだけ 1/100 秒表示・右端吸着にしたため、動画トリムは 15 と整数表示のまま、スライダーも 0.1 秒で実尺 15.04 へ届かなかった。
- **対策**:
  - 共通ヘルパー `timeStepperInput.ts` に終端吸着・−の 15.0 戻し・`0` / `15.0` / `15.04` 表示を集約する。
  - 動画トリム、BGM トリム、ナレーション トリムの終了に同じ契約を載せる。開始は表示だけ揃える。
  - プレビュー位置の「終了」も `snapTimeToLimitEnd` を通す。
- **注意**: 画像の表示時間は範囲 0.5〜60・0.1 刻みのまま。表示桁だけ共通フォーマットにする。
- **回帰ガード**: トリム終了の max/step、＋で 15.04、−で 15.0、開始 `0` を ClipItem テストで固定する。

### 13-233. ナレーション→キャプション分割は句点を20文字窓の外でも優先する

- **ファイル**: `src/utils/narrationCaptionPlan.ts`, `src/constants/sectionHelp.ts`, `src/test/narrationCaptionPlan.test.ts`
- **対象 flavor**: **shared utility**。`buildNarrationCaptionPlan` は両 flavor 共通。ボタン表示は 13-171 どおり standard 限定。無音吸着（13-157）は変更しない。
- **問題**:
  - `findPreferredBreak` が最大20文字の窓の中だけ句点・読点を探していた。
  - 「…自動でカウントアップ。」は句点が27文字目のため、「カウ」で切断され、次カードが「ントアップ。」で始まり、読点「、」が次カード先頭に残った。
- **対策**:
  - 先に `。！？!?` で文を切る。句点付きの文は既定の2倍（40文字）まで1枚に残す。
  - それより長い文だけ `、` 等で折り返す。読点は上限の1.5倍まで先読みする。
  - 句読点が無いときだけ20文字で切断する。短すぎる末尾の統合と文字数比＋無音吸着は維持する。
- **注意**:
  - 20文字窓の中だけ切れ目を探す実装へ戻さない。句点優先を外すと単語途中切断が再発する。
  - 句読点のない話し言葉の意味分割は対象外。AI分割は入れない。
- **回帰ガード**: 再現原稿が句点・読点どおり4カードになること、句点なし長文は上限分割、既存の文字数比被覆と無音吸着を `narrationCaptionPlan.test.ts` で固定する。

### 13-234. ナレーション→キャプションは画面に収まる長さにし、句読点は本文へ残さない

> **13-361 で更新**: 1 枚の中に残る読点は、消さずに空白へ置き換える。短い末尾を前の文へまとめる処理はやめた。

- **ファイル**: `src/utils/narrationCaptionPlan.ts`, `src/constants/sectionHelp.ts`, `src/test/narrationCaptionPlan.test.ts`
- **対象 flavor**: **shared utility**。無音吸着・保存契約・描画エンジンは変更しない。
- **問題**:
  - 13-233 が句点付きの文を最大40文字まで1枚に残したため、「ボタンを押し続けるだけで数値が自動でカウントアップ。」が映像上で左右見切れた。
  - 句点・読点がキャプション本文に残り、字幕としては不要だった。
- **対策**:
  - 句点・読点は分割の切れ目にだけ使い、カード本文からは `。、！？` 等を除く。
  - 1枚の上限は既定20文字へ戻す。長い文は読点、カタカナ/英数の単語境界、助詞の後ろで折り返す。
  - カタカナ語（例: カウントアップ）の途中では切らない。短い末尾の結合も、足すと20文字を超えるときは行わない。
- **注意**:
  - 句点があるからといって長い文を1枚に残す実装へ戻さない。画面見切れが再発する。
  - 句読点を本文に戻すと「、」が次カード先頭に残る退行も再発しやすい。
- **回帰ガード**: 再現原稿が句読点なし・20文字以内の5カードになること、カタカナ語が分かれないこと、句点なし長文も20文字以内を `narrationCaptionPlan.test.ts` で固定する。

### 13-235. プレビュー一括クリアは一括音設定を初期化し、エンドロール区間にもキャプションを重ねる

- **ファイル**: `src/stores/mediaStore.ts`, `src/stores/audioStore.ts`, `src/components/TurtleVideo.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/constants/sectionHelp.ts`, `Docs/specs/logo/2026-08-08_endroll-logo.md`
- **対象 flavor**: **standard（Android / PC）**。一括音設定 UI とエンドロールは 13-171 / 13-176 どおり standard 限定。保存スキーマは変えない。
- **問題**:
  - 13-208 / 13-211 / 13-212 は、クリップ全削除後も一括ミュート・一括音量・音量揃えを残して再追加へ継承する。そのため `clearAllMedia` / `clearAllAudio` だけでは、プレビューの「一括クリア」後も音声一括設定が残った。
  - 13-176 はエンドロール区間でキャプションを描かず、全面塗りがクリップ合成を覆うため、エンドロールへ置いたキャプションがプレビュー／書き出しに出なかった。
- **対策**:
  - `resetBulkVideoAudioSettings()` / `resetBulkAudioSettings()` を追加する。プレビュー一括クリアだけが、クリップ削除のあとでこれらを呼ぶ。
  - `clearAllMedia` / `clearAllAudio` は継承用にフラグを残す契約のまま（13-208 / 13-212）。
  - 一括クリアの確認対象に一括設定・エンドロールを含め、空プロジェクト判定も一括フラグを見る。
  - standard `renderFrame` はエンドロールと `scope='full'` のウォーターマークをキャプション抜きスナップショットより前に描き、キャプションはエンドロールの上へ重ねる。タイトルと倍速バッジは従来どおりエンドロール中は出さない。
- **注意**:
  - クリップ削除と一括音設定の初期化を混ぜない。前者は継承、後者はプレビュー一括クリア専用。
  - エンドロールを早期 return すると BGM が止まる（13-176）。キャプションを重ねても rAF は継続する。
  - キャプション追加の上限は従来どおり `totalDuration`（クリップ + エンドロール）。`clipsDuration` へ戻すとエンドロールへ置けなくなる。
- **回帰ガード**: `mediaStore.test.ts` / `audioStore.test.ts` で reset と「clear は残して reset で初期化」、`captionTimeline.test.ts` でエンドロール時刻の表示対象、`sectionHelp.test.ts` で一括クリアとエンドロール案内を固定する。

### 13-236. スロー export の音ズレはリアルタイムキャプチャ遅延。decode + WSOLA を第一経路にする

- **ファイル**: `src/utils/audioTimeStretch.ts`, `src/utils/audioPitchPreservedCapture.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/audioTimeStretch.test.ts`
- **対象 flavor**: **shared 音声 util + 両 export エンジン**。プレビュー再生・倍速 wall dilation・native 1x 連続再生・backpressure は変更しない。スロー UI は 13-206 どおり standard 限定だが、保存データに 0.5x がある場合の apple-safari export も同じ契約にする。
- **問題**:
  - プレビューの 0.5x は同一 `<video>` の `playbackRate` + `preservesPitch` なので映像と音声が同じパイプラインに乗り、口パクは合う。
  - export 音声だけ一時 `<video>` でリアルタイムキャプチャしていた。`play()` 前から ScriptProcessor が無音を溜め、`preservesPitch` の処理遅延も先頭に残る。書き出し MP4 では人が喋ったあとで音声が聞こえる。低速ほど遅延が目立つ。
- **対策**:
  - `resolveExportSpeedAudioStrategy()`: 等倍=`source`、スロー=`offline-stretch`、倍速=`pitch-preserved-capture`。
  - スローは `decodeAudioData` した PCM を `extractAndTimeCompressAudioBuffer(..., speed<1)` で伸長し、timeline 尺のバッファを rate=1 で載せる。サンプル正確でキャプチャ遅延が入らない。
  - decode 失敗時だけ従来キャプチャへ倒す。キャプチャは `play()` 成功後から録音を始める。
  - 倍速は従来どおりキャプチャ優先（プレビュー聴感合わせ）。失敗時は WSOLA、さらに失敗時だけ `playbackRate` フォールバック。
- **守る不変条件**:
  - 倍速映像の wall dilation（rate=1 + Δt/speed）とスロー映像の native `playbackRate=speed` は変えない（13-166 / 13-206）。
  - スロー音声を再び `preservesPitch` キャプチャ第一経路へ戻さない。
  - 先頭無音をエネルギー判定で切らない（クリップ本来の無音まで削ると音が先行する）。
- **回帰ガード**: `audioTimeStretch.test.ts` で 0.5x の伸長尺、strategy、スケジュール（aligned PCM は offset=0 / rate=1）、スローがキャプチャより decode+stretch を先に使うことを固定する。
- **改訂（13-237）**: WSOLA 第一経路は口パクは合うがプレビューより薄くデジタルエコーが乗る。現行はキャプチャ第一 + 参照 PCM で遅延だけ切る。本項の「キャプチャを第一経路に戻すな」は、**遅延切り無しの生キャプチャ**を指す。遅延整合付きキャプチャは 13-237。

### 13-237. スロー export 音声はプレビューと同じ `preservesPitch` キャプチャを第一経路にし、参照 PCM で先頭遅延だけ切る

- **ファイル**: `src/utils/audioTimeStretch.ts`, `src/utils/audioPitchPreservedCapture.ts`, `src/utils/index.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/audioTimeStretch.test.ts`
- **対象 flavor**: **shared 音声 util + 両 export エンジン**。プレビュー再生・倍速 wall dilation・native 1x 連続再生・backpressure・queue 30/90・bitrate・CFR は変更しない。スロー UI は 13-206 どおり standard 限定だが、保存データに 0.5x がある場合の apple-safari export も同じ契約にする。
- **問題**:
  - 13-236 の decode + WSOLA 第一経路は、キャプチャ遅延を避けて口パクを合わせた。一方で簡易 WSOLA は Chromium の `preservesPitch` と音色が違い、書き出しだけ薄くデジタルエコーが乗る。
  - プレビューは同一 `<video>` の `playbackRate=speed` + `preservesPitch=true` なので、ユーザーはプレビュー側の音質を正しいと感じる。
  - 13-166 でも倍速は同じ理由でキャプチャを選んでいた。スローだけ WSOLA にすると聴感が割れる。
- **対策**:
  - `resolveExportSpeedAudioStrategy()`: 等倍=`source`、**非等倍（スロー含む）=`pitch-preserved-capture`**。`offline-stretch` はキャプチャ失敗時の予備。
  - スローはキャプチャ PCM をそのまま使う。decode + WSOLA は **参照尺**としてだけ使い、`alignCapturedSpeedAudioToReference()` が RMS エンベロープ NCC（hop 10ms）で先頭遅延フレームを切る。
  - 遅延採用条件: 最良スコア ≥ 0.25 かつ lag=0 より ≥ 0.08 改善。弱い相関では切らない（クリップ本来の無音を削らない）。
  - 探索上限 `resolveExportCaptureMaxLagSec`: スローは `min(1.25, max(0.2, 0.45/speed))`、倍速は 0.2s。キャプチャ末尾余裕は maxLag + 0.1s。ソース終端後もその秒数だけ録音を続ける。
  - キャプチャは 13-236 の `play()` 成功後から録音する契約を維持。先頭エネルギー無音切りは禁止。
  - 両エンジンはスローだけ `alignCapturedToReference: playbackSpeed < 1`。倍速はキャプチャ成功時に stretch を走らせない。
- **守る不変条件**:
  - 倍速映像の wall dilation とスロー映像の native `playbackRate=speed` は変えない（13-166 / 13-206）。
  - 遅延切り無しの生キャプチャをスロー第一経路へ戻さない（13-236 の音ズレ再発）。
  - 先頭無音をエネルギー判定で切らない。
  - 負の schedule offset を使わない。aligned PCM は rate=1 / offset=0。
- **回帰ガード**: `audioTimeStretch.test.ts` で 0.5/0.8 がキャプチャ戦略、遅延検出、揃っているときは lag=0、スロー resolver がキャプチャ後に遅延切り、キャプチャ失敗時は stretch、倍速はキャプチャ成功時に stretch しないことを固定する。

### 13-238. スロー export の薄いデジタルエコーは ScriptProcessor 塊と WSOLA ピーク正規化。プレビュー相当のキャプチャ量子へ寄せる

- **ファイル**: `src/utils/audioPitchPreservedCapture.ts`, `src/utils/audioTimeStretch.ts`, `src/test/audioTimeStretch.test.ts`
- **対象 flavor**: **shared 音声 util**。両 export エンジンは 13-237 の呼び出し契約のまま。プレビュー再生・倍速 wall dilation・native 1x 連続再生・backpressure・queue 30/90・bitrate・CFR は変更しない。
- **問題**:
  - 13-237 で口パクはプレビューと揃ったが、書き出しだけ少し軽く、デジタルエコーが残った。
  - プレビューは同一 `<video>` の `playbackRate` + `preservesPitch` をネイティブ経路で鳴らす。export は同じ stretcher を ScriptProcessor 4096 サンプル塊で拾っており、スローの overlap-add とブロック境界が重なると薄いエコーになる。
  - キャプチャ失敗時の簡易 WSOLA は窓加算のピークで全体を割っていたため、さらに沈んで聞こえた。
- **対策**:
  - キャプチャ順: `MediaStreamTrackProcessor`（音声量子）→ `AudioWorklet` → 出力を無音化した ScriptProcessor（1024）。プレビューと同じ `applyVideoElementPlaybackRate()` を使い、一時 video は `opacity:0.001` で DOM へ置く。
  - `ended` ではすぐ切らず、preservesPitch 遅延バッファを末尾余裕まで吐く（13-237 の遅延切り契約）。
  - WSOLA 予備経路は窓の重みで割って振幅を保ち、スローだけ窓を ~50ms にする。peak>1 の一括減衰はしない。
- **守る不変条件**:
  - 遅延切り無しの生キャプチャをスロー第一経路へ戻さない（13-236）。
  - 先頭無音をエネルギー判定で切らない。
  - 倍速映像の wall dilation とスロー映像の native `playbackRate=speed` は変えない。
- **回帰ガード**: `audioTimeStretch.test.ts` で 0.5 倍の伸長尺維持に加え、正弦波の実効振幅が大きく落ちないことを固定する。
- **実機確認**: 0.5x のプレビューと書き出し MP4 を聴き比べ、薄さ・デジタルエコーがプレビュー相当になること。ログの `captureMethod` が `track-processor` または `audio-worklet` になるかを見る。

### 13-239. 倍速バッジの映像フェード連動・時分割英数字重み・画像終了の現在位置反映

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/utils/captionTimeline.ts`, `src/utils/media.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: 倍速バッジ描画と時分割配分は shared。倍速・画像現在位置ボタンの UI は既存の preview trim と同じく **standard（Android / PC）限定**。保存スキーマは変えない。
- **問題**:
  - 倍速バッジは最前面へ常時不透明で描いていたため、対象動画がフェードアウトして黒くなってもバッジだけ残った。
  - 時分割キャプションは全コードポイントを同じ重みで数え、文字数が多くても比較的短く読める英単語・数字へ時間を割り当てすぎた。
  - 画像は表示時間スライダーしかなく、プレビューで確認した終了位置へ直接合わせられなかった。
- **対策**:
  - `resolveSpeedBadgeFadeAlpha()` は映像描画と同じく fadeIn/fadeOut の個別秒数を使い、合計がクリップ尺を超える場合は同じ比率で按分する。両 preview エンジンは active clip の `localTime` をバッジ描画へ渡すため、preview と export の焼き込みで一致する。
  - `getSequentialCaptionReadingWeight()` は Latin文字・数字を 0.8、その他を 1.0、空白を 0 とし、行の最低重み1を維持する。混在行も文字単位で計算する。
  - `resolveImageDurationFromPreviewPosition()` が画像開始からプレビュー位置までを0.1秒へ丸め、0.5〜60秒だけ受け付ける。ワンボタンの表示は画像内なら「ここまで短縮」、末尾より後なら「ここまで延長」へ切り替え、反映後は新しい終端の1ms手前を再描画する。
- **注意**:
  - バッジだけ独自のフェード秒数を持たせない。対象動画の映像フェードを単一ソースにする。
  - 時分割の英数字係数は行全体ではなく文字単位。日本語と英字が混ざる行を一律0.8倍にしない。
  - 画像の終了位置へタイムライン絶対時刻をそのまま duration として保存しない。必ず `previewTime - timelineStart` へ座標変換する。
  - 画像ボタンは既存の0.5〜60秒制約を越えてクリップ尺を拡張しない。表示切替でレイアウトが揺れないようボタン幅を固定し、読み上げ文言も延長／短縮へ連動させる。
- **回帰ガード**: `playbackSpeed.test.ts` でフェード両端と短尺按分、`captionTimeline.test.ts` で英数字0.8・空白0・日本語1.0の配分、`media.test.ts` と `clipItemSpeedBadge.test.tsx` で画像の短縮／延長、範囲外・同値無効、ボタン文言を固定する。

### 13-240. 自動プロジェクトポスターは先頭クリップ入れ替えに追従し、手動設定は維持する

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/components/TurtleVideo.tsx`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`
- **問題**:
  - 自動サムネイルは並び替えで contentKey が変われば再キャプチャする想定だった（13-167）。
  - ただし書き出し後に 1 本目と 2 本目を入れ替えると、再キャプチャが黒／未準備で失敗したときに **旧先頭クリップの画像を維持**していた。
  - ユーザーからは「新しい 1 本目のサムネイルになっていない」と見える。手動設定まで動かすと意図しない上書きになる。
- **対策**:
  - `resolveAutoProjectPosterLeadingClipId()` で、自動キャプチャ時刻を覆うクリップ id を純ロジックで決める。
  - `resolveAutoProjectPosterAfterMediaChange()` は **自動モードかつその id が変わったときだけ** 画像破棄を返す。手動モードは false。
  - `moveMediaItem` / `removeMediaItem` 等は自動モードで先頭クリップが変わったら `projectPosterDataUrl` を即 `null` にする。後続クリップ同士の入れ替えでは残す。
  - 再キャプチャは先頭クリップ変更時に旧画像を渡さない。失敗時も旧クリップ画像へ戻さない。export 後 remount（`reloadKey`）や画像未設定なら同じキーでも撮り直す。要素未配置は出現まで待つ。
- **注意**:
  - 手動ポスターは並び替え・削除でも mode / timelineTime / dataUrl を変えない。
  - 同じ先頭の拡大・トリム失敗では従来どおり既存画像を維持する（黒上書き防止）。
  - エンドロール表示中のキャプチャ見送りは維持する。先頭入れ替えで画像は先に破棄されるので、本編へ戻った時点で新しい先頭を撮り直す。
- **回帰ガード**: `media.test.ts` で先頭 id の入れ替え判定、`mediaStore.test.ts` で自動破棄・手動維持・後続クリップ入れ替え維持を固定する。

### 13-241. トリム済み動画の余りを「続きを追加」で直後クリップにする

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`, `src/test/clipItemSpeedBadge.test.tsx`
- **対象 flavor**: UI は **standard（Android / PC）のみ**（簡単コピーと同じ `!isIosSafari` ゲート）。純ロジックと `mediaStore.addContinuationMediaItem` は shared。保存スキーマは変えない。
- **問題**:
  - 既存の青いコピーは同じ trim / 見た目の複製。同じ素材の続き（例: 1分素材を35秒で切ったあとの 35秒〜終端）を作りたいときに、コピーしてから開始を手で直す必要がある。
  - コピーの既定を続きに変えると、同じ区間の複製（F2）が壊れる。
- **対策**:
  - コピーは従来どおり同じ区間の複製。
  - 余りが最低尺（0.1秒）以上ある動画だけ、トリミング欄の終了スライダー下に「続きを追加コピー（35.00s 〜 60.00s）」を出す。ボタンは折り返し、時刻が切れない。
  - 押すと現行クリップは触らず、`trimStart = 現行 trimEnd` / `trimEnd = originalDuration` の独立クリップを直後へ挿入する。タイムライン尺は `(余り) / playbackSpeed`。
  - 拡大・位置・回転・ぼかし・音量・ミュート・倍速・フェード・速度バッジは引き継ぐ。開閉・個別ロックは引き継がない。サムネイルは新しい有効開始の auto にする。
  - 終端一致、余り不足、画像、不明 id では何もしない。
- **注意**:
  - ObjectURL は複製と同じく新規発行し、削除時の既存 revoke 経路で解放する。
  - 直後挿入なので先頭クリップは変わらず、自動ポスター破棄条件（13-240）は通常発火しない。
  - apple-safari にはボタンを出さない。ヘルプのコピー／続き案内も iOS では出さない。
- **回帰ガード**: `media.test.ts` で余り計算、`mediaStore.test.ts` で挿入・終端一致・画像、`clipItemSpeedBadge.test.tsx` でボタン表示／非表示／ロックを固定する。
- **改訂**: ボタン文言を「続きを追加」から「続きを追加コピー」へ変更。同じ区間の青いコピーと区別し、`flex-wrap` で時刻表示が切れないようにする。

### 13-242. 合成の重ね順を 映像 → ウォーターマーク → キャプション にする

- **ファイル**: `src/utils/watermarkOverlay.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/constants/sectionHelp.ts`, `src/test/watermarkOverlay.test.ts`
- **対象 flavor**: preview 描画は **standard / apple-safari の両方**。export は preview の `drawFrame` 再利用のため同じ順になる。保存スキーマは変えない。
- **問題**: ウォーターマークをキャプション・タイトルの後に描いていたため、字幕がロゴに隠れた。
- **対策**:
  - キャプション抜きスナップショットの直後、キャプションより前に `drawWatermarkOverlayFrame()` を呼ぶ。
  - `shouldDrawWatermarkOnCompositeFrame()` で本編は常に載せ、エンドロールは `scope=full` のときだけ載せる。
  - スナップショットはロゴより前に取る（ロゴミニプレビューの二重描画防止）。
- **注意**: 倍速バッジは従来どおりキャプションより前（最前面）。タイトルもキャプションの直後で、ウォーターマークより手前。
- **回帰ガード**: `watermarkOverlay.test.ts` で本編／エンドロールの載せる条件を固定する。

### 13-243. ウォーターマーク／キャプションの終端フェードアウトを可視終端へ合わせる

- **ファイル**: `src/utils/rangeFade.ts`, `src/utils/watermarkOverlay.ts`, `src/utils/captionTimeline.ts`, `src/utils/captionLayerRender.ts`, `src/utils/endrollOverlay.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/apple-safari/preview/usePreviewEngine.ts`, `src/components/TurtleVideo.tsx`, `src/components/common/LogoMiniPreview.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: 描画は **standard / apple-safari の両方**（export は preview の drawFrame 再利用）。UI のロゴ設定は standard のみ。
- **問題**:
  - ウォーターマークは既定が「本編のみ」なのに、画像追加時の endTime がエンドロール込みの総尺になることがあった。フェードアウトは保存された endTime 基準のため、本編の終わりではまだ不透明度 1 のまま切れ、フェードが見えなかった。
  - キャプションも endTime が動画より先だと、終端フェードがタイムラインの外になり、動画の終わりで突然消えて見えた。
- **対策**:
  - `calculateLinearRangeFadeAlpha()` に線形フェードを集約。イン＋アウトが区間より長いときは按分する。
  - ウォーターマークは `scope=main` なら `min(endTime, clipsDuration)` を可視終端にしてフェードする。
  - キャプションは `min(endTime, timelineEndSec)` をフェード終端にする。カードが短くても按分する。
  - 新規ウォーターマーク画像は本編尺（clipsDuration）を初期 endTime にする。
- **注意**: 全編指定のウォーターマークは従来どおり overlay.endTime（エンドロール末尾）でフェードする。
- **回帰ガード**: `watermarkOverlay.test.ts` と `captionTimeline.test.ts` で本編／タイムライン終端のフェードを固定する。

### 13-244. トリム済み動画の export 準備で元ファイル全尺の音声抽出をしない

- **ファイル**: `src/utils/exportAudioExtract.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/apple-safari/export/exportEngine.ts`, `src/test/exportAudioExtract.test.ts`
- **対象 flavor**: **standard と apple-safari の export**。保存スキーマは変えない。
- **問題**:
  - 書き出し前の OfflineAudio 準備は、動画クリップ音声を `decodeAudioData`（失敗時は `<video>` のリアルタイム抽出）で取る。
  - 抽出尺に `originalDuration`（トリム前）を渡していたため、40秒素材を7秒に切っても最大で約40秒待たされた。
  - standard は音声バッファ完了まで映像 encode を始めず、「書き出し準備中」がさらに伸びた。
- **対策**:
  - PC/Android の成功経路は従来どおり `decodeAudioData`（全ファイル）→ trimStart オフセット。品質を変えない。
  - decode 失敗時と iOS の media-element 経路だけ、トリム開始へシークして必要尺を抽出する。
  - 区間抽出した PCM には元の trimStart を足さない（二重トリムで音が欠けるのを防ぐ）。
  - 音声 encode は従来どおり映像完了後。live キャプチャの失敗フォールバックも維持する。
- **注意**:
  - ほぼ全尺を使うクリップは従来どおり全ファイル decode（短いリアルタイム抽出より速いことがある）。
  - BGM / ナレーションの音声ファイル decode は今回触らない。長い BGM は数秒足すことがある。
  - キャプション自体は準備時間の主因ではない。
  - 区間抽出は既存の `<video>` キャプチャ経路。シーク誤差は残りうるが、失敗時フォールバックと同等の品質。
- **回帰ガード**: `exportAudioExtract.test.ts` で 40秒→7秒は区間抽出、ほぼ全尺は全ファイル decode を固定する。

### 13-245. プロジェクトサムネイル設定もクリップと同じホバー／タップ拡大にする

- **ファイル**: `src/components/common/ThumbnailZoomPreview.tsx`, `src/components/sections/PreviewSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/previewSectionActionButtons.test.tsx`
- **対象 flavor**: UI は **standard（Android/PC）** のプレビュー「動画出力オプション」。apple-safari はプロジェクトポスター非表示のまま。
- **問題**: クリップカードのミニサムネは 13-200 で拡大できるが、プレビュー下のサムネイル設定は小さく、内容を確認しづらかった。
- **対策**:
  - `ThumbnailZoomPreview` でクリップと同じ操作（PC はホバー浮き出し、タッチはタップライトボックス）。
  - 画像があるときだけ拡大可能。未表示は従来どおり。
- **注意**: 保存契約・自動/手動切替・export の cover art は変えない。
- **回帰ガード**: `previewSectionActionButtons.test.tsx` でホバー拡大とタップライトボックスを固定する。

### 13-246. 自動プロジェクトポスターはトリム・並び替えで対象フレームを撮り直し、holdFrame を採用しない

- **ファイル**: `src/utils/media.ts`, `src/stores/mediaStore.ts`, `src/components/TurtleVideo.tsx`, `src/test/media.test.ts`, `src/test/stores/mediaStore.test.ts`
- **対象 flavor**: 判定と store は **shared**。UI/再キャプチャは既存どおり `supportsProjectPoster`（standard）。apple-safari はポスター非表示のまま。
- **問題**:
  - 13-240 は「先頭クリップ id」が変わったときだけ画像を破棄していた。同じ id のまま開始トリムや倍速を変えても古い先頭フレームが残った。
  - 再キャプチャは `renderFrame(autoTime)` の直後に `previousTime` へ戻してから待ち、capture の rAF 内で再度シークしていた。シーク未完了の canvas は直前プレビューの holdFrame のままなので、黒判定をすり抜けて **古い動画を新サムネとして採用**していた。
- **対策**:
  - `resolveAutoProjectPosterCaptureIdentity()` は先頭クリップ id + type + duration + trimStart + trimEnd + playbackSpeed。
  - `resolveAutoProjectPosterAfterMediaChange()` はこの指紋が変わったときだけ破棄。手動モードは false のまま。
  - `updateVideoTrim` / `setVideoDuration` / `updateImageDuration` / `updateVideoPlaybackSpeed` / `updateMediaItem` でも自動モードなら画像を即 `null`。後続クリップのトリムや `updateScale` では残す。
  - 再キャプチャは video だけ先に対象ソース時刻へシークし、描画可能かつ時刻が着いてから canvas を読む。未着なら null（holdFrame 不採用）。指紋変更の失敗時は旧画像へ戻さない。
- **注意**:
  - 手動ポスターは並び替え・削除・トリムでも mode / timelineTime / dataUrl を変えない（13-240 維持）。
  - 同じ先頭の拡大・位置・回転・ぼかしは指紋に含めない。失敗時は従来どおり既存画像を維持する。
  - 待ちの途中で previousTime へ戻すとシークが打ち消される。cleanup でプレビュー位置を戻す。
- **回帰ガード**: `media.test.ts` で先頭トリム／速度の破棄と後続トリム維持、キャプチャ対象ソース時刻。`mediaStore.test.ts` で trim/speed/image duration の自動破棄、手動維持、scale 維持。

### 13-247. 動画・画像カードは折りたたみ、プレビュー位置の1枚だけ追従して開く

- **ファイル**: `Docs/specs/clip/2026-09-22_clip-card-disclosure.md`, `src/utils/clipCardDisclosure.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/mediaStore.ts`, `src/constants/sectionHelp.ts`, `src/test/clipCardDisclosure.test.ts`, `src/test/clipCardDisclosure.ui.test.tsx`
- **対象 flavor**: **shared**。standard と apple-safari の同じカード一覧。`isIosSafari` による出し分けはしない。
- **問題**: 表示区間を常時開いていると、枚数が増えたときに並びと尺が見えない。常に閉じると、プレビューを止めて直すたびに開く操作が増える。
- **対策**:
  - 2026-09-23 のカード操作改善: shared のカードヘッダーをサムネイル＋右側3行に統一。番号はサムネイル左上へ重ね、右側は開閉・ロック・上下移動・コピー・削除／種類＋ファイル名／区間・尺・倍率・ミュートの順。開いたカードでも同じヘッダーを保ち、編集欄の重複したタイムライン区間は省く。開閉ボタンと操作ボタンは 28px（h-7 w-7）で統一し、開閉ボタンは左、他の操作は gap-1 で右寄せ。過度な巨大化を防ぎカード全体のプロポーションを整える。サムネイルは 104×61 の横長比率で3行の上下中央に揃え、閉じたカードの下余白を詰める。ファイル名はタッチでも開閉する。PC の全文ホバーは維持し、サムネイル拡大は開閉と分離する。旧2行配置とタッチのファイル名ポップアップは廃止。
  - フォーカスは `findActiveTimelineItemWithTransitions`（開始以上・終了未満、ディゾルブは後ろ、本編終了以降は最後）。枠は再生中も追従する。
  - 開閉は `ClipsSection` のセッション state。再生位置について開く1枚と、自分で開いたカードを分ける。再生中の連続した進みと、終端到達・一時停止では高さも開閉も変えない。枠だけが付く。停止中のスライダー移動と、再生中の 0.5 秒以上のジャンプ、1件の追加・複製・続きを追加コピーで追従カードを入れ替える。複数同時追加は最後のカードを開かず、プレビュー位置のカードを開いてそこへスクロールする。
  - 「すべて開く」「すべて閉じる」は見出しの直下、一覧スクロールの外。2枚以上のときだけ。ロック中でも押せる。「すべて閉じる」は開いているトランジション設定パネルも畳む（`closeSignal`）。効果の設定値は変えない。standard のみパネルがある。
  - 保存データには入れない。`restoreFromSave` は実行時の `clipListRestoreEpoch` だけを増やし、読み込み直したあとは再生位置のカードだけ開く。
  - セクション見出しも BGM と同じく開閉する。起動時に 0 件なら閉じ、保存プロジェクトの読み込みで 1 件以上なら開く。件数増加（追加）でも開く。
- **注意**:
  - `isTransformOpen` は従来どおり保存される内側アコーディオンであり、カード全体の開閉ではない。カードを開いても音量・再生速度は自動で開かない。
  - 明示的に閉じた再生位置は、その区間にいる間は開き直さない。別カードへスライダーで戻したときに開く。再生が終端まで進んで止まっても開き直さない。
  - 閉じた瞬間にカーソルがサムネイル上にあるときだけ、その場で動かしても拡大しない。外してから再び乗ったときに拡大する。閉じていなかった場所へあとから載せたときは、そのまま拡大する。
- **回帰ガード**: `clipCardDisclosure.test.ts` で追従・抑制・追加・読み込み直し。`clipCardDisclosure.ui.test.tsx` で折りたたみ、再生中の枠、一時停止での入れ替え、ロック中の一括開閉、すべて閉じるでトランジション設定も閉じること。

### 13-248. PC の初期表示だけキャプションの下端をプレビューに揃える

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/components/sections/CaptionSection.tsx`
- **対象 flavor**: **shared** の PC 幅（`lg`）。モバイルは縦積みのまま。
- **問題**: 素材が未登録の初期表示で、左のキャプションカードの下端が右のプレビューカードより少し下にはみ出す。
- **対策**: 動画・画像・BGM・ナレーション・キャプションがすべて空のときだけ、左カラムの高さをプレビュー列に合わせ、キャプションの空一覧が伸縮して下端が揃う。どれか登録されると通常の縦積みに戻す。
- **注意**: 左カラムをプレビューの高さに固定すると、設定を開いたときにページがスクロールできなくなる。高さ固定は使わず、左カラムは通常の縦スクロールにする。タイトル設定を開いたときは、キャプションと同じミニプレビューで現在フレームにタイトルを重ねる。

### 13-249. 起動直後とウィンドウ復帰で動画サムネを再生マークのままにしない

- **ファイル**: `src/components/common/ClipThumbnail.tsx`
- **問題**: ブラウザを閉じて開き直すと、複数の動画サムネが同時にデコードを始めて失敗し、再生マークのまま残る。プレビューを動かすと取り直されて復帰する。別ウィンドウから戻っても、失敗したままなら表示されない。
- **対策**: 動画サムネのデコードは同時2本まで。失敗したカードは再生マークを出さずに短い間隔で取り直し、`visibilitychange` / `focus` / `pageshow` で戻ったときも失敗分だけ取り直す。成功したサムネは取り直さない。メタデータ待ちは1.5秒で打ち切り、後ろのカードを止めない。
- **注意**: 再生マークは失敗時の仮表示。成功するまで画面上に残し、途中の黒フレームは出さない。

### 13-250. 自動サムネイルは先頭フレーム。黒いときだけ直後へ進む

- **ファイル**: `src/utils/media.ts`, `src/components/common/ClipThumbnail.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`
- **問題**: 自動サムネイルが有効開始 +0.2 秒だったため、繰り返しの先頭で 0.2 秒地点の絵が一瞬見え、先頭フレームと違って見えた。0.2 秒は先頭黒フレームを避けるための位置だった。
- **対策**: クリップの自動位置は有効範囲の先頭。キャプチャが黒なら 1/30 秒、0.05 秒、0.1 秒、0.2 秒の順で最初の非黒フレームを使う。プロジェクトポスターはプレビューの先頭黒クリア（0.05 秒以下）の直後を撮る。
- **注意**: プレビュー停止中の `time <= 0.05` 黒クリアは変えない。ポスターをその帯で撮ると必ず黒になる。

### 13-251. ヘルプ機能の網羅的機能拡充・状態記述全廃・視覚的部品トークンの実装

- **ファイル**: src/constants/sectionHelp.ts, src/components/modals/SectionHelpModal.tsx, src/test/sectionHelp.test.ts, src/test/sectionHelpModal.test.tsx
- **問題**:
  - ヘルプ内で「プロジェクト保存・読み込み」「全体設定」「続きを追加コピー」「画像の延長/短縮」「BGM末尾固定」「文字揃え」「時分割キャプション」「タイムラインシークバー」「書き出し進捗/中止」などの重要機能の説明が不足していた。
  - 「初期状態は閉じています」「開くと〜が並びます」「開いて設定から操作します」「折りたたみを開くと」「画面のいちばん上にある」など、画面を見たら自明な状態や配置を説明する不要な記述が散見されていた。
  - ロゴ表示（ウォーターマーク／エンドロール）で「切り替えます」と書かれ、両方設定・併用可能であることが伝わっていなかった。
- **対策**:
  - 見たらわかる状態や開閉動作（「閉じています」「開くと」「上にある」など）の説明を全廃し、その機能の目的（なぜ必要か）と使い方を端的に説明する構成へ刷新。
  - ロゴ表示について、ウォーターマーク（著作権保護・認知向上）とエンドロール（終了画面・動画延長）の両方を同時に設定・有効化できる旨を明記。
  - SectionHelpVisualId に15種類のUI部品トークン（older_button, settings_header_button, project_save_slots, stepper_buttons, continuation_copy_button, image_range_buttons, speed_badge_presets, gm_fit_end_button, ulk_audio_controls, caption_text_align_controls, caption_sub_row_demo, 	iming_mode_controls, 	imeline_seek_bar, export_mode_tabs, export_progress_demo）を追加。
  - SectionHelpModal.tsx で実際のアプリUIと完全に一致する見本部品をレンダリング。
  - 全項目の description を 140文字以内に要約し、長文箇条書きを部品と構造化リスト・比較表（comparison）へ再構成。
  - 不足していた重要機能の説明を追加し、pple-safari flavor の hiddenTitles にも正しく反映。
- **注意**:
  - sectionHelp.test.ts のアサーション（140文字制限、特定文言の含有チェック、状態記述を含めないチェック）をすべて維持すること。
- **回帰ガード**: sectionHelp.test.ts および sectionHelpModal.test.tsx で新設機能・ビジュアル部品・両方設定可能ルール・状態記述除外を網羅検証。

### 13-252. 画像クリップ表示時間のスライダー(0.5秒刻み)とステッパー(0.1秒刻み)の分離

- **ファイル**: `src/constants/index.ts`, `src/components/media/ClipItem.tsx`, `src/test/clipsSectionPicker.test.tsx`, `src/constants/sectionHelp.ts`
- **問題**: 画像クリップの表示時間をスライダーで調整する際、0.1秒単位のままだとスライダーのつまみでの粗調整が細かすぎて目的の値に合わせづらかった。
- **対策**:
  - `IMAGE_DURATION_SLIDER_STEP = 0.5` を新設。
  - `ClipItem.tsx` の `NumericSliderField` において、`step={IMAGE_DURATION_SLIDER_STEP}` (0.5秒刻み) と `stepperStep={IMAGE_DURATION_STEP}` (0.1秒刻み) を分離設定。
  - スライダー操作時は0.5秒単位で素早く調整でき、右側の `−/+` ステッパーボタンでは0.1秒単位で精密に追い込める操作感を実現。
- **回帰ガード**: `clipsSectionPicker.test.tsx` でスライダーの `step="0.5"` 属性および change イベントでの 0.5 秒単位更新、＋ーボタンでの 0.1 秒単位更新を検証。

### 13-253. セクションヘルプの操作体験一致型アコーディオン化・インライン操作見本・領域視認性強化

- **ファイル**: `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `Docs/specs/app/2026-09-26_section-help-system.md`, `src/test/sectionHelp.test.ts`, `src/test/sectionHelpModal.test.tsx`
- **問題**:
  - ヘルプ内の全項目が展開されたまま長大に並び、目的の設定を探しにくかった。
  - アイコンやボタン見本が項目末尾にまとめて固めて表示され、どの説明文に対応する操作部品なのか直感的に結びつかなかった。
  - アコーディオン開閉ヘッダー枠（例: `[ロゴ表示 >]`）自体が見本内に表示され、メタ的な混乱（操作ボタンなのか見本なのか）を招いていた。
  - 暗いモーダル背景においてカード枠線が薄く（1px、低透明度）、どこからどこまでが同一設定の領域か視認しづらかった。
  - Tailwind 未定義の `border-gray-750` が使われた箇所で、CSS仕様による `currentColor`（白）フォールバックが発生し、意図しない白線が出ていた。
- **対策**:
  - カテゴリ親アコーディオン（目次機能＋すべて開く/閉じる）、直接表示項目、子アコーディオン（カード詳細調整）の階層構造を導入。PCは「クリックで開閉」、スマホは「タップで開閉」を自動切替。
  - 箇条書き各項目の直下に操作部品をインライン配置（`SectionHelpBullet.visuals`）。説明済みトークンは末尾の全体見本から自動除外（Set管理）。
  - 入口アコーディオンヘッダー枠の見本を完全排除し、実操作ボタン・コントロールのみを見本化。
  - カード枠線を `border-2 border-gray-600/80`（展開時は `border-gray-500/90`）へ強化し、太すぎず洗練された境界視認性を確保。
  - 未定義クラス `border-gray-750` を排除し、定義済みの `border-gray-700/70` に統一。
- **回帰ガード**: `sectionHelp.test.ts` および `sectionHelpModal.test.tsx` で、アコーディオン開閉・インライン見本・Flavor境界フィルタリング・DOMレンダリングを網羅検証。

### 13-254. タイトルミニビューは先頭付近の映像フレームに固定する（Issue #230）

- **ファイル**: `src/utils/titleOpeningFrame.ts`, `src/utils/canvas.ts`, `src/components/common/CaptionMiniPreview.tsx`, `src/components/sections/VideoTitleSettingsPanel.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`
- **対象 flavor**: **standard** のタイトル設定だけ。apple-safari はタイトル UI を出さない。キャプション・ロゴのミニビューと通常プレビューの再生位置追従は変えない。
- **問題**: タイトル設定のミニビューがプレビューの現在フレームを転写し、シークや再生のたびに背景が変わっていた。
- **対策**: 背景は先頭の黒クリア帯の外から撮り、黒なら少し後ろで映像があるフレームを使う。全部黒なら先頭候補を固定する。`pinnedBackgroundRef` があるミニビューはライブキャンバスへ落とさない。`refreshKey` は撮り直しのときだけ増やす。
- **注意**: 自動ポスターと同じ video をシークするため、ポスターのキャプチャ中は待つ。再生中・書き出し中・エンドロール中は撮り直さない。
- **回帰ガード**: `titleOpeningFrame.test.ts`、`captionMiniPreview.test.tsx`、`videoTitleSettingsPanel.test.tsx`。

### 13-255. 画像・動画カードのサムネイルへ素材の倍率を反映する（Issue #229）

- **ファイル**: `src/components/common/ClipThumbnail.tsx`, `src/components/media/ClipItem.tsx`, `src/test/clipThumbnail.test.tsx`, `src/test/clipItemSpeedBadge.test.tsx`, `Docs/reports/clip/2026-10-03_issue-229-thumbnail-scale.md`, `spec.md`
- **対象 flavor**: **shared** のカード UI。standard / apple-safari の双方に適用。
- **問題**: カードから素材の `scale` が渡されず、サムネイルは倍率変更後も素材全体を収めた構図のままだった。
- **対策**: 等倍の取得済み canvas を ref に保持し、最新の倍率で表示 canvas へ中央基準の拡大縮小を行う。縮小時は周囲を黒で埋め、拡大時は領域外を切り取る。ホバー／ライトボックスのスナップショットも表示 canvas から更新する。
- **注意**: 倍率は取得 effect の依存へ入れない。倍率だけで再デコードや Object URL の再作成をすると連続操作の負荷が増える。黒フレーム判定は等倍の取得 canvas で行い、拡大後の黒い中心を取得失敗と誤認しない。代替アイコンは等倍を保つ。デコード中に倍率が変わっても、完了時は `scaleRef` の最新値で描画する。
- **回帰ガード**: 画像・動画・iOS 経路で50/100/200/400%、取得中の変更、拡大表示の更新、再デコード不要を検証。カードからの倍率伝達と取得失敗の代替表示も確認する。

### 13-256. カードサムネイルのズーム・構図をミニビューに合わせる（Issue #229 追加修正）

- **ファイル**: `src/components/common/ClipThumbnail.tsx`, `src/components/media/ClipItem.tsx`, `src/test/clipThumbnailComposition.test.tsx`, `src/test/clipThumbnail.test.tsx`, `src/test/clipItemSpeedBadge.test.tsx`
- **問題**: 13-255 は12:7の取得枠全体を拡大しており、16:9／9:16の出力枠を使うミニビューとは構図が一致しなかった。位置・回転も渡していなかった。
- **対策**: 素材の元寸法を保持し、取得canvasには素材全体だけを縮小して保存する。表示canvasはプロジェクト比率で描画し、ミニビュー／両flavorのプレビューと同じ `resolveRotatedFitDimensions`・`resolveMediaBaseScale`（横contain／縦cover）へ倍率、位置、回転を適用する。固定サイズの外枠へ `object-fit: contain` で収める。
- **注意**: 13-255 の専用枠拡大と `scaleRef` は、構図を一致させるため元寸法からの描画と `transformRef` に置き換えた。変形・向き変更は取得effectへ入れず、最新値でキャッシュを再描画する。黒判定は変形前の全素材に対して行い、代替アイコンは変形しない。
- **回帰ガード**: 実際の `MiniPreview` とサムネイルを並べ、画像／動画、素材4比率、横／縦出力、90度単位の回転とXY移動で、素材内の点の出力枠内座標を比較する。向き変更と変形でURL／デコーダが増えないことも確認する。

### 13-257. 波形・位置スライダーは方向確定まで値変更を保留する（Issue #233）

- **ファイル**: `src/utils/swipeGesture.ts`, `src/hooks/useSwipeProtectedValue.ts`, `src/components/SwipeProtectedSlider.tsx`, `src/components/media/TimelineWaveform.tsx`, `src/components/sections/PreviewSection.tsx`, `src/test/timelineWaveformComponent.test.tsx`, `src/test/timelineWaveformSeekLifecycle.test.tsx`, `src/test/useSwipeProtectedValue.test.tsx`, `src/test/swipeProtectedSlider.test.tsx`, `src/test/previewSectionActionButtons.test.tsx`
- **問題**: 波形は touch の pointerdown で即時シークしていた。1-2 のスライダー保護も変更後に復元する方式で、上下スクロール中の瞬間的な値変更と副作用を止められなかった。
- **対策**: 1-2 の復元処理を、方向判定まで変更を保留する処理へ置き換えた。共通15px閾値で縦優位なら破棄、横なら反映し、方向は固定。波形／プレビューのタップは終了時に反映し、一般スライダーの200ms条件は維持する。マウス／キーボードは即時。縦パン・ピンチを許可し、キャンセル・blur・複数指・無効化時は保留値を破棄する。
- **注意**: 波形の横ドラッグで `onSeekToTime`（start/change/end全組）を毎move呼ぶと、再開準備中の次のstartで再生意図を失う。`onSeekStart` は横確定時に一度、`onSeekChange` は移動ごと、`onSeekEnd` は終了時に一度呼ぶ。保留タップは pointerup より後の touchend で反映するため、プレビューのstartも意図確定まで遅らせる。compat mouseイベントで再startしない。canvas→親のcapture移譲では子のlostcaptureがバブルするため、親自身の喪失だけを中断扱いにする。onSeekEndの関数参照変更でドラッグを破棄せず、cleanup用には最新callbackのrefを使う。
- **対象 flavor**: 波形表示は **standard** の従来ゲートを維持。共通スライダー・プレビューUIの保護は **shared**。保存契約・デコード・exportエンジンは変更しない。
- **回帰ガード**: 縦移動中にcallbackが一度も走らないこと、15px境界、短タップ、横ドラッグ、実pointerup→touchend順、キャンセル、二本指、capture移譲を確認。実standard controllerと接続し、20ms間隔の複数move後も最終位置から再生することを確認する。Chromeタッチ入力でも波形・プレビュー・共通スライダーの位置不変と実スクロールを検証済み。詳細は `Docs/reports/audio/2026-10-03_issue-233-waveform-scroll.md`。

### 13-258. タイミング打ち中は今回時刻を設定したキャプションだけ表示する（Issue #237）

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/utils/captionTimeline.ts`, 両flavorの `preview/usePreviewEngine.ts`, `src/test/captionStampPreview.test.tsx`, `src/test/captionStampPreviewEngine.test.tsx`, `src/test/captionTimeline.test.ts`
- **問題**: タイミング打ち中も通常の全キャプションが描画され、今回未確定の文字が元の表示区間で重なっていた。
- **対策**: セッションの確定IDをプレビュー専用state/refへ通知する。開始時は空集合、交互の開始／終了と連続の現在終了＋次開始を設定したIDだけ追加。終了時は `null` で通常表示へ戻し、再開始時はリセットする。停止中も既存の再描画effectで更新する。
- **注意**: 元の `captionsRef` とストアをフィルタ済み配列に置き換えない。描画直前だけ選別し、`_isExporting` では全件を使用する。表示区間・フェード・enabledの判定は既存処理へ任せる。動画タイトル・入力一覧・ミニビュー・保存・字幕・キャプションのみ出力には制限を渡さない。legacyは凍結を守り引数型だけ追随。解除は最新callbackのrefからアンマウント時だけ通知し、callbackの参照変更でセッションを解除しない。
- **終了条件**: 手動終了、最終対象の完了、ロック、書き出し開始、対応platform／対象の消失で通常表示へ戻る。モード中は全字幕を焼き込んだキャッシュを使わない。将来キャッシュを再有効化する場合も、無効化前に `stopAll + pause` で内部再生モードを終了し、現在位置を保持する。
- **対象 flavor**: タイミング打ちUIは **standard** の従来ゲートを維持。両描画エンジンのoptional ref未指定／`null` は従来どおり全件表示。
- **回帰ガード**: セッション操作と入力保持、最新refによる両エンジンの実Canvas描画、書き出し除外を検証。実Chromeでも開始・確定・終了・再開始、再生継続、連続モードの間隔を確認。詳細は `Docs/reports/caption/2026-10-04_issue-237-caption-stamp-preview.md`。

### 13-259. タイミング打ちの終了確定前は対象だけ表示を延長する（Issue #247）

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/utils/captionTimeline.ts`, 両flavorの `preview/usePreviewEngine.ts`, `src/constants/sectionHelp.ts`, `src/test/captionStampPreview.test.tsx`, `src/test/captionStampPreviewEngine.test.tsx`, `src/test/captionTimeline.test.ts`
- **問題**: 開始を確定したあとも、保存済みの終了時刻に達するとプレビューから消え、終了位置を見ながら押せなかった。
- **対策**: 終了フェーズで、今回開始を確定済みの対象 ID だけをプレビュー専用 ref で渡す。その1件は開始時刻以降を表示し、終了フェードも止める。終了ボタンで `endTime` を保存したあと、対象変更・開始フェーズ・モード終了で延長を外す。
- **注意**: `endTime` を一時的に書き換えない。通常表示（表示対象が null）と `_isExporting` では延長しない。表示対象に無い ID は延長しない（Issue #237 の未確定非表示を維持）。字幕・キャプションのみ出力・ミニビューはこの ref を受け取らない。legacy は引数型だけ追随。
- **対象 flavor**: タイミング打ち UI は **standard**。描画判定は standard と apple-safari のプレビューで同じ。
- **回帰ガード**: セッションの延長 ID、元の終了時刻の保持、両エンジンの実 Canvas（終了超過・終了フェード・他キャプション・通常表示・書き出し）を検証。


### 13-260. スマホの追従プレビューは既存Canvasとcontrollerを共有する（Issue #236）

- **ファイル**: `src/hooks/useFloatingPreview.ts`, `src/components/common/FloatingPreview.tsx`, `src/components/common/PreviewSeekSlider.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/sections/CaptionSection.tsx`, `src/test/floatingPreview.test.tsx`
- **目的**: スマホの編集位置を保ったまま映像を確認し、通常表示／書き出しに補助の描画・デコード負荷を増やさない。
- **対策**: Portalの対象コンテナを一定に保ち、その親だけ通常／ミニ表示枠へ移す。既存Canvas・context・解像度・video/audio・controllerを共有し、コピーCanvas、captureStream、rAF、interval、独自時計を追加しない。1024px未満・素材あり・通常映像画面外・非export時だけ補助UIを利用できる。入口から明示操作で開き、通常映像が見える間は開いていた意図を保持して一時非表示にする。画面外へ戻るとボタンを経由せずパネルを復元する。
- **注意**: Portalのtargetやkeyを表示先ごとに切り替えるとCanvasが再生成されるため禁止。移動はReactが管理するCanvas自体ではなく、portal対象のコンテナへ行う。Canvasのwidth/heightを開閉で設定しない。通常表示枠の寸法を保持してIntersectionObserverの判定対象とし、移動したCanvas自身を監視しない。書き出しボタンは、開いているミニをflushSyncで先に外し同じCanvasを戻してから既存onExportを呼ぶ。export時のslider解除でonSeekEndから再生を復帰させない。
- **操作と配置**: 手動の×／EscapeだけstopAll＋pauseで現在位置を保持する。通常映像の画面内復帰／exportによる退避では停止コールバックを呼ばない。手動終了後は自動復元せず、自動復元時は入力欄のフォーカスを維持する。シークは13-257の共通入力を使い、±5秒はcurrentTimeRef基準の既存相対シークで0〜総尺へ制限する。タイミング打ちバーは必要時だけResizeObserverで実測し、その高さを避ける。短い横画面では見出し＋映像と操作を横並びにする。開いていた意図は通常映像の可視性だけでは解除せず、export中／モーダル／非対象幅／素材消失／バックグラウンドでは解除する。不要なリスナー・監視も外す。
- **対象 flavor**: 共通UIとしてstandard / apple-safari。描画・exportエンジンと保存契約は変更しない。タイミング打ちの一時表示も同じCanvasへ描かれるため13-258／259をそのまま反映する。
- **回帰ガード**: 21件で状態遷移、自動復元と編集フォーカス維持、手動終了や一時非表示中の利用条件消失による意図の解除、5秒移動と短い尺の境界、StrictModeと繰返し開閉のCanvas同一性／サイズ不変、二重メディア・描画タイマーなし、実測高さ、export開始前の退避、アンマウント中のシーク、タッチ保護を検証。実Chromeの縦横・小型サイズとFHD音声付きexportも確認。詳細は `Docs/reports/preview-export/2026-10-04_issue-236-floating-preview.md`。


### 13-261. 連続シークは再開準備中の再生意図をキャンセル前に引き継ぐ（Issue #236 追加修正）

- **ファイル**: `src/flavors/standard/preview/usePreviewSeekController.ts`, `src/flavors/apple-safari/preview/usePreviewSeekController.ts`, `src/test/previewSeekResumeIntent.test.tsx`
- **問題**: ミニの5秒戻る／進むを再生中に素早く連打すると、動画は停止したままUIは一時停止ボタンを表示した。再開準備中の `isPlayingRef=false` を次の `handleSeekStart` が記録し、再生意図を失っていた。
- **対策**: `cancelPendingSeekPlaybackPrepare()` より前に `isPlayingRef.current || isSeekPlaybackPreparingRef.current` を記録し、次のシークの `wasPlayingBeforeSeekRef` へ引き継ぐ。既存の最新 `currentTimeRef` による相対移動、待機キャンセル、世代管理、最後の位置からの映像・音声再同期を維持する。
- **注意**: 再開準備フラグはキャンセルでfalseになるため、解除後に読み取ってはならない。明示停止・手動クローズ・exportで解除した再生意図を復活させない。UIのisPlayingだけから再開を決めない。iOS Safariの共有UIラッパーによる自動再開禁止（`wasPlayingBeforeSeekRef=false`）を維持する。波形ドラッグのstart/change/end分離と15px方向判定（13-257）は維持し、legacy controllerは変更しない。
- **対象 flavor**: 両flavorのseek controllerで準備中の引き継ぎを揃える。Canvasの描画、exportエンジン、保存契約、再生時計、待機時間と新規リソース生成は変更しない。
- **回帰ガード**: 実ミニボタンと両controllerを接続した14件で20ms連打、交互操作、移動の累積、最新位置からの再開1回、停止中の連打、明示停止の優先、遅いデコーダ、iOS再開禁止、残留タイマーなしを検証。実Chromeでも修正前の停止を再現し、修正後は連打後の映像と時計の進行、停止・クローズ・末尾でのUI同期、同一Canvasと解像度を確認。詳細は `Docs/reports/preview-export/2026-10-04_issue-236-mini-preview-seek-repeat.md`。

### 13-262. ミニプレビューの小型化では見た目とタッチ領域を分ける（Issue #236 追加調整）

- **ファイル**: `src/components/common/FloatingPreview.tsx`, `src/index.css`
- **目的**: 実スマホ利用後の要望に合わせ、編集欄を覆う面積と操作ボタンの見た目を少し抑える。
- **対策**: 通常の最大幅320px→288px、画面高500px以下の横並び最大幅512px→464px、映像高さ80px→72px。操作欄の余白・間隔を8px→6px、アイコンを20px→18px／16px→14pxへ縮小。ボタン本体は44pxを保ち、疑似要素の背景だけを高さ36pxにして背景・枠線を薄くする。
- **注意**: パネル全体のtransformやopacityで縮小・透過するとタッチ領域や映像の見え方を変えるため使わない。疑似要素はpointer-events:noneとし、透明な余白でもボタンを押せるようにする。シークの44px領域、フォーカス表示、safe area、タイミング打ちバーの回避を保つ。Canvasのbacking解像度と13-260／261の再生・シーク・復元処理は変更しない。
- **対象 flavor**: standard / apple-safari共通UI。描画・exportエンジンと保存契約は変更なし。
- **検証**: 関連35件、型チェック、ビルド成功。UX監査は前後ともerror 0／warning 0／info 9。Chromeの390×844、320×568、844×390で収まり・44px操作領域・同一Canvasと解像度を確認。背景外の透明な余白から再生／一時停止でき、縦向き映像も確認。実機の今回の見た目は未確認。詳細は `Docs/reports/preview-export/2026-10-04_issue-236-mini-preview-compact.md`。

### 13-263. 静止画・動画のズームは表示時間全体で補間する（Issue #239）

- **ファイル**: `src/utils/mediaZoom.ts`, `src/types/index.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/utils/media.ts`, `src/components/media/ClipItem.tsx`, `src/components/common/MiniPreview.tsx`, `src/components/TurtleVideo.tsx`, 両flavorの `preview/usePreviewEngine.ts`, `src/constants/sectionHelp.ts`
- **要件**: 画像と動画の各クリップで、なし／ズームイン／ズームアウトを選べる。キーフレーム編集や、ズームだけの開始・終了時刻は持たない。
- **対策**: `zoomDirection` と `zoomAmount`（110%〜150%、既定120%）を任意フィールドで保存する。未設定はズームなし。倍率は静止の `scale` に掛け、`localTime / duration` で線形補間する。in は 100%→量、out は 量→100%。standard のディゾルブ中の前クリップも同じ。書き出しは同じプレビュー canvas を撮る。停止中の本プレビューはズーム変更で描き直す。調整ミニビューは再生位置、カードサムネは開始側。操作は画像も動画も「フェード・ズームイン/アウト」。動画の音量は「音量・再生速度」（再生速度のない apple-safari は「音量」）。拡大率は位置・サイズと同じ値をフェード・ズームの欄にも出す。黒帯除去は位置・サイズだけ。方向ボタンは90°回転と同じ縦幅。量は数値と外付けの %。
- **注意**: 速さは画像の表示時間と、動画の表示区間（トリムと再生速度で決まる尺）で変わる。位置・回転・cover/contain は変えない。カードサムネは倍率だけ更新し、デコーダは作り直さない。legacy `usePreviewEngine.ts` と未使用の `usePlayback.ts` は凍結のまま。Android プレビューキャッシュは無効のまま、キーにだけズームを含める。
- **対象 flavor**: 操作と保存は standard / apple-safari 共通。描画は両プレビュー。
- **回帰ガード**: 補間、保存ストア、カード操作、ヘルプ、ポスター指紋。

### 13-264. ズーム端点は実効倍率を保存し、継承・分割も共通補間を使う（Issue #249 / #250）

- **ファイル**: `src/utils/mediaZoom.ts`, `src/utils/media.ts`, `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/common/MiniPreview.tsx`, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/constants/sectionHelp.ts`, 関連テスト。
- **契約**: 任意の `zoomStartScale` / `zoomEndScale` は基礎scaleを含む実効倍率で、小数倍率を保存する。両方ある場合は `zoomDirection=none` でも優先して描画し、同じ両端は固定。片端だけの不正データは旧方式へフォールバック。旧 `scale × zoomAmount` の互換を維持する。前節13-263の相対ズームUIは、この実効端点入力で拡張した。
- **UI**: ％変換は `mediaZoom.ts` へ集約する。位置・サイズと開始を共通の50〜600％・0.1％刻みに統一し、独立した基準倍率の欄は削除する。新規編集は `scale=zoomStartScale`。ズーム中のサイズ変更は開始だけ、固定表示は両端を連動する。開始リセットは100％、終了リセットは開始へ、「なし」・全体リセットは開始で固定。方向変更も開始を保つ。
- **継承・分割**: `createMediaZoomRangePatch` / `createMediaZoomHoldPatch` を共有し、直前カードの実効終端を一度だけ固定する。通常コピーは設定の複製、続きコピーは終端で固定。分割は表示秒×速度で元動画位置を求め、分割時の補間済み倍率を両カードへ設定する。内部境界のtransition/終了fadeを前半から外し、開始fadeを後半から外す。外側の終了設定は後半へ保持する。ObjectURLは既存の削除/一括クリアで解放する。
- **注意**: 端点へ基礎scaleを二重に掛けない。端点編集・継承・分割は既存の編集前停止経路を使う。端点と旧ズーム値を自動保存ハッシュへ、端点をポスター/キャッシュ/停止中再描画のキーへ含める。位置・回転の継承は変更せず、将来の中心点は共通状態生成関数へ追加する。
- **対象flavor**: 入力・継承・保存・描画は両flavor。新規分割と既存コピーはstandardの境界を維持。凍結legacy・再生時計・音声ルーティング・無効なAndroidキャッシュの状態は維持する。
- **回帰ガード**: ％入力とクランプ、旧保存データと固定倍率の手動/自動保存復元、コピー・継承・続き、0.5/1/2/8倍速の分割と再分割、境界/ロック、両実renderFrameのプレビュー/書き出し、ズームのみの自動保存変更検知。詳細は `Docs/specs/clip/2026-10-04_issue-249-250-zoom.md`。

### 13-265. ズーム端点を操作すると対象カードの先頭・末尾を停止プレビューする

- **ファイル**: `src/utils/mediaZoom.ts`, `src/components/TurtleVideo.tsx`, `ClipsSection.tsx`, `ClipItem.tsx`, `NumericSliderField.tsx`, `NumericStepperInput.tsx`, 両flavorの `usePreviewEngine.ts` / `usePreviewSeekController.ts`。
- **操作**: 数値フォーカス・確定・有効なスライダー変更・−/+・確認ボタンで既存controllerを使って停止シークする。縦スクロールには反応しない。同じ端点を連続調整するときは不要な再シークを省く。選択はカードIDとstart/endの一時ref/stateで、保存対象外。
- **描画・取得**: `resolveMediaZoomEndpointPreview` は映像取得用の区間内時刻と倍率用の正確な端点時刻を分ける。動画の同期先・seek完了の待機先もカードIDから選び、速度・トリム・安全な終端時刻を反映する。ディゾルブ境界で別カードへ切り替えない。確認中は素材のフェードとカード間効果を除き、保存された設定を変更しない。
- **解除・デグレ防止**: 通常シーク・再生・書き出し・対象消失・プロジェクト再読込で解除し、エンジンも再生/export時にはrefを無視する。選択カードをUIのフォーカスにも使い、末尾確認で操作中のカードを折りたたまない。legacyは任意引数の契約型だけ追随し、動作を変更しない。
- **回帰ガード**: 旧データの開始表示、サイズと開始の相互反映・終了保持、両実Canvasの正確な端点・フェード・切り替え効果・再生/export、両seek controllerの素材選択・倍速・トリム・停止維持、カード折りたたみ、縦スクロールを検証。
- **ボタン調整**: 確認・継承ボタンの縦余白/文字サイズを方向ボタンと同じ `py-1.5 text-[11px]` にそろえ、端点のくるくるは32pxとする。全体のくるくるは「開始倍率で固定」と表示し、ツールチップで実際の固定先％を説明する。100％への初期化と混同させず、開始300％なら両端300％で固定する既存の動作を保つ。
- **100％初期化**: 「開始倍率で固定」を残し、隣に「100%にリセット」を同じ高さで併設する。`resetTransform(id, 'zoom-default')` は共通パッチで `scale` と両端を1、方向をnoneへ一度に戻し、旧ズーム量をクリアする。位置・回転・ぼかし・フェード・音量・トリム・尺は保持し、既存のロック/書き出し防御と停止処理を共有する。直後は先頭を停止プレビューする。固定操作と初期化を画像・動画・旧形式・新形式で区別して検証する。配置の見直しは 13-266。

### 13-266. フェード・ズーム欄の方向ボタンは他の選択ボタンに揃え、100%リセットは末尾へ下げる

- **ファイル**: `src/components/media/ClipItem.tsx`, `spec.md`, `src/test/clipZoom.ui.test.tsx`
- **問題**: なし／ズームイン／ズームアウトが `rounded` と `text-[11px]` で、位置の簡単設定などにある `min-h-11 rounded-lg` の選択ボタンと形・文字サイズが違って見えた。欄内に「フェード」「ズーム」の見出しがなく、「100%にリセット」が方向ボタンの直上に枠付きで並び、主操作と誤認して押されやすかった。
- **対策**: 「フェード」「ズーム」の見出しを追加する。方向・確認・継承ボタンは他の選択ボタンと同じ角丸・高さ・文字サイズへ揃える。「開始倍率で固定」は方向ボタンの下の右端に、枠なしの補助操作として置く。「100%にリセット」は説明文の後、枠なしの控えめな文字ボタンとして置く。保存・倍率・先頭プレビューの動作は変えない。端点のくるくるは32pxのまま。
- **注意**: リセットを方向ボタンの隣や上へ戻さない。確認・継承ボタンの高さは方向ボタンに合わせる。
- **対象 flavor**: shared UI（standard / apple-safari）。描画・保存契約は変更しない。

### 13-267. タイミング打ちの1秒シークも共有controllerの再生意図を引き継ぐ（Issue #238）

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/TurtleVideo.tsx`, `src/flavors/standard/preview/usePreviewSeekController.ts`, `src/test/captionStampPlaybackSeek.test.tsx`, `src/test/captionStampSilenceNav.test.tsx`
- **既存の対策**: 13-261の共有シーク修正は、タイミング打ちの1秒戻る・進むにも適用される。`handleStampSeekBy` は最新の `currentTimeRef` を基準に共通の `handleSeekToTime` を呼び、start/change/endを通る。CaptionSectionと通常プレビューの `isPlaying` は同じUIストア由来で、タイミング打ち専用の再生状態は持たない。
- **注意**: シーク再開準備中は実再生refがfalseでも再生意図がある。待機キャンセル前に `isPlayingRef || isSeekPlaybackPreparingRef` を保存する。連打でこの意図を失うと、動画が停止してUIだけ一時停止表示のままになる。明示的な一時停止は待機を解除し、遅いseekedでも再開させない。末尾到達は既存エンジンが停止表示へ戻す。
- **回帰ガード**: 実際のタイミング打ちボタンと通常プレビューをstandard controllerへ接続し、PC／Android各11件で単発・連打・交互操作・停止維持・範囲制限・準備中の明示停止・遅いシークを確認する。欄内を操作するテストは `defaultOpen: true` で対象を開く。再開意図の引き継ぎを除く一時コピーでは8件が失敗することを確認済み。実ChromeのPC幅／スマホ幅でも動画・時計・両ボタンの一致と末尾停止を検証した。
- **対象 flavor**: standard。今回の追加はテストと記録で、ランタイムやapple-safariの自動再開禁止は変更しない。詳細は `Docs/reports/caption/2026-10-05_issue-238-caption-stamp-playback.md`。

### 13-268. BGMの現在位置によるトリミングは音源の開始点・終了点と明記する（Issue #242）

- **ファイル**: `src/components/sections/BgmClipList.tsx`, `src/components/modals/SectionHelpModal.tsx`, `src/constants/sectionHelp.ts`, `src/test/bgmClipList.test.tsx`, `src/test/sectionHelpModal.test.tsx`, `spec.md`
- **問題**: 13-224の音源トリミング操作にある「開始設定」「終了設定」は、何の開始・終了を設定するか分かりにくかった。
- **対策**: 「音源の現在位置を開始点に」「音源の現在位置を終了点に」と表示する。音源内の現在秒数は `formatTimeStepperInput` で数値入力欄と精度を揃え、ボタンの上とツールチップに表示する。開始点から終了点までをBGMに使うこと、動画上の配置は別の「開始位置」で調整することを補足する。ヘルプ本文・操作見本も同じ表記に揃える。
- **注意**: 音源時刻は既存の `resolveAudioClipSourceTimeAtTimelineTime` から取得し、設定は `setBgmClipTrimAtSourceTime` を使う。プロジェクト時刻を直接trimへ渡さない。区間外・最小尺・ロックによる無効化、単発編集前のプレビュー停止は維持する。
- **レイアウト**: ボタンは44px以上の高さとし、使用できる横幅に応じて折り返す。画面幅だけで2列を強制しない。見本も同じ配置規則を使う。
- **対象 flavor**: standard（Android / PC）の複数BGM UI。apple-safariの単一BGM UI・ストア・再生・export・保存形式は変更しない。詳細は `Docs/reports/audio/2026-10-05_issue-242-bgm-trim-labels.md`。

### 13-269. 書き出し先頭はポスターへ差し替えず、タイムラインの描画を使う

- **ファイル**: `src/utils/mp4CoverArt.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/test/mp4CoverArt.test.ts`, `spec.md`
- **問題**: standard の Canvas 直接エンコード経路は、先頭1フレームだけプロジェクトポスターへ差し替え、描画済みスナップショットを無視していた。自動ポスターは0秒より後の時刻を撮るため、ズーム中の倍率・動画の絵・フェードが続くフレームと異なり、一瞬ずれる。手動ポスターは任意時刻なので、ズームなしでも映像が跳ぶ。
- **対策**: `createExportVideoFrame` のポスター差し替えと不要な ImageBitmap 読み込みを削除する。先頭を含む全フレームは確定済みスロットを優先し、スナップショットがない経路では通常の Canvas を使う。先頭のキーフレーム指定、timestamp/duration、CFR、音声・再生時計・backpressure・リングバッファは維持する。
- **以前の記録との関係**: 13-146および横断的注意点の「covr + 先頭KF差し替え」は当時のサムネイル成功事例。今回、映像の連続性を優先し、先頭KF差し替えを廃止する。covrへのポスター埋め込み、UI、自動/手動設定、保存契約は維持する。OSが映像からサムネイルを抽出する場合、アイコンが設定ポスターと異なる可能性がある。
- **対象 flavor**: standard（Android / PC）のWebCodecsフレーム生成。apple-safariは従来から先頭ポスター差し替えを使わず、runtime変更なし。共通utility/型コメントは現行契約に合わせる。凍結legacyは変更しない。
- **回帰ガード**: 先頭・次フレームのスナップショットの同一性、スナップショットなしの先頭、timestamp/duration/alpha、covr注入後のmdat不変、ズーム・フレーム同期・flavor isolationを確認する。詳細は `Docs/reports/preview-export/2026-10-07-export-first-frame-continuity.md`。

### 13-270. ズーム端点確認中は背景の合成フレーム撮影を見送る

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: トリム後のズーム終了を調整すると、直後は正確な終了倍率で描画されても、自動ポスター／タイトルミニビューの背景撮影が共有videoを先頭付近へシークして末尾の表示を崩す。倍率補間自体はトリム後のdurationを正しく使っていた。
- **対策**: `zoomEndpointPreview` を両撮影effectの依存と待機条件に含め、開始済みの撮影もrefで無効化する。確認開始後のcleanupでは撮影開始時の古い再生位置へ戻さない。自動ポスターの中断時は撮影キーを無効化し、確認解除後に既存画像があっても撮り直す。撮影中カウンターはcleanupとfinallyのどちらでも一度だけ解放する。
- **注意**: 端点確認中に共有videoを先頭へ動かす撮影処理を追加しない。見送った撮影は通常シーク・再生による確認解除後に再開する。画像の倍率補間・動画の速度／トリム換算・保存形式は変更しない。
- **対象 flavor**: 背景撮影を使うstandard（Android / PC）。sharedコンポーネント内の既存capability境界を維持し、apple-safari／凍結legacyの描画実装は変更しない。
- **回帰ガード**: 実standard engine/controllerをTurtleVideoへ接続し、2.5〜9.1秒のトリム、終了126.2％、背景撮影待機中の確認開始、時間経過後の映像取得時刻・倍率・UI時刻、連続調整・先頭確認、解除後の自動ポスター／タイトル撮影再開、手動ポスター保持を検証する。詳細は `Docs/reports/clip/2026-10-10-zoom-endpoint-preview.md`。

### 13-271. 端点確認中の位置調整は背景撮影に頼らず描き直す

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: サイズ変更で開始端点を確認した後、横・縦位置はストアとミニビューへ反映されても本プレビューが更新されない。停止中の再描画キーにはズームだけが含まれ、端点確認中は13-270の背景撮影も待機するため、位置変更後の描画契機が無かった。
- **対策**: `mediaTransformPreviewKey` に倍率・横位置・縦位置・回転・ぼかしと既存のズーム設定を含める。既存のrequestAnimationFrameで最新refから現在時刻を描き直し、端点選択・確認時刻・倍率を保持する。
- **注意**: 位置調整のために端点確認を解除したり、背景撮影を再開したりしない。ストア全体を描画effectの依存にせず、描画に必要な値をキーに含める。テスト用audio sessionの関数参照も固定し、描画と背景撮影の循環を作らない。
- **対象 flavor**: standard / apple-safari共通の停止中再描画。保存形式・描画エンジン・再生/exportの処理は変更しない。
- **回帰ガード**: 両実engine/controllerとカードUIを接続し、固定画像のサイズ210.1％、ズーム開始/終了確認後の横スライダー・縦数値入力・横＋操作で本Canvasの再描画と座標、対象画像、端点倍率、停止時刻、背景撮影待機を検証する。修正前は6件すべて位置変更後の描画待ちで失敗し、修正後は合格。詳細は `Docs/reports/clip/2026-10-10-image-position-after-scale.md`。

### 13-272. 位置・サイズの拡大率は表示中カードなら現在位置を保つ

- **ファイル**: `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `spec.md`, `src/test/clipZoom.ui.test.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: 13-265 で位置・サイズの拡大率（スライダー・数値フォーカス・くるくる・黒帯除去）も `onPreviewZoomEndpoint('start')` を呼んでいたため、サイズを触った瞬間にプレビューがカード先頭へ移動し、見ていた位置で調整できなかった。
- **対策**: サイズ操作は新しい `onPreviewScale` → `handlePreviewMediaScale(id)` を通す。端点確認中でなく、`currentTimeRef` が対象カードの区間内（ディゾルブの前カードを含む）または `resolveFocusedClipId` が対象で、エンドロール外なら何もしない（`mediaTransformPreviewKey` の停止中再描画で現在位置を描き直す）。同じカードの端点確認中も確認位置を保つ。別カード・エンドロール表示中・別カードの端点確認中だけ従来の `handlePreviewMediaZoomEndpoint(id, 'start')` で先頭を確認する（複数素材で別カードを調整したとき結果が見えないのを防ぐ）。
- **注意**: ズーム欄の開始・終了入力、確認ボタン、「100%にリセット」は端点確認のまま変えない。サイズ変更で端点確認に入らないため、本編位置での自動ポスター／タイトルミニビュー撮影は再開する（13-181 の同期 rAF 描き戻しで表示は崩さない）。撮影後に共有 video を表示位置へ戻す処理は 13-273。
- **対象 flavor**: standard / apple-safari 共通の UI・ハンドラ。描画エンジン・保存形式・書き出しは変更しない。
- **回帰ガード**: 両実 engine/controller で、2枚の静止画の1枚目途中（2秒）でサイズ変更・数値フォーカス・黒帯除去しても時刻2秒・端点確認なし・現在位置の補間倍率で描画、2枚目のサイズ変更で2枚目先頭（5秒）の開始確認、確認中の再調整で位置維持を検証。旧動作（常に先頭確認）では両 flavor とも失敗することを確認済み。テストはマウント100ms後の初回描画（マウント時の時刻を描く）とシークが競合しないよう待機してからシークする。13-271 のテストはサイズ変更後に確認ボタンで端点を選ぶ形へ更新。

### 13-273. 背景撮影の後片付けは最新の表示位置へ共有 video を戻す

- **ファイル**: `src/components/TurtleVideo.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: 自動ポスター／タイトルミニビューの撮影 effect は、開始時の `previousTime` を後片付けで `currentTimeRef`（自動ポスターは UI の `currentTime` も）へ書き戻していた。撮影中のシークが撮影完了・effect 再実行時に打ち消され、UI と ref がずれた。さらに停止中の `renderFrame` は video をシークしないため、撮影で先頭付近へ動かした共有 video が戻らず、表示位置に撮影時刻の絵が残った（13-272 でサイズ変更が端点確認に入らなくなり、1枚目の動画を途中で調整すると起きやすくなっていた）。
- **対策**: `restorePreviewAfterCapture()` に集約する。最新の `currentTimeRef` を使って時刻を書き戻さず、`resolveTitleMiniPreviewCaptureTarget` で表示位置の素材時刻を求め、`primePosterCaptureSeek` で共有 video を戻してから描画する。シーク完了後は既存の `handleSeeked` が最新位置で描き直す。再生中・ユーザーのシーク中は video を触らない。撮影 rAF 内の同期描き戻し（13-181）も最新位置を使う。
- **注意**: `renderFrame` は currentTimeRef を変更しない契約（変更は再生ループ・終端・startEngine のみ）。撮影処理に時刻 ref の保存・復元を戻さない。端点確認中（13-270）と撮影時刻＝表示位置のときの見送りは維持。撮影中の表示の保持は 13-274。
- **対象 flavor**: 共通の TurtleVideo。タイトル撮影は standard のみ、自動ポスターは supportsProjectPoster の flavor。engine は変更しない。
- **回帰ガード**: 実 standard engine/controller で動画の readyState を遅らせて撮影を待機させ、その間に5秒へシーク → 準備完了後に、ポスター auto/manual とも UI 時刻5秒・最後に描いた video 素材時刻5秒・その後の位置変更も5秒で描くことを検証。修正前は両方失敗。13-272 のテストからタイトル撮影のスタブを外しても安定（4回連続合格）。

### 13-274. 背景撮影が共有 video を動かしている間は本プレビューとミニビューの絵を保つ

- **ファイル**: `src/utils/backgroundCaptureVideoHold.ts`（新規）, `src/components/TurtleVideo.tsx`, `src/components/common/MiniPreview.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: シークバーを動画の途中に置いてサイズを変えると、本プレビューとカードのミニビューに一瞬、動画の先頭付近の絵が出た。13-272 でサイズ変更が端点確認に入らなくなり、自動ポスター／タイトルミニビューの背景撮影が走るようになった。撮影は共有 video を先頭付近へシークするため、その seeked で engine の `handleSeeked` とミニビューの seeked リスナーが表示位置を描き直し、撮影時刻の video フレームを表示位置として描いていた。撮影 rAF 内の表示位置への描き戻しも、同じ video では撮影時刻の絵になっていた。
- **対策**: 撮影1回ごとに `beginBackgroundCaptureHold()` で video を予約する。`prime` で印を付けてシークし、`release` で外してから `restorePreviewAfterCapture()` で表示位置へ戻す。印の間は次のようにする。(1) TurtleVideo が `onSeeked` / `onVideoLoadedData` を包み、表示位置の video が印付きなら描き直さない。(2) MiniPreview は印付き video を描かず、直前の絵を保つ。(3) 撮影 rAF では `preserveDisplayForCaptureFrame()` が表示中の画素を退避し、撮影用フレームの読み取り後にそのまま戻す。表示位置の要素が印付きでなければ従来どおり `renderFrame(表示位置)` で戻す。タイトル撮影の開始もポスターと同じ150ms遅らせ、スライダー操作中に共有 video を動かさない。
- **注意**: 印はすべての後片付け経路（端点確認中・撮影時刻＝表示位置の見送りも含む）で必ず外す。外し忘れると seeked での描き直しが止まる。印の判定は表示位置の要素だけで行い、別要素の撮影では描き直しを止めない。再生中は判定しない。撮影中にキャプション等の別の再描画が走ると撮影時刻の絵になり得るが、撮影は数百ms以内で、サイズ・位置などメディア変更は先に後片付けが走る。
- **対象 flavor**: TurtleVideo / MiniPreview は共通。engine は変更しない（`handleSeeked` は TurtleVideo 側で包む）。
- **回帰ガード**: 実 standard engine/controller で、currentTime 変更後に seeked を送る video を使う。5秒表示中にサイズを変え、ポスター auto/manual とも次を検証する。本Canvasの video 描画が描画時刻どおりであること（engine 内部の描き直しは5秒と比較）、ミニビューの描画がすべて5秒であること、UI時刻と video が5秒のままであること。修正前は「5秒の描画に0.06秒の絵」で両方失敗。

### 13-275. キャプションと映像のずれ（スロー・ディゾルブ）は映像の rate 微調整・停止時の絵の合わせ直し・シーク判定の後勝ち化・間引き前時刻で揃える

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/utils/transitionTimeline.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/usePreviewSeekController.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/media/CaptionItem.tsx`, `src/test/playbackSpeed.test.ts`, `src/test/transitionTimeline.test.ts`, `src/test/captionStampPreview.test.tsx`, `src/test/captionStyleControls.test.tsx`
- **対象 flavor**: standard（Android / PC）の通常プレビューとキャプション UI。apple-safari、export エンジン、legacy は変更しない。
- **問題**: スロー・ディゾルブを含む動画で、タイミング打ち・カードの「開始／終了」で合わせたキャプションが、再生中・シーク後・書き出しでそれぞれ微妙にずれて見えた。
  - キャプションはタイムライン時計（壁時計）に従うが、`<video>` は play() 開始遅れなどで時計から遅れたまま進む。補正は drift > ソース 0.5 秒（Android は 0.8 秒、境界後 0.5 秒は無し）の seek だけ。0.5x ではタイムライン上 1 秒（Android 1.6 秒）までのずれが放置される。
  - 停止（`stopAll`）は `<video>` をその場で止めるだけなので、「停止した絵」は遅れたコマのまま、時刻表示・カードの位置反映は時計の時刻になり、同じ時刻へシークした絵と一致しない。
  - seek controller の active 判定はディゾルブの重なり窓で先勝ち（前クリップ）だった（13-109 で「許容」としていたもの）。renderFrame の後勝ち（次クリップ）と食い違い、窓内のシークや再生開始で入ってくる側の映像が合わせられていなかった。future prewarm の開始時刻も単純加算で、ディゾルブ以降が実際より遅かった。
  - タイミング打ち・カードの位置反映は 13-226 で 20Hz に間引いた UI の `currentTime`（最大 50ms 古い）を使っていた。
- **対策**:
  - `resolveVideoCatchUpPlaybackRate()`: タイムライン換算のずれ `(target - current) / speed` が 50ms〜1 秒なら、`playbackRate` を設定速度の ±10%（0.02 刻み、ずれ / 1 秒）だけ増減して時計へ寄せる。1 秒超は既存の seek / recovery に任せる。プレビューの 2x 以下だけが対象。**export は常に補正しない**。iOS Safari・シーク中・paused・seeking・Android の境界後 0.5 秒（`PREVIEW_ANDROID_RECOVERY_SKIP_AFTER_BOUNDARY_SEC`）も補正しない。renderFrame 内で active video の rate を 2 か所で設定しているため、両方を同じ値にする（片方だけだと毎フレーム rate が往復する）。設定は 0.1 刻みに丸めない `applyVideoElementCatchUpPlaybackRate()` で行う。
  - `togglePlay` の一時停止では `stopAll` の後に `renderPausedPreviewFrameAtTime(currentTimeRef)` を呼び、停止した絵を時計の時刻へ合わせ直す（standard のみ）。
  - `findTimelineItemInRangeWithTransitions()`（後勝ち・終端フォールバックなし・duration=0 は不一致）を追加し、seek controller の `findVideoElementAtTimelineTime` / `syncVideoToTime` / `renderPausedPreviewFrameAtTime` / 再生開始と prewarm の区間判定をこれと `computeTransitionTimelineRanges()` に置き換えた。トランジションなしでは従来の逐次加算と結果が一致する。
  - `CaptionSection` / `CaptionItem` に任意 prop `getLivePlaybackTime`（TurtleVideo から `currentTimeRef.current`）を追加し、タイミング打ちとカードの位置反映は押した瞬間の再生時計を使う。0.1 秒丸めの仕様は維持する。
- **採用しないもの**:
  - プレビュー時計を video に従わせる方式。ナレーション・BGM が時計とずれるため不採用。
  - export での rate 補正。export はクリップ先頭の境界待機（`exportVideoBoundaryStall`、許容 1.5/FPS）で映像の動き出しを揃えており、倍速 rate=1 + dilation（13-166）を守る。「一度に 1 仮説」（backpressure postmortem）にも従う。backpressure の pause/resume ごとに再開遅れが積み上がる可能性は未検証の仮説として残す。
  - 補正のための毎フレーム seek（13-153 / 13-226）。
- **注意**: preview 時計（壁時計）・`video.currentTime` 補正 seek のしきい値・UI 時刻の間引き（13-226）は変更していない。rate の補正値はずれが不感帯に入ると設定速度へ戻る。`visibility lifecycle` の区間判定は先勝ちのまま（今回は未変更）。
- **回帰ガード**: `playbackSpeed.test.ts`（遅れ・進み・刻み・不感帯・1 秒超・export 不変・2x 超・非有限値・丸めない設定）、`transitionTimeline.test.ts`（重なり窓の後勝ち・トランジションなしでの一致・duration=0 と終端）、`captionStampPreview.test.tsx` と `captionStyleControls.test.tsx`（UI の currentTime より再生時計を優先・未指定時の従来動作）。

### 13-276. 書き出しの BGM フェードインはプレビューの GainNode 追従（一次遅れ）と同じ形にする

- **ファイル**: `src/utils/audioFadeCurve.ts`（新規）, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/audioFadeCurve.test.ts`
- **対象 flavor**: standard の書き出し（`scheduleNarrationClip` = BGM クリップ／ナレーションのクリップ範囲フェード）。プレビューの挙動、フェードアウト、エンドロールの BGM フェード、動画音声、apple-safari は変更しない。
- **問題**: BGM のフェードインがプレビューでは無音から立ち上がるのに、書き出した動画では冒頭から音が聞こえた（実例: 音量 160%・フェードイン 1 秒）。
- **原因**（渡し漏れではない）:
  - 書き出しは `linearRampToValueAtTime` の**正確な直線**。0.1 秒時点で設定音量の 10%（160% なら 16%）鳴り、耳には「すぐ鳴る」。実ファイルの先頭 0.3 秒は RMS ∝ 時間で、直線フェードが掛かっていることを確認済み。
  - プレビューは毎フレーム直線の目標値を計算し、`setTargetAtTime(目標, now, 0.1)` で GainNode に渡す。実際の音量は時定数 0.1 秒の一次遅れで追従し、立ち上がりの最初が大きく抑えられる（1 秒フェード: 0.05 秒で直線比 約−13dB、0.1 秒で約−9dB）。
- **対策**:
  - `PREVIEW_AUDIO_CLIP_GAIN_SMOOTHING_SEC = 0.1` を `audioFadeCurve.ts` に置き、プレビューの BGM／ナレーションクリップの `setTargetAtTime` もこの定数を使う（値は不変）。
  - `buildSmoothedFadeInCurve(volume, duration)`: 直線入力に対する一次遅れ応答 `t - τ(1 - e^{-t/τ})` を、終端でちょうど `volume` になるよう正規化した 5ms 刻みのカーブ（最大 4001 点）。書き出しは `setValueCurveAtTime` で載せる。
  - `setValueCurveAtTime` は区間内（半開区間 `[start, start+duration)`）に他のイベントがあると例外になる。開始 0 秒のときは `setValueAtTime(0, 0)` を置かない。エンドロールの BGM フェード開始がフェードイン区間に食い込むときは従来の直線にする。それでも例外が出たら `cancelScheduledValues(0)` して直線で組み直す。
- **注意**:
  - プレビューの時定数を変えるときは、書き出しのカーブも同じ定数で変わる。片方だけ直書きに戻さない。
  - カーブは区間内で設定音量に収束させるため、終盤はプレビュー（終端時点で約 90%）よりわずかに大きい。区間外へ収束を伸ばすと後続のフェードアウト・エンドロールのイベントと重なって例外になる。
  - 実機の Chrome で、開始 0 秒・途中開始・フェードアウトがフェードイン終端と同時刻、の 3 パターンとも例外なく、0.05/0.1/0.2 秒で 0.019/0.065/0.202（音量 1.6）とプレビュー（0.012/0.050/0.170）に近いことを確認した。
  - 同時に見つけた別件（`<video>` 抽出の先頭無音で動画音声が遅れる）は 13-277 で standard のみ修正した。
- **回帰ガード**: `audioFadeCurve.test.ts`（0 始まり・終端で設定音量・単調増加・立ち上がりが直線より小さい・プレビューの一次遅れに近い・τ=0 で直線・点数上限・不正値は null）。

### 13-277. `<video>` リアルタイム抽出の先頭無音を再生位置から推定して切る（standard）

- **ファイル**: `src/utils/exportAudioExtract.ts`, `src/flavors/standard/export/exportEngine.ts`（`extractAudioViaVideoElement`）, `src/test/exportAudioExtract.test.ts`
- **対象 flavor**: **standard の export のみ**。動画音声の `decodeAudioData` が失敗したとき（＋13-244 の区間抽出）に通る経路。成功経路の `decodeAudioData` + trimStart オフセット、スロー／倍速のキャプチャ（13-237 / 13-238）、apple-safari は変更しない。
- **問題**: ScriptProcessor を `createMediaElementSource` に接続した時点から録音するため、`loadedmetadata` → シーク → `play()` が完了するまでの無音がバッファ先頭に入る。13-244 の区間抽出はオフセット 0 で載せるため、その分（実測 60〜70ms、読み込み・シークが遅い環境ほど大きい）だけ動画音声が映像より遅れていた。停止条件も先頭の無音込みの秒数で判定していたため、末尾が同じだけ欠けていた。
- **対策**:
  - 再生中（`!paused && !seeking && currentTime > startSec`）の `onaudioprocess` で、「録音済み秒数」と「`video.currentTime`」の組を最大 12 回記録する。
  - `estimateCapturePrerollSec()`: 「録音秒数 −（再生位置 − 抽出開始位置）」の中央値を先頭無音とする。観測なし・非有限・5 秒超は null で補正しない。
  - `resolveCapturePrerollAlignment()`: 正なら先頭をその分捨てる。負（再生位置が開始より後ろから始まった）なら最大 0.5 秒の無音を足す。
  - 停止条件は「録音秒数 − 推定した先頭無音 ≥ 必要尺」にして、末尾を欠けさせない。
- **採用しないもの**: 音の大きさで先頭の無音を切る方式（素材が無音で始まると削りすぎる。13-237 / 13-238 の「エネルギー無音切り禁止」と同じ理由）。
- **注意**:
  - apple-safari の `extractAudioViaVideoElement` も同じ構造（接続時点から録音）だが、iOS ではこの経路が主経路で実機未検証のため変更していない。iOS に同症状の報告があれば、実機で遅れを測ってから同じ補正を検討する。
  - 推定精度は `video.currentTime` と ScriptProcessor ブロック（4096 サンプル）の粒度に依存するため、12 回の中央値で外れ値を抑えている。
  - 実機の Chrome で、ユーザー提供の動画（開始 1.0 秒・2.5 秒抽出）を `decodeAudioData` の結果と 10ms エンベロープの相互相関で照合した。修正前は 60〜70ms 遅れ、修正後は 0ms（一致度 0.97〜0.98）を 3 回とも確認した。
- **回帰ガード**: `exportAudioExtract.test.ts`（中央値で外れ値を抑える・開始 0 秒・観測なし／非有限／極端値は null・捨てる量の上限・負のときの無音追加と上限・推定なしは不変）。

### 13-278. ディゾルブの export 境界待機中は、重なる前クリップ（peer）の動画も止める

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: **standard の export のみ**。境界待機の開始・解除条件（13-187 / 13-188 / 13-189）、カット境界（重なりなし）、backpressure（13-153）、倍速 wall dilation（13-166）、プレビューは変更しない。
- **問題**: ディゾルブを含む動画を書き出すと、ディゾルブの始まりで引っかかり（前の映像の飛び）が出ることがあった。待ち時間はデコーダーの準備具合で変わるので、毎回は起きない。
- **原因**: 13-187 / 13-188 の境界待機は、ディゾルブの重なり区間の始まり（次クリップが active になった瞬間）でも働く。待機中はタイムラインを止めてフレームも公開しないが、重なっている前クリップは peer 分岐で `play()` され続けていた。待った時間（数十〜数百 ms）だけ前クリップだけが先へ進み、再開後の映像で前クリップが飛んで見えた。境界待機はカット境界を前提に設計されており、前クリップが再生を続ける重なりを考慮していなかった。13-188 の「境界で 2 本目を合わせると 1 本目末尾が飛んで見える」と同系統。
- **対策**:
  - 境界待機を始めるとき、前クリップが video で `getClipOverlapToNext(previousItem, activeItem) > 0`（ディゾルブで重なる）なら、その要素をすぐ `pause()` する。
  - renderFrame の peer 分岐で、`_isExporting && exportVideoBoundaryStallRef.current !== null` の間は peer を `pause()` し、`play()` しない。待機が解けると、既存の peer 分岐の `play()` で再開する。
  - backpressure（13-153）と同じ「タイムラインと動画を一緒に止める」方針。新しい seek・prefetch・decode は追加しない。
- **注意**:
  - 再開時の `play()` の立ち上がり分だけ前クリップはわずかに遅れるが、待機時間ぶん飛ぶよりはるかに小さい。peer の毎フレーム seek 補正は入れない（13-153 / 13-189 の連続 seek 禁止）。
  - この症状は今日の 13-275〜13-277 では発生していない。書き出しの映像経路は、13-275 の rate 補正（export では補正しない）を含め、変更前と同じ値で動くことを差分で確認した。
  - 実機確認（13-189 の最小デグレ確認に準拠）: ディゾルブの始まりと終わりの前後 0.3 秒をコマ送りで見て、前の映像の飛び・静止がないこと。あわせてカット境界・冒頭・全体の滑らかさが悪化していないこと。
- **回帰ガード**: `standardPreviewEngine.test.tsx`「ディゾルブの export 境界待機中は重なる前クリップも止め、待機解除後に再開する」。待機開始で前クリップが paused、待機中は時計固定かつ前クリップへ `play()` しない、解除後に再開することを固定する（修正を外すと失敗することを確認済み）。

### 13-279. 不具合解析用の「設定レポート」は画面に見える値だけを一般的な項目名で出す

- **ファイル**: `src/utils/projectDiagnostics.ts`（新規）, `src/components/modals/SettingsModal.tsx`, `src/test/projectDiagnostics.test.ts`
- **対象 flavor**: 共通（設定モーダルのログタブ）。保存形式・再生・書き出しは変更しない。
- **目的**: タイミング・ディゾルブ等の解析でクリップ設定を毎回口頭で聞かずに済むよう、ログタブの「設定」ボタンで `turtle-video-settings-report.json` を保存できるようにした。
- **出すもの**: 出力サイズ・向き・fps、タイムライン尺（本編／エンドロール／合計）、各クリップの種類・ファイル名・タイムライン区間（ディゾルブの重なり込み）・元尺・トリム（`trimIn`/`trimOut`）・速度・ミュート・音量%・フェード秒（OFF は null）・次へのトランジション（種類・秒）、BGM の「動画末尾に合わせる」と各クリップの配置・トリム・実際に鳴る区間（`playStart`/`playEnd`）・音量%・フェード、ナレーションの配置と区間、キャプションの表示区間。
- **出さないもの（ユーザー要望: 内部構造からのリバースエンジニアリングを助けない）**:
  - 内部のプロパティ名（`trimStart`・`playbackSpeed`・`transitionToNext` 等）。画面表示に沿った一般的な名前へ置き換える。
  - 内部の計算途中の値（重なり秒数の算出結果・有効区間の判定フラグ・音量揃えのゲイン）、内部 ID、URL、フレーバー名。
  - キャプション本文・ナレーション原稿／ファイル名・AI 音声設定・API キー・見た目の調整値（位置・拡大率・回転・ぼかし・ズーム）。
- **注意**: 項目を足すときは「画面に表示されている値か」「解析に必要か」を確認し、内部名をそのまま出さない。`projectDiagnostics.test.ts` は本文・内部名・ID・URL が含まれないことを検査しているので、新しい内部名を出すと失敗する。Web アプリのため本体は配布 JS から読めるが、このファイルが手がかりを増やさないことを目的にする。

### 13-280. 書き出し中の共有 video の状態変化を「詳細」ログで追跡する（診断用）

- **ファイル**: `src/utils/exportMediaTrace.ts`（新規）, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/exportMediaTrace.test.ts`
- **対象 flavor**: standard の export。**ログモード「詳細」のときだけ**動く。標準／境界診断モード・プレビュー・書き出し結果は変えない。
- **背景**: ディゾルブ（3 枚目→4 枚目、各 2 秒）の書き出しで、前のクリップ（3 枚目）が途中で約 0.27 秒止まり、自分の冒頭（元動画 0〜1 秒の引きの構図）へ戻る症状が出た。元動画に切り替わりは無く、3 枚目のトリム終了（11.6 秒）はファイル終端（15.04 秒）より手前なので、終了→先頭からの再生し直しでもない。エンジンのログには補正・境界待機・backpressure・hold が一切無く、静的に読んだ範囲では書き出し中に前クリップを冒頭へ戻す経路が見つからなかった。
- **内容**:
  - 書き出し開始（`activePreviewModeRef = 'export'`）時に、video 要素ごとに `seeking` / `ended` / `pause` / `play` / `emptied` / `loadstart` / `ratechange` を記録する。
  - その要素インスタンスだけ `currentTime` の setter を包み、0.25 秒以上の書き換えは呼び出し元のスタック（先頭 6 行）付きで `export.media.seekCall` として記録する。値はそのまま本来の setter へ渡す。
  - メッセージに `@timelineMs` を付け、ログの連続重複抑制で消えないようにする。1 回の書き出しで最大 200 件。
  - `stopAll` と次の書き出し開始で必ず解除する（インスタンスに加えた `currentTime` 定義を `delete` してプロトタイプへ戻す）。
- **注意**: 本番ビルドは `sourcemap: true` なので、スタックの bundle 位置は元ソースへ戻せる。プロトタイプ（`HTMLMediaElement.prototype`）は書き換えない。調査が終わっても「詳細」限定の診断として残してよいが、通常モードへ広げない。
- **使い方**: 設定でログモードを「詳細」にして書き出し → ログを JSON で保存 → `export.media.seekCall@…` の `to` が冒頭付近になっている行の `caller` を見る。
- **回帰ガード**: `exportMediaTrace.test.ts`（イベント記録・大きな書き換えだけ呼び出し元付き・小さな補正は記録しない・件数上限・解除で定義が消え記録も止まる・スタック要約）。実機 Chrome でもインスタンス単位の setter でシークが効き、呼び出し元が取れ、解除で元に戻ることを確認済み。

### 13-281. ディゾルブの書き出しで前クリップが止まる・冒頭へ飛ぶ: 終了した peer の再生し直し、書き出し中の seeked 再描画、peer の提示間引き

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: standard の export（`ended` の扱いはプレビューの peer 分岐にも効く）。境界待機（13-187〜189）、backpressure、wall dilation、capture 判定（13-204）は変更しない。
- **調査（13-280 の追跡ログ＋実ファイル照合）**:
  - 書き出し映像の差分解析で、ディゾルブ区間の**前クリップの層だけ**が約 5 フレームおき（約 6 Hz）にしか更新されず、時に 8 フレーム止まって一気に進んでいた。追跡ログでは前クリップの再生位置自体は正しく進んでいた（20.366 秒でトリム終了 11.619 秒）。描画に使う video の**提示（presentation）が間引かれている**。
  - 別の回では前クリップが自分の冒頭（元動画 0〜1 秒）へ飛んだ。追跡ログで、ディゾルブ窓内で前クリップが `ended` → peer 分岐の `play()` → **先頭へシークして再生し直し**ている事象を確認した（1 枚目→2 枚目の窓末尾 4.0 秒）。
  - そのシークの `seeked` で `handleSeeked` が `renderFrame(t, false)`（停止中・書き出し外扱い）を割り込ませ、**active video を pause し rate を 1 へ戻していた**（直後に export ループが戻すが、その間は止まる）。
- **対策**:
  1. peer 分岐の `play()` 条件に `!peerVideoEl.ended` を追加。終了済みは最後のコマのまま描く。
  2. `handleSeeked` / `handleVideoLoadedData` は `activePreviewModeRef` が `export` / `preview-cache-build` のとき再描画しない（export ループが毎フレーム描く）。
  3. 書き出し中、ディゾルブ窓（`localTime < getClipOverlapToNext(prev, active)`）の前クリップにも `requestVideoFrameCallback` を登録し続ける（active の `bindExportRvfc` と同様）。提示を促すための登録で、capture 判定には使わない。ログモード「詳細」では提示間隔 100ms 以上を `export.peer.gap@…`、窓終了時に `export.peer.summary@…`（提示数・最大間隔）を記録する。
- **未確定（実機確認待ち）**: 3 の「提示の間引き」はヘッドレス Chrome では再現しなかった（画面合成をしないため）。実機の書き出しで `export.peer.gap` / `summary` の最大間隔が 1 フレーム程度（〜50ms）に収まれば仮説どおり。収まらなければデコーダ側の遅れとして別対策を検討する（毎フレーム seek・常時 prefetch は禁止のまま）。
- **回帰ガード**: `standardPreviewEngine.test.tsx`「ディゾルブの前クリップが終了していたら play() で先頭から再生し直さない」「書き出し中の seeked では停止中プレビュー用の再描画をせず、active video を止めない」（いずれも修正を外すと失敗することを確認済み）。

### 13-282. 並べて比較（同時再生）: カード間コネクタで 2 枚を同時に流し、画面を左右/上下・まっすぐ/ななめに分割する【standard 限定】

- **ファイル**: `src/utils/splitCompare.ts`（新規・純ロジック）, `src/utils/transitionTimeline.ts`, `src/types/index.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/useInactiveVideoManager.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/PreviewSection.tsx`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/utils/media.ts`, `src/utils/projectDiagnostics.ts`, `src/constants/sectionHelp.ts`, `src/test/splitCompare.test.ts`, `src/test/splitCompareConnector.ui.test.tsx`
- **対象 flavor**: standard（Android/PC）のみ。UI はトランジションと同じゲート（`!isIosSafari`）。apple-safari エンジンは逐次再生のまま（ディゾルブと同じ縮退。iOS で開くと総尺が短いぶん終端が切り詰められる）。
- **UI（入口）**: カード間コネクタを 2 色の楕円ボタンにした（左=トランジション・紫 / 右=並べて比較・水色、間を `clip-path` のななめで区切る）。押した側のモードへ切り替えて設定を開き、選択中の側は開閉。切り替えで消える側の設定はコネクタ内の ref に覚えて戻すと復元する（誤タップで失わない）。比較できない境界では水色側を暗くし、押すと理由をパネルに出す。左ボタンのアクセシブル名は従来どおり「トランジション」（既存テストの互換）。
- **カードの枠の強調**: 再生位置のカードがペアの一員なら、相手のカードも同じ枠で光らせる（`ClipsSection` の `focusedIds`。短いほうが最後のコマで止まっている間も含む）。ズーム端点の確認中と iOS は従来どおり 1 枚。カードの自動開閉（`focusId`）は 1 枚のまま。パネルの比較は「比較: オン / オフ」で解除する（オフで以前のトランジションを復元して閉じる）。
- **ペア前後のディゾルブ不可の見せ方**: 仕様として不可（ペア 2 本＋次の 1 本を同時デコードすることになるため）。トランジション設定のディゾルブは `disabled` に加え、塗りなし・破線枠・薄い文字・鍵アイコン・title で使えないことを示す。
- **データ契約**: `MediaItem.splitCompareToNext?: SplitCompareSettings | null`（上のカードに持つ。`layout: horizontal|vertical`（`auto` は旧データ互換のみ・UI 非表示。新規 ON は `createDefaultSplitCompareSettings(aspectRatio)` で横=左右/縦=上下。表示は `resolveSplitCompareDisplayLayout` で読み替え） / `divider: straight|diagonal` / `fit: cover|contain` / `lineColor: white|black|none`）。保存・自動保存ハッシュ・設定レポート（`compareWithNext`）・ポスターキーへ追加。旧データは undefined で従来どおり。複製・続きクリップ・分割の前半には引き継がない（ペアの相手が入れ替わるため）。
- **ペア規約（`resolveSplitCompareRoles` が単一ソース）**: 設定のあるカード（head）＋直後のカード（partner）の 2 枚まで。partner に残った設定は無視（3 枚連鎖しない）。最後のカードの設定も無視。
- **タイムライン**: partner は head と同じ start。次のカードはペアの**長いほうの終わり**から。`getTimelineAdvanceForItem` は head=0、partner=max(両者)。総尺は区間の end の最大値。ペアの前後・ペア内のディゾルブは `getTimelineOverlapToNext(items, index)` が 0 を返す（カット扱い）。**ペアを含みうる箇所では pairwise の `getClipOverlapToNext` ではなく index 文脈付きの `getTimelineOverlapToNext` を使う**。フェード(黒/白)はペアを 1 区間として扱う（入りは head の前の境界、出は partner の設定・ペア終端）。
- **描画（preview = export）**: active は従来どおり後勝ち（partner 区間中は partner、短い partner の後は head）。もう一方を既存のディゾルブ peer 分岐で描く。`splitCompareFrame` があるとき、active/peer とも領域多角形で `clip()` し、領域の外接矩形を枠として `resolveMediaBaseScale`（fit 設定）＋カードの位置/拡大を適用。境界線は両方の描画後・キャプション/トランジションの前に描く。end freezeFrame（全面引き伸ばし）は比較中は使わない。
- **peer（比較）の再生管理**: 自分の区間を過ぎたら pause して `resolveVideoSafeEndSourceTime` の最後のコマで保持（`play()` しない）。再生中はプレビューで catch-up rate、export は `peerSpeed / active の wall divisor`。1 秒超（高倍速は 0.5 秒）のずれだけ単発 seek。停止中は 0.04 秒で合わせる（`handleSeeked` で再描画される）。音声はクリップ自身のフェードのみ・通常音量、100% 超は active と同じく WebAudio へ。export 音声は `getTimelineOverlapToNext` によりクロスフェードなしで両方を鳴らす。
- **「次のカード」の取り違え防止**: ペア内では相手は「次」ではない。standard の直後動画 prewarm（trimStart へ seek）、`shouldHoldVideoFrameAtClipEnd` の `nextItemType` / `isLastTimelineItem` は**ペアの後ろ**を基準にする（`activeGroupNextIndex`）。`resetInactiveVideos` は active の比較相手を巻き戻さない。これを外すと短いほうが終わった後に相手が 0 秒へ巻き戻され、最後のコマと先頭が交互に出る（ヘッドレス実測で確認）。
- **export**: 境界待機（13-187〜189）で partner を待つ間は head も pause し、同じアンカー位置へ合わせる。比較中の peer にも `bindExportPeerRvfc` を登録する（13-281 と同様）。
- **検証**: ヘッドレス Chrome（CDP）で実アプリに 2〜3 本を読み込み、プレビュー再生中の両 video の currentTime 一致、短いほうの最後のコマ保持、書き出し mp4 の尺（ペア＝長いほう）と左右領域のフレーム差分（静止は 24→30fps のプルダウン周期のみで両側同時）を確認。実機（Android の 2 本同時デコード負荷）は未確認。

### 13-283. カードの並べ替えでトランジション・並べて比較を「位置」に残す（カードと一緒に動かさない）＋総尺の取り直し

- **ファイル**: `src/stores/mediaStore.ts`（`moveMediaItem`）, `src/test/stores/mediaStore.test.ts`
- **問題**: `transitionToNext` / `splitCompareToNext` は上のカードに保存しているため、上下移動でカードと一緒に動き、「1↔2 の比較」が「2↔3 の比較」に化ける（ディゾルブ・フェードも同様）。また `moveMediaItem` は `totalDuration` を取り直しておらず、ディゾルブの重なり（両クリップ長でクランプ）や比較ペアの長さ（長いほう）が並びで変わるとシークバーの総尺が古いまま残っていた。
- **対策**: 入れ替えた 2 スロットへ、入れ替え前のスロットの `transitionToNext` / `splitCompareToNext` を書き戻す（つなぎ方は「何枚目と何枚目の間」に属する）。`calculateTotalDuration` で総尺を取り直し、自動ポスター判定にも新しい総尺を渡す。
- **注意**: 削除・複製・分割・続き追加は従来どおり（カード側の値の扱いは 13-282 の注記どおり）。並べ替え後にペアの前後へディゾルブが来た場合は、既存規約どおりカット扱い（UI は鍵表示）。

### 13-284. 並べて比較のシーク中に peer（左/上）の領域だけ黒く抜ける: 直前のコマの控えで埋める

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`（`splitComparePeerSnapshotRef` / `captureSplitComparePeerSnapshot` / peer 分岐）
- **症状**: 比較中にシークバーを動かすと、左（上）側だけ黒が挟まってチラつく。動画の種類・左右の入れ替えに関係なく常に peer 側（active は後勝ちで partner＝右/下）。
- **原因**: active が描けないフレームは `holdFrame` でクリアせず前フレームを残すが、active が描けて peer だけシーク中（`readyState<2`）のフレームは通常どおり黒クリアされ、peer は描画をスキップしていた。
- **対策**: 比較の peer（動画）が描けたら縮小（最大幅 960px）した控えコマを保存し（停止中・シーク中は毎回、再生中は 200ms 間隔）、描けないフレームでは控えを同じ変換・領域クリップで描く。ディゾルブの peer には適用しない（従来どおり）。
- **検証**: ヘッドレス Chrome で実マウス操作のスクラブ中の左右の黒率を rAF ごとに採取。peer 側の黒フレーム 257/300 → 0/300。右（active）側はヘッドレスでは黒くなるが、比較なしの単一動画でも同率（187/298）で黒くなるヘッドレス固有の既存挙動のため対象外（実機では発生報告なし）。

### 13-285. 並べて比較の書き出しで peer（左/上）だけカクつく: capture 判定で peer の新しい提示も 1 rAF 待つ

- **ファイル**: `src/utils/exportTimeline.ts`（`resolveExportCanvasCaptureDecision` に `peerPresentedFrameId` / `lastCapturedPeerPresentedFrameId`）, `src/flavors/standard/preview/usePreviewEngine.ts`（`exportLastCapturedPeerPresentedRef`、export ループの capture 判定へ peer rVFC の `frames` を渡す）, `src/test/exportTimeline.test.ts`
- **症状（実機の書き出し mp4 で計測）**: 比較区間で右（active）は 24fps 素材の正常なプルダウン（5 枚に 1 回同じ画）なのに、左（peer）は 5 枚に 2 回同じ画＋直後に 2 コマ分跳ぶ「止まって飛ぶ」リズム。左右を入れ替えても peer 側に出る。
- **原因**: 13-204 の capture 判定は **active の提示**が変わった瞬間にスロットを確定する。peer は自分のクロックで提示されるため、確定の瞬間が peer の提示の合間に当たり、同じ画が 2 スロット続いて次で跳ぶ（エイリアシング）。デコード不足ではない。
- **対策**: 比較中で peer がまだ再生中（rVFC 登録済み）のときだけ、peer の提示数（`exportPeerRvfcStateRef.frames`）も capture 判定へ渡し、「active と peer の両方が前回スナップショットから新しい提示を出した」ときに確定する。そうでなければ 13-204 と同じく **1 rAF だけ**見送る（見送りは 1 回まで・時計は止めない・スロットを飛び越えたら即確定）。peer が切り替わった直後（前回値なし）は待たない。ディゾルブの peer には適用しない（従来どおり）。active が画像で peer が動画の場合も peer を待つ。
- **検証**: ヘッドレス Chrome でユーザー素材（左: 24fps たこ焼き / 右: kling）を書き出し、左領域の変化列を計測。修正後は `11110` の規則的なプルダウンのみ（連続リピート 0）。実機では書き出し mp4 の左右の同一フレーム率で再確認する。

### 13-286. プレビュー音声のプチプチ音: 追従補正（playbackRate）の頻繁な切り替えをやめ、ヒステリシス＋固定比にする

- **ファイル**: `src/utils/playbackSpeed.ts`（`resolveVideoCatchUpState` 新設・`resolveVideoCatchUpPlaybackRate` は互換ラッパー）, `src/flavors/standard/preview/usePreviewEngine.ts`（`videoCatchUpStateRef` / `resolveVideoCatchUpRateFor`。active 2 箇所と比較の peer で使用）, `src/test/playbackSpeed.test.ts`
- **症状**: プレビュー再生中、動画の音声にプチプチとノイズが入る（書き出しは問題なし）。報告時の構成は「並べて比較 → フェード → 次の動画」。
- **原因（ヘッドレスで再現・計測）**: 13-275 の追従補正は、ずれが 50ms を超えると rate を ±10% の範囲で 2% 刻みに比例調整していた。クリップ境界では次動画の play() 開始が 0.1 秒ほど遅れるため、補正が走り、0.8 秒間に rate が 1.06→1.08→1.10→1.08→1.06→1→1.06→1 と 8 回切り替わった。`preservesPitch` の時間伸縮は rate の切り替えごと・非等速の間に音を切り貼りするため、これがノイズになる。比較では peer にも同じ補正を掛けていたため切り替えが増えていた。
- **対策**: 補正開始は 0.12 秒以上のずれ、終了は 0.03 秒以内（ヒステリシス・動画要素ごとに WeakMap で状態保持）、補正中は固定 ±6%。1 回の補正で rate が変わるのは開始と終了の 2 回だけ。停止中は状態を解除する。export・iOS・2x 超・Android 境界直後は従来どおり補正しない。
- **検証**: 同構成のヘッドレス再生で、次動画開始時の rate 変更 8 回 → 0 回（2 回計測）。スロー 0.5x の大きなずれ（13-275 の本来の目的）は引き続き補正される（テスト）。
- **注意**: 0.12 秒未満のずれは残る（字幕との差としては体感しにくい範囲）。比例・刻み制御へ戻すと再びノイズが出る。

### 13-287. フェード時間スライダー（0.5 / 1 / 2 秒）は 3 段を等間隔に並べ、1 秒を中央に置く

- **ファイル**: `src/components/common/NumericSliderField.tsx`（`sliderStops`）, `src/components/common/PresetFadeDurationField.tsx`, `src/components/SwipeProtectedSlider.tsx`（`ariaValueText`）
- **問題**: スライダーが 0.5〜2 の連続値だったため、中間の 1 秒が左から 1/3 の位置に表示されていた（全 22 箇所のフェード入力で共通）。
- **対策**: `sliderStops` を指定するとスライダーは値の番号（0〜n-1, step 1）で動き、値は stop の実値へ変換する。数値欄と −/+ は従来どおり実値。読み上げは `aria-valuetext` で「1秒」等を渡す。

### 13-288. 並べて比較の「左右・ななめ」で、触っていない横長素材の横位置を自動で ±5% にする

- **ファイル**: `src/utils/splitCompare.ts`（`isSplitCompareDiagonalOffsetWanted` / `resolveSplitCompareAutoOffsetPatch`）, `src/components/sections/ClipsSection.tsx`（`handleChangeSplitCompare`）, `src/test/splitCompare.test.ts`, `src/test/splitCompareConnector.ui.test.tsx`
- **仕様**: 比較設定が「左右・ななめ」になった瞬間（ななめに変更・左右に変更・ななめのまま比較 ON）に、左（head）を −5%、右（partner）を ＋5% にする。「左右・ななめ」でなくなった瞬間（まっすぐ・上下・比較 OFF）に、自動の ±5% のままなら 0 に戻す。
- **対象条件**: 横長素材（回転後の幅 > 高さ。動画は `sourceWidth/Height`、画像は読み込み済み要素の natural サイズ。不明なら対象外）で、拡大 1・縦位置 0・ズームなし・ロックなし。適用は横位置 0 のときだけ、復元は自動値（±0.2% 許容）のときだけ。ユーザーが動かした位置・拡大は変えない。
- **注意**: 位置は px（プレビュー寸法 `useCanvasStore().previewWidth` 基準。13-349）で保存しているため、% はキャンバス幅から換算する。縦長素材の並べ方（拡大の自動調整）は未対応。

### 13-289. キャプションの字体ボタン（丸ゴシック等）の文字がはみ出しそうになる

- **ファイル**: `src/components/common/CaptionFontStyleField.tsx`
- **問題**: 字体ボタンが等分幅（`flex-1`）だったため、文字数が多く字幅の広い「丸ゴシック」だけ窮屈になっていた。
- **対策**: ボタンを `flex-auto`（文字幅を基準に余白を配分）＋左右余白 `px-1` にし、「その他」ドロップダウンは `min-w-[3rem] md:min-w-[4.5rem]` で潰れないようにした。スマホ幅（390px）では「その他」の右端がわずかに欠けるが、字体ボタンの文字を優先している。

### 13-290. 音量の上限を 300% へ上げ、合成後の音割れをプレビュー波形で知らせる

- **ファイル**: `src/utils/mediaVolume.ts`（`MEDIA_VOLUME_MAX = 3`）, 音量 clamp を持つ store / export / preview（`audioStore`・`projectStore`・`media.ts`・`export-strategies/types.ts`・`usePreviewAudioSession.ts`・apple-safari `exportEngine.ts`）, 各音量スライダー（`ClipItem`・`BgmClipList`・`BgmSection`・`NarrationSection`）, `src/utils/timelineWaveform.ts`（`detectTimelineClippingRegions`）, `src/components/media/TimelineWaveform.tsx`, 関連テスト
- **確認（実測）**: 200% は振幅がちょうど 2 倍（プレビュー最大振幅 0.213→0.426、書き出し RMS 比 2.000）。圧縮・リミッター処理は無い。体感で「2 倍に聞こえない」のは、振幅 2 倍＝+6dB に対し体感 2 倍は約 +10dB（振幅約 3 倍）のため。
- **上限 300%**: 散在していた `2.5` / `max={250}` を `MEDIA_VOLUME_MAX` 参照へ統一（新たに上限を書くときも直書きしない）。300% ≒ +9.5dB。
- **音割れの注意**: プレビュー波形は全素材を音量込みで合成した PCM（8kHz モノラル）から作っているため、合成後ピークが 0.98 以上のバケットを「音割れの可能性」とし、波形の棒を赤・区間に赤帯、波形下に件数と「音割れの箇所へ」移動ボタンを出す。素材単体ではなく重なりで超える場合も検出できるよう、カード単位ではなくプレビューに出す。
- **注意**: 判定は間引き波形のため実ピークよりやや低く出る（しきい値 0.98 で補正）。書き出しは AAC エンコード時に上限で切られる。

### 13-291. プレビューの再生操作に 3 秒戻る／進むを追加し、キャプチャを右端へ離す

- **ファイル**: `src/components/sections/PreviewSection.tsx`, `src/test/previewSectionActionButtons.test.tsx`
- **並び**: [3秒戻る][停止][再生][3秒進む] ｜ [キャプチャ]。秒数は `constants` の `PREVIEW_SKIP_SECONDS = 3`（本体・ミニプレビュー共通）。AI 動画は 1 本 10〜15 秒・2〜3 本で 30 秒前後が中心のため、大移動はシークバー、細かい行き来は 3 秒送り（ユーザー判断。10 秒→5 秒→3 秒と調整）。秒送りは再生操作の両隣（一般的なプレイヤーと同じ）、キャプチャは役割が違うため区切り線で離して右端。
- **実装**: ミニプレビュー用の `seekFloatingBy`（`onSeekBy` があればそれ、無ければ `onSeekToTime` を 0〜総尺でクランプ）を共用。アイコンはミニプレビューと同じ RotateCcw / RotateCw に秒数を重ねる。書き出し中・読込中・素材なしは無効。

### 13-292. 音割れの「音量を自動調整」（押したときだけ・AI 不使用）

- **ファイル**: `src/utils/timelineWaveform.ts`（`resolveClippingFixScales` / `TIMELINE_CLIPPING_FIX_TARGET_PEAK = 0.97`）, `src/hooks/useTimelineWaveform.ts`（`TimelineWaveformData.resolveClippingFix`）, `src/components/TurtleVideo.tsx`（`handleFixClipping`）, `src/components/sections/PreviewSection.tsx`, `src/components/media/TimelineWaveform.tsx`, 関連テスト
- **仕様**: 音割れの注意に「音量を自動調整」ボタンを出す。押したときだけ、音割れ区間で鳴っている素材（動画・BGM・ナレーション）を**音割れしないぎりぎり**（合成後の最大振幅 0.97・判定 0.98 のすぐ下）まで下げる。重なる素材は同じ割合で下げてバランスを保つ。目的は「音を大きくしたいが音割れは避けたい」なので、必要以上に下げない。押さなければ何もしない（意図的な音割れを尊重）。
- **計算**: 波形と同じ配置（音量込み・8kHz モノラル合成）で、上限付近（0.98）の区間ごとに、**その回の合成に使った倍率を基準に** `0.97 / 区間ピーク` を掛けた値を候補とし、素材ごとに最小を採る。**区間ごとに掛け合わせない**（初版はここで倍率を累積させ、音割れ箇所が多いほど下がりすぎた: 300%→92%）。合成し直して残りがあれば最大 4 回繰り返す。合成は線形なので一律倍率で確実に下がり、バランスも保てる。
- **適用**: 個別音量を 1% 単位で切り捨てて設定（動画 `updateVolume` / BGM `updateBgmClipVolume` / ナレーション `updateNarrationVolume`。一括音量は個別編集と同じく OFF になる）。ロック中（クリップ個別・セクション）の素材は変えない。結果はトーストで「動画1 300%→114%」のように表示し、ログにも残す。
- **検証**: 実アプリで kling 動画（180% まで注意なし・182% から注意）を 300% / 240% / 182% から押すと、いずれも 179% で止まり注意が消える。

### 13-293. 並べて比較の「長さ: 短い方に合わせる」（オンで長い方を詰め、オフで戻す）

- **ファイル**: `src/types/index.ts`（`SplitCompareSettings.matchDuration` / `matchDurationRestore`）, `src/utils/splitCompare.ts`（`resolveSplitCompareMatchDuration` / 正規化）, `src/components/sections/ClipsSection.tsx`（`handleChangeSplitCompare` / `applyMatchDuration` / `revertMatchDuration` / `handleRealignSplitCompareDuration`、コネクタの「長さ」行）, `src/hooks/useAutoSave.ts`, `src/utils/projectDiagnostics.ts`, 関連テスト
- **仕様**: 比較パネルに「長さ: [そろえない] [短い方に合わせる]」（既定はそろえない）。オンで長い方を短い方のタイムライン長へ詰める（動画は `updateVideoTrim(end)`、倍速はソース尺へ換算／画像は `updateImageDuration`）。既存のトリミング経路を通すので preview / export / カード表示がそのまま一致する。
- **戻し**: 詰める前の値（original）と入れた値（applied）を `matchDurationRestore` に保存（プロジェクト保存にも残る）。オフ・比較オフで、まだ applied のままなら original へ戻す。オンの後に手で長さを変えていたら戻さない。オン前に手でトリミングしていた値が original なので、そこへ戻る。オンのまま押し直すとそろえ直し（original は最初の値を引き継ぐ）。詰める側が別カードに変わったら前回分を先に戻す。
- **注意**: ロック中のカードは変えずトーストで知らせる。パネルに「上 X秒・下 Y秒」を表示し、オンのまま長さがずれたら注意文を出す。自動保存ハッシュと設定レポートに `matchDuration` を含める。

### 13-294. 「並べて比較」の表示名を「2画面表示」へ変更し、パネルの小さな注意書きを整理

- **ファイル**: `src/components/sections/ClipsSection.tsx`, `src/components/sections/PreviewSection.tsx`, `src/constants/sectionHelp.ts`, `src/test/splitCompareConnector.ui.test.tsx`
- **名前**: 比べる用途に限らず「2 つを並べたいだけ」の場面もあるため、画面上の表記を「2画面表示」に統一（コネクタの水色側「2画面表示 左右・まっすぐ」、パネル見出し「2画面: オン/オフ」、設定不可の理由、ディゾルブ不可の説明、シークバー区間のラベル、ヘルプ）。**内部名（`splitCompare*` / `splitCompareToNext`）と保存形式は変えない**（旧プロジェクト互換）。13-282〜293 の「並べて比較」はこの機能のこと。
- **注意書き**: パネル下の 9px の「※」説明 4 行は削除（プレビューを見れば分かる内容・詳細はヘルプ）。操作に使う「上 X秒・下 Y秒」と「長さがずれています」、設定不可の理由は 10px / md:12px の読める大きさで残す。

### 13-287. BGM に音声付き動画を追加できる（動画の音声だけを BGM として使う）

- **ファイル**: `src/utils/platform.ts`（`getBgmUploadAccept` 新設）, `src/components/sections/BgmSection.tsx`, `src/constants/sectionHelp.ts`, `spec.md`, `src/test/platform.test.ts`, `src/test/sectionHelp.test.ts`
- **目的**: 動画側をミュートし、別の動画の音声部分だけを BGM として重ねたい用途に対応する。
- **対策**: BGM の file input の accept を BGM 専用に分離した。standard（Android/PC）は `audio/*,video/*,.mp4,.m4v,.mov,.webm`、iOS Safari は従来の音声 accept＋`video/*`。ナレーションは `getAudioUploadAccept()` のまま変更しない。
- **既存経路で動く理由（変更不要だった箇所）**:
  - 追加: `handleAddBgmClips` / `handleBgmUpload` は MIME で弾かず `new Audio(url)` の `loadedmetadata` で尺を取るため、動画コンテナでも尺が取れる。
  - プレビュー: BGM は `MediaResourceLoader` の `<audio>` 要素で再生するため、動画ファイルでも音声だけ鳴り、映像は Canvas に描かれない。
  - 書き出し: standard は `decodeAudioData`（Chrome は MP4/WebM の音声をデコード可）、失敗時は `<video>` 経由抽出へフォールバック。iOS は `resolveAppleSafariExportAudioSource` が動画コンテナを `media-element` に振り分ける。
  - 保存/読込: `serializeNarrationClip` が `fileType`（`video/mp4` 等）を保持する。
- **検証**: ヘッドレス Chromium で青一色の動画＋BGM（testsrc 映像＋660Hz の WebM 動画）を追加。プレビュー中 `<audio>` が再生され Canvas 中央は青のまま。書き出し用 OfflineAudioContext のレンダリング結果は 660Hz・peak 0.126 で、音声ファイル BGM（880Hz）と同じ振幅。ヘッドレス Chromium は AAC エンコード非対応のため MP4 化は未確認（音声ファイル BGM でも同じく失敗する環境制約）。
- **注意**:
  - 音声トラックの無い動画を BGM にすると無音になり、standard の書き出しでは `decodeAudioData` 失敗→`<video>` 経由のリアルタイム抽出にフォールバックするため準備時間が延びる。
  - 動画ファイルは音声ファイルより大きいため、保存データ（IndexedDB）のサイズが増える。

### 13-288. タイトルミニビューの「素材0件」分岐を冪等にする（テストのメモリ不足対策）

- **ファイル**: `src/components/TurtleVideo.tsx`（タイトルミニビュー先頭フレーム固定の effect）, `src/test/sectionHelp.test.ts`
- **症状**: `src/test/turtleVideoExportWiring.test.tsx` の standard 2件がヒープ不足（約2GB）で worker ごと落ち、全体実行では「158ファイル中157件」しか集計されず未処理エラーになっていた。git bisect で `1a9b054`（タイトルミニビューを先頭付近の映像フレームに固定）から発生。
- **原因**: 素材0件の分岐が、既に空の状態でも毎回 `setTitleOpeningFrameKey(+1)` していた。テストのモックは `renderFrame` を毎描画で新しく返すため、effect 再実行→キー更新→再描画→再実行が止まらなかった。
- **対策**: 同じ contentKey で既に空（`hasFrame=false` かつ canvas 参照 null）なら何もせず return する。映像がある場合の撮影・撮り直し条件は変更しない。
- **あわせて**: `sectionHelp.test.ts` の BGM トリミング期待値が #242 の文言変更前（「開始設定」時代）のままだったため、現在の実画面どおりの文言（「音源の現在位置を開始点に／終了点に」「開始位置」で配置を調整）を確認する内容へ更新した。
- **注意**: この effect の依存（`renderFrame` 等）が不安定になると、空分岐以外でも state を毎回更新する処理を足すとループし得る。state 更新は「変化があるときだけ」にする。

### 13-295. ロゴ（ウォーターマーク / エンドロール）のサイズをキャンバス解像度に比例させ、プレビューと書き出しの見た目を一致させる

- **ファイル**: `src/utils/watermarkOverlay.ts`（`LOGO_REFERENCE_SHORT_SIDE` / `resolveLogoLayoutScale` / `resolveLogoFeatherPixels` / `resolveLogoRenderedSize`、`drawLogoImageFrame`、`resolveWatermarkPresetPosition`）, `src/test/watermarkOverlay.test.ts`, `src/test/overlaySection.test.tsx`
- **問題**: プレビューは 1280×720、書き出しは 1920×1080 のキャンバスで描くのに、ロゴは**元のピクセル数 × 倍率**のまま描いていた。周辺ぼかしだけは `canvas.height / 1080` で比例していたため、書き出しではロゴが画面比 2/3 に縮み、ロゴに対するぼかし・切り抜き（円形・角丸）の比率も強く見えた。エンドロールは同じ共通コアを使うため同じずれがあった。
- **対策**: ロゴの描画サイズを `元のピクセル数 × 倍率 × (短辺 / 720)` にした。基準短辺は `MAX_PREVIEW_CANVAS_HEIGHT`（720）。**通常プレビュー（720p）は従来とピクセル単位で同じ**見た目のまま、書き出し（1080p 等）は同じ比率まで拡大される。周辺ぼかしは従来どおり `feather × 高さ / 1080` で、ロゴも同じく比例するため、プレビューと書き出しでぼかしとロゴの比率が一致する。簡単配置（左下など）も同じサイズ計算を共有し、解像度に依存しない結果になった。
- **保存データ**: 変更なし（`size` / `feather` などの意味は「720p プレビューでの見た目」に固定）。既存プロジェクトのプレビューの見た目は変わらず、書き出しだけがプレビューに一致する。素材が 720p 未満でプレビューのキャンバスが小さい場合は、そのプレビューでもロゴが比例して小さくなる（書き出しと一致）。
- **注意**:
  - キャンバスへ焼き込む要素は **キャンバス寸法に比例**させる（キャプション・タイトル = 短辺/1080、クリップのぼかし = 1920×1080 基準、倍速バッジ・2画面の境界線 = 短辺比、ロゴ = 短辺/720）。画像の元のピクセル数や固定 px で描くと、プレビュー（720p）と書き出し（1080p）で見た目がずれる。
  - ロゴのサイズ計算は `resolveLogoRenderedSize` に一本化する。描画と簡単配置で別々に計算しない。
  - 回帰テスト: `watermarkOverlay.test.ts` の「プレビューと書き出しで、画面に対するロゴの大きさ・マスク・ぼかしの比率が一致する」。

### 13-296. 速度のなめらか接続（スピードランプ）: 後ろのクリップの先頭で、前の動画の速さから段階的に移る【standard 限定】

- **ファイル**: `src/utils/playbackSpeed.ts`（`buildVideoSpeedRamp` / `resolveVideoSpeedRampForItem` / `resolveVideoSourceOffsetAtLocalTime` / `resolveVideoLocalTimeAtSourceOffset` / `resolveVideoPlaybackSpeedAtLocalTime` / `resolveItemPlaybackSpeedAtLocalTime` / `resolveSpeedRampFromSpeed` / `syncVideoSpeedRampItems` / `normalizeVideoPlaybackRateValue`）, `src/stores/mediaStore.ts`（set ラッパー `withSyncedSpeedRamps`、`updateVideoSpeedRampIn` / `updateVideoSpeedRampDuration`、分割）, `src/utils/audioTimeStretch.ts`（`wsolaTimeStretchChannelMapped` / `timeStretchAudioBufferWithSpeedRamp`）, `src/utils/audioPitchPreservedCapture.ts`（段ごとの rate 切替）, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/utils/media.ts`, `src/utils/timelineWaveform.ts`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/speedRamp.test.ts`, `src/test/clipItemSpeedRamp.test.tsx`
- **要件**: 同じ動画を分割して後半だけ 0.8 倍などにすると、つなぎ目で速さがガクッと変わって見える。その段差を目立たなくする。
- **設計判断**:
  - **置き場所はクリップの速度欄（トランジションではない）**。速さの変化は「どちらか 1 本のクリップの時刻対応」を変える処理で、トランジション（見た目の重ね方・ディゾルブの重なり）とは別物。コネクタには既にトランジションと 2 画面表示があり、混ぜると分かりにくい。
  - **後ろのクリップが受け持つ**（前側だけ速度を変えた場合も同じ。後ろのカードは毎回直前の速さを読み直す）。前のクリップは次の速さを知らないので変えない。同じ動画の分割なら「前の末尾で変える」は「分割点を手前にずらして後ろの先頭で変える」と同じ見た目になるため、前の末尾で変える方式は持たない。
  - **前のカードにも入口を置く**: 前のカードの速度欄に「次の動画へ速度をなめらかにつなぐ」（`SpeedRampControl` を共用、`nextClipSpeedRamp` / `onUpdateNextSpeedRampIn` / `onUpdateNextSpeedRampDuration`）。押すと**直後のカードの** `speedRampIn` / `speedRampDuration` を変える（設定の実体は 1 つ）。直後が動画でなければ出さず、どちらかのカードがロック中なら操作不可。状態は `ClipsSection` の `resolveNextClipSpeedRampInfo` で直後のカードから作る。後ろのクリップ先頭 `speedRampDuration`（0.5 / 1 / 2 秒・既定 1）で「前の速さ → 自分の速さ」へ移る。スロー区間からの戻り（0.8 → 1）も、戻り先のクリップで ON にすれば同じ仕組み。
  - **連続曲線ではなく、一定速度の段の折れ線**（対数で等分・1 段の速度比 ≈4%・1 段 ≥0.1 秒・2〜12 段）。プレビューの `playbackRate`、export の rate / 壁時計 dilation、音声キャプチャの rate 切替、WSOLA、シーク・分割・トリムの時刻換算がすべて**同じ段**を使うので、経路ごとのずれが出ない。1 段の最短時間は 13-286（rate の頻繁な切替で preservesPitch がプチプチ鳴る）への配慮。
- **データ契約**:
  - 保存: `speedRampIn?: true` / `speedRampDuration?: 0.5|1|2`（旧データは undefined = なし。手動・自動保存・自動保存ハッシュ・Android プレビューキャッシュ署名に含む）。
  - 派生（保存しない）: `speedRampFromSpeed` = 直前の動画の速さ。直前が動画でない・速さの差 <0.05・2 画面表示のペア（直前の `splitCompareToNext` か自分の `splitCompareToNext`）なら undefined = 効かない。
  - `item.duration` = 段の区間 + `(ソース尺 − 段のソース尺) / speed`。クリップが短く段のソース尺が足りないときはクリップ全体を段に充てる。
- **store 同期**: `mediaStore` の `set` をラップし、`mediaItems` が変わった更新では必ず `syncVideoSpeedRampItems` を通して開始速度と尺・総尺を取り直す（前のカードの速度変更・並べ替え・削除・追加・`restoreFromSave` のどれでも追従）。なめらか接続を使わないカードは一切触らず、同じ配列を返す（従来の尺計算と完全一致）。分割の後半はなめらか接続を持たない。
- **再生・書き出し**:
  - ソース時刻は `resolveVideoSourceTime({ ..., speedRamp: resolveVideoSpeedRampForItem(item) })`。standard の preview / seek / visibility 復帰 / キャプチャフレーム / タイトル開始フレーム / ポスターはすべて渡す。
  - rate・追従補正・同期しきい値・export 壁時計の割り算は `resolveItemPlaybackSpeedAtLocalTime(item, localTime)`（その瞬間の段の速さ）。`resolveVideoElementPlaybackRateForContext` / `resolveVideoCatchUpState` / `resolveSpeedAwareVideoSyncThresholdSec` / `applyVideoElementPlaybackRate` は 0.1 刻みに丸めない `normalizeVideoPlaybackRateValue` を使う（段の 0.967 倍などを丸めると段が消える）。0.1 刻みの設定値は従来と同じ結果。
  - export 映像は段ごとに従来方式を切り替えるだけ（倍速段 = rate 1 + dilation、スロー段 = native rate）。`resolveExportTimelineWallDivisorForItem(item, localTime)`。
  - export 音声は、なめらか接続があれば等倍でも `pitch-preserved-capture`。キャプチャは段の時刻に `setTimeout` で rate を切り替え、録る長さは `item.duration`。スロー段があれば参照 PCM で先頭遅延を切る。予備の WSOLA は段ごとに別々に伸縮すると境目に無音の隙間が出るため、出力位置→入力位置の対応表で 1 回走査する `wsolaTimeStretchChannelMapped`。
  - タイムライン波形も同じ対応表で貼る。
- **対象外**: apple-safari エンジン（UI は出さない。保存データに ON があっても iOS は線形換算のまま。尺は store の値なので、段の分だけ終端が最大 0.1 秒程度ずれうる）。凍結レガシーエンジン（`src/components/turtle-video/*`・`src/hooks/usePlayback.ts`）。
- **注意**:
  - 速度を扱う新しい経路を足すときは、`item.playbackSpeed` を直接掛けず、時刻換算は `resolveVideoSpeedRampForItem` 付きの `resolveVideoSourceTime`、rate は `resolveItemPlaybackSpeedAtLocalTime` を使う。
  - `useMediaStore.setState` は set ラッパーを通らない（テストのフィクスチャ用）。アプリ内の更新は必ずアクション経由にする。
  - 回帰テスト: `speedRamp.test.ts`（段の単調性・連続性・逆変換・尺・store 追従・分割・WSOLA の隙間なし）、`clipItemSpeedRamp.test.tsx`（UI の出し分け）。

### 13-297. 分割点が 1/100 秒のとき、開始の数値・カード見出しが 0.1 秒に丸まって食い違って見える

- **ファイル**: `src/utils/timeStepperInput.ts`（`stepStartTime` / `formatClipCompactClock` / `formatClipDurationLabel`）, `src/components/media/ClipItem.tsx`, `src/test/clipSplitDisplay.test.tsx`, `src/test/speedRamp.test.ts`
- **症状**: 13.38 秒で分割すると、トリミング欄と終了は 13.38 なのに、後半カードの開始の数値は 13.4、見出しは `0:13.4` / `13.4秒` と出た。
- **原因**: 表示だけの丸め。保存値は分割位置そのまま（例 13.3833）。開始の `NumericSliderField` は `step=0.1` から小数 1 桁を推定して表示し、見出しは 0.1 秒単位で整形していた。
- **対策**: 開始も `decimals={2}`（終了と同じ 1/100 秒表示）。−/+ は `stepStartTime` で 0.1 秒格子へ吸着（終了の `stepEndTime` と同じ操作感）。見出しは 0.1 秒で表せる値は従来どおり（`0:05.0` / `5秒`）、表せない値だけ 1/100 秒（`0:13.38` / `1.66秒`）。
- **分割のコマについて（変更なし・設計確認）**: 分割は前半 `[trimStart, T)`・後半 `[T, trimEnd)` の半開区間で、`T` は丸めない。`T` がコマの途中でも、そのコマは前半の末尾 `T − f_k` と後半の先頭 `f_{k+1} − T` に分かれて合計 1 コマ分しか表示されない（2 回出ない）。後半を 1 コマ進めると、逆にそのコマの残りが飛ぶ。**分割位置を 1/100 秒などへ丸めると重なり・すき間の原因になるので丸めない**（回帰テスト: speedRamp.test.ts「分割は前半の終わり = 後半の始まり」）。つなぎ目のカクつきが見える場合は、分割の計算ではなく、プレビューで次の動画の play() 開始が 0.1 秒ほど遅れる境界の問題（13-286 の背景）を疑う。書き出しは境界待機で揃えている。

### 13-298. 動画・画像 / BGM / ナレーションのセクションへファイルをドラッグ&ドロップして追加する

- **ファイル**: `src/utils/fileDrop.ts`, `src/hooks/useFileDropZone.ts`（`useFileDropZone` / `usePreventWindowFileDrop`）, `src/components/common/FileDropOverlay.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/BgmSection.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/sectionFileDrop.test.tsx`
- **要件**: セクション（閉じた見出しバーを含む）へファイルを落とすと追加できるようにする。動画・画像は動画/画像、BGM は音声＋音声付き動画、ナレーションは音声。
- **設計**:
  - **処理は「追加」ボタンと共通化**: `TurtleVideo` の input ハンドラから「ファイル配列を受け取る中核」を切り出した（`addLegacyBgmFile` / `addBgmClipFiles` / `addNarrationFiles`、動画・画像は既存の `processUploadedMediaFiles`）。input 版はこれを呼ぶ薄いラッパー。ドロップ専用の読み込み処理を別に作らない（ObjectURL 解放・メタデータタイムアウト・失敗件数トーストを二重管理しないため）。
  - **受付判定は `<input accept>` と同じ文字列**で行う（`matchesFileAccept`。`type/*`・MIME・`.拡張子`）。動画・画像は `MEDIA_UPLOAD_ACCEPT`、BGM は `getBgmUploadAccept()`、ナレーションは `getAudioUploadAccept()`。`File.type` が空になる拡張子（Windows の .opus / .flac / .mkv など）は拡張子表で補う。受け付けないファイルは除外し、件数をトーストで伝える。
  - **BGM の単一/複数**: section は `multiple: isMultiBgm`（iOS Safari の単一 BGM は先頭 1 件）。`handleDropBgmFiles` も `isIosSafari` で `addLegacyBgmFile` / `addBgmClipFiles` を振り分ける（ボタンの `onBgmUpload` / `onAddBgmClips` と同じ）。
  - **ロック中**は `dropEffect='none'` とオーバーレイ「ロック中のため追加できません」を出し、drop しても追加しない。
  - **表示**: `<section>` を `relative` にして `FileDropOverlay`（`pointer-events-none`）を重ねる。子要素の出入りで dragenter/dragleave が対で飛ぶため深さカウンタで管理し、window の drop/dragend でもリセットする。
  - **Files 以外は無視**: `dataTransfer.types` に `Files` が無いドラッグ（ページ内のテキスト・要素）には反応しない。
  - **セクション外へのドロップ対策**: ドロップ先以外へ落とすとブラウザがファイルを開いて編集画面から離脱する。`usePreventWindowFileDrop` が window で既定動作を止める（`dragover` は `defaultPrevented` でなければ `dropEffect='none'`、`drop` は常に preventDefault）。セクションの React ハンドラはルートで先に preventDefault 済みなので「コピー」表示は上書きされない。
- **注意**:
  - 新たにファイルを受け付ける UI（見えている `<input type="file">` や独自ドロップ領域）を作る場合、window ガードが Files の drop を preventDefault するため、**その要素自身で onDrop を処理する**こと（ネイティブ input へのドロップの既定動作には頼れない）。現状の file input はすべて `hidden`。
  - section 内からポータルで出したポップオーバー上でも React の合成イベントは section へバブルするので、そこへのドロップもそのセクションへの追加になる（許容）。
  - ドロップの props（`onDropMediaFiles` / `onDropBgmFiles` / `onDropNarrationFiles`）は任意。渡さなければドロップ先にならない（既存テストの描画を壊さない）。

### 13-299. 位置の移動（パン）: 開始位置→終了位置を表示時間全体で直線補間し、ズームと同時に使える

- **ファイル**: `src/utils/mediaPan.ts`（新規）, `src/types/index.ts`, `src/utils/indexedDB.ts`, `src/stores/mediaStore.ts`（`updatePanEndpoint` / `inheritPreviousPan` / `resetTransform('pan')` / 分割・続き）, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/utils/media.ts`（ポスターキー）, `src/flavors/standard/preview/androidPreviewCache.ts`, `src/utils/splitCompare.ts`, 両flavorの `preview/usePreviewEngine.ts`, `src/components/common/MiniPreview.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`（`mediaTransformPreviewKey`）, `src/constants/sectionHelp.ts`, `spec.md`, テスト `mediaPan.test.ts` / `clipPan.ui.test.tsx` / `overlayPreviewRefresh.test.tsx`（両実engine）/ `projectStoreSave.test.ts` / `useAutoSave.test.tsx`
- **要件**: ズームイン/アウトと同じ感覚で、開始位置と終了位置を指定するとその位置へ動く。ズームと組み合わせて「目的の位置へずらしながら拡大」したい。
- **契約（ズーム 13-264 と同じ考え方）**:
  - 開始位置 = 既存の `positionX/Y`（位置・サイズの横・縦と共通）。終了位置 = 任意の `panEndPositionX/Y`（px・保存座標）。**両方が有限値のときだけ移動**。欠けていれば固定（旧データ互換）。
  - `createMediaPanRangePatch` は開始＝終了（0.5px 未満差）なら終了を消して固定にする。固定中に開始を動かすと終了も追従、移動中は終了を保つ（ズームの `createMediaStartScalePatch` と同じ）。固定中に終了を触ると開始から動き始める（`createMediaPanEndpointPatch`）。
  - 進み方は `localTime / duration` の線形でズームと同一。同時に使うと同じ瞬間に始まり終わる。
- **描画**: 両flavorの `renderFrame` は `resolveMediaPosition(conf, zoomPreview?.scaleTime ?? localTime)`、standard のディゾルブ前クリップ／2画面表示の peer は `resolveMediaPosition(conf, overlapPeerLocalTime)`、ミニビューは `localTimeRef`。書き出しは同じプレビュー canvas を撮るので追加対応なし。カードのサムネイルは開始位置のまま（拡大率も開始倍率なので揃っている）。legacy `components/turtle-video/usePreviewEngine.ts` と `usePlayback.ts` は凍結のまま。
- **編集の流れ**: 移動欄の操作はズーム端点と同じく `pausePreviewBeforeEdit` を通し、`onPreviewZoomEndpoint(endpoint)` で先頭/末尾を停止プレビューする（確認ボタンはズーム欄のものを共用し、移動欄には重複して置かない）。アコーディオン名は「フェード・ズーム・移動」へ改名。
- **継承・分割**: 分割は分割時刻の補間位置を前半の終了・後半の開始へ。続きコピーは `createMediaPanHoldPatch`（終了位置で固定）。通常コピーは設定ごと複製。「前の素材の終了位置を引き継ぐ」は直前カードの終了位置で固定（ズームの引き継ぎとは独立）。
- **注意**:
  - `positionX/Y` を描画・判定で「その時刻の位置」として使わない。新しい描画経路を足すときは `resolveMediaPosition` を通す。
  - 変更検知キー（自動保存ハッシュ、ポスターキー、Android キャッシュキー、`mediaTransformPreviewKey`）に `panEndPositionX/Y` を含めた。新しいキーを作るときも含めること。
  - 2画面表示の「横位置の自動調整」は、移動を設定したカードを「触ったカード」とみなして調整しない（`hasUntouchedTransform`）。
  - 未検証: standard のディゾルブ前クリップ（peer）経路の移動は単体テストなし（コードは同じ関数を使う）。イージング（ゆっくり始まる等）は未対応で、ズームと同じ線形。

### 13-300. 停止中の描き直しは、末尾の前フレーム保持中でも黒から描く（移動の終了位置確認で絵が重なる）

- **ファイル**: `src/utils/previewCanvasClear.ts`（`redrawStoppedDrawableFrame`）, 両flavorの `preview/usePreviewEngine.ts`（`isActiveFrameDrawableNow`）, `src/test/previewCanvasClear.test.ts`, `src/test/overlayPreviewRefresh.test.tsx`
- **症状**: 動画カードで移動（13-299）の終了位置を変えると、プレビューの空いた側に画像の端が何重にも残り、ギザギザに重なって見えた。背面が黒にならない。
- **原因**: 終了の確認は `localTime = duration − 0.001` を描く。動画の末尾 0.2 秒は `shouldHoldVideoFrameAtClipEnd` が働き、再生中の黒点滅対策として `holdFrame = true` になる。`shouldClearPreviewCanvas` は holdFrame 中は黒クリアしない。一方、絵自体は描ける（`readyState≥2`・非シーク）ので新しい位置で描画される。結果として、前の位置の絵の上へ重ね描きになっていた。拡大の縮小でも同じ形で起き得たが、移動で目立った。画像は末尾 hold が無いので起きない。
- **対策**: `shouldClearPreviewCanvas` に任意入力 `redrawStoppedDrawableFrame` を追加した。停止中（`!_isExporting && !isActivePlaying && !isPlayingRef.current`）かつ表示中クリップの絵をこのフレームで描ける（動画は `hasFrame`、画像は `isImageReady`）なら、holdFrame より黒クリアを優先する。
- **維持したもの**: hold 系の抑止（Android プレビュー・書き出し直後）、描画対象なし、タイムライン終端の保持は従来どおり優先する。再生中・書き出し中の hold も変えない。シーク中など描けないときは従来どおり前フレームを保持する（黒点滅させない）。
- **回帰ガード**: 両実engineで、末尾付近で停止した動画（hold 発動状態）の終了確認中に移動の終了横位置を 3 回変え、本プレビュー canvas の動画描画の直前に毎回全面の黒クリアがあることを検証する。修正を外すと両flavorとも失敗する。注意: フェード用スナップショット canvas への複製 drawImage も呼ばれるので、本 canvas だけを数えること。

### 13-301. カード設定を「サイズ・位置・動き／フェード・ぼかし／音量・再生速度」へ再分類し、構図は1組のスライダーで開始・終了を編集する

- **ファイル**: `src/utils/mediaMotion.ts`（新規）, `src/components/media/ClipCompositionPanel.tsx`（新規）, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/mediaStore.ts`（`updateMotionPoint` / `setMotionEnd` / `inheritPreviousComposition` / `resetTransform('composition-default')`）, `src/utils/mediaZoom.ts`（リセット種別）, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, `spec.md`, テスト `clipMotion.ui.test.tsx`（`clipZoom.ui` / `clipPan.ui` を置き換え）/ `mediaMotion.test.ts` / `overlayPreviewRefresh.test.tsx` / `clipCardDisclosure.ui.test.tsx` / `clipsSectionPicker.test.tsx` / `sectionHelp(.Modal).test`
- **問題**: 「位置・サイズ・回転・ぼかし調整」と「フェード・ズーム・移動」に分かれ、拡大率＝ズーム開始、横・縦＝移動の開始が2か所に出ていた。構図スライダーが9本（サイズ・横・縦／ズーム開始・終了／移動の開始・終了×横縦）あり、行き来とカードの長さが問題。フェード（効果）とズーム（構図）が同じ欄、ぼかし（効果）が構図の欄に混在。
- **対策（UI だけ。保存形式・描画は不変）**:
  - 欄を「サイズ・位置・動き」「フェード・ぼかし」（ぼかし無しの iOS は「フェード」）「音量・再生速度」の順に並べ替え。
  - `ClipCompositionPanel`: スライダーはサイズ・横・縦の3本だけ。aria は従来どおり「拡大率」「横位置」「縦位置」。「動かさない」なら従来の `onUpdateScale`（`createMediaStartScalePatch` で固定なら両端連動）/`onUpdatePosition`（パン終了未設定なら追従）と `onPreviewScale`（13-272: 表示中カードは現在位置を保つ）。「動かす」なら `onUpdateMotionPoint(editPoint, patch)`（選んだ時点だけ。もう一方は保つ）と `onPreviewZoomEndpoint(editPoint)`（13-265 の端点停止プレビューを流用）。
  - 「動かす」状態は「実際に動いている（`isMediaMotionActive`）」か「利用者が押した」の UI 状態。押した直後は終了を選び、終了＝開始の間は案内を出す。「動かさない」は `setMotionEnd(null)`、直前の終了を UI 状態で覚えて再度「動かす」で戻す（カードを再マウントすると忘れる）。親の `zoomPreviewEndpoint` が来たら編集時点をそれに合わせる。
  - かんたん設定のズームイン／アウトは `setMotionEnd({...range.end, scale: start×1.2 or ÷1.2})`（従来の既定ズーム量と同じ）。「動かさない」からでも「動かす・終了」へ切り替える。
  - 引き継ぎは `inheritPreviousComposition`: 直前カードの最後の構図（`resolvePreviousComposition`）を、動いていれば開始へ（終了は保つ＝動きが続く）、固定なら全体へ。旧 `inheritPreviousZoom` / `inheritPreviousPan` はストアに残す（UI からは呼ばない）。
  - 黒帯除去は先頭、回転は一番下。黒帯除去は動かすときは選んだ時点のサイズに効く。
  - 旧 props（`onUpdateZoomDirection` / `onUpdateZoomAmount`）は @deprecated の任意 props として残し、渡しても使わない。`onUpdateZoomEndpoint` / `onInheritZoom` / `onUpdatePanEndpoint` / `onInheritPan` などの旧配線は削除。
- **ヘルプ**: 「サイズ・位置・動き」「フェード・ぼかし」の2項目に書き直し（ユースケース: 拡大だけ、動かす、かんたん設定、寄っていく例、引き継ぎ、分割・続き、リセット、回転）。iOS は回転・分割の説明を外し、2つ目を「フェード」にする。
- **注意**:
  - 動かすときのサイズ・位置編集は端点停止プレビューへ移る（13-272 の「現在位置を保つ」は動かさないときだけ）。選んだ時点の絵を見ながら編集するための意図的な仕様。
  - 「動かす」中に開始を変えると、終了は元の値のまま残る（固定から動きが生まれる）。動かさないときの両端連動（13-264）とは別経路なので混ぜないこと。
  - 新しく構図の UI を足すときは `mediaMotion.ts` を経由し、ズーム・移動の保存値を直接いじらない。

### 13-302. 「サイズ・位置・動き」のスライダー欄を詰める（位置は横・縦をまとめ、数値欄の幅をそろえる）

- **ファイル**: `src/components/media/ClipCompositionPanel.tsx`, `src/components/common/NumericSliderField.tsx` / `NumericStepperInput.tsx`（`inputWidthChars`）, `src/constants/sectionHelp.ts`, `src/test/clipMotion.ui.test.tsx`
- **要望**: 項目ごとの上下の間隔が広い（特に横・縦）。見出しの「サイズ: 100%」の値は数値欄と重複。サイズの数値欄だけ横・縦より幅が広い。
- **対策**:
  - 横・縦を「位置（右・上が＋）」の見出し1行にまとめ、各行は1文字ラベル「横」「縦」を数値欄の左に置く（見出しの行を1つ減らす）。サイズ行は同じ幅の見えないラベル（`SPACER_LABEL`）で数値欄の左端をそろえる。
  - 見出しから値を外す（値は数値欄だけ）。
  - リセットは「サイズ」「位置」の見出しの右端に1つずつ。位置は横・縦をまとめて戻す（動かすときは開始なら中央、終了なら開始と同じ）。＋ボタンの隣には置かない（連打中の押し間違い防止）。
  - リセットボタンは見た目 28px（`h-7 w-7 -my-1`）にして行の高さを伸ばさず、`after:-inset-2` の疑似要素で押せる範囲 44px 相当を保つ。見出しと欄の間は `gap-0.5`、欄どうしは `space-y-1.5`。
  - `NumericStepperInput` に `inputWidthChars` を追加（省略時は従来どおり min/max から自動）。サイズ（50〜600・0.1刻み＝自動だと5桁）を横・縦と同じ4桁幅にそろえる。
- **注意**: ラベルを数値欄の左に置くのは1文字の横・縦だけ。「サイズ」まで左に置くとスマホ幅（約300px）でスライダーが100px未満になり、細かい調整がしづらい。

### 13-303. 「動き」の見出しをサイズ・位置とそろえ、かんたん設定（ズームイン／アウト）を廃止する

- **ファイル**: `src/components/media/ClipCompositionPanel.tsx`, `src/utils/mediaMotion.ts`（`MEDIA_MOTION_QUICK_ZOOM_RATIO` 削除）, `src/constants/sectionHelp.ts`, `spec.md`, `src/test/clipMotion.ui.test.tsx`
- **問題**: 「動き」だけトグルの左に太字で置かれ、サイズ・位置の見出しと書き方が違って何の項目か分かりにくい。「動かさない」なのにズームイン／アウトのボタンが出て矛盾。動かすにすると「かんたん設定」と「開始／終了」が並んでごちゃつく。利用者は細かく調整するので、かんたん設定は使わない。
- **対策**: 見出しを「動き（ズーム・位置の移動）」としてサイズ・位置と同じ書き方（アイコン＋小さい灰色文字の行）にし、トグルはその下（`aria-labelledby` で見出しに紐付け）。かんたん設定（ズームイン＝終了を開始の120%、ズームアウト＝1/1.2）と「開始と同じにする」は削除し、「動かす」のときだけ「編集する時点（選んで、上のサイズ・位置を変更）」と開始→終了の要約を出す。止めるのは「動かさない」だけ。選択ボタンの高さはキャプションの割り付けボタンと同じ `py-1.5`（44px の `min-h-11` をやめる）。
- **注意**: ズームイン／アウトは「動かす」→「終了（末尾）」でサイズを変えて作る。ヘルプは例として説明する。13-301 のかんたん設定の記述は本節で置き換え。

### 13-304. 音量・再生速度・BGM・ナレーション・キャプション位置のスライダー欄を「サイズ・位置」と同じ作法にそろえる（CompactField）

- **ファイル**: `src/components/common/CompactField.tsx`（新規: `CompactFieldHeader` / `CompactMuteToggle` / `COMPACT_RESET_BUTTON_CLASS` / `COMPACT_AXIS_LABEL_CLASS` / `COMPACT_SPACER_LABEL`）, `src/components/media/ClipItem.tsx`（音量・再生速度・速度バッジ位置）, `src/components/media/ClipCompositionPanel.tsx`（定数を共通化）, `src/components/sections/BgmClipList.tsx` / `BgmSection.tsx` / `NarrationSection.tsx`（開始位置・音量）, `src/components/common/CaptionPositionField.tsx`（カスタム位置）, `src/test/compactAudioRows.ui.test.tsx`
- **問題**: 動画の「速度」が `NumericSliderField` の左ラベル（既定 `w-6`）に収まらず縦書きになっていた。音量の行は左にミュートボタンがあり、速度の数値欄と左端がそろわない。音量・開始位置のリセットが＋ボタンの右にあり、他の欄（見出しの右端）と違う。速度バッジの横・縦の間隔が広い。BGM・ナレーションも同じ形。
- **取り決め（新しい欄もこれに従う）**:
  - 見出し行 `CompactFieldHeader`: 左に「アイコン＋項目名（＋ミュート等 `titleExtra`）」、右に補足 `info` と小さなリセット。値は見出しに重ねない。リセットは＋の隣に置かない。
  - 行は数値欄から始める（左ラベルを置かない）。対になる横・縦だけ 1 文字ラベル `COMPACT_AXIS_LABEL_CLASS`。並べる欄は `inputWidthChars` で数値欄の幅をそろえる（音量・速度・速度バッジ位置は 3 桁、サイズ・位置は 4 桁）。
  - ミュートは見出しの項目名の隣の `CompactMuteToggle`（title は従来どおり「ミュート」／「ミュート解除」、文言は「ミュート」／「ミュート中」）。
  - 見出しと欄の間は `gap-0.5`。リセットは見た目 28px・押せる範囲 44px 相当（after 疑似要素）。
- **個別**: 動画の再生速度は見出し「再生速度」の右に「元 Xs → 表示 Ys」とリセット（等倍へ）。速度の値（◯倍）は見出しから外した（数値欄にある）。BGM・ナレーションの開始位置は見出し「開始位置: mm:ss」右に「長さ」とリセット（mm:ss は秒の数値欄と形式が違うので残す）。キャプションのカスタム位置は「横 (右+)」→「横」（向きは下の注記）。
- **対象外**: ロゴ（ウォーターマーク／エンドロール）の `NumericControl` は 1 行完結（ラベル列の隣にリセット、＋の隣ではない）の別デザインなので変更しない。
- **注意**: 既存テストは mute を `getByTitle('ミュート')`、開始位置リセットを aria-label「〜の開始位置を0秒にリセット」で探す。名前を変えないこと。

### 13-305. ミュートは見出しの右側へ、1 文字・2 文字ラベルは数値欄にくっつけない

- **ファイル**: `src/components/common/CompactField.tsx`, `src/components/common/NumericSliderField.tsx`, `src/components/media/ClipItem.tsx`, `src/components/media/CaptionItem.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/test/compactAudioRows.ui.test.tsx`
- **要望**: 13-304 で「音量」の隣に置いたミュートが見出しに近すぎて分かりにくい。速度バッジの「横」「縦」が数値欄にくっついて見える。
- **対策**:
  - ミュート（`CompactMuteToggle`）は `titleExtra` ではなく `info`（右寄せ・リセットの左）に置く。右側の並びは `gap-3` にしてリセットとの押し間違いを避ける。`titleExtra` にはボタンを置かない。
  - `COMPACT_AXIS_LABEL_CLASS` を `w-3` → `w-4`（文字幅 12px より広く、左右に余白）。サイズ・位置、速度バッジ位置、キャプションのカスタム位置にまとめて効く（サイズ行の空白ラベルも同じ幅）。
  - 同じ理由で、`NumericSliderField` の既定ラベル幅を `w-6` → `w-7`（動画トリムの「開始」「終了」）、キャプションの「開始:」「終了:」を `w-8` → `w-9`。

### 13-306. ミュートは従来どおり数値欄の左のアイコンボタンへ戻す（音量だけの例外）。再生速度は他の欄と同じ形

- **ファイル**: `src/components/common/CompactField.tsx`（`CompactMuteToggle` をアイコンだけの h-9 w-9 / md:h-8 md:w-8 ボタンへ、`COMPACT_ROW_ICON_CLASS`）, `src/components/media/ClipItem.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/test/compactAudioRows.ui.test.tsx`
- **経緯**: 13-304 でミュートを見出しの項目名の隣、13-305 で見出しの右側へ移したが、どちらも違和感が強いという判断。従来の「数値欄（%）の左にアイコンだけ・ミュート中は赤」に戻した（13-305 のミュート位置の記述は本節で置き換え）。
- **形**:
  - 音量: 見出し「音量 …… ↺」（見出しにスピーカーアイコンは付けない＝ボタンと重複）→ 行 `[ミュート][数値欄]%[スライダー][−][+]`。title は「ミュート」／「ミュート解除」。
  - 再生速度: 見出し「⏱ 再生速度 …… 元→表示 ↺」→ 行は数値欄から始める（サイズ・ぼかし等と同じ）。音量の数値欄と左端・幅を合わせる必要はない（利用者確認済み）。
- **注意**: ミュートを見出しへ移す案は2回不評だったので再提案しない。リセットは引き続き見出しの右端（＋の隣に置かない）。

### 13-307. サイズのスライダーを 50〜200% で細かく動かせる目盛りにし、サイズ・位置の数値欄を 5 文字幅にする

- **ファイル**: `src/utils/mediaZoom.ts`（`MEDIA_SIZE_SLIDER_STOPS`）, `src/components/media/ClipCompositionPanel.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipMotion.ui.test.tsx`, `src/test/overlayPreviewRefresh.test.tsx`
- **問題**: 50〜600% を等分したスライダーでは、よく使う 50〜200% がバーの 27% しかなく、1px あたり約 3% 動いて粗い。数値欄（4 文字幅）では「157.4」の末尾が切れる。
- **対策（新機能は足さず、バーの中だけで対応）**: 既存の `sliderStops` を使い、50〜200% は 0.5% 刻み・200〜300% は 1% 刻み・300〜600% は 5% 刻みの目盛りにした（50〜200% がバーの約 65%）。数値欄と −/+（2.5%）は従来どおり 0.1% 単位。黒帯除去の 102.5% は目盛りに含む。サイズと横・縦の数値欄は `inputWidthChars=5` にそろえた。
- **注意**: 目盛り付きスライダーの値は「目盛り番号」。テストでスライダーを直接動かすときは `MEDIA_SIZE_SLIDER_STOPS.indexOf(%)` を渡す（目盛りに無い値は数値欄から入れる）。表示中の値が目盛りの間（例 157.4）でも、つまみは最寄りの目盛りに置かれ、値は変えない。

### 13-308. 横・縦の 2 行の行間を 6px にする（数値欄が上下でくっつく）

- **ファイル**: `src/components/common/CompactField.tsx`（`COMPACT_AXIS_SECOND_ROW_CLASS = 'mt-1'`）, `src/components/media/ClipCompositionPanel.tsx`, `src/components/media/ClipItem.tsx`（速度バッジ）, `src/components/common/CaptionPositionField.tsx`, テスト `clipMotion.ui` / `compactAudioRows.ui`
- **問題**: 13-302 で横・縦を `gap-0.5`（2px）で続けたため、高さ 36px の数値欄どうしが上下でほぼ接して見えた。速度バッジの横・縦も同じ。
- **対策**: 見出しと 1 行目の間（2px）は変えず、2 行目（縦）だけに `mt-1` を足して行間 6px にする。横・縦を並べる欄はこの定数を使う。

### 13-309. 色合い（手動調整・前の素材に色を合わせる MKL 色転写）を WebGL で掛ける【standard 限定】

- **ファイル**: `src/utils/mediaColor.ts`（正規化・色の式の CPU 版・変更検知キー）, `src/utils/colorMatch.ts`（RGB 統計・3×3 固有分解・MKL）, `src/utils/mediaColorRenderer.ts`（共有 WebGL キャンバスのシェーダ）, `src/utils/mediaColorSampler.ts`（最初／最後のコマの読み取り・補正の計算）, `src/components/media/ClipColorPanel.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/common/MiniPreview.tsx`, `src/app/appFlavorUi.ts`（`supportsMediaColor`）, テスト `mediaColor` / `clipColor.ui` / `mediaStore` / `projectStoreSave`
- **要求**: 続けてつないだ動画（A の最後のコマから B を生成など）の色合いの微妙な差を、AI を使わずにそろえたい。明るさ・彩度などの基本調整も欲しい。
- **自動合わせ（MKL）**: 前のクリップの最後のコマ（trimEnd − 1/30 秒）と、このクリップの最初のコマ（trimStart + 1/60 秒）を長辺 192px で読み、RGB の平均・共分散から `T = Σs^-1/2 (Σs^1/2 Σt Σs^1/2)^1/2 Σs^-1/2`、`o = μt − T μs` を求める（Pitié & Kokaram 2007）。Reinhard（チャンネル別の平均・標準偏差）より相関まで合い、色を動かしすぎない。保存は `colorMatch {matrix(行優先9), offset(3), strength 0〜100}`。
  - 安全策: 共分散に 1e-4 の正則化、T の固有値を 0.4〜2.5 に制限、単色（分散和 < 2e-5）は平均だけ、alpha < 128 の画素は集計しない。
  - 前のクリップの色設定は CPU 版で掛けてから基準にする（A→B→C の連鎖でつなぎ目ごとにそろう）。合わせると手動調整は 0 に戻す（`applyColorMatch`）。
  - 読み取りは一時 video を 1 本ずつ作り、`finally` で `removeAttribute('src')`＋`load()`＋DOM から外す（プレビューの共有 video・背景撮影と競合させない、Android の同時デコード数を増やさない）。計算中に並びが変わったら結果を捨てる。
- **色の式**（sRGB 0〜1、この順。シェーダと `applyMediaColorGradeToRgb` で同一）: 自動補正 `mix(c, clamp(M c + o), s)` → 色温度・色かぶりのゲイン（輝度で正規化）→ 明るさ（ガンマ `2^(−v/100)`）→ コントラスト（50% 軸 `2^(v/100)` 倍）→ 彩度（輝度と `1+v/100` で混合）。
- **描画**: `prepareColorGradedSource(source, w, h, resolveMediaColorGrade(item))` が共有 WebGL キャンバス（`preserveDrawingBuffer`・素材解像度・長辺 3840 上限）を返す。何も変えない設定は null → 素材をそのまま返し GPU を使わない。適用箇所: renderFrame の通常描画（止めたコマの控え含む）・ディゾルブ前クリップ／2 画面の相手（peer）・プレビュー末尾の freezeFrame・ミニプレビュー。ぼかしは色の後（画像のぼかし縮小元に色済みキャンバスを渡す）。
- **注意**:
  - 戻り値のキャンバスは**次の呼び出しで上書き**される。作ったら他の素材の prepare を挟まず直後に drawImage すること（今の 3 箇所はすべてそうなっている）。
  - 毎フレーム `gl.getError()` を呼ばない（GPU 同期待ちになる）。コンテキスト喪失時は次の呼び出しで作り直し、初期化できない環境では色を掛けずに描く（`console.warn` は 1 回）。jsdom のテストでは WebGL が無いので素材がそのまま返る。
  - GLSL の `mat3` は列優先。保存値（行優先）は転置して `uniformMatrix3fv` に渡す。GPU と CPU 版の一致はヘッドレス Chrome（SwiftShader）で最大差 1/255 を確認済み。式を変えるときは両方を同時に変える。
  - 変更検知: `buildMediaColorKey()` を自動保存ハッシュ・自動ポスター・Android プレビューキャッシュ・`mediaTransformPreviewKey`（停止中の再描画）に含めている。新しい色項目を足したらキーにも足す。
  - apple-safari のエンジンには入れていない（standard で付けた色は iPhone / iPad では反映されない。MiniPreview だけは共通部品なので色が付く）。

### 13-310. 色合い欄を一番下へ移し、次の素材にも合わせられるようにする。スライダーの溝をカラーバーにする

- **ファイル**: `src/components/media/ClipColorPanel.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`（`handleMatchMediaColor(id, direction)`）, `src/utils/mediaColorSampler.ts`（`computeClipColorMatchToNeighbor` / `resolveColorMatchEdges`）, `src/index.css`（`.color-grade-slider` / `--*`）, `src/constants/sectionHelp.ts`, テスト `clipColor.ui` / `mediaColor`
- **要望**: 2 枚目の色の方が良いときに 1 枚目を 2 枚目へ合わせたい。色合いは使う頻度が低いので音量・速度より下へ。項目の縦の間隔を詰めたい。両端の小さな説明文字は読めないので、色の帯で表したい。
- **対策**:
  - 「↑ 前の素材に合わせる」「↓ 次の素材に合わせる」を横に並べる。前＝(前の end, 自分の start)、次＝(次の start, 自分の end) のコマを比べ、補正は押したカードにだけ入る。ClipsSection は `i > 0` / `i < length - 1` で各ハンドラを渡す。計算後は「同じ向きの隣が同じ id か」を確かめ、並びが変わっていたら捨てる。
  - 欄の順を「サイズ・位置・動き → フェード・ぼかし → 音量・再生速度 → 色合い」にする（画像カードは音量欄が無いのでフェードの次）。
  - スライダーの溝を CSS 変数 `--color-grade-track` のグラデーションにする（スマホ用カラーピッカー `.mobile-color-picker-slider` と同じ作り）。溝 10px・つまみ 18px（白・濃い縁）。`input[type=range].color-grade-slider::...` は画面幅ごとの拡大ルールより詳細度が高いので幅によらず同じ。入力要素は `h-5 bg-transparent`。コントラストは上下半分の明暗差が右ほど広がる 2 層、彩度は虹色の上に左ほど濃い灰色を重ねる 2 層。どのバーも中央＝無調整。
  - 両端の説明文字の行を削除し、見出しとスライダーの間の余白を 0、項目間を `space-y-1` にした（1 項目あたり約 20px 短い）。
- **注意**: 同じつなぎ目で両方のカードから合わせ合うと打ち消し合う（後から押した側が、すでに合わせた相手の見た目に合わせるため）。どちらか一方で合わせる、とヘルプで案内している。相手のカードの色を後で変えても、合わせ済みの補正は自動では取り直さない。

### 13-311. 自動で合わせた色補正をスライダーの値へ分解し、表しきれない残りだけを行列で持つ

- **ファイル**: `src/utils/colorMatchDecompose.ts`（新規）, `src/utils/mediaColorSampler.ts`（`computeColorMatchFromPixels` が `{ match: 残り | null, adjust }` を返す）, `src/stores/mediaStore.ts`（`applyColorMatch(id, match, adjust)`）, `src/components/TurtleVideo.tsx`, `src/components/media/ClipColorPanel.tsx`, テスト `mediaColor` / `mediaStore` / `clipColor.ui`
- **要望**: 自動で合わせた結果をカラーバー（スライダー）の位置として見せ、そこから手で詰めたい。
- **方式**: MKL の T を合わせる側の画素に掛けた色 d を目標に、(1) 5 項目の整数値を座標降下（刻み 32→1）で探して P(c)≈d、(2) e=P⁻¹(d) への c→e の 3×4 リッジ回帰で残り R を求め、P(R(c))≈d。(3) R の改善が RMS 1/255 未満なら R は付けない。描画順は従来どおり colorMatch（R）→ colorAdjust（P）なので保存形式・シェーダは不変。
- **UI**: 合わせるとスライダーが結果の値になる（今の手動値は置き換え）。R があるときだけ、スライダーの下に「細かな色ずれの補正」（0〜100%・くるくるで外す・説明 1 行）を出す（旧「自動補正の強さ」）。
- **注意**:
  - P の逆変換は clamp で失われた分を戻せない（白飛び・黒つぶれの画素）。回帰はそれも含めた最小二乗なので、R はあくまで近似。
  - 計算量は画素 1500 × 評価 最大 ~1200 回（数百 ms 以内）。画素数・刻みを増やすときは UI の待ち時間に注意。
  - 実アプリ確認（青く暗くずらした画像）: 明るさ 14・コントラスト 30・彩度 8・色温度 98・色かぶり −6 ＋残りの補正で、平均色 (108,146,179)→(129,158,159)（基準 129,158,160）。

### 13-312. 自動合わせを手動調整の下へ移し、向いている場面の注意書きと「合わせる前に戻す」を付ける

- **ファイル**: `src/components/media/ClipColorPanel.tsx`（`ColorSnapshot` / `onRestore`）, `src/components/media/ClipItem.tsx`（`onRestoreColor`）, `src/components/sections/ClipsSection.tsx`（`onRestoreMediaColor`）, `src/components/TurtleVideo.tsx`（`handleMatchMediaColor` が `Promise<boolean>`、`handleRestoreMediaColor`）, `src/constants/sectionHelp.ts`, テスト `clipColor.ui`
- **問題**: 場面の違う素材（泡だらけの部屋 → ふつうの部屋）で合わせると、MKL は分布の違い（白い泡が多い＝明るく低彩度）をそのまま色の差として移すため、明るさ +50・彩度 −43 のように白黒に近い色合いになった。欄の先頭にボタンがあると最初に押されやすい。
- **対策**:
  - 並びを「手動スライダー → 細かな色ずれの補正 → 隣の素材に自動で合わせる（注意書き・前／次）→ すべて元に戻す」にした。注意書きは橙の枠で「同じ場面の続き向け／場面が違うと色が大きく変わる」。
  - 合わせる直前の `{ adjust, match }` をパネルの state に控え、ハンドラが `true` を返したときだけ「合わせる前に戻す」を出す。押すと `applyColorMatch(id, match, adjust)` で戻す。合わせ直しても最初の控えを保つ。戻す・全リセット・欄を閉じる（パネルのアンマウント）で消える。保存はしない。
- **注意**: ハンドラは結果を入れたときだけ `true` を返す（失敗・並び替えでの取り消しは `false`）。戻す先は控えた時点の値なので、合わせた後に手で動かした分も戻る（「合わせる前」の意味どおり）。

### 13-313. 色合いスライダーの溝の先端に反対側の端の色が出る（グラデーションが縁で繰り返される）

- **ファイル**: `src/index.css`（`.color-grade-slider` の `::-webkit-slider-runnable-track` / `::-moz-range-track`）
- **問題**: 溝の左の先端に右端の色（彩度なら赤紫、色温度ならオレンジ）、右の先端に左端の色が細く出ていた。
- **原因**: 溝に 1px の縁を付けている。背景は既定で padding-box 基準に描かれ border-box まで塗られるため、縁の 1px ではグラデーションが繰り返され、反対側の端の色が回り込む。
- **対策**: 溝に `background-origin: border-box` を足し、縁まで含めた大きさでグラデーションを 1 回だけ描く。バーの配色は変えない。
- **注意**: 縁付きの要素にグラデーション背景を付けるときは `background-origin: border-box`（または縁を無くす）。なお一度、真ん中の色をそろえる・彩度を縞にする変更をしたが、要望（先端の色）と違い見た目も悪化したため元の配色に戻した。

### 13-314. 先頭付近で停止中に見た目を調整すると、背景撮影の戻しシーク中に黒が一瞬挟まる

- **ファイル**: `src/components/TurtleVideo.tsx`（`isDisplayVideoSeekingWhileStopped`・`restorePreviewAfterCapture`・キャプション/ロゴ/見た目変更時の再描画 effect）
- **問題**: プレビューを 0:00 付近で止めたまま、先頭カードの色合い・ぼかし等のスライダーを動かすと、プレビューに黒い画面が 1〜2 フレームずつ挟まる（色合い追加で目立ったが、ぼかしでも同じく再現＝既存不具合）。
- **原因**（ヘッドレス Chrome で `fillRect` を横取りして特定）:
  1. 先頭カードの見た目が変わると、自動ポスター／タイトルミニビューの背景撮影が共有 video を撮影時刻へ動かす（スライダー変更のたびに effect の片付けも走る）。
  2. 片付けの `restorePreviewAfterCapture` が video を表示位置へ戻すシークを始めた**直後に** `renderFrame` していた。見た目変更の再描画 effect も同様に、シーク中に描いていた。
  3. engine は停止中 `time <= 0.05` を強制黒クリアする（終端フレーム残像対策・変えない）。シーク中の video は描けないため、seeked で描き直されるまで黒が見えた。
- **対策**: 停止中に表示位置の video がシーク中なら、`restorePreviewAfterCapture` と見た目変更の再描画 effect は描かない。画面には直前の絵が残り、シーク完了の seeked（`handlePreviewMediaSeeked` → `handleSeeked`）が最新の設定で描き直す。engine の先頭黒クリアは変更しない。
- **確認**: 0:00 で停止・動画クリップ・明るさ 0→60（途中 350ms の止まり 6 回）／ぼかし 0→30 で、黒フレームが 2 → 0。止めた後の絵は最終値（平均輝度 92）で、背景撮影完了後も正しい色。
- **注意**: 停止中の「描き直し要求」を足すときは、表示 video がシーク中かを先に確認する（`isDisplayVideoSeekingWhileStopped`）。描かずに待っても seeked で必ず描き直される。背景撮影の hold 中に seeked が来た場合は無視されるが、その撮影の後片付けで再度戻す／描くので最終的に最新になる。

### 13-315. 全体設定の「色合い 一括設定」（個別色合いへの重ね掛け＋雰囲気プリセット＋強さ連動）【standard 限定】

- **ファイル**: `src/types/index.ts`, `src/utils/mediaColor.ts`, `src/utils/mediaColorRenderer.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/modals/SaveLoadModal.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/common/MiniPreview.tsx`, `src/components/sections/ClipColorSettingsPanel.tsx`（新規）, `src/components/media/ClipColorPanel.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/TurtleVideo.tsx`, `src/utils/media.ts`, `src/constants/sectionHelp.ts`, テスト `mediaColor` / `mediaStore` / `projectStoreSave` / `clipColor.ui`
- **要件**: 各素材の個別色合い補正（暗さ補正や隣の素材合わせ）を壊さずに、作品全体を青み・緑み・ダーク・モノクロ等の雰囲気へ一括で染めたい。ワンクリックの雰囲気プリセット＋強さ調整で 5 本スライダーへ連動反映し、そこから微調整できるようにする。
- **重ね掛けアーキテクチャ**:
  - `ResolvedMediaColorGrade` に 2 段目 `overlay: ResolvedMediaColorAdjustParams | null` を追加し、`resolveMediaColorGrade(item, globalAdjust)` が「個別 → 全体」の 2 段変換を構築する（個別未設定で全体のみ有効なときは 1 段目だけで完結）。
  - WebGL シェーダ（`mediaColorRenderer.ts`）は `uHasOverlay` により 1 パスのまま 2 段目を実行（`applyMediaColorGradeToRgb` と同一式）。`usePreviewEngine.ts`（通常・末尾静止・ディゾルブ/2画面相手）と `MiniPreview.tsx` の全 4 箇所へ接続し、字幕・タイトル・透かしには掛けない。
  - 「隣の素材に自動で合わせる」は個別土台のみを対象とするため、後から全体の雰囲気を変えてもつなぎ目がズレない。
- **プリセット＆強さ連動**: 先頭に「ナチュラル（元の色・補正なし）」ボタン（押すと `resetBulkColor`）を置き、その下に `MEDIA_COLOR_PRESETS`（9種：クール / シネマ / ウォーム / 明るい / ダーク / くっきり / レトロ / モノクロ / タートル）を 3 列×3 段で配置。`scaleMediaColorAdjust(base, strength)`（0〜150%）で強さを連動。ストアには永続対象の `bulkColorEnabled` / `bulkColorAdjust` に加え、実行時 UI 状態として `bulkColorPresetId` / `bulkColorPresetStrength` を保持。一時オフ（`bulkColorEnabled=false`）時はプリセット選択ハイライトと強さバーを隠して違和感なく見比べられる。強さ変更で 5 本スライダーが連動し、5 本スライダーの手動操作で `bulkColorPresetId = null` へ移行して微調整を継続できる。
- **注意**:
  - `apple-safari` では `uiCapabilities.supportsMediaColor` が `false` のため UI・ヘルプとも非表示。
  - 自動保存（`useAutoSave.ts`）・停止中再描画（`mediaTransformPreviewKey`）・自動ポスター／タイトルミニビュー（`buildAutoProjectPosterContentKey`）・全クリア（`handleClearAll`）のすべてへ全体色合いキーを含めている。

### 13-316. 出力アスペクト比「素材に合わせる（auto）」と異比率クリップの「画面いっぱいに合わせる（切り抜き）」【standard 限定】

- **ファイル**: `src/stores/canvasStore.ts`, `src/utils/splitCompare.ts`, `src/utils/indexedDB.ts`, `src/stores/mediaStore.ts`, `src/stores/projectStore.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/components/common/MiniPreview.tsx`, `src/components/common/ClipThumbnail.tsx`, `src/components/media/ClipCompositionPanel.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/components/modals/SettingsModal.tsx`, `src/constants/sectionHelp.ts`, `src/components/modals/SectionHelpModal.tsx`, テスト `canvasStore` / `projectStoreSave` / `autoAspectRatio.ui`
- **要件**: 正方形（1:1）や 4:3・3:4・21:9 などのオリジナル比率の動画をそのままプレビュー・書き出ししたい。また、異比率が混在したときに勝手に切り抜かれず全体表示しつつ、ワンクリックで黒帯なし切り抜きへ切り替えたい。
- **設計**:
  - `AspectRatio` を `'landscape' | 'portrait' | 'auto'` へ拡張。`resolveCanvasReferenceDimensions(items, aspectRatio)` は `auto` 時に動画・画像の両方（90°/270°回転反映）を対象とし、正方形（±5%）より長方形を優先・長方形は先頭を採用、すべて正方形なら先頭正方形。
  - `computeCanvasSizeFromSource` / `resolveExportCanvasSize` の `auto` 分岐は、比率を `9:16〜21:9` へクランプし、H.264 Level 4.2 上限を守るため「長辺最大 1920・短辺最大 1080」（HD/プレビューは 1280/720）・偶数丸めへ収める（1:1→1080×1080）。
  - 初期フィット方式を `resolveMediaFitMode(aspectRatio)` に単一ソース化（`portrait` のみ `cover`、`landscape`/`auto` は `contain`）し、本プレビュー・書き出し・ミニプレビュー・サムネイルの 4 箇所を統一。
  - `usePreviewEngine.ts` の `handleMediaElementLoaded` で `IMG` 要素も `setMediaSourceDimensions` を呼び、画像のみのプロジェクトでも比率決定と切り抜き計算が効くようにした。
  - `ClipCompositionPanel` に `computeMediaCoverFillScale()` による「画面いっぱいに合わせる（切り抜き）」ボタンを追加（比率差 3% 超かつ `contain` 時のみ表示、`scale` のみを更新するため保存形式・動き機能と完全互換）。
- **注意**: `auto` モードで素材構成により比率が変わったときも自動ポスターが再取得されるよう、`TurtleVideo.tsx` は `posterAspectKey = auto:${canvasWidth}x${canvasHeight}` をキーに使う。

### 13-317. AI ナレーション原稿生成モデルを無料枠ありの現行安定版（Gemini 3.5 Flash-Lite / 3.8 Flash / 3.1 Flash-Lite）へ更新

- **ファイル**: `src/constants/index.ts`, `src/components/TurtleVideo.tsx`, `src/hooks/useAiNarration.ts`
- **問題**: 原稿生成モデルのフォールバック `gemini-2.0-flash` / `gemini-1.5-flash` が既に提供終了し、メインの `gemini-2.5-flash` も非推奨（2026年12月1日から `gemini-3.5-flash-lite` へ自動転送）となっていた。また Gemini 3.x 系で思考パート（`part.thought === true`）が返った場合に原稿テキストへ混入する恐れがあった。
- **対策**:
  - `GEMINI_SCRIPT_MODEL` を `gemini-3.5-flash-lite`、`GEMINI_SCRIPT_FALLBACK_MODELS` を `['gemini-3.8-flash', 'gemini-3.1-flash-lite']` へ更新（いずれも Google AI Studio 公式料金表で Free Tier 無料枠あり・安定版）。
  - レスポンスの `parts` 読み取り時に `!part.thought` で思考パートを除外する防御を追加。
  - TTS の既定（`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`）は既に最新かつ無料枠あり・廃止予定なしのため据え置き。
- **注意**: 今後モデルを更新する際も、Free Tier（無料枠）の有無を公式料金ドキュメント（`ai.google.dev/gemini-api/docs/pricing`）で確認してから選定する。
- **続き**: 13-351 で既定を `gemini-helium`、予備を `['gemini-3.8-flash', 'gemini-3.5-flash-lite']` に更新した（2027-05-07 終了予定の `gemini-3.1-flash-lite` は外した）。

### 13-318. 終了予定の `gemini-2.5-flash-preview-tts`（従来方式 `legacy`）を削除し Gemini 3.8 TTS へ一本化

- **ファイル**: `src/types/index.ts`, `src/constants/index.ts`, `src/utils/gemini38Tts.ts`, `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/hooks/useAiNarration.ts`, `src/stores/uiStore.ts`, `src/stores/projectStore.ts`, `src/hooks/useAutoSave.ts`, `src/constants/sectionHelp.ts`, テスト `aiModalTtsEngine` / `modalBackdropBehavior` / `uiStore`
- **問題**: `gemini-2.5-flash-preview-tts` が 2026年12月18日に提供終了予定のため、UI に従来方式を残すと終了後にエラーになる。
- **対策**:
  - `NarrationTtsEngine` を `'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts'` の 2 択へ整理し、`GEMINI_TTS_MODEL` 定数および `AiModal` / `TurtleVideo` / `useAiNarration` の 2.5 TTS 経路を削除。
  - `normalizeNarrationTtsEngine()` を追加し、旧保存データや既存クリップに `'legacy'` / `undefined` が入っていても読込・編集・生成時に自動で `'gemini-3.8-flash-tts'` へ移行する（後方互換維持）。
- **注意**: 過去の保存プロジェクトにある `aiTtsEngine: 'legacy'` は読込時に `normalizeNarrationTtsEngine()` で自動変換される。

### 13-319. アスペクト比変更（16:9 / 9:16 / 正方形・特殊比）時の短辺基準スケーリング統一（取り残し解消）

- **ファイル**: `src/components/sections/CaptionSection.tsx`, `src/components/modals/CaptionSettingsModal.tsx`, `src/utils/watermarkOverlay.ts`, `src/utils/canvas.ts`, テスト `captionStyle` / `mediaBlur` / `watermarkOverlay`
- **背景**: キャプション・動画タイトル本体の描画は既に短辺基準（`resolveCaptionLayoutScale = Math.max(0.1, min(w, h) / 1080)`）で統一済みだったが、以下の 3 箇所に旧来の高さ基準・長辺基準が残っていた。
- **対策**:
  - `CaptionSection.tsx` / `CaptionSettingsModal.tsx` のプリセット位置→カスタム位置変換（`resolvePresetCustomPercent` 等）を `canvasHeight / 1080` から `resolveCaptionLayoutScale(canvasWidth, canvasHeight)` へ統一。
  - `watermarkOverlay.ts` の `resolveLogoFeatherPixels` を `canvasHeight / 1080` から短辺基準 `Math.min(canvasWidth, canvasHeight) / 1080` へ変更し、ロゴ本体サイズ（`resolveLogoLayoutScale`）と縦画面・正方形でのぼかし比率を一致させた（引数省略時の後方互換あり）。
  - `canvas.ts` の `resolveMediaBlurPixels` を `Math.min(longSide / 1920, shortSide / 1080)` から短辺基準 `shortSide / 1080` へ変更し、正方形（1080×1080）や 4:3（1440×1080）でメディアぼかしが約半分〜75% に弱まる問題を解消。
- **注意**: 今後アスペクト比や解像度に連動する UI・描画ピクセル計算（文字・余白・ぼかし・ロゴ・縁幅）を追加する際は、必ず短辺基準（`Math.min(canvasWidth, canvasHeight)`）を使い、高さ単独や長辺比率を混ぜない。

### 13-320. ナレーションの「現在位置で分割」（Android/PC standard 限定）

- **ファイル**: `src/stores/audioStore.ts`, `src/components/sections/NarrationSection.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, テスト `audioStore.test.ts` / `narrationSplit.ui.test.tsx` / `sectionHelp.test.ts`
- **要件**: 動画の「現在位置で分割」と同じ要領で、ナレーションをプレビューの現在位置で前半（そこまで）と後半（そこから先）に分割し、後半の開始位置をずらすなどの調整を簡単に行いたい。
- **設計**:
  - `resolveNarrationSplitSourceTime(clip, timelineTime)` で、タイムライン時刻から音源内時刻 `trimStart + (timelineTime - startTime)` を求め、両側に最小再生尺 `MIN_AUDIO_CLIP_DURATION_SEC`（0.05 秒）が残るかつ `clip.file instanceof File` の場合のみ分割を許可。
  - `audioStore.splitNarration(id, timelineTime)` は前半の `trimEnd` を分割点に更新し、後半を元クリップの直後（`index + 1`）へ挿入（`startTime = 分割時のタイムライン時刻`・`trimStart = 分割点`・元の `trimEnd` を維持）。
  - 後半クリップには `URL.createObjectURL(source.file)` で独立した URL を発行し、`source.blobUrl` がある場合も新しい URL へ差し替えることで、前半削除時の `revokeObjectUrl` 巻き添えを防止（`duplicateNarration` も同様に安全化）。
  - 既存の `NarrationClip` フィールド（`startTime` / `trimStart` / `trimEnd`）のみで構成されるため、保存・復元・自動保存・再生・書き出しスキーマは完全互換。
  - UI は動画分割・簡単コピーと同様に `standard` フレーバー限定で「プレビュー位置を反映（開始／終了）」直下に配置し、操作時は `pausePreviewBeforeEdit('split-narration')` を経由。
- **注意**: ナレーションの分割・複製では `blobUrl` を元の参照のままスプレッドコピーしないこと（削除時の `revokeObjectUrl` で他方の保存・シリアライズが壊れる）。

### 13-321. AIナレーションスタジオ刷新（PC 2カラム / スマホ 2タブ / 代表＆よく使う声 / 瞬間タグ / 英語 style 最適化）

- **ファイル**: `src/components/modals/AiModal.tsx`, `src/utils/gemini38Tts.ts`, `src/utils/narrationDelivery.ts`, `src/utils/aiVoiceRecents.ts`（新規）, `src/constants/sectionHelp.ts`, テスト `aiModalTtsEngine.test.tsx` / `gemini38Tts.test.ts` / `narrationDelivery.test.ts`
- **課題**: 旧モーダルは全項目が縦 1 列に常時展開され、スマホで約 3 画面分の縦長＋声一覧の二重スクロールが発生していた。また「声の雰囲気」と「演出チップ」が重複し、日本語の演出指示が英語 `speech_metadata.style` へ混在送信されたり、全体速度と部分アクセントの速度が矛盾送信されて効きにくくなるケースがあった。
- **対策**:
  - **レイアウト刷新**: PC（`md:`）は上端基準（`md:items-start md:pt-8 md:pb-6`）かつ `max-w-5xl` で丸番号付き枠（`1 原稿・部分演出` → `2 声・話し方`）の左右 2 カラム＋本体セクション相当の文字サイズ（`text-xs md:text-sm` 中心）で上下余白を詰めて 1 画面へ収め、声探しサブビュー中は画面縦いっぱいの固定高（`md:h-[min(calc(100vh-3.5rem),1100px)]`）にして広々見渡せつつタブ・フィルタ切替時の上下ガタつきを防止。スマホは 2 タブ＋下部固定の作成フッターへ整理し、二重スクロールを廃止。
  - **代表ボイス＆よく使う声・探索整理**: `aiVoiceRecents.ts` に調子の異なる男女各 4 パターン（女: Zephyr/Leda/Kore/Achernar、男: Puck/Charon/Enceladus/Algenib）と `localStorage` ベースの使用履歴（最大 4 件常時表示・切替前の声も `ensureAiVoiceInHistory()` で保護して誤選択時にワンタップ復帰可能）を追加。「もっと別の声を探す」サブビューでは基本 30 声に雰囲気タグ 5 択、追加音声に日本語用途タグ 6 択＋年代タグ 5 択（`〜20代`〜`60代〜`、詳細プルダウンは折りたたみ）＋ `formatCompactExtraVoiceCard()` による重複・英語原文ノイズ除去の清潔な 2 行カードを導入し、選択後は自動でメインへ戻る（基本ボイスの二重英語表記も解消）。
  - **瞬間タグのワンタップ挿入＆スクロール維持**: `narrationDelivery.ts` に定番 4 種（`【少し間】`/`【長めの間】`/`【ため息】`/`【笑い】`）＋「その他」トグルで直下へインライン展開する追加 14 種（`【ひと呼吸】`/`【ハッと驚く】`/`【ホッと一息】`/`【くすっと笑い】`/`【咳払い】`/`【えへん】` 等）を追加。範囲マーカー `《…》` と記号を分け、TTS 送信時に公式の `<short pause>`/`<gasp>`/`<chuckle>`/`<cough>` 等へ変換、キャプション生成時の `stripDeliveryMarkers` では全公式タグを自動除去する。部分アクセント・瞬間タグ適用時は `useLayoutEffect` で `scrollTop` とカーソルを復元（`focus({ preventScroll: true })`）し、長文先頭での編集時に最下部へ飛ばないよう防止。
  - **話し方プロンプト改善**: `gemini38Tts.ts` で性格の被らない雰囲気 9 種（自然・明るく元気・温かく親しみ・ニュース解説・熱血盛り上げ・重厚シリアス・楽しくコミカル・切なくしんみり・静かささやき）を排他統合し、`normalizeGemini38StyleDetail()` で日本語演出を簡潔な英語 `speech_metadata.style` へ変換。部分アクセントが `fast`/`slow` や `whispers`/`shouting` の区間では全体側の相反指示を自動除外する。
- **注意**: `AiModal` は `textarea` 起点の下スワイプ無効・上端シート下スワイプ閉じ・領域外クリック閉じなし・`popstate` 多重モーダル保護をすべて維持する。

### 13-322. 動画再生速度の 0.05 刻み・小数 2 桁表示対応、および音割れ自動調整の一括音量設定維持

- **ファイル**: `src/utils/playbackSpeed.ts`, `src/components/common/NumericStepperInput.tsx`, `src/components/common/NumericSliderField.tsx`, `src/components/media/ClipItem.tsx`, `src/utils/timelineWaveform.ts`, `src/components/TurtleVideo.tsx`, `src/components/sections/ClipColorSettingsPanel.tsx`
- **対策**:
  - **動画再生速度 0.05 刻み＆2.00 表示**: `VIDEO_PLAYBACK_SPEED_STEP` を `0.05` へ変更し、`NumericStepperInput` / `NumericSliderField` に `fixedDecimals` を追加（`type="number"` のまま `2.00` / `1.05` を表示し、`role="spinbutton"` と PC 用 `section input[type="number"]` CSS を維持）。幅は `inputWidthChars={5}` へ調整。等倍判定はすべて `VIDEO_PLAYBACK_SPEED_STEP / 2`（`0.025`）へ統一し、`0.95` / `1.05` が等倍誤認されないよう修正。
  - **音割れ自動調整での一括音量チェック維持**: `TurtleVideo.tsx` の `handleFixClipping` が無条件に個別音量更新（`updateNarrationVolume` 等 → `bulk*VolumeEnabled: false` 化）を呼んでいたため、一括音量設定のチェックが外れていた。`planClippingFixUpdates()` を導入し、一括音量設定が ON の種別（ナレーション / BGM / 個別ロック混在のない動画）では最小倍率で `setBulk*Volume()` を呼ぶよう改善。
  - **色合い 一括設定ヘッダー統一**: `ClipColorSettingsPanel.tsx` の `SettingsAccordionHeader` から単独で付いていた `Palette` アイコンを削除し、他の全体設定アコーディオンと見た目を統一。

### 13-323. 正方形・正方形に近い比率（1:1 / 4:3 / 4:5 等）でのキャプション／タイトル過大表示を面積×短辺ハイブリッド基準で解消

- **ファイル**: `src/utils/captionStyle.ts`, `src/test/captionStyle.test.ts`
- **背景**: 13-319 の短辺基準 `min(w, h) / 1080` のみでは、16:9（1920×1080）や 9:16（1080×1920）は適切でも、正方形（1080×1080）で短辺＝横幅＝1080 となるため画面面積に対する文字占有率が 16:9 の約 1.78 倍に膨らみ、正方形に近い動画で文字が大きく見えていた。
- **対策**: `CAPTION_REFERENCE_AREA_SIDE = 1440`（`√(1920×1080)`）を導入し、`resolveCaptionLayoutScale(w, h)` を `Math.max(0.05, Math.min(min(w, h) / 1080, Math.sqrt(w * h) / 1440))`（非正・不正値は `0.1`）へ変更。
  - 16:9 / 9:16 は `min(w, h) / 1080 === √(w*h) / 1440` となるため既存挙動と **100% 一致**。
  - 正方形（1:1）は `0.75`（`1080×1080`）/ `0.50`（`720×720`）、4:3 は約 `0.866` となり、画面面積に対する文字比が 16:9 と一致。
  - 21:9 等の超ワイド・超縦長は短辺基準が効くため従来どおりはみ出しを防止。
  - 同一アスペクト比であれば高解像度・低解像度・プレビュー・書き出しすべてでキャンバスに対する文字比率は完全に一致（`standard` / `apple-safari` / キャプション単独書き出し / ミニプレビュー / 動画タイトル / プリセット→カスタム変換の全経路へ自動反映）。
- **注意**: キャプション／タイトルのレイアウトスケールを個別計算せず、必ず `resolveCaptionLayoutScale(canvasWidth, canvasHeight)` を単一ソースとして経由させる。

### 13-324. サムネイル設定の小枠・PCホバー拡大枠・スマホ拡大ライトボックスを出力アスペクト比へ一致させ、黒帯誤認と縦圧迫を解消

- **ファイル**: `src/components/common/ThumbnailZoomPreview.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/common/ClipThumbnail.tsx`, `src/test/previewSectionActionButtons.test.tsx`, `src/test/clipThumbnail.test.tsx`
- **背景**: サムネイル設定の表示枠とホバー拡大は 9:16 / 正方形（±10%）/ 16:9 の 3 択固定、クリップカードの PC ホバー拡大は `320×187` 固定だったため、少し横長の正方形や 4:3・4:5 の動画で左右／上下に黒い帯が見え、書き出しサムネイル自体に黒帯が入るかのような誤解を生んでいた。
- **対策**:
  - `ThumbnailZoomPreview.tsx` に `resolveCompactPosterBoxSize(ratio)`（面積基準 62・最大 `96×60`、9:16 は `34×60` で従来の 80px より縦圧迫を低減）と `resolveHoverPreviewBoxSize(ratio)`（面積基準 240・最大 `340×240`、16:9=`320×180` / 1:1=`240×240` / 4:3=`277×208` / 9:16=`135×240` と縦高さを正方形基準 240px に抑えつつ任意比率へ連続対応）を追加。
  - `PreviewSection.tsx` のサムネイル設定は `projectPosterAspectRatio`（`auto` 時は `canvasWidth / canvasHeight`）から小枠とホバー拡大枠を算出。
  - `ClipThumbnail.tsx` の PC ホバー拡大枠も `projectCanvasWidth / projectCanvasHeight` から算出（カードヘッダーの小枠 `104×61` は 3 行グリッド＋番号バッジの整列とスマホ縦幅保護のため維持）。
  - スマホ（タッチ端末）は従来どおりホバーではなくタップでライトボックス表示（`max-h-[min(70vh,480px)]` 上限付き）とし、画像周りの無駄な横幅黒帯を抑えるよう `w-auto max-w-full` へ調整。

### 13-325. PC プレビューヘッダーへのエクスポート昇格・書き出し専用モーダル導入・解像度バッジ移設・グローバルヘッダーへの一括クリア統合

- **ファイル**: `src/components/modals/ExportStatusModal.tsx`（新規）, `src/components/sections/PreviewSection.tsx`, `src/components/common/SettingsAccordionHeader.tsx`, `src/components/Header.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, `src/test/previewSectionActionButtons.test.tsx`, `src/test/headerFlavorBadgePlacement.test.tsx`
- **課題**:
  - PC（2 カラム表示）では左カラムが縦に長くなると `lg:sticky` の右プレビュー下端にある「動画ファイルを作成」が画面外へ隠れ、左端までスクロールしないと押せなかった。
  - プレビューのシークバーが書き出し進捗バーを兼ねており役割が混在していた。また書き出し中の中断・完了後の編集復帰が「■ 停止」ボタン頼みで分かりにくかった。
  - 「一括クリア」はプロジェクト全体のリセット操作であるにもかかわらずプレビュー最下部に置かれていた。
- **対策**:
  - `PreviewSection.tsx` に `useIsDesktopTwoColumn()`（`matchMedia('(min-width: 1024px)')`）を導入し、DOM 重複を避けながら PC（`>= 1024px`）ではプレビューヘッダー右側のみ、モバイル（`< 1024px`）ではプレビュー下部のみに枠なし単色ブルーの角丸四角（`rounded-xl` ＋ `Clapperboard` アイコン）の「動画ファイルを作成」トリガーボタンを配置。
  - 書き出し開始（`isProcessing`）〜完了（`exportUrl`）の間は PC・スマホ共通で画面中央の `ExportStatusModal`（`createPortal`, `z-[350]`, `bg-black/75 backdrop-blur-sm`）を表示。書き出し中はモーダル内の軽量モニター `<canvas>` へ本番プレビュー Canvas から約 12.5fps（80ms 間隔・長辺最大 480px）で縮小ミラー描画し、専用プログレスバー（準備中は `0%` 固定＋待機パルスから開始し、`0% → 100%` へ単調増加）・経過時間・画面維持の注意書き・「中止」ボタンを表示する（本番 `<canvas>` 自体は移動・非表示にしないため WebCodecs / Safari MediaRecorder 出力への影響ゼロ）。ミニプレビューは横幅いっぱいの黒背景コンテナを使わず `<canvas>` 自身へ `aspectRatio`・`max-h-[min(36vh,260px)]`・`ring-1` を付与して中央配置とし、正方形・縦長（9:16）でも左右黒帯を出さず出力比率どおりに見せる。完了後は右上の「×」ボタン・「ダウンロード (.ext)」・WebM 注意・「編集に戻る」ボタンへ切り替わる（背景クリック・Escape での誤閉じ禁止）。未ダウンロードのまま「編集に戻る」／「×」を押したときのみモーダル内に確認パネルを表示し、ダウンロード済みなら即座に閉じる。
  - 設定モーダル（`SettingsModal.tsx`）は PC での読みやすさ改善（`md:max-w-xl`・文字サイズ/コントラスト強化・選択中 1 行説明・「APIキー」タブの初回向け手順整理と重複注記の集約）を行い、「動画の出力品質」を「動画の出力」カードへ統合して「出力品質（standard のみ）」と「出力中のミニプレビュー（表示する／表示しない、既定 ON、`canvasStore.exportLivePreviewEnabled`・`localStorage` 永続化）」を配置。OFF 時はモニター `<canvas>` と `rAF` コピー処理を完全に止めて低スペック端末の負荷をゼロに抑える。
  - 解像度バッジ（`preview-output-size-badge`）は `SettingsAccordionHeader` の `trailing` prop（`aria-hidden="true"` でアクセシブル名 `'動画出力オプション'` を維持）経由で「動画出力オプション」見出し右へ移設。
  - `Header.tsx` を 1 セットのレスポンシブ構造へ統合しつつ、細い縦区切り線の右側に赤み系の消しゴムアイコンボタン（`Eraser`・`border-rose-500/45 bg-rose-500/10 text-rose-300`、`?` ボタンと対になるアイコン統一デザイン）として「一括クリア」を配置し、`TurtleVideo.tsx` の `hasClearableProjectContent` と `isProcessing` で有効/無効を制御。

### 13-326. standard export 中の同期シークによる一時黒塗り（背景のみ黒・キャプション残存）の防止

- **ファイル**: `src/flavors/standard/preview/previewPlatform.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/test/standardPreviewStallRecovery.test.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: **standard（Android / PC）のみ**。apple-safari、動画 export の駆動方式（壁時計 + wall dilation + native 1x 連続再生）、backpressure（13-153）、境界待機（13-187〜189）、提示スナップショット（13-204）、`shouldDrawFadeStallSnapshotFrame`（プレビュー専用）は変更しない。
- **問題**:
  - 実機書き出し MP4（`1108×854`・30fps・39.45秒）の途中 `5.333s〜6.667s`（41フレーム・1.37秒間）で、キャプションだけが通常描画されたまま動画背景のみが完全黒（`#000000`）になり、その後 `6.700s` で突然復帰する症状が発生した（コンテナ `stts`・音声・後半は正常であり 2026-07-27 の backpressure 後半黒画面とは別系統）。
  - `renderFrame` の前半（`needsCorrection`・`holdFrame` 判定）は `!activeEl.paused && !hasExportPlayFailure` を要求する一方、後半（`videoEl.currentTime = targetTime` 実行）は `paused` やフォールバックシークでも発火する条件不一致があった。そのため backpressure 再開直後（`paused === true`）等で `drift > syncThreshold` になると、(1) `holdFrame=false` のまま `ctx.fillRect('#000000')` で黒クリア → (2) 同一フレーム後半で同期シークが走って `videoEl.seeking=true` 化 → (3) `canRequestPlay` がシーク前の古い変数 `isVideoSeeking` を見て `play()` も同時衝突 → (4) `isVideoReady` が `false` になり `ctx.drawImage` スキップ → (5) 続くシーク完了待ちの全フレームで `holdFrame=true` が「直前の真っ黒 Canvas」をそのまま保持し続ける、という連鎖が起きていた。
- **対策**:
  1. **シーク判定の単一ソース化**: `shouldSyncActiveVideoDuringPlayback()` を `previewPlatform.ts` へ抽出し、黒クリア前の `willSeekActiveVideoThisFrame` 判定（フォールバックシーク・image→video 安定化シークも含む）と後半の実シーク判定を完全一致させた。
  2. **シークと `play()` の同一フレーム衝突防止**: `canRequestPlay` の判定をシーク前の古い変数 `isVideoSeeking` ではなく最新の `!videoEl.seeking` に変更した。
  3. **export 向けオンデマンド退避スナップショット（通常時負荷ゼロ）**: プレビュー用 `fadeStallSnapshotRef` とは独立した `exportStallSnapshotRef` と `shouldDrawExportStallSnapshotFrame()` を新設。export 中は通常フレームでは一切コピーせず、**シーク発行直前（`willSeekActiveVideoThisFrame && hasFrame` で `force=true`）** と **フェード区間中（200ms 間隔）** だけ正常な動画フレームを退避する。シーク中・デコード未完時は退避フレーム＋現在時刻キャプションを綺麗に合成し（黒塗り 0・キャプション二重文字 0）、退避が無いフレームは `holdFrame=true` で黒クリア自体を抑止する。`shouldBlackoutFadeTail`（13-77）は引き続き最優先で黒にする。
- **注意**:
  - 動画 export 全体のフレーム駆動化、毎フレーム seek、常時 prefetch（13-186）、通常フレームごとの余分なスナップショットコピーは導入しないこと。
  - 診断ログ `standard.export.video.syncSeek` / `standard.export.video.stallSnapshotHold`（1秒スロットル）を追加しているため、実機再発時は設定のログタブからシーク発生時刻・drift・paused 状態を確認できる。
- **実機確認結果（2026-11-22）**:
  - ユーザー実機にて再書き出しを行い、一時黒塗り症状が解消したことを確認済み（`ac49ba8`）。現行の成功実装として、シーク判定の単一ソース化・同一フレーム `play()` 衝突防止・オンデマンド退避スナップショットの組み合わせを維持すること。

### 13-327. 2画面表示（並べて比較）のフェード: 左右の映像と境界線を 1 つの画面として共通 alpha で消す【standard 限定】

- **ファイル**: `src/utils/splitCompare.ts`（`resolveSplitComparePairFade` / `resolveSplitComparePairFadeState` / `resolveSplitComparePairFadeAlpha` 新設、`drawSplitCompareDivider` の不正 alpha ガード）, `src/flavors/standard/preview/usePreviewEngine.ts`（`splitCompareFrame.fade` / `fadeSettings`、active・peer・境界線の alpha、fade region 判定）, `src/constants/sectionHelp.ts`, `spec.md`, `src/test/splitCompare.test.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: standard（Android/PC）のみ。書き出しの映像は同じ `renderFrame(_isExporting)` を通るため preview / export 共通。apple-safari（2画面表示なし・逐次再生）と凍結済みの `src/components/turtle-video/usePreviewEngine.ts` には該当経路が無い。`exportEngine.ts` はキャプションレイヤーと音声だけを扱い、映像は描かない。
- **症状**: 2画面表示でフェードアウトすると、終端で画面全体が黒になっても中央の境界線（白/黒）だけが残った（停止して再生ボタンが出る終端フレームで目立つ）。
- **原因**:
  - `drawSplitCompareDivider(ctx, geometry)` を alpha なし（=1）で呼んでいたため、左右がフェードで黒くなっても線は不透明のまま描いていた。
  - 左右はカードごとのフェードを使っていた（active は自分の `localTime`、peer は `resolveSplitComparePeerFadeAlpha`）。peer の時刻は自分の尺の手前で止めるため、短いほうがフェードアウト ON だと自分の終わりで先に黒くなり、その後ペアの終わりまで黒い半面が続いた。逆に短いほうが OFF・長いほうが ON だと、短いほう（最後のコマ）が不透明のまま残り片側だけ消えなかった。同じ設定でも、フェードイン＋アウトの按分がクリップ尺ごとなので尺が違うとフェードインの速さがずれた。
- **対策（規則）**:
  - ペアを 1 区間として共通フェードを求める。どちらかのカードで ON ならペア全体に掛け、秒数（既存 UI の 0.5 / 1 / 2 秒）は ON のカードのうち長いほう。ペア尺＝長いほうの尺で、フェードイン＋アウトが超えるときは単体と同じく按分。
  - 時刻はタイムライン時刻 − ペア先頭（head の start）。active の `localTime` は終端フォールバックで短いほうの尺に寄る（`findActiveTimelineItemWithTransitions` が最後のカード＝partner を返す）ため使わない。
  - active・peer・境界線に同じ `splitCompareFrame.fade.alpha` を掛ける。`isInFadeIn/OutRegion` も比較中はペアの値にする（active 自身が OFF でもペアがフェード中なら毎フレーム黒クリア＋alpha 描画。前フレーム保持だとフェードが見えない／0df405e と同じ理屈）。
  - `drawSplitCompareDivider` は NaN 等の不正 alpha を 0 扱いにする（Canvas は NaN の `globalAlpha` 代入を無視して不透明のまま描くため）。
- **変えていないもの**: 2画面でないカードのフェード（カードごと・従来の按分）、フェード時間 UI（`PresetFadeDurationField` / `FADE_DURATION_STOPS = [0.5, 1, 2]`）、トランジションのフェード(黒/白)、音声のフェード（active・peer・export とも従来どおりカードごと。peer 音声は引き続き `resolveSplitComparePeerFadeAlpha`）。
- **テスト**: `splitCompare.test.ts` に境界線 alpha（0・負・NaN は描かない／小さい alpha はそのまま）と共通フェード（0.5/1/2 秒・尺違い・片方だけ ON・秒数違い・按分・終端クランプ）。`standardPreviewEngine.test.tsx` で画像 2 枚のペアを `renderFrame` し、左右の `drawImage` と境界線 `stroke` の `globalAlpha` が一致すること、終端で線を描かず中央の列が黒になること（簡易ピクセルモデル）、export フラグでも同じこと、2画面でないカードは従来どおりカード単位であることを確認。旧実装では比較の 5 件が失敗することを確認済み。
- **注意**:
  - 比較中の映像フェードをカードごとの計算へ戻さないこと（片側だけ・線だけが残る）。境界線を描く箇所を増やすときも必ず同じ alpha を渡す。
  - フェードインも同じ共通係数を使う。2枚でフェードインの設定が違う場合は、OFF 側もペアとして立ち上がる（仕様として明記）。
  - 実機（Android の 2 本同時デコード）での見え方は未確認。
- **更新（13-328）**: フェードの ON/OFF と秒数の出どころを「カードから求める」から「ペア設定に保存」へ移し、音声も 2 画面まとめてフェードするよう変更した。上の「どちらかのカードで ON・長いほう」の規則は、旧データの移行と 2 画面を ON にしたときの引き継ぎにだけ使う。`resolveSplitComparePeerFadeAlpha` は削除済み（13-328 参照）。

### 13-328. 2画面表示のフェードをペア設定（2画面の設定パネル）へ移し、音声も 2 画面まとめてフェードする【standard 限定】

- **ファイル**: `src/types/index.ts`（`SplitCompareSettings.fadeIn` / `fadeOut` / `fadeInDuration` / `fadeOutDuration` 必須）, `src/utils/splitCompare.ts`（`SPLIT_COMPARE_DEFAULT_PAIR_FADE` / `pickSplitComparePairFade` / `hasSplitComparePairFadeFields` / `deriveSplitComparePairFadeFromClips` / `migrateLegacySplitComparePairFades` / `resolveSplitComparePairFadeForIndex` / `resolveClipAudioFadeWindow` 新設、`resolveSplitComparePairFade(settings, head, partner)` へ変更、`resolveSplitComparePeerFadeAlpha` 削除）, `src/stores/projectStore.ts`（読み込み時の移行）, `src/hooks/useAutoSave.ts`, `src/utils/projectDiagnostics.ts`, `src/components/sections/ClipsSection.tsx`, `src/components/media/ClipItem.tsx`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/preview/usePreviewAudioSession.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/constants/sectionHelp.ts`, `spec.md`, テスト（`splitCompare.test.ts`, `splitCompareFade.ui.test.tsx`（新規）, `splitCompareConnector.ui.test.tsx`, `standardPreviewEngine.test.tsx`, `stores/projectStoreSave.test.ts`, `stores/mediaStore.test.ts`, `useAutoSave.test.tsx`）
- **目的**: 2 画面のフェードを編集する場所を 1 つ（コネクタの 2 画面設定）にし、左右の映像・境界線・2 枚の音を同じ係数で立ち上げ・消す。
- **データ**: ペア設定（head の `splitCompareToNext`）が持つ。新規はオフ・1 秒。`normalizeSplitCompareSettings` は ON/OFF（boolean）が無ければオフ・1 秒、秒数は有限の正数以外 1 秒。保存（`serializeMediaItem` が normalize を通す）・自動保存ハッシュ・解析レポート（`compareWithNext.fadeIn/fadeOut`）に含める。コピー・続き追加・分割・移動・Android preview cache key は `splitCompareToNext` オブジェクトごと扱うため追加対応不要（コピー／続きは従来どおりペア設定を引き継がない）。
- **移行**: `loadProject` で `deserializeMediaItem` の後に `migrateLegacySplitComparePairFades(items, 保存データの splitCompareToNext 一覧)`。**実際の head（`resolveSplitCompareRoles`）で、保存データに fadeIn/fadeOut（boolean）が無いものだけ**、2 枚のカードから「どちらかで ON・ON のうち長い秒数・どちらも OFF は 1 秒」で求める。按分はしない（保存値は 0.5/1/2 のまま、描画時に `resolveSplitComparePairFade` が按分）＝以前と同じ見え方。移行時は `SYSTEM` ログ「2画面のフェードを旧データのカード設定から移行」。
- **UI**: コネクタの 2 画面パネル（並べ方〜長さの下）に「フェード（2画面まとめて）」。`SplitCompareFadeRow` = チェック + `PresetFadeDurationField`（`ariaLabel` は「2画面のフェードイン時間」等、オフ中は秒数 disabled）。`data-testid`: `split-compare-fade-settings` / `split-compare-fade-in` / `split-compare-fade-out`（チェックは `-toggle` 付き）。カード側は `ClipItem` の `isSplitCompareFadeShared` が true のとき「フェード」欄のチェックと秒数を出さず `clip-split-compare-fade-note-{id}`「2画面表示中は2画面の設定でフェードを変えます」。ぼかしはカードごとのまま。
  - `isSplitCompareFadeShared` は `supportsTransitions && splitCompareRoles[i] !== null`（役割で判定）。既存の `isInSplitComparePair`（直前/自分に設定があるか・なめらか接続の案内用で `playbackSpeed.ts` と同じゆるい判定）は流用しない。最後のカードに残った設定や partner に残った設定ではカードのフェードを隠さない。apple-safari は 2 画面を逐次再生するので常にカードのフェードを出す。
- **ON/OFF**: 初めて ON（コネクタが覚えている設定が無い）は `createDefaultSplitCompareSettings(…, deriveSplitComparePairFadeFromClips(head, partner))` でカードのフェードを引き継ぐ。OFF（「オフ」・紫側）は `handleChangeSplitCompare` で直前のペアのフェードを `pickSplitComparePairFade` で head・partner の両カードへ書き戻す（partner がロック中でも、見え方を保つための書き戻しなので行う）。もう一度 ON はコネクタが覚えている最後のペア設定（フェード込み）を戻す。
- **音声（共通エンベロープ）**:
  - プレビュー: active は `splitCompareFrame.regionById.has(id)` なら `vol *= splitCompareFrame.fade.alpha`、peer は `resolveMediaPlaybackVolume(conf) * splitCompareFrame.fade.alpha`（peer 終了後は従来どおり 0）。`preparePreviewAudioNodesForTime` もペアならペアの係数（standard の既定ポリシー `muteNativeMediaWhenAudioRouted=false` では早期 return するため現状は通らない）。
  - 書き出し: `offlineRenderAudio` の動画音声は `resolveClipAudioFadeWindow(mediaItems, index, clipStart)` の区間・秒数でゲインを組む。ペアは 2 枚とも「ペアの始まり〜長いほうの終わり・ペア設定の秒数」、ペア外は従来の式（カードのフェード・`> duration` で按分）。短いほうの音源は自分の終わりで止まる（ペアのフェードアウト区間より前に終わる場合は無フェードで切れる＝従来のフェード OFF と同じ）。ディゾルブのクロスフェードはペア境界では 0 のまま。
- **テスト**: 正規化・移行（旧ペア＋カードのフェード → ペア、保存済みが優先、partner/最後の残り設定は移行しない、壊れた値）、保存往復（手動/自動・再保存で残る）、`resolveSplitComparePairFade` がカードを見ないこと、UI（パネルのチェックと 0.5/1/2 の 3 段・ON 引き継ぎ・OFF 書き戻し・再 ON 復元・ペアのカードの案内・ペア外のカードは従来どおり）、プレビュー映像（左右・線が同じ alpha、カードのフェードは効かない）、プレビュー音声（2 枚の `volume` がペアの係数で一致・ペアオフならカードのフェードが付いていても 1・ペア外は従来）、書き出し音声区間（`resolveClipAudioFadeWindow`）。peer 音声の係数を外すと音声テスト 4 件が落ちることを確認済み。
- **注意**:
  - 比較中のフェード（映像・音とも）をカードの `fadeIn/fadeOut` から読むよう戻さないこと。編集 UI はペア設定だけを書く。
  - ペアを暗黙に解消する操作（partner の削除で head が最後になる等）では書き戻しをしないため、カードに残っていた（ペア前の）フェードに戻る。
  - iOS（apple-safari）で同じプロジェクトを開くと、2 画面は逐次再生でカードのフェードを使う（ペアのフェードは使われない）。
  - `.agents/skills` / `.github/skills` の overview は `npm run skills:sync` で同期する。

### 13-329. BGM クリップ／ナレーションのプレビュー追従でシークを重ねない（動画ベース BGM の区間が無音になる不具合）

- **ファイル**: `src/flavors/standard/preview/previewAudioClipSync.ts`（新規）, `src/flavors/standard/preview/usePreviewEngine.ts`（`processNarrationClip`）, `src/test/previewAudioClipSync.test.ts`（新規）, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: **standard（Android / PC）の通常プレビューのみ**。`processNarrationClip` を通る BGM クリップとナレーションが対象。書き出し中（`_isExporting`）と `avoidNarPause`（`muteNativeMediaWhenAudioRouted` 経路。standard では実質未使用）は従来処理のまま。レガシー単一 BGM（`processAudioTrack`）、apple-safari、export 音声生成は変更しない。
- **問題**: 動画ファイルを BGM にしてトリミングした区間が、プレビューで鳴ったり鳴らなかったりする（毎回ではない）。動画・画像の一括音量を再生中に上げたときに起きやすい。
- **原因**:
  - 従来は区間内で毎フレーム「`|currentTime - タイムライン位置| > 0.5秒` なら pause → シーク → seeked 後に play」としていた。シーク中の `currentTime` はシーク先で止まったままタイムラインだけ進むため、**シーク（＋再生開始）に 0.5 秒以上かかると、完了前に次のシークが重なり続けて永久に鳴らず、区間全体が無音**になる。
  - 再生中は区間に入る前に要素を頭出ししていなかったため、区間に入った瞬間に必ずシークが走っていた。
  - 動画コンテナは音声ファイルよりシークが重い。再生中に一括音量スライダーを動かすと、全体の再描画・タイムライン波形の再合成・自動保存などでメインスレッドが詰まり、`play()` の開始も遅れて 0.5 秒の境界を越えやすい（一括音量の値そのものが BGM を消しているわけではない）。
  - ヘッドレス Chrome で動画 BGM の出力を AnalyserNode で計測し、要素のシークを 0.6 秒に遅らせると **修正前は区間 1.9 秒が完全に無音（可聴サンプル 0）** になることを再現した。0.3〜0.45 秒では遅れて鳴る。
- **対策**（判定は `previewAudioClipSync.ts` の純関数。要素ごとの状態は `WeakMap<HTMLMediaElement, PreviewAudioClipSyncState>`）:
  1. **シークを重ねない**: `element.seeking` の間は新しいシークを出さず、gain 0 で完了を待つ。
  2. **先回りシーク**: 0.5 秒超のずれは「今の位置」ではなく、実測したシーク所要時間＋再生開始所要時間（上限 1.5 秒）だけ先へシークする。早く終わったらタイムラインが追いつくまで鳴らさずに待つ。所要時間は遅くなった環境にはすぐ合わせ、速くなったときは半分ずつ戻す。
  3. **play() 開始待ち**: `play()` 後に `currentTime` が進み始めるまで（最大 1.5 秒）は、ずれて見えても再シークしない。
  4. **区間前の頭出し**: 区間開始の 2 秒前から、止めてある要素を `trimStart` へ先にシークしておく（再生中・停止中の描画とも）。区間に入った瞬間のシークがなくなる。
  5. 終端で止まった要素（`ended`）には `play()` しない（先頭から鳴り直すため）。停止中の描画では計測途中の状態を捨て、放置時間を所要時間として学習しない。
- **注意**:
  - 0.5 秒のずれ閾値自体は従来どおり。再生中のずれ判定に「シーク中も今の位置へシークし直す」処理を戻さないこと（シークが重い素材・端末で区間全体が無音に戻る）。
  - `previewAudioClipSync.test.ts` に、シークの遅い要素を模擬したフレームループで「修正前の追従は無音（可聴 0%）」「新しい追従は区間の 95% 以上で鳴る」を固定している。追従を変えるときはこのシミュレーションで比較する。
  - 書き出しの音声は OfflineAudioContext 経路でこの判定を使わない。書き出し側へ広げる場合はライブ捕捉フォールバックとの整合を別途確認すること。

### 13-330. 書き出しのカット直後のブロックノイズ対策（キーフレームをカットへ合わせる・720p 下限 10 Mbps）

- **ファイル**: `src/flavors/standard/export/exportKeyframePlan.ts`（新規）, `src/flavors/standard/export/exportEngine.ts`（Canvas 経路の `isKeyFrame`・ビットレート）, `src/constants/index.ts`（`computeStandardExportVideoBitrate` / `STANDARD_EXPORT_VIDEO_BITRATE_MIN`）, `src/test/exportKeyframePlan.test.ts`（新規）
- **対象 flavor**: **standard（Android / PC）の通常書き出しのみ**。共有の `computeExportVideoBitrate`（apple-safari・キャプションレイヤー書き出し `captionLayerOfflineEncode` が使用）は変えない。TrackProcessor 経路（現在は `useManualCanvasFrames = true` で未使用）とキャプションレイヤーのキーフレームは従来どおり。
- **問題**: 圧縮しやすい CG（トラックのスライド）から、雨・反射の多い高精細な実写風映像（バイク）へカットで切り替えた直後の約 0.5〜0.8 秒だけ、書き出し MP4 に強いブロックノイズが出た。元動画はどちらも正常。
- **原因**（書き出し MP4 の stsz / stss を直接解析）:
  - 1 秒ごとの定期キーフレームが 4.00 秒、カットがその 1 コマ後の 4.033 秒だった。切り替わった最初のコマは差分フレームとして 74KB を使い、realtime のレート制御が帳尻合わせで続くコマを 1〜4KB まで削った（通常 18〜40KB）。720p の目標 6 Mbps では余裕が小さかった。
  - 「簡単な映像 → 複雑な映像」のカット直後に一瞬崩れるのは、realtime 向けのレート制御一般の性質。latencyMode `quality` は backpressure（13-153）の前提を壊すため使わない（`videoEncoderConfig.ts` の注記どおり）。
  - 当該 MP4 は avcC レベル 3.1 で、この開発 PC の Chrome エンコーダ（レベル 4.2 を出力し、同じ素材で削り込みが起きない）とは別のエンコーダで書き出されたもの。削り込み自体の改善は、書き出した実機での再確認が必要。
- **対策**:
  1. **キーフレームをカットへ合わせる**: `computeExportCutFrameIndices()` が各クリップの最初に描かれるフレーム（`getExportFrameTiming` の時刻が `range.start` 以上になる最初のコマ。`findActiveTimelineItemWithTransitions` と同じ規約）を求める。Canvas 経路のフレーム i は時刻 timestamp_i で描いたスロットなので一致する。`createExportKeyframeDecider()` は先頭から「直前のキーフレームから FPS コマで定期キーフレーム、カットのコマは必ずキーフレームにして数え直す、定期分の直後 10 コマ以内にカットがあればそちらへ譲る、6 コマ未満で続くカットには重ねない」を判定する。キーフレーム間隔は最大 FPS + 10 コマ（1.33 秒）。
  2. **720p 以下の下限を 10 Mbps へ**: `computeStandardExportVideoBitrate = max(10 Mbps, 解像度比例値)`。1080p は従来どおり 12 Mbps。720p のファイルサイズは約 1.6 倍になる。
- **変えていないもの**: 駆動方式（壁時計 dilation / native 1x 連続再生）、encode の呼び出し回数・タイミング、queue 30/90 と backpressure、CFR timestamp、末尾補完、エンコーダ候補（prefer-hardware + realtime）、30fps。変わるのは各フレームの `keyFrame` フラグと configure の `bitrate` 値だけ。
- **注意**:
  - 13-196 のとおり、端末によっては VideoEncoder の処理性能が 30fps 未満で backpressure 待機が出る。ビットレート増でその待機がわずかに増える可能性はあるが、待機はフレームを守る安全弁でありフレーム欠落・黒画面にはならない。実機で待機が大きく悪化した場合は下限値（`STANDARD_EXPORT_VIDEO_BITRATE_MIN`）を見直す。
  - 定期キーフレームを `frameIndex % FPS === 0` へ戻すと、カット 1 コマ前のキーフレームが再発する。カット判定を描画規約（`time >= range.start`）とずらすと、キーフレームが 1 コマ前へずれて効果がなくなる。
- **実機確認結果（2026-11-22）**:
  - 元の書き出しと同じ端末で再書き出しし、カット直後のブロックノイズが消えたこと、引っかかり（書き出し映像のカクつき）も出ていないことをユーザーが確認済み（`1259549`）。キーフレームのカット合わせと 720p 下限 10 Mbps の組み合わせを現行の成功実装として維持すること。

### 13-331. ナレーション原稿→キャプションの分割を文節単位の最適分割へ（AI 不使用）

- **ファイル**: `src/utils/narrationCaptionPlan.ts`（`wrapLongSegment` / `splitByStrongBreaks` / `computeBreakCosts`）, `src/test/narrationCaptionPlan.test.ts`, `src/constants/sectionHelp.ts`
- **対象 flavor**: shared utility（`buildNarrationCaptionPlan` は両 flavor 共通。ボタン表示は 13-171 どおり standard 限定）。時刻配分・無音吸着（13-157）・保存契約は変更しない。
- **問題**: 読点が無い長い文を、上限手前の最後の「は・が・を・に・で・と・も・て…」の **1 文字**で切っていたため、「こと｜ば」「し｜て」のような単語の途中や、「長い 1 枚＋短い残り」の偏った分割が起きた。
- **対策**:
  - ブラウザ標準の `Intl.Segmenter('ja', {granularity:'word'})`（ICU の日本語辞書。AI ではない）で単語に分け、区切りを文節の境目に限る。使えない環境は文字種の切れ目へフォールバック。
  - 区切りコスト: 読点 0 ＜ 「から・ので・ば・ても」等 1 ＜ 「は・が・を・に」等と「〜て＋漢字」2 ＜ 「」の後 2 ＜ ひらがな語→漢字/カタカナ 4〜5（複合動詞の可能性）＜ 「の」の後 5 ＜ 単語境界 9 ＜ 単語途中・数字と単位の間 16。行頭禁則（ー・小書き仮名・閉じ括弧・句読点）と開き括弧の直後は禁止、カギ括弧内は +3。次の語が助詞・助動詞なら区切らない（「だけ｜の」「動画｜です」）。「し」は動詞と区別できないので助詞扱いしない。
  - 1 文全体で「区切りコスト＋上限超過（最大 1.15 倍まで）＋短すぎ＋長さの偏り＋行数増」が最小になる分け方を、行数を 3 通り試す動的計画法で選ぶ。
  - カギ括弧内の「。」は文末扱いしない。句点直後の閉じ括弧は同じ文へ含める。
- **注意**: 単語境界判定を `PARTICLE` 1 文字の正規表現へ戻さない。表示長は句読点・空白を除いた文字数で数える。

### 13-332. AIナレーション「全体の話し方」を組み合わせ可能にし、補足を書いても選択が外れないように

- **ファイル**: `src/utils/gemini38Tts.ts`（`parseAtmosphereStyleDetail` / `composeAtmosphereStyleDetail` / `resolveActiveAtmospherePresetIds` / `toggleAtmospherePreset` / `normalizeGemini38StyleDetail`）, `src/components/modals/AiModal.tsx`, `src/test/aiNarrationAtmosphereCombo.test.tsx`, `src/test/aiModalTtsEngine.test.tsx`
- **保存形式は不変**: `aiTtsTone` ＋ `aiTtsStyleDetail` の 2 項目のまま。声の調子（自然／明るく元気／温かく／ニュース・解説）は tone の 1 値、演出（熱血／重厚／コミカル／切なく／ささやき）は styleDetail 内の定型句で重ねがけ、自由な補足は定型句の後ろへ「、」でつなぐ。旧データ（定型句だけ／自由記述だけ）はそのまま読める。
- **問題**: 選択中かどうかを「補足欄の文字列＝プリセット定型句」で判定していたため、補足欄を編集すると選択が外れた。また英語変換は全体を 1 文で辞書照合しており、定型句と自由記述を併記すると自由記述が捨てられていた。
- **対策**: 補足欄には自由な補足だけを表示・編集（末尾の空白を消さないよう下書き state を持つ）。英語 style は「演出プリセットの styleEn ＋ 自由補足の変換」を別々に作って結合。自然（標準）は声の調子と演出をリセット（補足は残す）。
- **注意**: プリセットの `styleDetail` 文言を変えると旧データの読み取りが変わる。変える場合は旧文言も解析対象に残すこと。
- **声の調子も複数選択に（2026-12-25 追加）**: 「明るく元気」「温かく親しみ」「ニュース・解説」が tone の 1 値のため互いに排他だったのを、「自然（標準）」以外の 8 種すべてを重ねて選べるようにした。
  - 保存形式は 2 項目のまま。定義順で最初の調子を `aiTtsTone`、2 つ目以降を定型句（`extraToneDetail`。例「温かく親しみのある声の調子で」）として `aiTtsStyleDetail` に入れる。押す順によらず同じ保存内容になる。tone 側の調子を外すと、残りの先頭が tone へ繰り上がる。
  - 選択中の判定は必ず `resolveActiveAtmospherePresetIds`（tone と定型句の両方を見る）を使う。`aiTtsTone` だけを見ると 2 つ目以降を見落とす。
  - `extraToneDetail` も `styleDetail` と同じく保存データの読み戻しに使うので、文言を変えるなら旧文言も読めるようにする。
  - 旧データの `calm`（ボタンに無い調子）は、演出の付け外しでは残し、声の調子を選ぶと置き換える。
  - 英語中心の補足をそのまま送る判定は、定型句が無いときだけにした（以前は長い英語の補足と併記すると、定型句が日本語のまま送られた）。

### 13-333. 音割れの注意を控えめな 1 行へ（自動調整ボタンは維持）

- **ファイル**: `src/components/media/TimelineWaveform.tsx`
- **変更**: 赤い 2 段の警告枠を、アンバーの控えめな 1 行（「音割れの可能性（N か所）」＋「音量を自動調整」＋小さな「箇所へ」）にした。長い説明は自動調整ボタンの title へ移した。波形上の帯・上限付近の棒も赤→アンバー。`data-testid` / aria-label（「音割れしないよう音量を自動調整」「音割れの箇所へ移動」）は維持。

### 13-334. 「音割れしない最大まで上げる」（動画・BGM・ナレーションの種類ごと）

- **ファイル**: `src/utils/timelineWaveform.ts`（`resolveMaximizeVolumeScale` / `planVolumeMaximizeUpdates`）, `src/hooks/useTimelineWaveform.ts`（`resolveVolumeMaximize`）, `src/components/TurtleVideo.tsx`（`handleMaximizeVolume`）, `src/components/sections/ClipAudioSettingsPanel.tsx`, `src/constants/sectionHelp.ts`, 関連テスト
- **対象 flavor**: standard（タイムライン波形がある環境）。iOS Safari はボタンを出さない。
- **計算**: 合成は線形なので、他の音 a(t) を固定して対象種類 b(t) だけ s 倍したとき |a + s·b| ≤ 0.97（自動調整と同じ目標）となる最大の s をサンプルごとの不等式から直接求める。他の音だけで上限を超える箇所は条件に入れない。素材の上限 300% で頭打ちになる分を反映して合成し直し、超えていれば縮める。s < 1 なら「今は上げすぎ」として下げる。
- **適用**: 一括音量 ON なら一括音量を、OFF（またはロック中の動画が混在）なら各素材を 1% 切り捨てで変更。ロック中・ミュートは変えない。変化が 1% 未満なら「すでにぎりぎり」とトースト。波形の解析中（status !== 'ready'）は押せない。
- **注意**: 判定は波形用のモノラル 8kHz 合成に基づく（自動調整・音割れ注意と同じ近似）。基準を変えるときは 3 つをそろえること。

### 13-335. 書き出しのフェード・切り替え時ブロックノイズ対策（quantizer モード＋適応 QP 制御＋フェード回避キーフレーム）

- **ファイル**: `src/utils/videoEncoderConfig.ts`, `src/flavors/standard/export/exportAdaptiveQuantizer.ts`（新規）, `src/flavors/standard/export/exportKeyframePlan.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/test/videoEncoderConfig.test.ts`, `src/test/exportKeyframePlan.test.ts`, `src/test/exportAdaptiveQuantizer.test.ts`（新規）
- **対象 flavor**: **standard（Android / PC）の通常書き出し（Canvas 直接経路）のみ**。`apple-safari` およびキャプションレイヤー書き出し・駆動方式・queue 30/90・backpressure・CFR は変更しない。
- **問題**: 13-330 後も、フェードアウト／フェードイン／ディゾルブ／カット切り替え時に強いモザイク状のブロックノイズが出た。提供 MP4（`avc1.4d401f`）および実機 Chrome/Edge のビットストリームを解析したところ、Windows Media Foundation HW エンコーダの CBR/VBR レート制御が I フレームやフェード開始の大きな P フレーム直後に **QP を上限の 51 へ急騰させ、1 コマに 1 ずつしか戻らない**（51→50→…）ため、画面全体の輝度変化を QP 40〜51 で符号化して破綻していた（`bitrate` 増や `latencyMode` 変更でも回避不可）。さらに 1 秒ごとの定期キーフレームが 9.00 秒などのフェード開始へ直撃していた。
- **対策**:
  1. **`bitrateMode: 'quantizer'` の優先交渉**: `resolveVideoEncoderConfig({ ..., preferQuantizer: true })` で先頭に `prefer-hardware-realtime-quantizer` を試す。ブラウザが `quantizer` を `variable` へ正規化した場合は採用せず、非対応環境や `configure()` 失敗時は自動的に既存の `prefer-hardware-realtime` 以降へフォールバックする（HW 非対応時に重い SW へ落とさないため `no-preference` には置かない）。
  2. **適応 QP 制御（`exportAdaptiveQuantizer.ts`）**: 基準 QP=24・範囲 `[22, 34]`（I フレーム +2）で毎フレーム `avc: { quantizer }` を指定し、`output` チャンクの移動平均が目標ビットレートを大きく超える極端な複雑映像（1080p 高周波ノイズ等）だけ緩やかに QP を上げて上限 34 で頭打ちにする。単発の I フレーム寄与はキャップし、カットやフェード開始で QP が跳ねない。
  3. **フェード・ディゾルブ回避キーフレーム（`exportKeyframePlan.ts`）**: 定期キーフレーム間隔を 2 秒（最大 4 秒）へ適正化し、ハードカット・フェード黒/白境界のみ強制カットとし、ディゾルブ開始への強制キーフレームを廃止。クリップ単体／2 画面ペアのフェードおよびトランジション区間（直前 10 コマ含む）では定期キーフレームを先送りし、`quantizer` 非対応端末でもブロックノイズを軽減する。
- **検証結果（Chrome / Edge 実機・ユーザー提供動画と同条件の 720p 10 秒＋末尾 1 秒フェードアウト）**: 修正前 `QP max=51` / `QP>=40: 91 コマ` / `r16=1.270` → 修正後 `QP 22〜26` / `QP>=40: 0 コマ` / `r16=1.009` / `outputGap=0` / 7.70 Mbps。
- **注意**:
  - `quantizer` 非採用時・`configure()` フォールバック時は必ず `adaptiveQuantizer = null` とし、`encode()` へ `avc.quantizer` を渡さない。
  - 固定 QP のままにすると 1080p の高周波ノイズ映像で 100 Mbps 超へファイルサイズが暴走するため、必ず適応 QP の上限ガードを維持する。
  - `latencyMode: 'quality'` は引き続き禁止（13-169 / 13-191）。

### 13-336. 先頭の 2 画面表示を書き出すと左（head）だけ約 0.3 秒先行する: 開始前の停止描画で peer も止め、書き出し中は peer を active の実際の位置へ速さで寄せる【standard 限定】

- **ファイル**: `src/flavors/standard/preview/usePreviewEngine.ts`（peer 分岐・`exportComparePeerSyncStateRef`）, `src/utils/playbackSpeed.ts`（`resolveExportSplitComparePeerSyncState` / `resolveSplitComparePeerTargetFromActive` / `EXPORT_SPLIT_COMPARE_PEER_SYNC_*`）, `src/test/standardPreviewEngine.test.tsx`, `src/test/playbackSpeed.test.ts`
- **対象 flavor**: standard の export のみ。プレビュー（停止描画・±6% 追従補正 13-286）、境界待機（13-187〜189 / 13-278）、backpressure、1 秒超の単発 seek、ディゾルブの peer の再生管理は変えていない。
- **問題**: 2 画面のペアがタイムライン先頭にあると、書き出し mp4 で左（head）が右より約 0.31 秒先行したまま区間の終わりまで続いた（プレビュー録画とのコマ照合で計測。先頭コマは +0.07 秒、2 コマ目で +0.25 秒に跳び、以後一定）。
- **原因**: 書き出し開始時、先頭クリップ（=ペアの head）は warmup で `play()` される。直後の停止描画 `renderFrame(0, false, true)` は active 分岐なら動画を `pause()` するが、peer 分岐は開始位置へ seek するだけで止めなかった。ペアの active は後勝ちで partner なので head は peer 扱いとなり、音声の事前レンダリング中も進み続けた。partner の準備が済んでいて開始時の境界待機が起きないと誰も head を揃えず、export の peer 補正は 1 秒超の seek だけなので 1 秒未満の先行が残った。
- **対策**: (1) peer 分岐で `_isExporting && !isActivePlaying` のとき peer を `pause()` する。(2) 書き出し中の 2 画面の peer は、active の実際の `currentTime` から求めた位置（active が停止・シーク中・画像ならタイムライン時計）に対し、0.03 秒以上ずれたら rate を ±15% にし、0.01 秒以内で 1 倍に戻す（ヒステリシス）。export の音声は事前レンダリング済みなので、rate を変えても出力の音には影響しない。
- **検証**: ヘッドレス Chrome で実アプリを操作（トリム済みペア＋BGM＋事前プレビュー再生）して、修正前は左右差 −1.67 秒（期待値 −2.00・0.33 秒先行。2 回とも再現）、修正後は −2.00 秒（±1 コマ）。トリムなし 3 回はいずれも 0.00 を中心に ±1 コマ。境界待機解除後に head の `play()` が 1 フレーム遅れて 0.03〜0.05 秒残るため、開始しきい値は 0.05 ではなく 0.03 にした。ログモード「詳細」では `export.peer.sync@…`（補正の開始と終了・lagMs・基準）を記録する。
- **注意**: peer の毎フレーム seek は入れない（13-153 / 13-189）。warmup は先頭クリップのトリム開始が 0.2 秒を超えると、`play()` 後にイベントが来ず 4 秒のタイムアウトまで待つ（書き出し開始が約 4 秒遅れる）。→ 13-337 で対応済み。

### 13-337. 先頭クリップにトリム開始がある書き出しで、開始前 warmup が 4 秒待ち、1 コマ目に約 4 秒先の絵が入る【standard 限定】

- **ファイル**: `src/flavors/standard/preview/previewPlatform.ts`（`resolveStandardExportStartWarmupAction` / `STANDARD_EXPORT_START_WARMUP_ALIGN_TOLERANCE_SEC` / `STANDARD_EXPORT_START_WARMUP_POLL_MS`）, `src/flavors/standard/preview/usePreviewEngine.ts`（`startEngine` の export 分岐の warmup 待ち）, `src/test/standardPreviewStallRecovery.test.ts`, `src/test/standardPreviewEngine.test.tsx`
- **対象 flavor**: standard の export 開始前の準備のみ。プレビュー開始、境界待機（13-187〜189）、書き出し中の同期シーク・backpressure・提示スナップショット（13-204）は変えていない。
- **問題**: ユーザー実機ログ（Edge 158 / trimStart 0.24）で、準備中に先頭動画が 0.04 秒から 4.19 秒まで再生され（`export.media.play@0` → 4.2 秒後に `pause@0`）、開始時に 3.95 秒ずれの `standard.export.video.syncSeek` が発生した。直前の停止スナップショットが書き出しの 1 コマ目になり、元動画の約 3.9 秒目の絵が 1 コマだけ入った（正常・異常どちらの出力でも先頭コマが同じだった）。
- **原因**: warmup はトリム開始の 0.2 秒手前から `play()` して開始位置に着くのを待つが、判定を `seeked` / `canplay` / `loadeddata` でしか呼ばない。再生中はこれらが来ないので通過に気づかず、4 秒のタイムアウトまで進んだ。トリムなし（開始位置 0 で停止済み）は再生しないため起きない。
- **対策**: 判定を純関数 `resolveStandardExportStartWarmupAction` に出し、`timeupdate` と 15ms 間隔の確認でも呼ぶ。開始位置に着いたら（行き過ぎ 0.02 秒以内）`pause()` して終える。それを超えて行き過ぎたら止めて開始位置へ 1 回だけ戻す。タイムアウト時も止める。結果は `standard.export.startWarmup.done`（result / waitedMs / realignCount / videoCurrentTime）に記録する。
- **検証**: 実アプリ（ヘッドレス Chrome・60fps 素材・trimStart 0.24）で warmup 217ms・0.24 秒で停止・戻しなし、準備開始から描画開始まで 4.3 秒→0.54 秒。1 コマ目は元動画 0.225 秒の絵（修正前は 3.93 秒の絵）。
- **注意**: 止める位置は開始時の境界待機の許容（1.5 コマ = 0.05 秒）より内側に保つこと。止めずに終えると、停止描画までの 0.2 秒以上進んだ位置から書き出しが始まる。

### 13-338.【調査中・未再現】60fps 素材の書き出しで約 1 秒の静止→ジャンプが繰り返す（状況依存）【standard】

- **症状（2026-12-01）**: 60fps・1910×1028・キーフレーム 1 秒おきの画面録画を書き出すと、30fps の出力で 0.8〜1.4 秒の完全静止とジャンプが繰り返された（4 本とも。ウィンドウ起動アニメーション 0.3 秒がまるごと欠落、変化フレーム率 34% / 理想 49%）。エンコーダの SPS は開発 PC と同一で、同じ PC の Edge で書き出したもの。
- **再現しないこと**: 同じ素材・同じ PC のヘッドレス / ヘッド付き Chrome（分割・キャプション・拡大・全体の色合い・フェードの組み合わせ 6 通り）はすべて正常。ユーザーがページを開き直した直後に同じプロジェクトを書き出したら正常（rAF 最大 25.9ms、重複 0、syncSeek は開始時のみ）。
- **次に出たら**: ログモード「詳細」のまま、症状が出た書き出しの直後にログを保存してもらう。`[DIAG-PERF]` の rAF 間隔の最大値が秒単位ならメインスレッド停止、`standard.export.video.syncSeek` の繰り返しならデコード遅れ→ずれ補正シークの連鎖。どちらかで対策を分ける。
- **注意**: 13-337（開始前 warmup の 4 秒待ち）は先頭 1 コマの異常で、この静止の原因ではない。
- **関連**: 60fps のまま書き出す選択肢は 13-339 で追加（この静止の原因調査とは別。30fps 書き出しの経路は変えていない）。

### 13-339. 書き出しフレームレートの選択（30fps 標準 / 60fps なめらか）: 60fps は壁時計の半速ペーシングで書き出す【standard 限定】

- **ファイル**: `src/utils/exportFrameRate.ts`（新規・純ロジック）, `src/utils/videoFrameRateProbe.ts`（新規・MP4/MOV の fps 判定）, `src/hooks/useHasHighFrameRateSource.ts`（新規）, `src/stores/canvasStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, `src/app/appFlavorUi.ts`, `src/utils/playbackSpeed.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/flavors/standard/export/exportEngine.ts`, `src/hooks/export-strategies/types.ts`, `src/utils/exportDiagnostics.ts`, `src/components/modals/SettingsModal.tsx`, `src/constants/sectionHelp.ts`, テスト（`exportFrameRate` / `videoFrameRateProbe` / `exportFrameRatePersistence` / `standardPreviewEngine` / `previewSectionActionButtons` / `exportDiagnostics`）
- **要件**: 普段は 30fps。60fps の素材のときだけ 60fps で書き出したい。設定は「動画出力オプション」の「フレームレート」（30fps（標準）／60fps（なめらか））。自動では切り替えず、60fps 相当（50fps 以上）の素材があるときだけ提案文を出す。60fps 選択中は見出しに「60fps」バッジ。作品ごとに保存（`ProjectData.exportFrameRate`・任意・旧データは 30）、一括クリアで 30 に戻す。キャプションのみ書き出しと apple-safari では出さない（常に 30fps）。
- **なぜ半速か**: 13-204 の取り込み判定は出力 1 コマに rAF 約 2 回を要する。60Hz 画面で 60fps をそのまま進めると rAF が 1 コマ 1 回になり、重複が 8〜9% 出た（13-338 の検証）。タイムラインの壁時計 dilation 除数と動画の playbackRate を倍率 2 で割ると、1 コマ rAF 2 回・1 秒あたりのデコード/エンコード量は 30fps と同じになる（書き出し時間は約 2 倍）。実機（ヘッド付き Chrome・60fps 画面録画 36 秒）で 60.001fps・2182/2182 コマ・重複 12 枚（0.55%）・DIAG-215 正常・所要 73.9 秒。
- **対策（流れ）**:
  - `startEngine(…, true)` の冒頭で `canvasStore.exportFrameRate` を読み、`resolveSupportedExportFrameRate` で決める。30 は即決（従来どおり・await なし）。60 は `VideoEncoder.isConfigSupported(avc1.4d002a, framerate 60)` が通れば 60、通らない・API 無し・iOS は 30 に戻す（`standard.export.frameRate.selected` / `.fallback`）。
  - 決めた値を `exportFpsRef` / `exportPacingFactorRef` に入れ、書き出し専用の `FPS` 参照（フレーム番号・`resolveExportDuration`・境界待機のアンカー・許容差 1.5/fps・終端判定・フレーム駆動）をすべてこれに置換。プレビューは常に `FPS` / 倍率 1。
  - 壁時計 dilation は `wallDivisor * pacing`、active 動画の rate は `resolveVideoElementPlaybackRateForContext(…, pacing)`（倍速 1→0.5・等倍 0.5・スロー 0.5→0.25）、2 画面 peer は `peerSpeed / (divisor * pacing)`。`applyVideoElementCatchUpPlaybackRate` の下限を 0.125 に下げた（peer をスロー側へ寄せる補正が 0.25 で頭打ちになるため。プレビューの rate は 0.47 未満にならない）。
  - `startWebCodecsExport` の第 6 引数 `{ frameRate }` で export 側へ渡し、エンコーダ framerate・タイムスタンプ・キーフレーム計画（2 秒＝120 コマ）・ビットレート（60fps は 1.5 倍）・DIAG ログに使う。muxer は既定 timescale 57600（60 の倍数）のまま。
- **注意**:
  - 60fps は音声を事前レンダリング（OfflineAudioContext）できたときだけ成立する。実時間録音（track/script processor）へ落ちると尺 2 倍・テンポ半分になるため、`exportFps > FPS` かつ `pre-rendered` 以外なら書き出しを止めて 30fps を案内する。
  - 開始前 warmup（13-337）の許容 0.02 秒は 60fps では約 1.2 コマ。音声とのずれは 20ms 以下なのでそのままにした。
  - DIAG-215 の「描画実効」は壁時計あたりの値なので、60fps では約 30fps が正常（要約に「目標 30fps = 60fps を 2倍の時間で描画」と出す）。
  - 素材 fps は moov の mdhd timescale × stts サンプル数 ÷ 総尺（断片化 MP4 は trex）。moov が末尾でもトップレベル箱を飛び石で読むだけで全体は読まない。WebM などは null（提案を出さないだけ）。

### 13-340. 60fps 書き出しのフレーム補間（30fps 素材の「進まなかったコマ」を前後の実コマから GPU で作り直す・AI 不使用）【standard 限定】

- **ファイル**: `src/flavors/standard/export/exportFrameInterpolator.ts`（新規・WebGL2）, `exportFrameInterpolationPlan.ts`（新規・保留と補間の段取り）, `exportFrameInterpolationSession.ts`（新規・1 回の書き出し分の統合と打ち切り）, `exportKeyframePlan.ts`（`preMarginFrames` 追加）, `src/utils/exportFrameSnapshot.ts`（`size` / `replace` / `release`）, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/utils/exportFrameRate.ts`, `canvasStore` / `projectStore` / `indexedDB` / `useAutoSave` / `TurtleVideo` / `PreviewSection` / `sectionHelp`, テスト（`exportFrameInterpolationPlan` / `exportFrameInterpolationSession` / `exportFrameInterpolator` / `exportFrameSnapshot` / `exportKeyframePlan` / `exportFrameRate` / `exportFrameRatePersistence` / `previewSectionActionButtons` / `standardPreviewEngine`）
- **要件**: 60fps 書き出しで 30fps 素材も滑らかにしたい。補間コマだけ崩れるのは不可。設定は 60fps 選択時だけ出るチェック「コマの間を補ってなめらかにする」（既定 ON・作品ごとに保存 `ProjectData.exportFrameInterpolation`・旧データは ON・一括クリアで ON）。
- **流れ**: 1 コマ確定（13-204 の capture）時に、rVFC の提示数で active / 2 画面 peer の「動画が進んだか」を判定。進まなかったコマは `exportRenderedFrameIndexRef` の公開を保留（最大 3 連続）し、次に進んだコマで P＝直前の進んだコマ・N＝今のコマ・R＝保留した実コマから補間して ring を差し替えてから公開。phase は出力コマ番号の比（30fps 素材は 0.5、24/25fps は 1/3・2/3）。補間器は `onAudioPreRenderComplete` で作り、作成時に空のコマで 1 回通してシェーダーのコンパイルを済ませる。ring は補間中 8 枚（通常 3 枚）、`stopAll` で戻す。
- **崩れ対策（GPU 内で完結・読み戻しで待たない）**: 32px ブロックの両方向ブロックマッチング（1/16 全探索→1/8 全探索＋予測→1/4 予測＋1/8 画素まで）、粗い段の予測から外れる候補に罰則（周期模様で逆向きを選ばない）、3x3 ベクトルメディアン、1/2 解像度の画素ごとに周囲 9 ブロック＋ゼロから一致する候補を選ぶ（静止字幕の縁）。誤差は「局所勾配 × 1px までは許す」＋「勾配に対する比」で判定（暗い場面・フェード）、前後の平均輝度比で明るさを補正。信頼度の低い画素は前後コマの合成（実コマで継ぐと動く物が途中で切れる）、実コマが前コマと違う所（字幕の出入り・毎コマ変わるタイトル）は必ず実コマ。平均信頼度 0.85 未満のコマ（カット・フラッシュ）はコマ全体を実コマ。
- **補間しない所**: カット（segmentKey が変化）、コマ飛び、ディゾルブ重なり、フェード/トランジション区間（`computeExportKeyframeAvoidRanges(…, { preMarginFrames: 0 })`）、動画の終端付近、rVFC が無い（currentTime の代用値）、4 連続以上の静止。WebGL2 / EXT_color_buffer_float が無い・コンテキスト喪失・CPU 平均 12ms 超・GPU 遅延平均 150ms 超では残りを補間なしで書き出す（`standard.export.interpolation.unavailable` / `.summary` の `disabledReason`）。
- **注意**:
  - 保留中のコマは encode へ公開しないだけで ring には実コマがある。終端の forceToEnd は ring から実コマで埋めるので、補間を止めても従来の 60fps と同じ絵になる。ring を 8 枚より減らすと P（最大 4 コマ前）が上書きされて補間が失敗する。
  - 実コマで継ぐ fallback に戻すと、動く物体が途中で切れる。周囲が静止している所だけ実コマにする工夫は、画面録画の UI フェードで逆に悪化したので不採用。
  - 動画に拡大/位置の移動のアニメーションがあると R≠P になり、その部分は実コマ（補間なし）になる。
  - 検証: 合成映像（パン・回転・独立に動く物・静止字幕・カット・ズーム・フェード）で本物の 60fps コマと比較し、同じ絵の繰り返し 19.4dB → 補間 28.8dB（720p）、カットは補間せず実コマ。実アプリの書き出し（RTX 3060・ヘッドレス Chrome）で補間 1 回の CPU 0.3ms・GPU 遅延 16〜18ms。詳細は `references/export-frame-interpolation-2026-12-04.md`。

### 13-341. フレーム補間でキャラクターの輪郭がブロック状に劣化する（速い動きの縁の残像・破片）【standard 限定】

- **ファイル**: `src/flavors/standard/export/exportFrameInterpolator.ts`（シェーダーのみ。段取り・セッション・エンジン側は変更なし）
- **症状（ユーザー報告・実写 24fps 素材の 60fps 書き出し）**: 速く動く着ぐるみの頭・腕の縁に四角い破片と半透明の残像。原因は (1) 画素ごとのベクトル選択を 2px 単位でそのまま貼っていた、(2) 補間をあきらめる範囲を 1/4 解像度で四角く広げていた、(3) 隠れる/現れる所を前後合成で埋めて前の位置の輪郭が残った、(4) 明るさ補正で静止字幕が不一致になった。
- **対策**: 候補ブロックの中心から遠いほど罰則（偶然一致した飛び地の破片を抑える）→ 3x3 ベクトルメディアン。隠れる/現れる所は前景・背景の 2 ベクトルで「片側の点が前景の動きで他方へ移っているか」を 9 点で照合し、背景が写る片側だけから取る（周囲 5x5 と側が揃わない画素・同じベクトルの画素が少ない画素は信頼度を下げる）。出力は周囲 4 か所の候補を画素での一致度で重み付け（主候補だけ Catmull-Rom）。信頼度はミップマップで周囲平均してから混ぜ、退避先は「ブロックの動きを連続補間したベクトル場での動き補償（土台）」。輝度差は明るさ補正あり/なしの小さい方。1/16 の全探索を ±112px へ。コマ全体の判定は揃い具合で下げる前の信頼度で行う。
- **検証**: ユーザーの出力から元のコマだけを取り出し（24fps→60fps は 5 コマ中 0・2 番目が元のコマ）、2 素材コマ離れた組で中間を作って比較: 18.77 → 23.44dB（上位 1% 誤差 103.7 → 66.3）。アニメ風（太い輪郭・手足を振るキャラ）の輪郭帯の誤差 35.3 → 23.8。合成 720p 28.8 → 32.5dB、1080p 30.4 → 35.0dB、画面録画 48.8 → 49.4dB、カットは引き続き補間しない。実アプリの書き出しで GPU 遅延 15.9ms・CPU 0.36ms（変化なし）。
- **注意**: 画素ごとの硬い切り替え（信頼度・片側取り・候補）を足すと、実写の動きぼけでは 2px 単位の市松模様になりブロックに見える。必ず周囲で平均した値で混ぜる。土台の絵に一致確認を足して静止の前後合成へ戻す案は全指標で悪化したので不採用。明るさ補正だけで比べると静止字幕が崩れる（フェード中に顕著）。詳細は `references/export-frame-interpolation-2026-12-04.md` の「2 回目の改善」。

### 13-342. フレーム補間: 手前の柱・梁が速く横切る場面で背景が大きく崩れる → 1/32 段の探索と「動きの食い違い」によるコマ全体の判定【standard 限定】

- **ファイル**: `src/flavors/standard/export/exportFrameInterpolator.ts`, `src/test/exportFrameInterpolator.test.ts`
- **症状（ユーザー報告・元動画あり・24fps）**: カメラが回り込み、すぐ近くの柱・梁・看板が素材 1 コマで約 190px 横切る場面（出力 6 秒付近）で、梁の縁・柱・看板が破片状に崩れた。動きが探索範囲（約 ±160px）を超え、動きぼけで平らな柱は間違った動きでも一致してしまうため信頼度も下がらなかった。
- **対策**: (1) 縮小ピラミッドに 1/32 段を足し、±7 段（±224px）を全探索（1/16 段は予測 + ±3 段）。1/32 段は罰則 λ を 1/4 に。(2) 隣のブロックとの動きの差（40→80px で 0→1）の画面平均が 0.06 を超えるコマは、コマ全体を実コマ（補間しない）。手前と奥が大きく違う速さで動き、間から広い背景が現れる場面はブロック単位の動き補償では作りきれないため。読み戻しの統計に `riskGatedFrames` / `lastRisk` を追加。
- **閾値の決め方**: 元動画 240 組の全組で危険度を測り、判定なしの絵を目視。0.03〜0.055 はきれい、0.063〜0.067 は縁に小さな破片、0.08 以上は明確に崩れる → 0.06。元動画で 30〜41 組（速い 2 区間だけ）、キャラクター中心の場面（アニメ風検証）は最大 0.008 で影響なし。
- **注意（不具合）**: ピラミッドの縮小は必ず `textureLod(…, 0.0)` で読む。1/16 段は平均輝度用のミップマップを持ち、暗黙の段で読むと更新前（前のコマ）のミップマップを読み、結果が直前の補間に依存して変わった（連続実行のときだけ 1203 番が崩れた）。
- **検証**: 実アプリで元動画を 60fps＋補間で書き出し、問題の区間（出力 360〜375・196〜211）に破片なし。GPU 遅延 16ms・CPU 0.3ms。合成・アニメ風・画面録画は同等（ウィンドウの拡大アニメの一部が判定で補間なしになる）。

### 13-343. フレーム補間: ディゾルブ・フェード・ズームイン/アウトで 30fps に落ちて強く引っかかる → 素の動画フレーム単位補間＋正確な 60fps 時刻での遅延再合成へ刷新【standard 限定】

- **ファイル**: `src/flavors/standard/export/exportFrameInterpolator.ts`, `src/flavors/standard/export/exportFrameInterpolationPlan.ts`, `src/flavors/standard/export/exportFrameInterpolationSession.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, `src/constants/sectionHelp.ts`, テスト（`exportFrameInterpolator` / `exportFrameInterpolationPlan` / `exportFrameInterpolationSession` / `standardPreviewEngine`）
- **問題**: (1) フェードイン/アウト・フェード黒/白・ディゾルブ区間が `skipRanges` と `!exportDissolveOverlap` で丸ごと補間対象外になっており、通常区間の 60fps から急に 30fps へ落ちて強い引っかかり感が出た。(2) 合成後キャンバスを補間していたため、ズームイン/アウトやフェード中は動画が止まっていても倍率・透明度が毎コマ変化して `R≠P` となり、`realNew` マスクが画面全体で発動して補間がキャンセルされていた。(3) ディゾルブ中の前クリップ（`peer`）は `playbackRate` が更新されず、`active→peer` 遷移時の `rVFC.presentedFrames` 引き継ぎも無く、動画→画像ディゾルブでは補間対象からも漏れていた。
- **対策**: (1) 動画クリップごとにエフェクト適用前の素フレームをソースリング（8 枚、`resolveSourceInterpolationSize` で縦横比維持・出力画素数以下に抑える）へ保存し、`createExportMultiTrackInterpolationScheduler` で最大 2 トラック（ディゾルブ・2 画面）を独立に保留・補間計画する。(2) `exportFrameInterpolator` を 4 枠フレームキャッシュ・最大 2 サイズの `SizePipeline` キャッシュ・`real===prev` 高速パス対応にし、WebGL2 出力キャンバスは拡大のみ（毎フレームのバックバッファ再確保による CPU 遅延を防止）＋左上 `(0,0,w,h)` 切り出しとした。(3) `usePreviewEngine` から副作用なしの純粋描画ヘルパー（`drawMediaItemVisualToCanvas` / `drawPostMediaOverlaysToCanvas`）を切り出して通常描画と遅延再合成（`compositeExportFrameAtTime`）で単一ソース化し、ディゾルブ `peer` の `playbackRate` 同期と `active↔peer` の `rVFC.presentedFrames` 引き継ぎを追加。
- **注意**: 遅延再合成では絶対に `renderFrame` の副作用（video.play/pause/seek・AudioContext・UI 更新・ログ）を呼ばないこと。2 画面比較で短い方の `peer` が終了静止（`peerFinished`）している間は `videoOverrides` に載らないため停止中の `peerVideoEl`（または `splitComparePeerSnapshotRef`）へフォールバックする。詳細は `references/export-frame-interpolation-2026-12-04.md` の「4 回目の改善」。

### 13-344. 60fps 書き出しの途中から補間が抜けてガタつく（59.94Hz 位相ドリフト／2 VSync 落ちでの defer 欠落・ギャップ時の補間キャンセル連鎖・同一ペア動き推定重複・60fps 中の不要 BGM シーク）【standard 限定】

- **ファイル**: `src/utils/exportTimeline.ts`, `src/flavors/standard/export/exportFrameInterpolationPlan.ts`, `src/flavors/standard/export/exportFrameInterpolationSession.ts`, `src/flavors/standard/export/exportFrameInterpolator.ts`, `src/flavors/standard/preview/usePreviewEngine.ts`, テスト（`exportTimeline` / `exportFrameInterpolationPlan` / `exportFrameInterpolationSession` / `standardPreviewEngine`）
- **問題**: 実写 24fps 素材の 60fps 書き出しで 26.9 秒以降（通常速度区間）から `DUP→JUMP→DUP` や最大 4 連続静止（瞬間 15fps 相当）が多発した。WebGL2 信頼度/リスクゲートは未発動（信頼度 0.996〜1.0・危険度 0）であり、真因は 4 点：(1) 60fps 半速ペーシング（1 スロット＝壁時計 33.33ms＝60Hz で rAF ちょうど 2 回）に対し、13-204 の `defer`（1 rAF 見送り）がスロット残り時間を見ずに発動するため、59.94Hz の位相ドリフトや 2 VSync 落ちでスロット後半に入った瞬間に `defer` すると次 rAF が次スロットへ抜けて現在スロットが永久欠落する。(2) たった 1 スロット欠落するとマルチトラックスケジューラが `contiguous=false` で前後の保留補間を全キャンセルし、`exportEngine` が欠落スロットへ次フレームの live canvas を複製するため 3〜4 コマ連続のガタつきへ増幅された。(3) 24fps の 3 コマ周期（`phase=1/3, 2/3`）やスロー再生で同一 `(prevKey, nextKey)` ペアに対し重い動き推定・危険度 6 パスを毎回再実行していた。(4) 60fps 書き出しはオフライン音声必須なのに `processAudioTrack` / `processNarrationClip` がライブ `<audio>`（長尺 BGM 等）を等倍再生し続け、半速タイムラインとのズレが 0.5 秒を超えるたびに `pause→seek→play` を連打していた。
- **対策**: (1) `canDeferExportCanvasCaptureSlot` を追加し、直近 4 rAF の最大間隔と `slotProgress` から次 rAF がスロット 85% を超える見込みなら `defer` を拒否して即確定する（`resolveExportCanvasCaptureDecision` の任意引数 `canDeferSafely`）。(2) `createExportMultiTrackInterpolationScheduler` に小ギャップ耐性（`1 <= gap <= maxPendingRun`）を追加し、継続中トラックかつスパン上限内なら欠落スロットを仮想 `waiting` エントリ（`isGapFill: true`）として補間対象に含め、`exportFrameInterpolationSession` が本来の 60fps 時刻（`resolveFrameRenderTimeSec`）で遅延再合成してスナップショットリングへ補完する（大ギャップやカット跨ぎは従来どおり解放）。(3) `SizePipeline` に `lastMotionPairKey` を持たせ、`acquireFrame` の新規アップロード時のみ無効化することで、同一ペアの中間フレームでは phase 非依存の動き推定・危険度 6 パスを再利用（Chrome WebGL2 実測で `maxDiff=0` 完全ビット一致、CPU 発行時間 1/5）。(4) `isExporting && exportPacingFactor > 1` では `processAudioTrack` / `processNarrationClip` のライブ `<audio>` を無音・一時停止に固定し、等倍再生とシーク連打を抑止（30fps・通常プレビューは不変更）。
- **注意**: `estimatedRafIntervalMs` は平均値ではなく直近 4 rAF の最大値を使うこと（平均だと 60Hz→30Hz 急落直後や 16.7ms/33.3ms 交互落ちで defer 欠落が残る）。既存テストの初回 34ms 刻みと整合するため 3 サンプル以上溜まってから適用し、境界待機・backpressure 復帰時は履歴をリセットする。`acquireFrame` でテクスチャを上書きしたときは必ず `lastMotionPairKey = null` に戻すこと。

### 13-345. 書き出しの「動画 -> 画像」切り替え直前に黒、または素材の先頭フレームが 1 コマ混入する（ended 済み動画の play() 巻き戻り）【standard 限定】

- **ファイル**: `src/flavors/standard/preview/previewPlatform.ts`（`shouldHoldVideoFrameAtClipEnd`）、`src/test/standardExportClipEndRewindGuard.test.ts`、`src/test/standardPreviewEngine.test.tsx`
- **問題**: 動画（素材の長さ 15.0417 秒）→ 画像（フェードアウトあり）を書き出すと、切り替え直前のフレーム #451（15.033 秒）が真っ黒、または鶴亀の絵（素材の 1 コマ目、自動ポスターと同じ絵）になった。プレビューでは起きない。stsz を見ると、このフレームだけ 240KB の P フレームになっている。
- **原因（詳細ログで確定）**: タイムライン 15.000 秒で `<video>` が `ended`（paused）になる。13-66 のガードは 2026-03-27 の「PC/Android export は途中クリップ終端で hold しない（次が video のときだけ 1 フレーム窓）」例外で外れていた。そのため `canRequestPlay` が `play()` を呼び、ブラウザが position 0 へ巻き戻した（`seeking@15000 currentTime:0`）。続く同期シーク（drift 15 秒）の間に、黒（シーク中）または 0 秒の絵が書き出しスロットに焼き込まれた。
- **対策**: export 分岐の冒頭（0.2 秒の終端ガード窓内）で `videoEnded` なら、次のクリップの種類によらず `true`（最終フレーム保持）にする。ended でない near-end 判定は従来どおりで、動画 -> 画像では保持せず、動画 -> 動画では半フレーム幅にとどめる（重複コマは増やさない）。export 時刻は壁時計で進むため、この保持で時刻は止まらない。
- **検証**: ヘッドレスでは再現しない。ウィンドウ表示あり＋BGM ありで、修正前は 1/1 再現（#451=250KB・素材の先頭の絵）。修正後は 3/3 で、#451 が 114〜145B（最後のコマの複製）になり、`ended` 後の seeking/play が 0 件。
- **注意**: ended 済みの動画へ `play()` や `currentTime` 代入をすると、0 秒へ巻き戻る（peer 側は 13-281 で `!ended` ガード済み）。書き出しのクリップ終端の hold を外す変更をするときは、「ended なら保持」を残すこと。`src/utils/previewPlatform.ts`（凍結レガシー）と、そのテスト「PC/Android export の途中クリップ終端ではフレーム保持を抑止する」は旧挙動のままで、ランタイムは参照しない。




### 13-346. サイズを縦・横個別にも調整できるようにする（「縦横比を固定」チェック・保存は任意の stretchX/Y と stretchEndX/Y）

- **ファイル**: `src/utils/mediaStretch.ts`（新規・計算の単一ソース）, `src/utils/mediaMotion.ts`（構図に `stretchX/Y`）, `src/components/media/ClipCompositionPanel.tsx`, `ClipItem.tsx`, `ClipsSection.tsx`, `TurtleVideo.tsx`（`handleUpdateMediaStretch`）, `src/stores/mediaStore.ts`（`updateStretch`・分割・続き・リセット）, `src/stores/projectStore.ts` / `src/utils/indexedDB.ts`（保存・読込）, 両 flavor の `usePreviewEngine.ts`, `MiniPreview.tsx`, `ClipThumbnail.tsx`, 変更検知キー（`useAutoSave.ts` / `media.ts` のポスターキー / `androidPreviewCache.ts` / `TurtleVideo.tsx` の停止中再描画キー）, `splitCompare.ts`（自動横位置）, `sectionHelp.ts` / `SectionHelpModal.tsx`（`aspect_lock_chip`）, テスト `mediaStretch.test.ts`（新規）/ `clipMotion.ui` / `mediaMotion` / `projectStoreSave` / `useAutoSave` / `overlayPreviewRefresh`（両 flavor の実 renderFrame）
- **要望**: サイズは％で縦横一律だった。縦横比を保ったままの従来のサイズ調整に加え、横だけ・縦だけも変えたい。
- **契約**: サイズ（`scale` / `zoomStartScale` / `zoomEndScale`）は「縦横比を保った大きさ」のまま。縦横を別にするときは、サイズに掛ける**画面の**横・縦の倍率 `stretchX/Y`（開始）と `stretchEndX/Y`（終了。両方あるときだけ）を任意で持つ。未定義＝1（旧データと同じ）。動かすときは画面上の横・縦の大きさ（サイズ×倍率）をそれぞれ線形補間する（縦横比を変えていなければ従来と完全に同じ）。倍率の範囲は 1/12〜12（どのサイズからでも横・縦を 50〜600% に合わせられる）。
- **描画**: `translate → scale(stretch.x, stretch.y) → rotate → scale(renderScale)`。**回転より前**に掛けるので 90° 回転しても「横」は画面の横。1・1 のときは `ctx.scale` を呼ばず従来の描画列のまま。本プレビュー（standard は書き出し・2 画面も同じ `drawMediaItemVisualToCanvas`）、apple-safari、ミニプレビュー、カードサムネイルの 4 か所すべて同じ順。
- **UI**: 「サイズ」の見出しに「縦横比を固定」チェック（既定オン・リセットとの間は gap-3）。オンは従来の 1 本（aria「拡大率」）、オフは 1 文字ラベルの「横」「縦」の 2 本（aria「横の拡大率」「縦の拡大率」。画面上の％を表示し、変えるのは倍率だけ＝サイズは保つ）。縦横比を変えたカードは開いたときオフで表示。縦横比を変えたままオンに戻すと、その比率のままサイズで拡大・縮小し、実際の横・縦を注記する。要約・引き継ぎボタン・ミニプレビューは縦横比を変えていれば「横%×縦%」。チェック状態は UI だけ（保存しない）。
- **操作ごとの扱い**: 動かさないときは `updateStretch`（固定なら両端連動。`updateScale` と同じ）、動かすときは `updateMotionPoint(point, { stretchX })`（選んだ時点だけ）。サイズのくるくる・「100%にリセット」・「100%・中央に戻す」は縦横比も 1 へ。「開始倍率で固定」は開始の縦横比で固定。黒帯除去はサイズだけ（縦横比は保つ）。「画面いっぱいに合わせる（切り抜き）」は元の縦横比が前提なので倍率を 1 に戻してから合わせる。分割は分割地点の倍率、続きコピーは末尾の倍率で固定、通常コピーは複製、引き継ぎは前の素材の最後の倍率も入れる。`setMotionEnd` で倍率を省いた構図は開始の倍率のまま（縦横比だけが勝手に動かない）。縦横比を変えたカードは 2 画面表示の横位置の自動調整をしない。
- **保存・キー**: 保存・読込は `createMediaStretchStoragePatch`（変えていないカードはキーごと出さない＝旧データと同じ形。壊れた値は 1）。ポスター・Android キャッシュのキーは変えたカードだけ追記し、変えていないカードのキーは従来と同一。
- **注意**:
  - 新しい描画経路を足すときは `resolveMediaStretchFactor(item, scaleTime)` を回転より前に掛ける。サイズ（`resolveMediaScaleFactor`）へ倍率を混ぜない（ぼかしの補正・分割・端点の％表示がサイズ基準のため）。
  - `MediaComposition` を読むと `stretchX/Y` も必ず入る（1 でも）。構図を作り直す処理で倍率を落とすと縦横比が 1 に戻る。
  - 画像のぼかし（`prepareUniformMediaBlurSource`）はサイズ基準のままで、縦横比を変えるとぼかしも同じ比で伸びる（許容）。
  - 凍結レガシー（`src/components/turtle-video/usePreviewEngine.ts` / `src/hooks/usePlayback.ts` / `utils/canvas.ts drawMediaCentered`）はランタイム未使用なので対応していない。

### 13-347. サイズ（横・縦も同じ）の −/+ を 1% ずつにし、端数のある値からは整数へそろえる

- **ファイル**: `src/utils/mediaZoom.ts`（`MEDIA_SIZE_STEPPER_STEP` / `resolveMediaSizeStep`）, `src/components/media/ClipCompositionPanel.tsx`, `src/constants/sectionHelp.ts`, `src/test/clipMotion.ui.test.tsx`
- **要望**: サイズの調整を 1% 単位で行いたい。−/+ が 1 回 2.5% で、狙った値に合わせにくかった。
- **対策**: サイズ・横・縦の −/+ を 1% ずつにした（aria「拡大率を1増やす」など）。黒帯除去（102.5%）や切り抜き（例 133.3%）のような端数のある値からは、押した向きの整数へそろえる（102.5 で＋なら 103、−なら 102）。その後は 1% 単位で進む。スライダーの目盛り（13-307: 50〜200% は 0.5%）と数値欄の 0.1% 入力は変えない（利用者の選択）。
- **注意**: 目盛りを全域 1% にすると、50〜200% のバーの長さが約 65% から約 27% に戻って、指で動かすときの細かさが失われる。そのため、−/+ だけを変えた。ヘルプの「−/+ は 0.1% 刻み」は実装（2.5%）と食い違っていたので、「−/+ は 1% ずつ」に直した。

### 13-348. 動画カードの「背景音の除去」（当初「BGM の残し具合」。端末内 AI で声を残して BGM・雑音を減らす）【standard 限定】

- **ファイル**: `src/flavors/standard/voiceIsolation/`（`dfnDsp.ts` libDF の移植 / `dfnModel.ts` onnxruntime-web / `voiceIsolation.worker.ts` / `dfnWorkerEngine.ts`）, `src/utils/voiceIsolationService.ts` / `voiceIsolationMix.ts`, `src/flavors/standard/StandardApp.tsx`（エンジン登録）, `src/flavors/standard/export/exportEngine.ts`, `src/flavors/standard/preview/usePreviewEngine.ts` / `voiceCompanionAudio.ts`, `src/components/media/ClipBgmRemovalField.tsx` / `ClipItem.tsx` / `ClipsSection.tsx` / `TurtleVideo.tsx`, `src/stores/mediaStore.ts`（`updateBgmKeepRatio`）/ `projectStore.ts`, `src/hooks/useAutoSave.ts`, `public/models/deepfilternet3/`, `vite.config.ts`（worker es・実行時キャッシュ）, `scripts/generate-third-party-licenses.mjs`, テスト `dfnDsp` / `voiceIsolation` / `bgmRemoval.ui` / `projectStoreSave`。計画と検証の詳細は `Docs/specs/audio/2026-12-16_bgm-removal.md`。
- **仕様**: 「音量・再生速度」欄の「背景音の除去」＝除去の強さ 0〜100%（既定 0%＝処理しない・保存しない）。当初は「BGM の残し具合」（100% が元の音）だったが、BGM が主役のように読めるという指摘で名前と向きを改めた。保存値は残す割合 `bgmKeepRatio`（= 1 − 強さ）のままで、UI だけで変換する（`(100 − 強さ) / 100` で丸め誤差を出さない）。グラフの段名も「背景音」。DeepFilterNet3（MIT OR Apache-2.0）で素材ごとに 1 回だけ声を分け、`声 + 残し具合 ×（元 − 声）` で混ぜ直す。保存は任意の `bgmKeepRatio`（0〜1）。分離結果は保存せず、読み込み後に自動で分離し直す。iPhone/iPad には UI を出さない。
- **方式**: 公式 ONNX 3 つ（enc / erb_dec / df_dec）を onnxruntime-web の WASM 版（1 スレッド）で Worker 実行。STFT・ERB 特徴・正規化・マスク・Deep Filtering・LSNR の段は libDF をオフライン一括処理として移植し、公式 CLI の出力と照合した（合成音で完全一致）。モデルは読み込み時に `dfnStreamingGraph.ts` で書き換え（GRU 5 か所の初期状態を入力・最後の状態を出力に出し、時間方向の Pad 3 か所を Identity に）、`dfnStatefulRunner.ts` が区切り（10 秒）ごとに GRU の状態と直前のフレーム（enc 入力 2・df_dec の c0 4）を次の区切りへ渡す。区切っても通しの計算と完全に同じ（差 0）で、メモリは区切りの長さで決まる。
- **書き出し**: 事前レンダリングで、カードの音源（`item.file` / `item.url`）を混ぜ直した WAV（元の音と同じ時間軸・48kHz）に差し替えるだけ。速度変更の音程維持キャプチャ・デコード・伸縮・フェード・ディゾルブは既存経路のまま。用意できなければ元の音。
- **プレビュー**: 混ぜ直した WAV を鳴らす `<audio>` を `mediaElementsRef` の `voice:<id>` に登録し、動画要素の位置・速度・再生/停止を写す。音量・フェードは WebAudio のゲインで掛け、動画要素の音は 0（アクティブ・ディゾルブの前クリップ・2 画面の相手）。使わない分は毎フレーム停止。既存の「すべての media を止める」処理がそのまま効く。書き出し中は使わない。
- **配布**: 初回利用時だけ WASM 約 14.8MB＋モデル約 8.6MB を読み込む（事前キャッシュに入れず、`.onnx` / `assets/*.wasm` / Worker の JS を CacheFirst の実行時キャッシュへ）。アプリ本体の事前キャッシュの増加は約 15KB。
- **注意**:
  - 動画カードの音を扱う経路を新しく足すときは、`isBgmRemovalActive` なら混ぜ直した音（`getMixedVoiceAudio` / `peekMixedVoiceAudio`）を使うこと。元の `item.file` をそのまま使うと BGM が戻る。
  - 残し具合を変えると混ぜ直した WAV と URL が変わる。操作は編集前停止（`pausePreviewBeforeEdit`）を通し、使わなくなった ObjectURL は `releaseUnusedMixedAudio` で解放する。
  - onnxruntime-web は LICENSE を同梱しないので、告知は `scripts/third-party-notices/onnxruntime/` の上流原文を使う。版を上げたら同じ版の原文に差し替える。
  - 既知の制限: 書き出しのライブ音声の予備経路では元の音のまま。波形・音割れ検出・音量揃えは元の音で計算する。
  - **区切りで音が変わる不具合（2026-12-16 修正）**: 当初はモデルを 15 秒ずつ区切り、前 5 秒を慣らしとして付けて実行していた。GRU の記憶が区切りで途切れるため、15 秒より長い素材は 15 秒以降の約 10 秒が通しの計算と −9〜−15dB 違い、「最後のほうで音が変わる」と感じられた（15.04 秒の素材でも最後の 7 フレームだけ別の区切り）。通しで計算すると 30 秒で約 210MB 使うので、上の書き換えで状態を持ち越す方式にした。区切りに慣らし区間を足して近づける方式へ戻さないこと。ファイル末尾（先読みが 0 になる最後の 30ms）は、話の途中で切っても声の大きさの差が 1dB 以内で問題ない。
  - **声と BGM・雑音のグラフ（2026-12-16 追加）**: `ClipBgmLevelChart.tsx`（SVG・2 段。灰色＝処理前、色＝処理後）。分離し終えたとき、元の音（モノラル）と声から 0.05 秒ごとの平均二乗 Σv²・Σb²・Σvb（b ＝ 元 − 声）を一度だけ求めて保持する（`computeVoiceIsolationLevels`・`getVoiceIsolationLevels`）。成分は `resolveVoiceNoiseEnergies`: b のうち声と同じ向きの部分 c·v（c = Σvb/Σvv）を「AI が削った声」とみなし、元 = v(1+c) + 雑音、残し具合 k の音 = v(1+k·c) + k·雑音。正解のある合成音で、処理前の声・BGM の推定は平均 0.6dB / 0.3dB 以内、声の削れ量は相関 0.69〜0.79。AI の声が -60dBFS 未満の所は c = 0（声に混じった BGM の漏れが b と同じ形で相関が出るため。入れないと実素材の BGM だけの区間で BGM を声と数えた）、c は 10 まで。最初の版は「取り除いた音」を橙の線で出したが、残し具合を下げるほど線が上がって分かりにくい、声の削れが見えない、という指摘で 2 段に改めた。さらに「説明が長く項目を圧迫する」との指摘で、数値は各段の見出しの右（変化 -3.9dB / ほぼ無音、色で良し悪し）へ移し、凡例は 1 行、注意は声が 6dB 以上下がった所があるときだけ 1 行、グラフを出すときは「減らしています」の文を省いた（詳しい説明はヘルプへ）。プレビューの現在位置は 2 段を通す青い縦線（`resolveVideoSourceTime` で素材の秒へ。倍速・なめらか接続・トリムを反映、カードの範囲外では出さない）。表示はカードの使用範囲（トリム）だけ。モノラルでの近似（混ぜ直しはチャンネルごと）。
  - **開発サーバーでページが勝手に再読み込みされる（2026-12-16 修正）**: onnxruntime-web は機能を初めて使ったときに Worker の中で初めて読み込まれ、Vite の起動時の走査では見つからない。見つかった時点で「new dependencies optimized: onnxruntime-web/wasm / optimized dependencies changed. reloading」となってページ全体が再読み込みされ、読み込んだ素材が消えた（依存の最適化キャッシュを作り直したあと＝設定・lockfile の変更後や `--force` の後の初回だけなので「まれに」起きる）。`vite.config.ts` の `optimizeDeps.include: ['onnxruntime-web/wasm']` で起動時に最適化する。本番ビルドには関係しない。Worker の中だけで使う依存を足すときは同じ扱いにすること。
  - Node 環境のテスト（`dfnStreaming.test.ts`、`@vitest-environment node`）で実際のモデルを動かし、区切りの長さ（37 / 120 フレーム）によらず通しの計算と一致することを確かめている。`src/test/setup.ts` の jsdom 向けの置き換えは window があるときだけ行う。アプリの型設定は Node の型を含めないので、テストのファイル読み込みは動的 import と `import.meta.url` で行う。
  - **時間で変える（2026-12-17 追加）**: 「声のある所は弱め、声のない後半に向けて徐々に強めたい。急に変えると違和感が残るので緩やかなカーブで」という要望で、カードの中で強さを変えられるようにした（利用者が「点を置いて S 字カーブ」を選択。声に合わせた自動配置・2 本のスライダー案は不採用）。保存は任意の `bgmKeepCurve`（`BgmKeepPoint { sec, keepRatio }[]`。型は `types/index.ts`）で、あれば `bgmKeepRatio` より優先。時刻は**素材の秒**（トリム・速度・分割で動かない。分割すると両方が同じ点を持つ）。`normalizeBgmKeepCurve` で 0.01 秒・1% に丸め（`Math.round(x * 100) / 100`。`/ 0.01 * 0.01` だと 2.0300000000000002 になる）、時刻順・0.05 秒未満の近い点は後ろに書かれたほうを残す（追加・移動した点が勝つ）・最大 24 点。点と点の間は余弦の S 字（`createBgmKeepRatioSampler`。点の上で傾き 0・行き過ぎなし）、端の外は端の値。判定・キー・混ぜ直しは `resolveBgmKeepProfile`（一定／点）を通す: `isBgmRemovalActive` はどこかで 1 未満、キーは一定なら従来どおり `30`、点なら `c0-100_387-0_…`、`remixVoiceWithBackground` は 4096 標本ずつ k を求めて掛ける。`getMixedVoiceAudio` / `peekMixedVoiceAudio` / `getMixedAudioKey` は数か**カード（item）そのもの**を受け取る（書き出し・プレビュー・先読みは `item` を渡す。`item.bgmKeepRatio` だけを渡すと点が無視される）。グラフの声・背景音の段は 0.05 秒の区間の中央の時刻の強さで計算し（`createLevelBucketKeepRatioSampler`）、「除去の強さ」の段（分離前でも出す）を足した。欄は一定／時間で変える、「再生位置に点を追加」（その位置のカーブの値で置くので音は変わらない）、点ごとのスライダー・再生位置へ移す・消す（1 点は残す）。一定へ戻すと点を消し（一定の値は切り替え前のまま）、同じ画面のうちに戻すと点を戻す（押し間違い対策・保存しない）。`profile` は `useMemo` で作る（ClipItem は再生中に毎フレーム描き直すので、グラフの集計を毎回やり直さない）。実アプリ（ヘッドレス Chrome）で、点 0%→100%→50% の混ぜ直した音と書き出した音の、窓ごとの残す割合が S 字のカーブと一致（差の中央値 0.002・最大 0.03）、プレビューの追従 `<audio>` がその音を映像と同じ位置で鳴らすことを確認。
  - **スマホでの操作（2026-12-17 追加）**: PC は点ごとにスライダーを並べた形で好評だったが、スマホでは点 1 つが約 85px で縦に長くなり、上のプレビューまで戻って位置を合わせる必要があった。(1) グラフのタップ（click。touchstart で処理するとスクロールの指と衝突する）で `onSeekToTime`（TurtleVideo の `handleSeekFromClipCard` → 波形タップと同じ `handleSeekToTime`。書き出し中は無視）。素材の秒 → タイムラインの時刻は ClipItem で `resolveVideoLocalTimeAtSourceOffset`（速度・なめらか接続・トリム）、末尾は 0.02 秒手前に止める（ちょうど末尾は次のカードの先頭になる）。点の 12px 以内なら点の位置へ動かして選ぶ。`handleSeekFromClipCard` は `handleSeekToTime` の定義より後ろに置くこと（前に置くと依存配列の評価で未初期化の参照になる）。(2) スマホ幅（`matchMedia('(max-width: 767px)')`。ClipsSection のスマホ判定と同じ。テストの既定の matchMedia は false なので PC 表示）では点をボタンで 1 行に並べ、選んだ点 1 つだけを編集する。選択は時刻で覚える（追加・移動・削除で番号が変わるため）。実アプリ（390px・タッチ操作）で、タップで位置が動き画面が飛ばない、点のボタン・グラフの点の近くのタップで選べる、欄の高さは点 3 つで 431px・横のはみ出しなしを確認。PC 幅の表示と書き出しの音（カードどおり）は変わらないことも再確認。

### 13-349. 素材の位置（横・縦・移動）をプレビュー寸法基準の px とし、書き出しでも画面に対する割合を揃える

- **ファイル**: `src/utils/mediaPan.ts`（`scaleMediaPositionToCanvas`）, 両flavorの `preview/usePreviewEngine.ts`, `src/components/common/MiniPreview.tsx`, `src/components/common/ClipThumbnail.tsx`, `src/components/media/ClipItem.tsx`, `src/components/sections/ClipsSection.tsx`, テスト `mediaPan` / `overlayPreviewRefresh` / `clipThumbnail` / `clipThumbnailComposition`
- **問題**: 位置は px 保存で、設定欄の % もプレビュー幅（上限 1280）基準なのに、書き出し（上限 1920）でも px のまま足していた。「横 10%」がプレビューでは 10%、フルHDの動画では約 6.7% になり、出力品質を変えるだけで構図も変わった。並べて比較の自動 ±5% も同じ。
- **対策**: `resolveMediaPosition` の結果を `scaleMediaPositionToCanvas`（描く先の寸法 ÷ `previewWidth/Height`）に通して描く。プレビューでは倍率 1 で見た目は不変、書き出しとキャプチャだけがプレビューに揃う。保存データは変更なし。
- **互換**: ユーザー確認済みで「動画をプレビューに合わせる」を採用。位置を動かした過去のプロジェクトを 1280×720 より大きく書き出し直すと、以前の動画とは位置が変わる。
- **注意**:
  - 位置の px ⇔ % やミニ表示の基準には `width/height` でなく `previewWidth/previewHeight` を使う（`width/height` は書き出し中だけ書き出し寸法へ変わり、表示の % と構図が動く）。
  - 新しい描画経路を足すときは `resolveMediaPosition` だけで描かず、必ずこの換算を通す。

### 13-350. 動画カードの「人の声の除去」と「背景音・人の声の除去」の折りたたみ【standard 限定】

- **ファイル**: `src/flavors/standard/voiceIsolation/voiceRemovalDsp.ts`（新規）/ `voiceIsolation.worker.ts` / `dfnWorkerEngine.ts`, `src/utils/voiceIsolationMix.ts` / `voiceIsolationService.ts`, `src/components/media/ClipBgmRemovalField.tsx` / `ClipBgmLevelChart.tsx` / `ClipItem.tsx`, `ClipsSection.tsx` / `TurtleVideo.tsx`, `mediaStore.ts`（`updateVoiceKeepRatio`）/ `projectStore.ts` / `indexedDB.ts` / `useAutoSave.ts`, テスト `voiceRemovalDsp` / `voiceRemoval`（ほか 13-348 のテスト）
- **要望**: 背景音の除去と逆に、人の声だけを消したい。前半は背景音、後半は人の声、のような使い分けもしたい。欄が縦に長くなるのは避けたい。
- **対策（画面）**: どちらかを選ぶ切り替えにせず、独立した 2 本のスライダーを 1 つの折りたたみ（既定は閉じる。`ClipItem` の `isSoundRemovalOpen`）に入れた。閉じていても、使っている強さ（見出しの右）と、分離の進み具合・失敗（見出しの下）は出す。「時間で変える」の点は 1 組のまま、点が任意の `voiceKeepRatio` を持つ（点の並びを 2 組にすると、欄も操作も倍になる）。色は背景音＝橙、人の声＝緑でスライダー・グラフ・カーブをそろえ、声のカーブは破線にした。
- **対策（音）**: AI の分離は 13-348 と共通で 1 回だけ。`remixVoiceWithBackground` に「声を消した音」（`voiceFree`）を渡し、`vk ×（声 + k ×（元 − 声））+（1 − vk）× k × voiceFree` で混ぜる。vk = 1 のときは従来の式の分岐をそのまま通す（音もキャッシュのキーも変わらない。キーは声を減らすところだけ `v20` が付く）。
- **「声を消した音」を単純な「元 − 声」にしない理由**: AI の声は本物より 0.4〜2.3dB 小さく（モノラルなので左右の差も合わない）、引き算だと話している所の声が −10〜−17dB 残って聞こえる。`voiceRemovalDsp.ts` は (1) 前後 4 フレーム・周波数 ±3% の相関で倍率 H を求めて引く（|H| ≤ 2）、(2) 引いた声と響きの尾が残っているとみなして強く抑える（倍率は全チャンネル共通＝左右の定位を保つ）。処理は 1 秒の音あたり約 30ms（PC・1 スレッド）。
- **抑えの強さ（「−20dB と出るのに声が聞こえる」への対応）**: 最初は引いた声のパワーの 0.3 倍だけを抑えていて、響きの無い声では −14〜−23dB だったが、**部屋の響きがある声では −12dB 前後**しか下がらなかった（AI は響きを声として拾わないので引けない）。いまは引いた声の 10 倍（`RESIDUAL_POWER_RATIO`）と、1 フレームごとに 0.85 倍で減る尾の 10 倍（`TAIL_DECAY` / `TAIL_POWER_RATIO`）を抑える。響きなし 4 例・あり 4 例で声の残り −20〜−35dB（平均 −16 → −29dB）。代わりに話している最中の BGM は平均 −0.7 → −4.8dB、声の無い所は −0.2 → −0.9dB、声の無い音楽だけなら −0.1 → −0.3dB。
  - 試して採らなかった案: AI を 2〜3 回かける（1dB ほどしか変わらず時間が 2〜3 倍）、抑えた所を周りの背景音の大きさまで戻す（声の残りも −20dB まで戻る）、小さい漏れを無視するしきい値（声の無い所の改善が 0.1dB 未満）。
- **注意**:
  - 声を減らすカードの判定は `isVoiceRemovalActive`（点があれば点を優先）、混ぜ直した音を使うかは従来どおり `isBgmRemovalActive`（名前は背景音のままだが、人の声も含む）。
  - 「声を消した音」は元の音と同じ大きさのメモリを使うので、声を減らすカードがあるときだけ作り、無くなったら `releaseUnusedVoiceTracks` の 2 つ目の引数で捨てる。Worker へは移さずコピーで渡す（元の音と声は混ぜ直しにも使う）。
  - グラフの声の段は、消し切っても −28dB（`VOICE_REMOVAL_RESIDUAL_RATIO`。上の測定の平均）を目安に出す。抑えの強さを変えたら測り直して合わせる。相関で引いた残りは声と無相関になるので、消え残りを直接は測れない。
  - 「声も大きく下がった所」の注意は、わざと人の声を減らしている所を数えない。
  - 欄を開いた時点で解析を始める（`SoundRemovalPanel` の `useEffect` → `onAnalyze` → `requestVoiceIsolation`）。状態が未開始のときだけ頼む。失敗（error）で自動のやり直しをすると、音の無い動画で失敗を繰り返すので、やり直しはボタンだけにする。
  - グラフ（`ClipBgmLevelChart`）はどちらの決め方でもスライダーより上。解析中・失敗は `placeholder` で同じ場所に出す。操作の途中で出入りする文をスライダーより上へ置かない（スライダーが動いて押し間違える）。

### 13-351. AI原稿の「書いてほしいこと」（複数行）と、原稿作成モデルの Gemini Helium への更新

- **ファイル**: `src/utils/narrationScript.ts`（新規。`buildNarrationScriptRequest`）, `src/constants/index.ts`, `src/stores/uiStore.ts`（`aiPromptDetail`）, `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/sectionHelp.ts`, テスト `aiNarrationScriptInput.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。プロジェクトの保存形式は変更なし。
- **問題**: AI原稿の入力が 1 行だけで、入れたい内容を詳しく書けなかった。また原稿作成モデルが 2026-12-18 公開の `gemini-helium` より古かった。
- **対策**:
  - テーマは 1 行のまま、複数行の「書いてほしいこと（任意）」を追加。片方だけでも作成できる。改行はそのまま送る。テーマだけのときの指示文は以前と同じ。
  - `GEMINI_SCRIPT_MODEL` を `gemini-helium`（無料枠あり）に更新。使えないときの予備への切り替えと通知は従来どおり（13-5）。
- **注意**:
  - （→ 13-355 で選択式に戻した）モデルの選択欄は置かない。一度 Flash-Lite / Helium / Neon の選択式を作ったが、`gemini-4-neon` / `gemini-4-carbon` は有料プラン専用で無料では使えないため、利用者の判断で Helium だけにした（2026-12-25）。
  - Helium は既定の考える深さが HIGH なので `thinkingLevel: 'LOW'` を付ける。Gemini 4 系・Helium では `MINIMAL` や `thinkingBudget` は 400 になる。`temperature` / `topP` / `topK` も付けない。予備モデルには何も付けない。
  - TTS は `gemini-3.8-flash-tts` / `-lite-tts` が最新のため据え置き（2026-12-25 確認）。
  - 新規作成・既存ナレーションの再編集を開くときは、テーマと一緒に `aiPromptDetail` も空にする。

### 13-352. AIナレーションの補足・部分アクセントが、捨てられたり逆の意味で送られたりする不具合の修正

- **ファイル**: `src/utils/gemini38Tts.ts`, `src/utils/narrationDelivery.ts`（`isNarrationTonePresetLabel`）, `src/constants/sectionHelp.ts`, テスト `gemini38Tts.test.ts`
- **対象 flavor**: 共通（standard / apple-safari）。画面・保存形式は変更なし。
- **問題**（`buildGemini38TtsRequest` の出力を並べて確認）:
  - 補足は辞書に当たると最大 2 句の英語だけを送り、残りを捨てていた（「ゆっくり優しく、最後は元気に」→ `speaking slowly` だけ）。
  - 打ち消しも辞書に当たっていた（「早口にならないように」→ `speaking rapidly`、「ささやかないで」→ ささやき）。
  - 部分アクセントの自由入力は、辞書に無いとすべて `expressive`、英語は先頭 2 語だけになっていた。定型も `emphasize` / `fast` 等の旧タグのままで、公式の style の書き方（`speaking rapidly` 等）と違っていた。
  - 速さボタンと補足の速さが正反対のとき、両方を送っていた。【少し間】だけの区間を 1 区間として送っていた。
- **対策**: `resolveFreeStyleParts` が句読点ごとに、訳語だけ／訳語＋原文／原文だけ（打ち消し・一部分の指示）を選ぶ。部分アクセントは `resolvePartialAccentStyle` で同じ処理を通す。
- **注意**:
  - 辞書（`JA_STYLE_PHRASES`）へ足すときは、打ち消し（`STYLE_NEGATION_RE`）と「切なく」のような紛らわしい語のテストも足す。迷ったら原文を送る側に倒す。
  - 正規表現の後読み（`(?<!…)`）は古い Safari で構文エラーになるので使わない。
  - `narrationDelivery.ts` の `toneTag`（1 語の英語）は、競合判定と英語の手がかりにだけ使う。送る文の本体にしない。
  - 実際の API での聴き比べは未実施（2026-12-25 時点）。

### 13-353. AIナレーションの「声のアレンジ」（声の高さ・抑揚）

- **ファイル**: `src/utils/gemini38Tts.ts`（`GEMINI_38_VOICE_ADJUSTMENTS` / `setVoiceAdjustment`）, `src/components/modals/AiModal.tsx`（`VoiceArrangeRow`）, `src/constants/sectionHelp.ts`, テスト `aiNarrationAtmosphereCombo.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。
- **経緯**: 利用者の希望は Google の voice remixing（`POST /v1beta/voices` の `prompted.base_voice`）だったが、公式ドキュメントで有料プラン（Tier 1 以上）専用と分かり、利用者の判断で「無料でできる形」にした（2026-12-25）。無料枠でも使える `speech_metadata.style` の指示（`low pitch` 等）で行う。
- **保存**: 新しい保存項目は増やさず、`aiTtsStyleDetail` の定型句「声の高さ：低め」「抑揚：豊か」として残す。読み取りは「、」区切りの 1 句が完全一致のときだけ。`composeAtmosphereStyleDetail` を呼ぶ所は、必ず `adjustments` も渡す（渡し忘れると選択が消える）。
- **競合**: 補足 ＞ ボタン。部分アクセントの区間では、高さはそろえ、抑揚は外す（速さだけのアクセントは除く）。
- **注意**: 定型句の文言を変えるときは旧文言も読めるようにする。年齢・性別・訛りは公式指針で style に書かないよう案内されているので、ボタンとして足さない。

### 13-354. AIナレーションの「読み方の指定」「2人の掛け合い」「さらに長め」

> **13-362 で更新**: 話し方（雰囲気・声のアレンジ・補足）は、2 人共通から A・B 別々に変えた。

- **ファイル**: `src/utils/narrationDelivery.ts`, `src/utils/gemini38Tts.ts`, `src/utils/narrationScript.ts`, `src/utils/narrationReadings.ts`（新規）, `src/utils/narrationCaptionPlan.ts`（`CAPTION_HARD_BREAK`）, `src/components/modals/AiModal.tsx`, `src/components/modals/NarrationReadingPanel.tsx`（新規）, `src/components/TurtleVideo.tsx`, 保存まわり（`types` / `audioStore` / `uiStore` / `projectStore` / `indexedDB` / `useAutoSave`）, テスト `aiNarrationDialogueAndReadings.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。
- **設計**: 原稿は 1 つの文字列のまま、印で表す（13-162 の方針）。
  - 読み方 `［言葉｜読み］`: 音声へは読み、キャプションへは言葉。Gemini TTS に読み指定の公式機能が見つからないため、かなに置き換えて送る。
  - 話者 `【A】` `【B】`: 行頭に置く。次の印まで同じ人が話す。
- **送信**: 2 人とも話すときだけ `speech_config: { speakers: [{ speaker, voice }, …] }` とし、**すべての** content の `speech_metadata` に `speaker` を付ける（公式の条件。2 人ちょうど）。片方だけのときは、その人の声で 1 人用の形にする。1 人用の形は以前と同じ。
- **注意**:
  - 印を増やすときは `stripDeliveryMarkers`（表示・キャプション）、`buildCaptionSourceText`、`buildGemini38TtsRequest` の 3 つで扱いを決める。`clearAllDeliveryMarkers` と `wrapRangeWithTone` / `unwrapRangeTone` は語り口調と瞬間タグだけを外し、読み方と話者は残す。
  - キャプションは短いカードを前へまとめる処理（`mergeSmallTail`）がある。句点を補うだけでは話者をまたいでまとまるので、`CAPTION_HARD_BREAK` で分ける。
  - `AiModal` の `aiVoice` / `onVoiceChange` は「今選んでいる人（A / B）の声」。A の声そのものは `primaryVoice`。
  - `aiSecondVoice` を扱う所は `aiVoice` と同じ並び（保存・自動保存のハッシュ・再編集・候補の採用）。足し忘れると、掛け合いが 1 人読みで開く。
  - 2 人読み上げでは「話す人が変わる所で声が入れ替わる」という利用者報告が Google のフォーラムに複数ある（2026-11〜12。Google は解消済みと回答、その後の報告もあり）。画面で聞き比べを案内する。1 セリフずつ別に送ると声は安定するが、会話の流れが途切れるため採らない。
  - 実際の API での聴き比べは未実施（2026-12-25 時点）。

### 13-355. AI原稿の作成が返事を待ち続ける・エラーが見えない不具合の修正と、原稿を作る AI の選択

- **ファイル**: `src/utils/geminiErrors.ts`（新規）, `src/utils/narrationScriptGeneration.ts`（新規）, `src/components/modals/AiRequestStatus.tsx`（新規）, `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/constants/index.ts`, テスト `aiNarrationScriptErrors.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。プロジェクトの保存形式は変更なし。
- **問題**（利用者報告「原稿作成で応答が返ってこずに待たされる」）:
  - `fetch` に時間の上限が無く、返事が来ないと待ち続けた。
  - `setError` の表示先（`ErrorMessage`）はページ側にあり、全面を覆うスタジオ（`z-100`・黒 80%）の**裏に隠れて見えなかった**。原稿・音声の両方。
  - 通信エラー（`fetch` の `TypeError`）は、何も表示せずに終わっていた。
  - 予備の AI へ切り替えるのは「モデルが見つからない」と空の返事のときだけで、混雑（503）や上限（429）では止まっていた。
- **対策**:
  - 1 つの AI につき 60 秒（`SCRIPT_TIMEOUT_MS`。はじめは 25 秒だったが、利用者の環境で Helium が 25 秒を超えたため延ばした。本文を読み終わるまで）で打ち切り、`canTryAnotherModel` の失敗なら次の AI へ進む。
  - `describeGeminiHttpError` / `describeGeminiException` で種類に分け、日本語の見出しと対処を出す。原文は折りたたみに入れる。
  - 原稿は `aiScriptStatus`、音声は `aiSpeechError` で、スタジオの中に表示する。
- **注意**:
  - **スタジオを開いている間の失敗を `setError` で出さない**（見えない）。
  - 429 は `details[].violations[]` の `quotaId`（PerDay / PerMinute）と `quotaValue` で見分ける。`0` は「無料枠なし」で、待っても使えない。新しい API の `quota_exceeded`（1 日）/ `rate_limit_exceeded`（短時間）にも対応する。
  - 選択肢の並び順（Helium → 3.8 Flash → 3.5 Flash-Lite。利用者の指定）が、そのまま切り替えの順番になる。既定は Helium。
  - 3.8 Flash は既定の考える深さが MEDIUM なので、Helium と同じく `thinkingLevel: 'LOW'` を付ける（`minimal` は非対応）。3.5 Flash-Lite は既定が minimal なので付けない。
  - 中止・画面を閉じた後に結果が届いても反映しない（`aiScriptAbortRef` が自分のものかを確かめる）。スタジオを開くときは `cancelAiScript` で前回の表示も消す。
  - iPhone / iPad の Safari は、返事が無いと約 60 秒で自分から通信を切り、`TypeError` になる。上限の 9 割以上待った後の `TypeError` は `network` ではなく `timeout` とみなし、次の AI へ進める。
  - **返事が来ない主因は Google 側の混雑**（2026-12-25 22:40 JST に実 API で各 4 回計測。長めの原稿・OpenAI 互換の窓口）: 3.5 Flash-Lite は 4/4 成功で 1.5〜5 秒、Helium は 4/4 成功で 5〜18 秒、3.8 Flash は 0/4（503 が 2 回、60 秒待っても返事なしが 2 回）。3.8 Flash は `thinkingLevel` を外しても失敗したので、この設定は原因ではない。Helium の `LOW` は考える量を約 2,400 → 約 290 トークンに減らしていた。
  - 実 API での計測は利用者の無料枠を使う。回数を先に伝え、数回にとどめる。

### 13-356. AI原稿の「文章のスタイル」と、長さのスライダー（5〜60 秒）

- **ファイル**: `src/utils/narrationScript.ts`（スタイルの一覧と指示・秒数と文字数の換算）, `src/components/modals/AiModal.tsx`, `src/components/TurtleVideo.tsx`, `src/types/index.ts`（`NarrationScriptStyle`。`NarrationScriptLength` は廃止）, テスト `aiNarrationScriptInput.test.tsx`・`aiNarrationDialogueAndReadings.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。プロジェクトの保存形式は変更なし。
- **要点**:
  - 長さは秒数（number）で持つ。文字数の範囲は `getScriptCharRange` で求め、**画面の表示・AI への指示・できた原稿の秒数の目安（`estimateNarrationSeconds`）で同じ換算（1 秒 5.5 文字）を使う**。以前は指示が「約20秒＝100〜140 文字」、表示が 5.5 文字/秒で、指示どおりの原稿でも「約25秒」と表示されていた。
  - スライダーは `NumericSliderField`（`hideInput`）を使う。縦スクロール中の誤操作を防ぎ、−/＋ で 5 秒ずつ動かせる。生の `<input type="range">` を置かない。目盛り（0・15・30・45・60 秒）は `sliderTicks`、左端を最小値より小さくするのは `sliderMin`。目盛りは、つまみの半径ぶん内側へ寄せて中心に合わせる。
  - 操作中に変わる数字（秒数・文字数）は、`tabular-nums` と `w-[2ch]`・`w-[3ch]` で幅を固定する。右詰めの 1 つの文のままだと、桁数が変わるたびに前の文字まで左右に動く。
  - スタイルは「標準」だけ指示を足さない。他のスタイルでは基本の指示の「自然な口語文」を外す（「ナレーション」の文体とぶつかるため）。
  - 文章のスタイル（書き方）と、全体の話し方の雰囲気（声）は別の設定。名前や選択肢を混ぜない。
  - 文字数は「目安」と伝える。厳密に守らせる書き方は、考える AI の待ち時間を延ばすおそれがある。

### 13-357. AI原稿を作ったときの入力（テーマ・書いてほしいことなど）を、再編集で元に戻す

- **ファイル**: `src/types/index.ts`（`NarrationScriptPrompt`・`NarrationClip.aiScriptPrompt`）, `src/utils/narrationScript.ts`（`normalizeScriptPrompt`）, `src/components/TurtleVideo.tsx`, `src/stores/audioStore.ts`, `src/stores/projectStore.ts`, `src/utils/indexedDB.ts`, `src/hooks/useAutoSave.ts`
- **対象 flavor**: 共通（standard / apple-safari）。保存形式は任意項目 `aiScriptPrompt` の追加だけ（DB のバージョンは据え置き。旧データは未設定として読む）。
- **問題**: 再編集で開くたびにテーマと書いてほしいことを空にしていたため、少し直して作り直したいときに、入力し直す必要があった。
- **対策**: 4 項目を 1 つのオブジェクトにまとめてクリップに持たせる。候補（`AiNarrationTakeCandidate.scriptPrompt`）→ 採用 → 保存・読込・自動保存のハッシュ → 再編集、の順に通す。
- **注意**:
  - 原稿の作り方に項目を足すときは、`NarrationScriptPrompt` と `normalizeScriptPrompt` に加えれば、保存・読込・複製・分割には自動で付いてくる。
  - `replaceNarrationAudio` は項目を 1 つずつ写すので、クリップに新しい AI 項目を足すときはここにも足す。
  - 残すのは音声を作った時点の入力。原稿だけ作って閉じた場合は残らない。
  - 不具合解析用のデータ（`projectDiagnostics`）には利用者が書いた文章を出さない。

### 13-358. AIナレーションの原稿欄を広げ、書いた量に合わせて伸ばす

- **ファイル**: `src/components/modals/AiModal.tsx`（`#ai-narration-script`）
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 原稿欄がスマホで 128px（約 5 行）固定だった。長さを 60 秒（約 350 文字・15 行前後）まで選べるようになり、小さな枠の中でのスクロールが増えて編集しづらかった。
- **対策**: `rows={7}` ＋ `field-sizing-content` ＋ `min-h-44`。「書いてほしいこと」の欄（13-351）と同じ方式。
- **注意**:
  - 上限を外さない。欄が画面を埋めると、指が欄の中のスクロールに取られて、スタジオ全体を動かせなくなる。
  - 高さを固定する `h-*` を付けない（`field-sizing` が効かなくなる）。

### 13-359. 聞き比べ画面で原稿の全文を読めるようにする

- **ファイル**: `src/components/modals/TakeScriptPanel.tsx`, `src/components/modals/AiModal.tsx`, `src/utils/narrationDelivery.ts`（`buildScriptReviewText`）
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 原稿が 2 行で切れ、3 行目が半分だけ見えていた（`line-clamp` と縦の余白を同じ要素に付けると、余白の部分に次の行がのぞく）。続きを見る方法もなかった。小さい画面では、前の画面のスクロール位置のまま開いて、原稿が最初から隠れていた。
- **対策**: 全文を欄の中でスクロールできるようにし、表示の切り替わりでシートを先頭へ戻す。
- **注意**:
  - シートの中にスクロールする欄を足すときは、`onTouchStart` を止める。止めないと、欄を上へ戻す動きが「下へスワイプで閉じる」と判定され、スタジオが閉じる（入力欄は `isEditableTouchTarget` で除外済み）。
  - iOS はスクロールバーが普段見えないので、続きがあることを文字で示す。

### 13-360. ナレーションのキャプションを、原稿と声の突き合わせで置く（AI・通信なし）

- **ファイル**: `src/utils/narrationCaptionAlign.ts`, `src/utils/narrationDelivery.ts`（`buildSpokenChars`）, `src/hooks/useNarrationWaveform.ts`（`voiceRuns`）, `src/stores/captionStore.ts`, `src/components/TurtleVideo.tsx`, `src/components/modals/AiModal.tsx`, `src/components/sections/NarrationSection.tsx`, `src/utils/narrationCaptionPreference.ts`
- **対象 flavor**: standard（Android / PC）。`supportsNarrationCaptionGeneration` で切り替え・ボタンを出し分ける。保存項目 `Caption.narrationId` は共通（任意）。
- **問題**: 文字数比で置いてから近くの無音へ寄せる方式は、一度取り違えると後ろまでずれた（合成音声 84 本で、0.2 秒以内は 68%、最大 2.84 秒）。
- **対策**: 原稿はわかっているので音声認識は使わない。音声を声の区間と間に分け、原稿の拍数の見積もりと句読点を、動的計画法で全体が最も自然になるよう対応づける（同じ条件で 98%）。
- **注意**:
  - 突き合わせは**音源全体**で行い、トリム範囲は後から切り出す。分割・トリムしたクリップも `aiScript` は全文のまま。
  - 前から順に近い間へ寄せる処理へ戻さない。しきい値は、間が短い・余計な間がある・息が大きい音声でも確かめて変える。
  - 読み方の指定は、文字は元の表記、長さは指定した読みで数える。`【少し間】` などの印では必ずカードを分ける。
  - 自動で付けるときは、紐づかない既存のキャプションへ重ねない・消さない。
  - ナレーションの開始位置・分割・削除を変える処理を足すときは、紐づくキャプションも動かす。
  - 動画の長さで制限しない（動画を後から足す手順でも付ける）。動画の外のぶんは描画されないだけ。

### 13-361. キャプションを、言葉の途中で次のカードへ送らない

- **ファイル**: `src/utils/narrationCaptionPlan.ts`, `src/utils/captionStyle.ts`（`resolveCaptionLineCapacity`）, `src/components/TurtleVideo.tsx`
- **対象 flavor**: standard（Android / PC）。
- **問題**: 「最新型ワイヤレス｜イヤホンの」「耐熱ガラス製｜保存容器」「選ば｜れている」のように、名詞や動詞の途中で切れることがあった。描画は 1 枚 1 行で折り返さないので、縦の動画では 20 文字のカードの左右が画面からはみ出していた。
- **対策**:
  - 文節の境目以外は、実質禁止のコストにする。1 行に収まらないときも切らず、その 1 枚の `overrideFontSizeCustom` を小さくして収める。
  - 1 枚の長さは、動画の向きと文字の大きさから求めた「1 行に入る文字数」にする。
- **注意**:
  - `Intl.Segmenter` はひらがなを細かく切りすぎる（「選｜ば｜れ｜て」「も｜ふ」）。短いひらがなの語の前や、1 文字のひらがなの後の「助詞」を信用しない。
  - 漢字・カタカナ・英数字の語が続く所は、辞書では別の語でも 1 つの名詞として扱う。
  - 直すときは、幅 20・15・12・9・6 文字で多めの文を通し、別の形態素解析で「名詞と名詞の間」「助詞の前」「語の途中」が出ないか確かめる。

### 13-362. 掛け合いの話し方（雰囲気・声のアレンジ・補足）を A・B 別々にする

- **ファイル**: `src/utils/gemini38Tts.ts`（`secondDelivery` / `resolveBaseDelivery` / `composeSegmentStyle`）, `src/components/modals/AiModal.tsx`（`SpeakerSwitch` / `writeDelivery` / `changeDelivery`）, `src/components/TurtleVideo.tsx`, 保存まわり（`types` / `audioStore` / `uiStore` / `projectStore` / `indexedDB` / `useAutoSave`）, テスト `aiNarrationDialogueAndReadings.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 声は別々に選べるのに、話し方は 2 人共通だった。話し方の欄までスクロールすると「Aの声／Bの声」が画面の外に出て、誰の設定かも分からなかった。
- **対策**: B の分だけを任意の `aiSecondDelivery`（`{ tone, pace, styleDetail }`）に持つ。A は今までの `aiTtsTone` / `aiTtsPace` / `aiTtsStyleDetail` のまま。
- **注意**:
  - `AiModal` の `aiTtsTone` / `aiTtsPace` / `aiTtsStyleDetail` は「今選んでいる人（A / B）の設定」（`aiVoice` と同じ考え方）。A そのものは `primaryTone` 等。変えるときは `changeDelivery` を通す。B は 1 つのオブジェクトなので、項目ごとに続けて書くと前の変更が消える。
  - `aiSecondDelivery` が無い掛け合いは「A と同じ」。標準（`DEFAULT_NARRATION_DELIVERY`）として扱うと、以前の掛け合いを作り直したときに B の話し方が消える。
  - `aiSecondVoice` を扱う所には `aiSecondDelivery` も並べる。1 人読みでは保存しない。

### 13-363. AI原稿の掛け合いが、交互に返すだけの問答になるのを防ぐ

- **ファイル**: `src/utils/narrationScript.ts`（`getDialogueFlowDirections`）, テスト `aiNarrationDialogueAndReadings.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 指示で「A は進行、B は感想や質問を返す人」と役割を固定していたため、質問と答えの繰り返しになりやすかった。
- **対策**: 会話のつじつま（直前の話を受ける・立場と口調を変えない・食い違わない）を最優先に頼み、続けて話す・短く返すは、話の中身に理由がある所だけにさせる。短い原稿（10 秒以下）と、利用者が役割を書いたときは指示を変える。
- **注意**:
  - 「混ぜてください」だけを強めない。意味のない相づちや理由のない交代が増え、会話がばらばらになるおそれがある（利用者の要望: 整合性をとる・ランダムにしない）。変化を付ける指示は、つながりの指示より後に置く。
  - 「A・A・B・A」のような並びの見本は指示に入れない。毎回同じ並びを写しやすい。
  - 同じ人の行が続く原稿は正しい形。`normalizeGeneratedScript` などで交互に直さない。
  - 実際の AI での書きぶりは未確認（2026-12-26 時点）。

### 13-364. 状態が変わってもボタンの位置と大きさを変えない（全画面の点検）

- **ファイル**: `src/components/common/StableLabel.tsx`（新規）, `src/utils/keepPressedPosition.ts`（新規）, `src/components/common/SettingsAccordionHeader.tsx`, `src/components/modals/AiModal.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/modals/CaptionBulkAddModal.tsx`, `src/components/modals/ExportStatusModal.tsx`, `src/components/sections/PreviewSection.tsx`, `src/components/sections/ClipsSection.tsx`, `src/components/sections/BgmClipList.tsx`, `src/components/sections/NarrationSection.tsx`, `src/components/sections/CaptionSection.tsx`, `src/components/media/TimelineWaveform.tsx`, `src/components/media/ClipItem.tsx`, `src/components/media/CaptionItem.tsx`, テスト `buttonPositionStability.test.tsx`
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 聞き比べで「再生中」の札が増えるとボタンが次の行へ落ちた。ほかにも、声を押すたびに「最近使用した声」が並び替わって押したボタンが動く、BGM の「＋」を続けて押すと注記が出て下がる、再生と一時停止で両隣が 1px 動く、などがあった。
- **対策（どれを使うか）**:
  - 文字が替わるボタン: `StableLabel` で、出る可能性のある一番長い文字の場所を取る。場所取りの文字は `::before` で描くので、DOM の文字・読み上げ・テストの検索には出ない。
  - 出たり消えたりする注記: 無いときも 1 行出す、同じ場所で入れ替える、またはボタンの下に置く。
  - 使えないときだけ消すボタン: 消さずに `disabled` で薄くする。
  - アイコンの見た目の補正: `margin` ではなく `translate` を使い、ボタンは `h-*` / `w-*` で固定する。
  - 上の内容が増減するのが避けられない欄: スクロールする欄の `onClickCapture` に `keepPressedPosition` を渡す（今は AI スタジオだけ）。
- **注意**:
  - 「最近使用した声」の並びは `voiceChipIds`。`frequentVoices` から毎回作り直さない。
  - `flex-wrap` は、狭い画面や大きい文字のために残してよい。状態で中身の幅が変わらなければ、折り返し方も変わらない。
  - プレビューの操作部は `flex-col` で、音割れの注意は `order-1`、下の欄は `order-2`。間に部品を足すときは順番を確かめる。
  - 確かめ方: 同じ画面幅で、押す前と後・再生前と再生中のボタンの座標を比べる（幅 360 / 412 / PC）。jsdom では座標を測れない。

### 13-365. 音声エフェクト（ラジオ・電話・スタジアム・水中など。ボイスチェンジャーは 13-367）

> 音の作り方と選ぶ画面は 13-369・13-370 で作り直した。配線・優先順位・余韻の考え方はこの節のまま。

- **ファイル**: `src/utils/audioEffects.ts`（一覧・設定値・優先順位・余韻）, `src/utils/audioEffectGraph.ts`（音作り）, `src/utils/audioEffectLiveChain.ts`（プレビューへの差し込み）, `src/flavors/standard/audioEffectSelection.ts`, `src/flavors/standard/preview/previewAudioEffects.ts`, `src/flavors/standard/export/exportAudioEffects.ts`, `src/components/common/AudioEffectField.tsx`, 各カード・一括設定・ストア・保存, テスト `audioEffects` / `audioEffectGraph` / `audioEffect.ui`
- **対象 flavor**: standard のみ（`supportsAudioEffects`）。グラフと差し込みは `src/utils` に置いた。
- **設計**:
  - Web Audio の標準ノードだけで組み、プレビュー（AudioContext）と書き出し（OfflineAudioContext）で同じ `createAudioEffectGraph` を使う。響きと雑音は、種を固定した乱数から作る（毎回同じ波形）。
  - 配線は `source → エフェクト → gain`。gain から先（音量・フェード・出力先の切り替え）は従来のまま。
  - 一括は「カードの個別設定 → 一括」の順に決める（キャプションの個別設定と同じ。一括音量のようにカードの値を書き換えない）。
  - 動画は 100% 以下だと WebAudio を通らないので、エフェクトがあるときだけ `requiresProcessing` で WebAudio 経路へ入れる（一度入れたら戻さない経路ラッチは従来どおり）。
- **注意**:
  - MediaElementSource の行き先を空にしない（動画の再生が止まることがある）。つなぎ替えは「新しい先へつないでから古い先を外す」。
  - source を捨てる所では `releaseLiveAudioEffect` も呼ぶ（`detachAudioNode`・カード削除・一括クリア）。呼ばないと雑音と揺れのノードが残る。
  - 停止中はグラフを外して直結に戻す（鳴っていないカードの残響まで計算し続けないため）。
  - `LOUDNESS_MAKEUP_DB` は実測の補正表。帯域やひずみを変えたら測り直す（Edge の OfflineAudioContext で、読み上げの女声・それを低くした声・合成した音楽を通し、K 特性の実効値を元の音とそろえた）。
  - Biquad の lowpass / highpass の Q は dB 指定。WaveShaper の curve は差し替えず、強さは前後の gain で変える。
  - 余韻は、プレビュー（`resolvePreviewEffectTailVolume`）と書き出し（`connectExportAudioSource`）で同じ直線にする。
- **確認（2026-12-30・Windows の Edge headless で実アプリを操作）**:
  - 動画に電話: スピーカーへ出る音と書き出した MP4 の音で、6 帯域の比率の差は 0.6dB 以内。
  - ナレーションにスタジアム: 終わってから 1.2 秒後までの余韻の差は 1.5dB 以内。
  - 再生中に 7 回切り替えても再生は続き（最初に WebAudio へ移すとき約 0.15 秒の遅れ）、停止後の音は無音。
  - 未確認: Android 実機、人の耳での聞こえ方、「背景音の除去」との併用の実音。

### 13-366. 60fps の動画だけなら、書き出しを自動で 60fps・補間なしにする

- **ファイル**: `src/hooks/useAutoExportFrameRate.ts`（`useHasHighFrameRateSource.ts` を置き換え）, `src/utils/exportFrameRate.ts`（`classifySourceFrameRates` / `needsFrameInterpolationForHighFrameRate`）, `src/components/sections/PreviewSection.tsx`, `src/components/TurtleVideo.tsx`, テスト `useAutoExportFrameRate`
- **変更**: 13-339 の「自動では切り替えない」を、利用者の要望で改めた。すべての動画が 60fps 相当のときだけ切り替え、混在では案内だけにする。
- **注意**:
  - 自動で変えるのは「内訳が変わった瞬間」で、設定が初期値のままのときだけ。音量などの編集で `mediaItems` が作り直されても、もう一度は適用しない。
  - 保存データの読み込みは `clipListRestoreEpoch` で見分け、保存されている設定を使う。
  - fps を調べられない素材（WebM など）は 60fps と決めつけない。

### 13-367. ボイスチェンジャー（低い声・高い声・子ども・ヘリウム・別人の声）

> 目印の置き方・息の音・設定値は 13-369 で作り直した。Worklet と書き出しの組み込み方はこの節のまま。

- **ファイル**: `src/utils/voiceChangerDsp.ts`（声の処理）, `src/utils/voiceChanger.ts`（種類ごとの高さ・太さ、書き出し用の一括処理）, `src/utils/voiceChanger.worklet.ts`（プレビュー用 AudioWorklet）, `src/utils/audioEffectGraph.ts`（`prepareAudioEffect` / `GraphKit.voice`）, `src/flavors/standard/preview/useVoiceChangerPreload.ts`, `src/flavors/standard/export/exportAudioEffects.ts`（`applyExportVoiceChanger`）, テスト `voiceChanger` / `audioEffectGraph`
- **対象 flavor**: standard のみ（13-365 と同じ）。
- **設計**:
  - PSOLA（声の 1 周期ごとに波形を切り出して並べ直す）を自前で実装。並べる間隔で高さ、切り出した波形の伸び縮みで太さを変える。再生速度を変える方式と違い、長さは変わらない。
  - プレビューは AudioWorklet（約 55 ミリ秒遅れて鳴る）。書き出しは同じ計算を音源のデータへ直接掛け、遅れの分を詰める。Worklet を読み込めなくても、書き出しで元の声がそのまま出ることはない。
  - 残り（低音・高音の調整、音量合わせ、リミッター）は 13-365 のグラフを共用する。
- **注意**:
  - 書き出しの音源は、同じファイルを使うほかのカードと共有している。書き換えずに複製する。
  - `source.start` の第 3 引数（長さ）は音源側の秒数。再生速度を掛けない。
  - Worklet は `?worker&url` で読み込む（TypeScript と import をまとめるため）。`voiceChanger.ts` と `voiceChangerDsp.ts` に、DOM やストアを使うものを import しない。
  - 読み込みは非同期。`syncLiveAudioEffect` は終わるまで今の音のまま待つ。最初の再生の頭で元の声が漏れないよう、種類を選んだ時点で `useVoiceChangerPreload` が読み込む。
- **確認（2026-12-30・Windows の Edge headless）**:
  - 高さは狙いの ±6% 以内（日本語の読み上げの女声 1 種・倍率 7 通り）、太さは ±0.02 倍以内（日本語・英語の女声 2 種）。声の周期のはっきりさは、一番強く変えた「別人の声」でも元の 9 割以上。
  - 実アプリ: 初期値 70% でプレビューは 0.67 倍 / 1.50 倍（狙い 0.667 / 1.498）、書き出しと映像のずれは 0 ミリ秒。本番ビルドでも読み込めて効く。
  - 未確認: 人の耳での自然さ、実際の男性の声、BGM 入りの動画、Android 実機。

### 13-368. ソフトウェア更新の案内を 1 か所にまとめ、「更新を確認」の結果を必ず出す

- **ファイル**: `src/components/common/Toast.tsx`, `src/components/modals/SettingsModal.tsx`, `src/components/ReloadPrompt.tsx`, `src/stores/updateStore.ts`, テスト `settingsModalUpdateCheck` / `updateStore` / `modalBackdropBehavior`
- **対象 flavor**: 共通（standard / apple-safari）。
- **問題**: 更新の仕組みは動いていたが、結果が見えなかった。
  - トーストが `absolute`・z 200 で、設定画面（z 300）の裏に出ていた。ページの一番上に固定されるので、下へスクロールしていると設定画面でなくても見えない。
  - 確認できなかったとき（登録前・通信エラー）は、何も知らせていなかった。
  - 新しい版の読み込みが 4 秒で終わらないと「更新がありませんでした」と誤って出していた。
  - 新しい版が見つかると、右下の案内と設定画面の下の帯が同時に出ていた。設定画面では、押す前に自動で出ることもあった。
- **対策**:
  - トーストは `fixed`・z 450（どのモーダルよりも手前）。
  - 更新の確認結果は、ボタンの上の説明文と入れ替えて出す（5 種類の結果すべて。`StableLabel` で行数を取り、ボタンを動かさない）。
  - 見つかったが読み込み中なら `preparing`、読み込み失敗は `error` を返す。このページでの登録が終わる前は `getRegistration()` で確認する。
  - 案内は、メイン画面では `ReloadPrompt`（右下・自動）、設定画面では「ソフトウェア更新」の欄（「更新を確認」を押したときだけ）の 1 か所ずつ。設定画面を開いている間は `isPromptSuppressed` で `ReloadPrompt` を出さず、閉じると出る。設定画面の下の帯（`UpdateStatus`）は廃止した。
  - 「更新する」は「更新を確認」の隣に常に置き、見つかるまで `disabled`。見つかったときに「更新を確認」の場所へ出すと、続けて押したときに更新（再読み込み）してしまうため。
- **注意**:
  - 新しいモーダルを足すとき、z をトースト（450）より上げない。
  - 抑制中も `ReloadPromptInner` は残す（Service Worker の登録と、更新の実行を受け持つ）。描画だけを止める。
- **確認（2026-12-30・Windows の Edge headless）**: 版を入れ替えて、更新なし・あり・読み込みに 11 秒かかる・通信断・開いた直後に押す、の 5 通りで結果が出ること、設定画面を開いている間に見つかっても案内が出ず、閉じると出ること、設定画面の「更新する」で新しい版に切り替わることを確かめた。Android・iPhone の実機は未確認。

### 13-369. 音声エフェクトの音を、実際の音の仕組みに合わせて作り直す

- **ファイル**: `src/utils/audioEffectWaves.ts`（新規。響き・環境音の波形）, `src/utils/audioEffectGraph.ts`, `src/utils/voiceChangerDsp.ts`, `src/utils/voiceChanger.ts`, `src/utils/voiceChanger.worklet.ts`, `src/utils/audioEffects.ts`, テスト `audioEffectGraph` / `voiceChanger` / `audioEffects`
- **対象 flavor**: standard のみ。種類の ID と保存データは変えていない。
- **問題（利用者の感想）**: ラジオ・電話・無線機、スタジアム・ホール・お風呂・洞窟がそれぞれ似ている。スタジアムは「エコーが強いだけ」。ボイスチェンジャーが雑音っぽい。拡声器は好評（音を変えない）。
- **声の処理の原因と対策**:
  - 子音・息を 6ms の等間隔で重ねていたため、166Hz のうなりが付いていた → 間隔をばらつかせ、声の部分とは別に作って切り替える。
  - 目印を低い成分の山だけで決めていたため、位置が揺れて声がざらついていた → 1 つ前の周期と波形が一番よく重なる位置へ置く。隣り合う 2 つの粒を混ぜ、周期は前後 5 回の多数決で決める。
  - ロボットはリング変調をやめ、`monotone`（一定の高さ）で作る。書き出しの前処理の対象にもなる（`isVoiceChangerPreset('robot')` が true）。
- **響き**: 部屋の大きさから鏡像法で跳ね返りを並べ、密になったら雑音へつなぎ、5 つの帯域ごとに違う速さで弱める。
- **注意**:
  - **Web Audio の Biquad を数 Hz で使わない。** Edge で 1.3Hz のローパスは一定の入力に対して値が増え続けた（48kHz で 6.6 倍。5Hz で 1.14 倍、10Hz 以上は誤差 2% 以内）。ゆっくりした検出は `DelayNode` の組み合わせで作る（無線機の「ザッ」）。
  - 帯域の境目がゆるいと、長く残る低い帯域の高音が漏れて、全体が同じ長さで響く。`BAND_EDGES_HZ` は 1 次を 3 段重ねる。
  - 遅れて届く音（`arrivals`）を 1 点の強い成分で置かない。直接の声より強くなり、口の動きと 0.2 秒ずれて聞こえる。
  - 環境音は、声と同じスピーカー（帯域）か同じ部屋の響き（`into`）を通す。通さないと、上から貼り付けた雑音に聞こえる。
  - 音を変えたら `LOUDNESS_MAKEUP_DB` を測り直す（補正を外して -20 LUFS の男声 1・女声 2・音楽を通し、差を取る。音楽の重みは半分。重低音だけは音楽寄り）。
- **確認（2026-12-31・Windows の Edge headless、日本語の読み上げ 男声 1・女声 2）**:
  - 声: 周期のはっきりさ（HNR）は旧版より全種類で改善（+0.7〜3.2dB）。処理の重さはステレオでリアルタイムの 3〜4%（旧 2〜3%）。
  - 似かた（1/3 オクターブ帯域の平均・強弱・無音部の大きさの差。大きいほど違う）: ラジオと電話 6.7 → 19、ラジオとレコード 6.9 → 13、スタジアムとホール 5.2 → 9.8、ホールと洞窟 7.1 → 7.5。
  - 響くエフェクトでも、声の頭のずれは 25ms 以内。書き出しとプレビューのグラフの帯域比の差は 0.3dB 以内（ロボット・無線機・洞窟）。
  - 未確認: 人の耳での聞こえ方、Android 実機、実際に録音した声（読み上げ音声だけで確認）。

### 13-370. 音声エフェクトを、分類・タイル・試聴で選ぶ

- **ファイル**: `src/components/common/AudioEffectField.tsx`, `src/utils/audioEffectAudition.ts`（新規）, `ClipItem` / `BgmClipList` / `NarrationSection` / `ClipAudioSettingsPanel`（`getAuditionSource` を渡す）, テスト `audioEffect.ui` / `audioEffectAudition`
- **対象 flavor**: standard のみ（`supportsAudioEffects`）。
- **問題**: 20 種類が 1 つのドロップダウンに並び、選びにくい。聞き比べるにはプレビューの再生が要る。
- **対策**: AI ナレーションの話し方と同じボタンの並びにした。音を変える場面は限られるので、カードでは `SettingsAccordionHeader` で普段は閉じ、使っている種類の名前だけを見出しに出す。開くと 4 分類 × 最大 6 タイルがすぐ並ぶ（もう 1 段の開閉は作らない）。一括設定はチェックで現れる欄なので `isCollapsible={false}`。「試聴」はカードの音を専用の `<audio>` と AudioContext で鳴らし、プレビューと同じ `syncLiveAudioEffect` で掛ける。
- **注意**:
  - 1 分類は 6 つまで・タイルの名前は 6 文字まで（テストで固定）。分類を替えても下が動かないよう、空きのタイルも場所を取る。
  - 試聴はプレビューの再生中・書き出し中は止めて無効にする（音が重なる）。欄やカードを閉じたときも止める（停止ボタンが見えなくなるため）。
  - 試聴は元の素材の音を使う。「背景音の除去」・再生速度・フェードは反映しない。
  - `getAuditionSource` は押したときに呼ぶ関数で渡す（再生位置が動くたびに描画し直さない）。
- **確認（2026-12-31・Windows の Edge headless、開発版と本番ビルド）**: 試聴中に選び替えると同じ所から鳴り直し、声の高さが変わる（元 147Hz → ロボット 120Hz、低い声 93Hz、高い声 240Hz）。止めると AudioContext が閉じ、プレビューを再生すると試聴は無効になる。390px 幅と 1280px 幅で、はみ出しなし。Android 実機は未確認。

### 13-371. 音声エフェクトを分類ごとに重ねる・アニメ声（抑揚を広げる）

- **ファイル**: `src/types/index.ts`（`AudioEffectLayer` / `AudioEffectSettings`）, `src/utils/audioEffects.ts`, `src/utils/audioEffectGraph.ts`, `src/utils/audioEffectLoudness.ts`（新規。音量合わせの表）, `src/utils/audioEffectLiveChain.ts`, `src/utils/voiceChangerDsp.ts`, `src/utils/voiceChanger.ts`, `src/components/common/AudioEffectField.tsx`, 書き出し・先読み・試聴・保存, テスト `audioEffects` / `audioEffectGraph` / `audioEffect.ui` / `voiceChanger` / `projectStoreSave`
- **対象 flavor**: standard のみ（13-365 と同じ）。
- **データ**: `{ layers: [{ preset, strength, noise }] }`。空の配列は「このカードには掛けない」（以前の `none`）、`undefined` は未設定（一括に従う）。並べ替えと「1 分類 1 つ」は `sortLayers` が保証するので、`layers` を直接組み立てず `createAudioEffectSettings` / `replaceAudioEffectLayer` を使う。以前の形式は `normalizeAudioEffectSettings` が変換する。
- **音**: 1 種類ぶんのグラフ（`createLayerGraph`）を直列でつなぐだけ。作り直しの要否は `getAudioEffectGraphKey`（音が変わる段の種類の並び）で見る。
- **音量**: 種類ごとの表だけだと、重ねたときに -13〜+7dB ずれた（無線機＋隣の部屋など。前の段で削った音域を次の段が当てにしているため）。隣り合う組の差を実測して `PAIR_MAKEUP_DB` に持つ。種類の音を変えたら、`LOUDNESS_MAKEUP_DB` → `PAIR_MAKEUP_DB` の順に測り直す。
- **アニメ声**: 高さを上げるだけでは「高い声」「子どもの声」と区別が付かない。話す人の声の中心の高さを追いかけ（4 秒の平均）、そこからの上下を 1.6〜1.8 倍に広げる。中心の高さと口の細さは目標値へ寄せるので、男声でも女声でも同じ声に近づく。
- **注意**:
  - 抑揚は前後 ±4 hop（20ms）でならしてから広げる。1 周期ごとの揺れまで広げると声が震える。周期の読み違いを広げないよう、約 1 オクターブで頭打ちにする。
  - 書き出しは、先に中心の高さを調べて `setCenterHz` で渡す（出だしから狙いの高さになる）。プレビューは再生しながら追いかけるので、最初の 1 音だけ少し違うことがある。
  - Worklet のパラメーターは `NEUTRAL_VOICE_PARAMS` のキーから作る。増やすときはここへ足せば両方に届く。
  - 高さの倍率の下限（`PITCH_RATIO_RANGE.min`）を 0.35 にすると、高い声をロボットの 120Hz まで下げきれず、一本調子が崩れた。0.2 にしてある。
  - 声の処理を使えない環境では、声の段だけを素通しにして、機器や場所は掛ける。
- **確認（2026-12-31・Windows の Edge headless、日本語の読み上げ 男声 1・女声 2）**:
  - アニメ女性は元の声によらず 364〜372Hz、抑揚の幅は 7.6〜8.4 半音 → 11.5〜13.3 半音。処理の重さはリアルタイムの約 4%。
  - 148 通りの組み合わせで、体感音量のずれが 3dB を超えるのは 7 通り（すべて 3 つ重ね。最大 -7.9dB）。
  - 3 つ重ね（高い声＋拡声器＋スタジアム）と 2 つ重ね（アニメ女性＋ラジオ）で、書き出しとプレビューのグラフの帯域比の差は 0.2dB 以内、映像とのずれは 15ms 以内。
  - 未確認: 人の耳での聞こえ方、Android 実機（重ねたときの負荷を含む）、実際に録音した声、2 人以上が話す素材。
