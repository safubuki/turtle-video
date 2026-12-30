# プラットフォーム分離（flavor 境界）リファレンス

Turtle Video は起動時（`src/app/AppShell.tsx` / `src/app/resolveAppFlavor.ts`）に `resolveAppFlavor()` を 1 回だけ評価し、Android / PC 向けの `standard` と、iPhone / iPad Safari 向けの `apple-safari` に runtime ownership を分離している（旧 `turtle-video-platform-targeting` スキルから統合）。

## 「完全分離」の定義

このプロジェクトでいう完全分離は、`standard` と `apple-safari` が runtime ownership を共有しない状態を指す（コードを全面複製する意味ではない）。

- `standard` 修正で `apple-safari` runtime を直接触らなくてよい
- `apple-safari` 修正で `standard` runtime を直接触らなくてよい
- shared contract / schema を変えたときだけ両 flavor の影響確認が必要

## Target Flavor の振り分け

| 依頼の表現 | 対象 flavor | 主な変更先 |
|---|---|---|
| Android向け / PC向け / 標準モード / `standard` | `standard` | `src/flavors/standard/` |
| iPhone向け / iPad Safari向け / Safari向け / `apple-safari` | `apple-safari` | `src/flavors/apple-safari/` |
| 両方対応 / 共通化 / 保存スキーマ変更 | `shared` + 両 flavor 確認 | contract / schema / pure utility / 共通 UI |

- 「iPhone 向け」だけで Safari 以外も含む可能性がある場合は必要に応じて確認する。
- 両系統に効く変更でない限り、shared 側を先に触らない。

## 境界ごとの主なファイル

| 領域 | `standard` | `apple-safari` | 共有契約・正本 |
|---|---|---|---|
| Entry / Shell | `src/flavors/standard/StandardApp.tsx` | `src/flavors/apple-safari/AppleSafariApp.tsx` | `src/app/AppShell.tsx`<br>`src/app/resolveAppFlavor.ts`<br>`src/app/PlatformCapabilitiesContext.tsx` |
| Preview | `src/flavors/standard/standardPreviewRuntime.ts`<br>`src/flavors/standard/preview/` | `src/flavors/apple-safari/appleSafariPreviewRuntime.ts`<br>`src/flavors/apple-safari/preview/` | `src/components/turtle-video/previewRuntime.ts` |
| Export | `src/flavors/standard/standardExportRuntime.ts`<br>`src/flavors/standard/export/`（`useExport.ts` / `exportEngine.ts` 等） | `src/flavors/apple-safari/appleSafariExportRuntime.ts`<br>`src/flavors/apple-safari/export/`（`useExport.ts` / `exportEngine.ts` / `iosSafariMediaRecorder.ts` 等） | `src/components/turtle-video/exportRuntime.ts` |
| Save / Load | `src/flavors/standard/standardSaveRuntime.ts` | `src/flavors/apple-safari/appleSafariSaveRuntime.ts`<br>`src/flavors/apple-safari/save/persistenceHealth.ts` | `src/components/turtle-video/saveRuntime.ts`<br>`src/stores/projectPersistence.ts`<br>`src/stores/projectStore.ts` |
| Voice Isolation / 音声エフェクト | `src/flavors/standard/voiceIsolation/`<br>`src/flavors/standard/audioEffectSelection.ts` | —（`standard` 専用機能） | `src/app/appFlavorUi.ts` |
| UI / Help | — | — | `src/app/appFlavorUi.ts`（UI capability 正本）<br>`src/constants/sectionHelp.ts`<br>`src/components/Header.tsx`<br>`ClipsSection.tsx` / `CaptionSection.tsx` / `NarrationSection.tsx` / `PreviewSection.tsx` / `SettingsModal.tsx` / `SaveLoadModal.tsx` / `SectionHelpModal.tsx` |

## 守るべき原則

- `standard` 専用修正は `src/flavors/standard/`、`apple-safari` 専用修正は `src/flavors/apple-safari/` に閉じる。
- `TurtleVideo.tsx` や共通 UI へ `isIosSafari` などの platform 直判定・Safari workaround を戻さない。
- UI 機能の出し分けや案内文は `src/app/appFlavorUi.ts` と `getSectionHelpContent()` を正本にする。
- 保存スキーマの互換性（shared schema）は維持し、挙動差は flavor 側の runtime 注入境界で吸収する。

## 変更種別ごとの確認チェック

- **`standard` のみ変更**: `src/test/standardFlavorRegression.test.ts` を確認。Safari workaround を shared へ戻していないか確認する。
- **`apple-safari` のみ変更**: `src/test/appleSafariFlavorRegression.test.ts` を確認。preview 変更は video→image→video・BGM mixed routing・visibility / seek 復帰、export 変更は MediaRecorder 優先経路と fallback を確認する。
- **shared schema / utility / 判定変更**: `standardFlavorRegression.test.ts`、`appleSafariFlavorRegression.test.ts`、`src/test/resolveAppFlavor.test.ts`、`src/test/stores/projectStoreSave.test.ts` を確認し、可能なら `npm run quality:gate` を通す。
- **UI / Help 変更**: `src/app/appFlavorUi.ts` 経由の分岐になっているか、flavor ごとの案内・表示差分テスト（`sectionHelp.test.ts` / `headerFlavorBadgePlacement.test.tsx` 等）が通るか確認する。

## 変更後の報告項目

flavor 境界に関わる変更では、完了報告に次の 5 点を含める。

1. 対象にした flavor（`standard` / `apple-safari` / `shared`）
2. shared 側への波及有無
3. 変更した boundary（Preview / Export / Save / UI-Help / Schema）
4. 固定した回帰テスト
5. 追加の実機確認の要否

## 詳細ドキュメント

- `Docs/architecture/2026-04-12_プラットフォーム分離構造概要.md`
- `Docs/architecture/2026-04-12_プラットフォーム分離再設計方針.md`
