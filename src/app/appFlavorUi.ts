import type { AppFlavor } from './resolveAppFlavor';

/**
 * UI から操作可能にする機能の flavor 境界。
 *
 * apple-safari は v5.3 時点の安定した編集体験を維持し、それ以降に追加した
 * Android / PC 向け機能を表示しない。保存スキーマの互換性とは分離して扱う。
 */
export interface AppFlavorUiCapabilities {
  supportsOutputQualitySelection: boolean;
  supportsAspectRatioSelection: boolean;
  supportsMediaTrimFromPreview: boolean;
  supportsMediaRotation: boolean;
  supportsMediaBlur: boolean;
  /** 色合い（手動調整・前の素材に合わせる自動補正） */
  supportsMediaColor: boolean;
  supportsBulkMediaMute: boolean;
  supportsClipAudioSettings: boolean;
  /** 動画カードの「背景音・人の声の除去」（端末内 AI で声を分け、背景音または人の声を減らす） */
  supportsBgmRemoval: boolean;
  /** 音声エフェクト（ラジオ風・電話・スタジアム・水中など）。動画・BGM・ナレーションの各カードと一括設定 */
  supportsAudioEffects: boolean;
  supportsWatermark: boolean;
  supportsNarrationCaptionGeneration: boolean;
  supportsVideoTitle: boolean;
  supportsCaptionOutlineAndColor: boolean;
  supportsCaptionIndividualBlur: boolean;
  supportsCaptionBackground: boolean;
  supportsBulkCaptionDelete: boolean;
  supportsProjectPoster: boolean;
  /** 書き出しフレームレートの選択（30fps 標準 / 60fps なめらか） */
  supportsExportFrameRateSelection: boolean;
}

export function getAppFlavorUiCapabilities(appFlavor: AppFlavor): AppFlavorUiCapabilities {
  const supportsStandardFeatures = appFlavor === 'standard';

  return {
    supportsOutputQualitySelection: supportsStandardFeatures,
    supportsAspectRatioSelection: supportsStandardFeatures,
    supportsMediaTrimFromPreview: supportsStandardFeatures,
    supportsMediaRotation: supportsStandardFeatures,
    supportsMediaBlur: supportsStandardFeatures,
    supportsMediaColor: supportsStandardFeatures,
    supportsBulkMediaMute: supportsStandardFeatures,
    supportsClipAudioSettings: supportsStandardFeatures,
    supportsBgmRemoval: supportsStandardFeatures,
    supportsAudioEffects: supportsStandardFeatures,
    supportsWatermark: supportsStandardFeatures,
    supportsNarrationCaptionGeneration: supportsStandardFeatures,
    supportsVideoTitle: supportsStandardFeatures,
    supportsCaptionOutlineAndColor: supportsStandardFeatures,
    supportsCaptionIndividualBlur: supportsStandardFeatures,
    supportsCaptionBackground: supportsStandardFeatures,
    supportsBulkCaptionDelete: supportsStandardFeatures,
    supportsProjectPoster: supportsStandardFeatures,
    supportsExportFrameRateSelection: supportsStandardFeatures,
  };
}

export interface AppFlavorBadge {
  label: string;
  compactLabel: string;
  title: string;
  className: string;
}

export interface DownloadRouteInfo {
  label: string;
  description: string;
}

export interface SaveLoadRuntimeGuidance {
  title: string;
  summary: string;
  bullets: string[];
}

export function getAppFlavorBadge(appFlavor: AppFlavor): AppFlavorBadge {
  if (appFlavor === 'apple-safari') {
    return {
      label: 'Apple Safari 動作モード',
      compactLabel: 'Safari動作',
      title: 'iPhone / iPad Safari 向けの安定動作優先モードです',
      className: 'border-amber-400/40 bg-amber-500/10 text-amber-200',
    };
  }

  return {
    label: '標準モード',
    compactLabel: '標準',
    title: 'Android / PC 向けの標準モードです',
    className: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200',
  };
}

export function getDownloadRouteInfo(input: {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
}): DownloadRouteInfo {
  if (input.supportsShowSaveFilePicker) {
    return {
      label: '保存先ダイアログ',
      description: '対応ブラウザでは保存先ダイアログが開き、保存場所を選べます。',
    };
  }

  if (input.appFlavor === 'apple-safari') {
    return {
      label: 'ブラウザの共有・ダウンロード',
      description: 'Apple Safari では、ブラウザの共有メニュー、または通常のダウンロード手順で保存します。',
    };
  }

  return {
    label: 'ブラウザの標準ダウンロード',
    description: 'このブラウザでは通常のダウンロード手順で保存します。',
  };
}

export function getAppFlavorSupportSummary(appFlavor: AppFlavor): string {
  if (appFlavor === 'apple-safari') {
    return 'iPhone / iPad の Safari は安定動作優先の動作モードです。基本編集・保存・書き出しを優先し、新しい機能の追加や改善は標準モードが先行する場合があります。';
  }

  return 'Android / PC は標準モードです。iPhone / iPad の Safari は安定動作を優先する動作モードとして分離して扱います。新しい機能の追加や改善は標準モードを優先し、保存や書き出しもブラウザの対応機能に合わせて最適化されます。';
}

export function getDownloadHelpSentence(input: {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
}): string {
  if (input.supportsShowSaveFilePicker) {
    return '対応ブラウザでは保存先ダイアログを利用し、未対応ブラウザでは標準ダウンロードに切り替わります。';
  }

  if (input.appFlavor === 'apple-safari') {
    return 'Apple Safari 動作モードでは、ブラウザの共有メニュー、または通常のダウンロード手順で保存します。';
  }

  return 'このブラウザでは標準ダウンロードを利用します。';
}

export function getPreviewRuntimeNotice(input: {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
}): { title: string; description: string } | null {
  if (input.appFlavor !== 'apple-safari') {
    return null;
  }

  return {
    title: 'Apple Safari 動作モード',
    description:
      'この環境では安定動作を優先します。書き出し中は画面を切り替えず、作成後の保存は '
      + 'ブラウザの共有メニュー、または通常のダウンロード手順をご利用ください。',
  };
}

export function getSaveLoadRuntimeGuidance(input: {
  appFlavor: AppFlavor;
  supportsShowSaveFilePicker: boolean;
}): SaveLoadRuntimeGuidance {
  const downloadRoute = getDownloadRouteInfo(input);

  if (input.appFlavor === 'apple-safari') {
    return {
      title: 'Apple Safari 動作モード',
      summary:
        '保存データはブラウザ内に保持されます。Safari は通常タブ、ホーム画面追加、プライベートブラウズで保存領域が分かれる場合があります。',
      bullets: [
        `ファイル保存は ${downloadRoute.label} を利用します。`,
        '保存データを確認するときは、保存したときと同じ開き方（通常タブまたはホーム画面アイコン）で開いてください。',
        'プライベートブラウズは正式サポート対象外です。',
        '新しい機能の追加や改善は標準モードが先行する場合があります。',
      ],
    };
  }

  return {
    title: '標準モード',
    summary:
      '保存データはブラウザ内（IndexedDB）に保持され、手動保存（3枠）と自動保存（1枠）で管理されます。',
    bullets: [
      `ファイル保存は ${downloadRoute.label} を利用します。`,
      '自動保存は定期的に上書きされるため、不要に保存データが増え続けない構成です。',
      '新しい機能の追加や改善は標準モードが先行します。',
    ],
  };
}
