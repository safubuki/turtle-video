/**
 * @file index.ts
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description アプリケーション全体で使用される型定義（インターフェース、型エイリアス）。
 */

/**
 * Gemini TTS / Google AI Studio の prebuilt voice 名。
 * 公式ドキュメント（speech-generation#voices）の 30 声と一致させる。
 * @see https://ai.google.dev/gemini-api/docs/speech-generation#voices
 */
export type VoiceId =
  | 'Zephyr'
  | 'Puck'
  | 'Charon'
  | 'Kore'
  | 'Fenrir'
  | 'Leda'
  | 'Orus'
  | 'Aoede'
  | 'Callirrhoe'
  | 'Autonoe'
  | 'Enceladus'
  | 'Iapetus'
  | 'Umbriel'
  | 'Algieba'
  | 'Despina'
  | 'Erinome'
  | 'Algenib'
  | 'Rasalgethi'
  | 'Laomedeia'
  | 'Achernar'
  | 'Alnilam'
  | 'Schedar'
  | 'Gacrux'
  | 'Pulcherrima'
  | 'Achird'
  | 'Zubenelgenubi'
  | 'Vindemiatrix'
  | 'Sadachbia'
  | 'Sadaltager'
  | 'Sulafat';
/** AI原稿の文章のスタイル（文体）。声の話し方（NarrationTtsTone）とは別 */
export type NarrationScriptStyle = 'standard' | 'narration' | 'emotional' | 'friendly' | 'explain' | 'comical';

/** AI原稿を作るときの入力。ナレーションに残し、再編集で開いたときに元へ戻す */
export interface NarrationScriptPrompt {
  theme: string;
  detail: string;
  style: NarrationScriptStyle;
  /** 長さの目安（秒） */
  seconds: number;
}
/** 原稿を作る AI（すべて無料枠あり） */
export type NarrationScriptModel = 'gemini-helium' | 'gemini-3.8-flash' | 'gemini-3.5-flash-lite';
/** Gemini 3.8 TTS 音声エンジン（旧保存データの 'legacy' は読込・編集時に既定へ移行する） */
export type NarrationTtsEngine = 'gemini-3.8-flash-tts' | 'gemini-3.8-flash-lite-tts';
export type NarrationTtsTone = 'natural' | 'warm' | 'calm' | 'energetic' | 'clear';
export type NarrationTtsPace = 'normal' | 'slow' | 'fast';
/** 1 人分の「全体の話し方」（雰囲気・速さ・高さ・抑揚・補足） */
export interface NarrationDeliverySettings {
  tone: NarrationTtsTone;
  pace: NarrationTtsPace;
  /** 雰囲気の定型句・声のアレンジ・利用者が書いた補足をつないだ文 */
  styleDetail: string;
}
/** AI ナレーションスタジオで 1 回に同時生成するパターン数 */
export type AiNarrationTakeCount = 1 | 2 | 3;

/** 複数パターン同時生成時にモーダル内で聞き比べ・個別保存・採用する候補テイク */
export interface AiNarrationTakeCandidate {
  id: string;
  /** 1 始まりの候補番号（案1 / 案2 / 案3） */
  takeNumber: number;
  blob: Blob;
  blobUrl: string;
  duration: number;
  /** 採用時にタイムラインのクリップ名として使うファイル名 */
  baseFileName: string;
  /** 聞き比べ中に念のため個別保存するときのファイル名（案番号付き） */
  downloadFileName: string;
  voice: string;
  /** 掛け合いの 2 人目（B）の声。1 人読みでは空か未設定 */
  secondVoice?: string;
  /** 掛け合いの 2 人目（B）の話し方。1 人読みでは未設定 */
  secondDelivery?: NarrationDeliverySettings;
  voiceLabel: string;
  script: string;
  scriptPrompt?: NarrationScriptPrompt;
  voiceStyle: string;
  narrationScene: string;
  ttsEngine: NarrationTtsEngine;
  ttsTone: NarrationTtsTone;
  ttsPace: NarrationTtsPace;
  ttsStyleDetail: string;
}

/**
 * 声の性別ラベル。
 * Google Cloud Gemini-TTS の Voice options 表（Female / Male）に準拠。
 * @see https://docs.cloud.google.com/text-to-speech/docs/gemini-tts#voice_options
 */
export type VoiceGender = 'female' | 'male';

/** 声一覧の性別絞り込み（UI 用） */
export type VoiceGenderFilter = 'all' | VoiceGender;

// ボイスオプション（公式に公開されている項目のみ）
export interface VoiceOption {
  id: VoiceId;
  /** 表示名（公式 voice_name と同じ） */
  label: string;
  /**
   * 公式 trait の表示用。
   * 英語 trait（Bright 等）の日本語訳 + 原文。
   * @see https://ai.google.dev/gemini-api/docs/speech-generation#voices
   */
  desc: string;
  /** 性別（Cloud TTS 公式表） */
  gender: VoiceGender;
  /** 公式英語 trait（Bright 等） */
  traitEn: string;
}

// クリップ間トランジション（standard フレーバー限定機能。
// タイムライン長は変えず、境界の見た目だけを変える。詳細は utils/clipTransitions.ts）
export type ClipTransitionType = 'dissolve' | 'fade-black' | 'fade-white';
export interface ClipTransition {
  type: ClipTransitionType;
  duration: number; // 秒（0.5 / 1 / 2）
}

// 並べて比較（同時再生）。standard フレーバー限定機能。詳細は utils/splitCompare.ts
/** 並べ方。auto は旧データ互換のみ（キャンバスの向き 横=左右 / 縦=上下 に従う）。UI では選べない */
export type SplitCompareLayout = 'auto' | 'horizontal' | 'vertical';
/** 境界線の形。diagonal は少し傾けた線 */
export type SplitCompareDivider = 'straight' | 'diagonal';
/** 領域への収め方。cover = 枠を埋める（はみ出しはカット）/ contain = 全体を表示 */
export type SplitCompareFit = 'cover' | 'contain';
export type SplitCompareLineColor = 'white' | 'black' | 'none';
/** 「長さを短い方に合わせる」で自動変更した値と、戻すための元の値 */
export interface SplitCompareMatchDurationRestore {
  /** 長さを詰めたカード */
  itemId: string;
  /** 動画は trimEnd（元動画上の秒）、画像は duration（表示秒） */
  field: 'trimEnd' | 'duration';
  /** そろえる前の値（オフで戻す先） */
  original: number;
  /** 自動で入れた値。これのままならオフで戻す（ユーザーが触っていたら戻さない） */
  applied: number;
}

export interface SplitCompareSettings {
  layout: SplitCompareLayout;
  divider: SplitCompareDivider;
  fit: SplitCompareFit;
  lineColor: SplitCompareLineColor;
  /** 2 枚の長さを短い方に合わせる（長い方の終わりを詰める）。未定義は false */
  matchDuration?: boolean;
  /** matchDuration で詰めた内容（オフで戻すため）。詰めていなければ null */
  matchDurationRestore?: SplitCompareMatchDurationRestore | null;
  /**
   * 2 画面まとめてのフェードイン。左右の映像・境界線・2 枚の音声に同じ係数を掛ける。
   * ペア中はカード自身のフェード（MediaItem.fadeIn など）は使わない。
   * 旧データ（未保存）は読み込み時に 2 枚のカードのフェードから求める（utils/splitCompare.ts）。
   */
  fadeIn: boolean;
  /** 2 画面まとめてのフェードアウト（ペアの終わり = 長いほうの終わりへ向けて消す） */
  fadeOut: boolean;
  /** フェードインの秒数（0.5 / 1 / 2）。イン＋アウトがペアの長さを超えるときは描画時に按分する */
  fadeInDuration: number;
  /** フェードアウトの秒数（0.5 / 1 / 2） */
  fadeOutDuration: number;
}

/** 動画カードの再生速度（0.5〜8.0・0.1刻み。旧データは 1/2/4/8） */
export type VideoPlaybackSpeed = number;

export type { VideoAudioNormalizeMode } from '../utils/videoAudioLoudness';

/** 倍速バッジの表示言語（既定は日本語「N倍速」） */
export type SpeedBadgeLabelStyle = 'ja' | 'en';

/**
 * クリップ表示時間全体のズーム。
 * 実効端点があれば大小関係に合わせる。旧データのin/outは基礎倍率とzoomAmountを使う。
 */
export type MediaZoomDirection = 'none' | 'in' | 'out';

/**
 * クリップ単位の手動の色合い調整（-100〜100・0 で変更なし）。
 * 描画式は `src/utils/mediaColor.ts`（WebGL シェーダと CPU 版で同一）。
 */
export interface MediaColorAdjust {
  /** 明るさ（中間調のガンマ。黒・白の端は保つ） */
  brightness: number;
  /** コントラスト（中間 50% を軸に 0.5〜2 倍） */
  contrast: number;
  /** 彩度（0〜2 倍。-100 で白黒） */
  saturation: number;
  /** 色温度（−: 青み／＋: 暖かみ） */
  temperature: number;
  /** 色かぶり（−: 緑／＋: マゼンタ） */
  tint: number;
}

/** 全体の色合い一括設定で選べる雰囲気プリセットの識別子 */
export type MediaColorPresetId =
  | 'cool'
  | 'cinema'
  | 'warm'
  | 'bright'
  | 'dark'
  | 'vivid'
  | 'retro'
  | 'mono'
  | 'turtle';

/**
 * 前の素材に色合いを合わせる自動補正（MKL: 線形最適輸送による色分布の転写）。
 * sRGB 0〜1 の値に `matrix · rgb + offset` を掛け、strength で元の色と混ぜる。
 */
export interface MediaColorMatch {
  /** 3×3 行列（行優先） */
  matrix: number[];
  /** オフセット（0〜1 単位、RGB） */
  offset: number[];
  /** 効き具合（0〜100%） */
  strength: number;
}

/**
 * 音声エフェクトの種類。
 * 名前・説明は `src/utils/audioEffects.ts`、音の作り方は `src/utils/audioEffectGraph.ts`。
 */
export type AudioEffectPresetId =
  | 'radio'
  | 'phone'
  | 'transceiver'
  | 'megaphone'
  | 'record'
  | 'stadium'
  | 'hall'
  | 'bath'
  | 'cave'
  | 'underwater'
  | 'nextRoom'
  | 'clear'
  | 'warm'
  | 'bass'
  | 'robot'
  | 'voiceLow'
  | 'voiceHigh'
  | 'voiceChild'
  | 'voiceAnimeGirl'
  | 'voiceAnimeBoy'
  | 'voiceHelium'
  | 'voiceHidden';

export interface AudioEffectLayer {
  preset: AudioEffectPresetId;
  /** 効果の強さ（0〜1） */
  strength: number;
  /** 重ねる環境音（雑音・泡の音など）の大きさ（0〜1）。環境音の無いエフェクトでは使わない */
  noise: number;
}

/**
 * カード 1 枚ぶんのエフェクト。分類（声・機器・場所・音質）ごとに 1 つまで重ねられ、並びは音の通る順。
 * 空の配列は「一括設定が ON でも、このカードには掛けない」という明示の指定（未設定は undefined）。
 */
export interface AudioEffectSettings {
  layers: readonly AudioEffectLayer[];
}

/** 動画 / BGM / ナレーションの種類ごとの一括エフェクト。カードで個別に選んだものを優先する */
export interface BulkAudioEffect {
  enabled: boolean;
  effect?: AudioEffectSettings;
}

// メディアアイテム (動画/画像)
/**
 * 「背景音の除去」「人の声の除去」を時間で変える点（MediaItem.bgmKeepCurve）。1 つの点が両方の強さを持つ。
 * 時刻は素材（元の音）の秒なので、トリム・速度・分割で動かない。
 */
export interface BgmKeepPoint {
  /** 素材の秒 */
  sec: number;
  /** その時刻の背景音を残す割合（0〜1。UI の強さは 1 − この値） */
  keepRatio: number;
  /** その時刻の人の声を残す割合（0〜1。未定義は 1＝声はそのまま） */
  voiceKeepRatio?: number;
}

export interface MediaItem {
  id: string;
  file: File;
  fileData?: ArrayBuffer;
  type: 'video' | 'image';
  url: string;
  volume: number;
  isMuted: boolean;
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;   // フェードイン時間（秒）
  fadeOutDuration: number;  // フェードアウト時間（秒）
  /**
   * タイムライン上の表示尺（秒）。
   * 動画は (trimEnd - trimStart) / playbackSpeed。画像はユーザー指定の表示時間。
   */
  duration: number;
  originalDuration: number;
  trimStart: number;
  trimEnd: number;
  /** 開始倍率と共通。旧相対ズームの保存データでは基礎倍率（読込互換）。 */
  scale: number;
  /**
   * 表示時間全体のズーム方向。実効端点のない未定義/noneは基礎倍率で固定（旧データ互換）。
   * 別の開始・終了時刻は持たず、duration のあいだを線形に補間する。
   */
  zoomDirection?: MediaZoomDirection;
  /**
   * 旧保存データの相対ズーム倍率（1.1〜1.5。例: 1.2 は 120%）。
   * in の終端、out の開始に使う。未定義は 1.2。none のときは描画に使わない。
   */
  zoomAmount?: number;
  /** 実効開始/終了倍率。両方ある場合は scale×zoomAmount より優先。編集時はscale=開始へ揃える。 */
  zoomStartScale?: number;
  zoomEndScale?: number;
  /** 位置（px・中心原点）。位置の移動（パン）では開始位置を兼ねる */
  positionX: number;
  positionY: number;
  /**
   * 位置の移動（パン）の終了位置（px）。両方が有限値のときだけ、表示時間全体で
   * positionX/Y からここへ線形に動く（ズームと同じ進み方）。未定義は固定（旧データ互換）。
   */
  panEndPositionX?: number;
  panEndPositionY?: number;
  /**
   * サイズの縦横個別調整（縦横比の変更）。サイズ（開始倍率）に掛ける画面の横・縦の倍率。
   * 未定義は 1（縦横比そのまま・旧データ互換）。計算は `src/utils/mediaStretch.ts`。
   */
  stretchX?: number;
  stretchY?: number;
  /** 終了時点の横・縦の倍率。両方が有限値のときだけ開始と別の値（未定義は開始と同じ） */
  stretchEndX?: number;
  stretchEndY?: number;
  /** 90度単位の時計回り回転（0 / 90 / 180 / 270）。未定義は 0 とみなす（旧データ後方互換） */
  rotation?: number;
  /** クリップ単位のぼかし強度（0〜30px @1080p基準）。未定義は 0（ぼかしなし） */
  blur?: number;
  /** 手動の色合い調整（standard 限定・任意。未定義は変更なし） */
  colorAdjust?: MediaColorAdjust;
  /** 前の素材に合わせた自動の色補正（standard 限定・任意。未定義/null は補正なし） */
  colorMatch?: MediaColorMatch | null;
  isTransformOpen: boolean;
  isLocked: boolean;
  // ソース動画の解像度（エクスポート用キャンバスサイズの動的決定に使用）
  sourceWidth?: number;
  sourceHeight?: number;
  // 次のクリップへのトランジション（standard 限定・任意。最後のクリップでは無視）
  transitionToNext?: ClipTransition | null;
  /**
   * 次のカードと並べて同時再生する（比較）。standard 限定・任意。最後のカードでは無視。
   * 設定中はこの境界の transitionToNext は使わない（UI で排他にする）。
   */
  splitCompareToNext?: SplitCompareSettings | null;
  /**
   * 動画サムネイルの設定モード（動画のみ。旧データは auto 扱い）
   * - auto: 有効範囲の先頭フレーム（先頭が黒のときだけ直後の非黒フレーム）
   * - manual: ユーザーが指定した元動画上の時刻
   */
  thumbnailMode?: 'auto' | 'manual';
  /** サムネイル取得位置（元動画上の秒。trim 後の相対時刻ではない） */
  thumbnailSourceTime?: number;
  /**
   * 動画の再生速度（0.5〜8.0・0.1刻み）。画像は未使用。旧データ・未定義は 1。
   * @see Docs/specs/clip/2026-08-01_video-playback-speed.md
   */
  playbackSpeed?: VideoPlaybackSpeed;
  /**
   * 速度のなめらか接続（スピードランプ）。true のとき、直前の動画の速さから
   * このクリップの速さへ、クリップ先頭 `speedRampDuration` 秒で段階的に移る。
   * 直前のクリップは変えない（このクリップの先頭だけで受け持つ）。standard 限定・旧データは undefined。
   */
  speedRampIn?: boolean;
  /** なめらか接続にかける時間（タイムライン秒・0.5 / 1 / 2）。未定義は 1 */
  speedRampDuration?: number;
  /**
   * なめらか接続の開始速度（直前の動画の速さ）。store が並びから毎回取り直す派生値で、保存しない。
   * 直前が動画でない・同じ速さ・2 画面表示のペアのときは undefined（なめらか接続なし）。
   */
  speedRampFromSpeed?: number;
  /** プレビュー/書き出しに速度バッジを出すか（等倍でも保存可。描画は等倍以外） */
  showSpeedBadge?: boolean;
  /**
   * この動画を音量揃え（ノーマライズ）の対象にするか。
   * 未定義は true（一括ノーマライズ ON のとき参加）。
   */
  audioNormalizeEnabled?: boolean;
  /**
   * 音量揃えで掛ける相対ゲイン。1 は変更なし。未定義は 1。
   * 個別音量スライダー値とは独立し、実効音量 = volume × この値。
   */
  audioNormalizeGain?: number;
  /**
   * 背景音（BGM・雑音）を残す割合（0〜1。動画のみ・standard 限定）。未定義・1 は処理しない（元の音）。
   * 1 未満なら端末内 AI で声を分け、`声 + 残す割合 ×（元の音 − 声）` で鳴らす。
   * UI の「背景音の除去」の強さは 1 − この値（当初の項目名「BGM の残し具合」の名残で、名前は変えていない）。
   * @see src/utils/voiceIsolationService.ts
   */
  bgmKeepRatio?: number;
  /**
   * 人の声を残す割合（0〜1。動画のみ・standard 限定）。未定義・1 は声をそのまま残す。
   * 1 未満なら、同じ端末内 AI で分けた声を元の音から取り除く。UI の「人の声の除去」の強さは 1 − この値。
   * `bgmKeepRatio` とは独立で、両方を同時に使える（両方 0 はほぼ無音）。
   */
  voiceKeepRatio?: number;
  /**
   * 「背景音の除去」「人の声の除去」を時間で変える点（任意・動画のみ・standard 限定）。
   * あれば `bgmKeepRatio` / `voiceKeepRatio` より優先する。時刻は素材（元の音）の秒、値は残す割合（0〜1）。点と点の間は S 字のカーブでつなぎ、最初の点より前・
   * 最後の点より後は端の値のまま。時刻順・0.05 秒以上離す・最大 24 点（`normalizeBgmKeepCurve`）。
   * @see src/utils/voiceIsolationMix.ts
   */
  bgmKeepCurve?: BgmKeepPoint[];
  /**
   * 音声エフェクト（動画のみ・standard 限定）。未定義は一括設定に従う（一括も無ければ元の音）。
   * @see src/utils/audioEffects.ts
   */
  audioEffect?: AudioEffectSettings;
  /**
   * バッジ文言: `ja` = 「2倍速」、`en` = 「2x」。未定義は ja。
   */
  speedBadgeLabelStyle?: SpeedBadgeLabelStyle;
  /** バッジ中心の水平位置（0–100%）。未定義は右上寄り既定 */
  speedBadgePositionX?: number;
  /** バッジ中心の垂直位置（0–100%）。未定義は右上寄り既定 */
  speedBadgePositionY?: number;
}

// オーディオトラック (BGM/ナレーション共通)
export interface AudioTrack {
  file: File | { name: string };
  url: string;
  blobUrl?: string;
  startPoint: number;
  delay: number;
  volume: number;
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;   // フェードイン時間（秒）
  fadeOutDuration: number;  // フェードアウト時間（秒）
  duration: number;
  isAi: boolean;
}

export type NarrationSourceType = 'ai' | 'file';

export interface NarrationClip {
  id: string;
  sourceType: NarrationSourceType;
  file: File | { name: string };
  url: string;
  blobUrl?: string;
  startTime: number;
  volume: number;
  isMuted: boolean;
  trimStart: number;
  trimEnd: number;
  duration: number;
  isAiEditable: boolean;
  aiScript?: string;
  /** 原稿を作ったときの入力。テーマも書いてほしいことも無い原稿（直接入力・旧データ）では未設定 */
  aiScriptPrompt?: NarrationScriptPrompt;
  /** 従来の30声、または Gemini 3.8 Voices API の音声 ID */
  aiVoice?: string;
  /** 掛け合いの 2 人目（B）の声。未設定なら 1 人読み */
  aiSecondVoice?: string;
  /** 掛け合いの 2 人目（B）の話し方。掛け合いで未設定なら A と同じ（話し方が 2 人共通だった頃のデータ） */
  aiSecondDelivery?: NarrationDeliverySettings;
  /** 全体の話し方ニュアンス（旧。場面指定 aiNarrationScene と併用可） */
  aiVoiceStyle?: string;
  /**
   * ナレーション全体の場面・状況（例: 静かなスタジオで操作を説明している）。
   * TTS の監督指示として使う。未設定は空。
   */
  aiNarrationScene?: string;
  aiTtsEngine?: NarrationTtsEngine;
  aiTtsTone?: NarrationTtsTone;
  aiTtsPace?: NarrationTtsPace;
  aiTtsStyleDetail?: string;
  // クリップ範囲基準のフェード（任意・省略時 false）。
  // 主に BGM クリップ（BgmClip）で使用する。standard フレーバーの
  // preview / export エンジンのみが解釈する（iOS では無視される）。
  fadeIn?: boolean;
  fadeOut?: boolean;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  /** 音量揃えゲイン（任意・旧データは 1） */
  audioNormalizeGain?: number;
  /** 音声エフェクト（任意・standard 限定）。未定義は一括設定に従う */
  audioEffect?: AudioEffectSettings;
}

/**
 * BGM クリップ（複数 BGM 対応・standard フレーバー限定機能）。
 * タイムライン配置・トリム・音量の扱いは NarrationClip と完全に同形で、
 * 再生・書き出しパイプラインへはナレーション配列にマージされて流れる。
 * UI 上は BGM セクションで独立管理される。
 */
export type BgmClip = NarrationClip;

// メディア要素の参照型
export type MediaElementsRef = Record<string, HTMLVideoElement | HTMLImageElement | HTMLAudioElement>;

// オーディオノードの参照型
export type AudioNodesRef = Record<string, AudioNode>;
export type GainNodesRef = Record<string, GainNode>;
export type SourceNodesRef = Record<string, MediaElementAudioSourceNode>;

// トースト通知のProps
export interface ToastProps {
  message: string | null;
  onClose: () => void;
}

// MediaResourceLoaderのProps
export interface MediaResourceLoaderProps {
  mediaItems: MediaItem[];
  bgm: AudioTrack | null;
  narrations: NarrationClip[];
  onElementLoaded: (id: string, element: HTMLVideoElement | HTMLImageElement | HTMLAudioElement) => void;
  onRefAssign: (id: string, element: HTMLVideoElement | HTMLImageElement | HTMLAudioElement | null) => void;
  onSeeked: () => void;
  onVideoLoadedData: () => void;
}

// トラックタイプ
export type TrackType = 'bgm' | 'narration';

// エクスポート形式
export type ExportFormat = 'mp4' | 'webm';

/**
 * 書き出しの内容モード（Issue #114）。
 * - composite: 従来どおりベース映像へキャプションを焼き込む
 * - caption-layer: キャプション + 動画タイトルのみ。ベース映像なし
 */
export type ExportContentMode = 'composite' | 'caption-layer';

/**
 * キャプションのみ書き出しの映像形式。
 * - black-matte-mp4: 黒背景 + 通常スタイル（既定・互換重視）
 * - luminance-key-mp4: 黒背景 + 白文字強制（他ソフトのルミナンスキー用）
 * - alpha-webm: 透過 WebM（対応ブラウザのみ）
 */
export type CaptionLayerVideoFormat =
  | 'black-matte-mp4'
  | 'luminance-key-mp4'
  | 'alpha-webm';

/** 字幕ファイル形式（汎用規格） */
export type CaptionSubtitleFormat = 'srt' | 'vtt';

/**
 * 書き出し出力オプション（Issue #114）。
 * プロジェクト保存対象ではなく、セッション中の UI 選択。
 */
export interface ExportOutputOptions {
  contentMode: ExportContentMode;
  captionLayerFormat: CaptionLayerVideoFormat;
  /** 動画と一緒に字幕ファイル（SRT/VTT）も生成するか */
  includeSubtitles: boolean;
  subtitleFormats: CaptionSubtitleFormat[];
}

// キャプション（字幕）
export interface Caption {
  id: string;
  text: string;
  startTime: number;  // 秒
  endTime: number;    // 秒
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;   // フェードイン時間（秒）
  fadeOutDuration: number;  // フェードアウト時間（秒）
  // 個別スタイル設定（override）- undefinedの場合は一括設定を使用
  overridePosition?: CaptionPosition;   // 個別配置（デフォルト=undefined）
  overrideFontStyle?: CaptionFontStyle; // 個別字体（デフォルト=undefined）
  overrideTextAlign?: CaptionTextAlign; // 個別文字揃え（デフォルト=undefined）
  overrideFontSize?: CaptionSize;       // 個別サイズ（デフォルト=undefined）
  overrideFontColor?: string;           // 個別文字本体色（デフォルト=undefined）
  overrideStrokeColor?: string;         // 個別縁色（デフォルト=undefined）
  overrideStrokeWidth?: number;         // 個別縁幅 px @1080p 基準（デフォルト=undefined）
  overrideBlur?: number;                // 個別ぼかし 0〜5px（デフォルト=undefined）
  /**
   * 個別の背景帯。undefined の項目は一括設定（CaptionSettings.background*）を継承。
   * enabled だけ true/false を指定し、色・濃さ・角丸は未設定のまま継承できる。
   */
  overrideBackgroundEnabled?: boolean;
  overrideBackgroundColor?: string;
  overrideBackgroundOpacity?: number;
  overrideBackgroundRadius?: number;
  overrideFadeIn?: 'on' | 'off';        // 個別フェードイン（デフォルト=undefined）
  overrideFadeOut?: 'on' | 'off';       // 個別フェードアウト（デフォルト=undefined）
  overrideFadeInDuration?: number;      // 個別フェードイン時間（デフォルト=undefined）
  overrideFadeOutDuration?: number;     // 個別フェードアウト時間（デフォルト=undefined）
  // 個別カスタム値（standard フレーバー限定。一括設定の fontSizeCustom / positionCustom と同等）
  overrideFontSizeCustom?: number;                  // px @1080p 基準（24〜240）。プリセット override より優先
  overridePositionCustom?: { x: number; y: number }; // % (0-100)、テキスト中心。プリセット override より優先
  // 時分割表示（text が複数行のとき）の任意設定（standard フレーバー限定）
  sequentialFadeMode?: 'card' | 'line'; // フェード適用単位: card=カード全体（既定）/ line=行ごと
  sequentialGapSec?: number;            // 行間の無表示間隔（秒、0〜5。既定 0）
  /** ナレーションの声に合わせて付けたキャプションの、元のナレーション ID。一緒に動かし、付け直すために使う */
  narrationId?: string;
}

// キャプション位置
export type CaptionPosition = 'top' | 'center' | 'bottom';

// キャプション文字揃え
export type CaptionTextAlign = 'left' | 'center' | 'right';

// キャプションサイズ
export type CaptionSize = 'small' | 'medium' | 'large' | 'xlarge';

// キャプションフォントスタイル
// gothic / mincho が基本 2 択。それ以外はシステムフォント拡張（standard フレーバーの UI でのみ選択可能。
// カタログは utils/captionFontCatalog.ts が単一ソース）。
// `local:<ファミリ名>` は Local Font Access API（PC）で選んだ端末フォントを表す。
// 描画は resolveCaptionFontFamily() で全フレーバー共通に解決し、未知値は sans-serif へフォールバックする。
export type CaptionFontStyle =
  | 'gothic'
  | 'mincho'
  | 'rounded'
  | 'handwriting'
  | 'mono'
  | 'system'
  | (string & {});

/**
 * サブタイトル固有の文字スタイル。
 * 表示時間・位置・背景帯はタイトル全体で共有する。
 */
export interface VideoTitleTextStyle {
  /** 改行は複数行として中央揃えで描画する */
  text: string;
  fontStyle: CaptionFontStyle;
  fontColor: string;
  strokeColor: string;
  /** 縁幅 px @1080p 基準 */
  strokeWidth: number;
  fontSize: CaptionSize;
  fontSizeCustom?: number | null;
  blur: number;
}

/**
 * 動画タイトル設定（Issue #211）。
 *
 * 通常キャプション（Caption[]）とは**完全に別管理**する 1 件だけの設定。
 * キャプション一覧・時分割カード・まとめて入力・タイミング打ち・一括シフトの
 * 対象には含めない（混在させない）。
 *
 * 既定は「中央・通常キャプションより大きめ」。サブタイトルは主タイトルの下に、
 * より小さい文字で積む。描画は preview / export 共通の renderFrame が担当し、
 * スタイル解決は utils/videoTitle.ts に集約する。
 */
export interface VideoTitleSettings {
  /** タイトルを描画するか（主・サブとも空のときは enabled でも描画しない） */
  enabled: boolean;
  /** 主タイトル（改行は複数行。時分割はしない） */
  text: string;
  /** 主タイトルの下に出すサブタイトル。未保存の旧データでは空文字になる */
  subtitle?: VideoTitleTextStyle;
  /** 表示開始（秒） */
  startTime: number;
  /** 表示終了（秒） */
  endTime: number;
  fontStyle: CaptionFontStyle;
  fontColor: string;
  strokeColor: string;
  /** 縁幅 px @1080p 基準 */
  strokeWidth: number;
  /**
   * 文字サイズのプリセット（小/中/大/特大）。キャプションと同じ体系。
   * `fontSizeCustom` が設定されている場合はそちらが優先される。
   */
  fontSize: CaptionSize;
  /**
   * カスタム文字サイズ px @1080p 基準（24〜240）。
   * null/未設定でプリセットを使う。キャプションの `fontSizeCustom` と同じ扱い。
   */
  fontSizeCustom?: number | null;
  /** プリセット位置（上/中央/下）。positionCustom が設定されている場合は無視される */
  position: CaptionPosition;
  /** カスタム位置 %（0-100・テキスト中心）。null/未設定でプリセットを使う */
  positionCustom?: { x: number; y: number } | null;
  /** 主タイトルとサブタイトルを一緒に囲む背景帯の設定 */
  backgroundEnabled: boolean;
  backgroundColor: string;
  /** 背景の帯の不透明度（0〜1） */
  backgroundOpacity: number;
  /** 背景の帯の角丸半径 px @1080p 基準（0=角丸なし） */
  backgroundRadius: number;
  /**
   * ぼかし強度（0〜5px @1080p 基準、0=なし）。
   * 通常キャプションの `CaptionSettings.blur` と同じ範囲・単位。
   */
  blur: number;
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;
  fadeOutDuration: number;
}

/** ウォーターマーク画像の切り抜き形状（Issue #210） */
export type WatermarkMask = 'rectangle' | 'rounded' | 'circle';

/** ウォーターマークを本編のみに出すか、エンドロールを含む全編に出すか */
export type WatermarkScope = 'main' | 'full';

/**
 * プロジェクト時間軸に属するウォーターマーク（Issue #210）。
 *
 * MediaItem のカード配列とは独立した 1 件のオーバーレイとして管理し、
 * preview / export 共通の renderFrame で最前面へ描画する。
 */
export interface WatermarkOverlay {
  file: File | null;
  /** 選択中画像の Object URL。保存時は永続化せず fileData から再生成する */
  url: string | null;
  /**
   * 選択直後にコピーした画像本体。ピッカー由来 File が後から読めなくなっても保存できるようにする。
   * ランタイム専用。IndexedDB へは serialize 時の fileData として書く。
   */
  fileData?: ArrayBuffer;
  /** false にしても画像と各調整値は保持する */
  enabled: boolean;
  /**
   * 表示できる範囲の上限をどこまで許すか。
   * - `main`（既定）: 動画本編のみ。エンドロール区間には出さない
   * - `full`: エンドロールを含む全編。上限が totalDuration まで伸びる
   *
   * エンドロール未設定なら両者は同じ意味になる（本編 = 全編）。
   */
  scope: WatermarkScope;
  /** プロジェクト時間軸上の表示開始・終了（秒） */
  startTime: number;
  endTime: number;
  /** 画像中心の位置（Canvas に対する %） */
  positionX: number;
  positionY: number;
  /** 読み込んだ画像の自然サイズを 1 とする表示倍率 */
  size: number;
  /** 不透明度（0〜1） */
  opacity: number;
  /** 時計回りの回転角（度） */
  rotation: number;
  mask: WatermarkMask;
  /** 画像領域に対するマスクの大きさ（%）。100 で画像外周と一致する */
  maskSize: number;
  /** マスク境界のぼかし幅 px @1080p 基準 */
  feather: number;
  /** 表示範囲先頭からのフェードイン（動画・画像クリップと同じ仕組み） */
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;
  fadeOutDuration: number;
}

/** エンドロール背景の指定方法。既定は黒 */
export type EndrollBackgroundMode = 'black' | 'white' | 'custom';

/**
 * 動画（クリップ）の再生が終わった後に続けて表示するエンドロール。
 *
 * ウォーターマークと違い「クリップに重ねる」のではなく、**タイムラインを延長する**。
 * 12 秒のクリップに 5 秒のエンドロールを設定すると出力は 17 秒になる。
 *
 * ロゴの見た目に関する項目（位置・サイズ・回転・不透明度・マスク・フェード）は
 * WatermarkOverlay と同一の意味・範囲を持ち、UI とロジックを共有する。
 * 一方 startTime / endTime は持たない（区間 = エンドロール全体のため）。
 */
export interface EndrollOverlay {
  file: File | null;
  /** 選択中画像の Object URL。保存時は永続化せず fileData から再生成する */
  url: string | null;
  /** 選択直後にコピーした画像本体。ウォーターマークと同じく保存時の再読込失敗を避ける */
  fileData?: ArrayBuffer;
  /** false のときタイムラインは伸びない（画像と各調整値は保持する） */
  enabled: boolean;
  /** エンドロールの長さ（秒）。この分だけ totalDuration が伸びる */
  durationSec: number;
  /** 背景の指定方法 */
  backgroundMode: EndrollBackgroundMode;
  /** backgroundMode === 'custom' のときの背景色（#rrggbb） */
  backgroundColor: string;
  /** エンドロール区間で BGM を徐々にフェードアウトする。BGM 未設定時は無効 */
  bgmFadeOut: boolean;
  /** 画像中心の位置（Canvas に対する %） */
  positionX: number;
  positionY: number;
  /** 読み込んだ画像の自然サイズを 1 とする表示倍率 */
  size: number;
  /** 不透明度（0〜1） */
  opacity: number;
  /** 時計回りの回転角（度） */
  rotation: number;
  mask: WatermarkMask;
  /** 画像領域に対するマスクの大きさ（%）。100 で画像外周と一致する */
  maskSize: number;
  /** マスク境界のぼかし幅 px @1080p 基準 */
  feather: number;
  /** エンドロール区間の先頭からのフェードイン／末尾へのフェードアウト */
  fadeIn: boolean;
  fadeOut: boolean;
  fadeInDuration: number;
  fadeOutDuration: number;
}

// キャプション設定
export interface CaptionSettings {
  enabled: boolean;
  fontSize: CaptionSize;
  fontStyle: CaptionFontStyle;
  /** 旧保存データでは未定義。描画・復元時は center へフォールバックする */
  textAlign?: CaptionTextAlign;
  fontColor: string;
  strokeColor: string;
  strokeWidth: number;
  position: CaptionPosition;
  blur: number; // ぼかし強度（0〜5px、0=なし）
  /**
   * キャプション背景の帯（動画タイトルの背景帯と同じ考え方）。
   * 既定は OFF。ON のとき文字幅に合わせて半透明の帯を敷く。
   */
  backgroundEnabled: boolean;
  backgroundColor: string;
  /** 背景の帯の不透明度（0〜1） */
  backgroundOpacity: number;
  /** 背景の帯の角丸半径 px @1080p 基準（0=角丸なし） */
  backgroundRadius: number;
  // 一括フェード設定
  bulkFadeIn: boolean;
  bulkFadeOut: boolean;
  bulkFadeInDuration: number;
  bulkFadeOutDuration: number;
  // 一括カスタム値（standard フレーバー限定機能。null/未設定 = プリセット使用）
  fontSizeCustom?: number | null;                    // px @1080p 基準（24〜240）
  positionCustom?: { x: number; y: number } | null;  // % (0-100)、テキスト中心
}
