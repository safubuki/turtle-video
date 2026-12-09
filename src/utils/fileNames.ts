/**
 * @file fileNames.ts
 * @description ファイル名の維持・補完に関するヘルパー。
 */

export function preserveOriginalFileName(
  fileName: string | null | undefined,
  fallbackName: string,
): string {
  const trimmed = typeof fileName === 'string' ? fileName.trim() : '';
  return trimmed.length > 0 ? trimmed : fallbackName;
}

export function resolveAiNarrationFileName(params: {
  currentName?: string | null;
  voiceLabel?: string | null;
}): string {
  const fallbackVoiceLabel = params.voiceLabel?.trim() || 'AI音声';
  return preserveOriginalFileName(
    params.currentName,
    `AIナレーション_${fallbackVoiceLabel}.wav`,
  );
}

/** 複数テイク聞き比べ中の個別保存用に、拡張子の直前へ案番号を付けたファイル名を組み立てる */
export function buildAiNarrationTakeFileName(baseFileName: string, takeNumber: number): string {
  const safeBase = preserveOriginalFileName(baseFileName, 'AIナレーション.wav');
  const dotIndex = safeBase.lastIndexOf('.');
  if (dotIndex > 0 && dotIndex < safeBase.length - 1) {
    return `${safeBase.slice(0, dotIndex)}_案${takeNumber}${safeBase.slice(dotIndex)}`;
  }
  return `${safeBase}_案${takeNumber}.wav`;
}
