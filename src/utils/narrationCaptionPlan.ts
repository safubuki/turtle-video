/**
 * AI ナレーションの保持原稿を、個別編集できる通常キャプションカードの長さに分ける。
 * 表示する時刻は narrationCaptionAlign が声と突き合わせて決める。
 *
 * 既存の「時分割キャプション」は 1 カード内の複数行を文字数比で表示するため、
 * 行ごとの開始・終了を編集できない。ナレーション連携では通常カードへ展開し、
 * 既存の個別編集・タイミング打ち・保存復元をそのまま利用する。
 */

/** 1 枚の長さの目安（全角の文字数） */
export const DEFAULT_CAPTION_GRAPHEMES = 20;
/** 読点などのよい区切りのためなら、上限をこの割合まで超えてよい */
const SOFT_OVERFLOW_RATIO = 1.15;
/** 切れ目が見つからない文字の並びでも、これより長い 1 枚は作らない */
const MAX_UNBROKEN_GRAPHEMES = 30;
const STRONG_BREAK = /[。！？!?]/u;
const CAPTION_PUNCTUATION = /[。、，,！？!?]/gu;
/** 表示文字数に数えない（キャプション本文から消える）文字 */
const INVISIBLE_IN_CAPTION = /[。、，,！？!?\s]/u;

// ---- 区切り位置の評価（AI を使わない決定的なルール） ----
// 1. ブラウザ標準の Intl.Segmenter（ICU の日本語辞書）で単語に分ける。
// 2. 区切ってよいのは「文節」（自立語＋後ろに付く助詞・助動詞）の境目だけにする。
//    単語の途中と、続けて 1 つの名詞になる語の間（「ワイヤレス｜イヤホン」「保存｜容器」）は、
//    1 行に収まらなくても区切らない（はみ出す 1 枚は、文字を小さくして収める）。
// 3. 境目ごとに読みやすさのコストを付け（読点の後が最良、「の」の後は悪い）、
//    1 文全体でコスト最小・長さが均等になる分け方を動的計画法で選ぶ。
const HIRAGANA = /\p{Script=Hiragana}/u;
const KANJI = /[\p{Script=Han}々〆]/u;
const LATIN = /[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]/u;
const OPEN_BRACKET = /[「『（(【〔［[〈《“‘]/u;
const CLOSE_BRACKET = /[」』）)】〕］\]〉》”’]/u;
/** 行頭に来てはいけない文字（この直前では区切らない） */
const NO_LINE_START = /[ー～々ゝゞぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ」』）)】〕］\]〉》”’、。，,．.！？!?・：:；;・％%]/u;
const SOFT_PUNCTUATION = /[、，,：:；;]/u;
const DIGIT = /[0-9０-９]/u;
/** 文節の後ろに付き、そこで区切ると自然な語（語の後で区切る） */
const CLAUSE_ENDING_PARTICLES = new Set([
  // 「し」は「アップ｜し｜ます」の動詞と区別できないので含めない
  'から', 'ので', 'のに', 'けど', 'けれど', 'けれども', 'ながら', 'ば', 'たら', 'なら', 'ても', 'でも', 'つつ',
]);
const CASE_PARTICLES = new Set([
  'は', 'が', 'を', 'に', 'へ', 'と', 'も', 'や', 'で', 'て', 'まで', 'より', 'など', 'だけ', 'しか', 'には', 'では',
  'とは', 'にも', 'とも', 'へは', 'への', 'との', 'での', 'からは', 'までに', 'ばかり', 'ほど', 'くらい', 'ぐらい', 'こそ', 'さえ',
  'によって', 'として', 'について', 'にとって', 'において', 'に対して', 'とともに',
]);
/** 後ろの動詞と結びつきが強い助詞（「写真を｜撮る」は、ほかに候補が無いときだけ区切る） */
const OBJECT_PARTICLES = new Set(['を', 'に', 'が', 'へ', 'と', 'で']);

/** 前の語に付く助動詞・終助詞（この直前では区切らない） */
const ATTACHING_AUXILIARIES = new Set([
  'だ', 'です', 'でした', 'でしょう', 'ます', 'ました', 'ません', 'ませ', 'まし', 'た', 'ない', 'なかった', 'な', 'ね', 'よ', 'か', 'わ', 'ぞ',
  'れる', 'られる', 'せる', 'させる', 'たい', 'らしい', 'そう', 'よう',
]);
/** 前の語とひと続きに読む、補助の動詞・形容詞・名詞の書き出し（「撮って｜いただく」「見る｜ところ」） */
const ATTACHING_HIRAGANA = /^(?:な[いくっけらるろ]|ませ|ます|まし|でし|です|でしょ|だっ|だろ|たら|たり|ござ|くださ|いただ|もら|くれ|しま|しょ|しよ|する|すれ|すぎ|して|した|しな|し$|でき|あげ|あり|ある|あっ|おり|おき|いま[すしせ]|いる|いな|いっ|いた|いき|いく|いけ|いう|いわ|きま|きた|くる|みま|みた|みる|ほし|やす|にく|づら|がた|らし|みたい|よう|そう|はず|べき|つも|ところ|とおり|もの|こと|ため|とき|かも|かし|よっ|よる|より|とっ|つい[てた]|おけ|おい[てた]|さん|さま|ちゃん|くん|たち|まま|さっ[たて]|さいま|さり|させ|され)/u;
/** 上に当てはまるように見えても、独立した言葉として読むもの */
const INDEPENDENT_HIRAGANA = /^(?:ありがと|いっぱい|いっしょ|いったん|なかなか|ようやく|ものすご|あるい|いくつ|いただきます)/u;
/** 前の語とひと続きに読む、漢字の形式的な名詞など（「子どもの｜頃」「入っている｜所」「それ｜以降」） */
const ATTACHING_KANJI = /^(?:[頃時事所物方為際上中下前後内外間側分点色]|以[降上下外内前来]|同士|自身|自体|向け|付き)$/u;
/** 後ろの名詞とひと続きに読む語 */
const DETERMINERS = new Set(['この', 'その', 'あの', 'どの', 'こんな', 'そんな', 'あんな', 'どんな', 'ある', 'いわゆる', 'あらゆる', 'ほんの', 'たった']);

const BREAK_COST = {
  punctuation: 0,
  space: 1,
  clauseParticle: 1,
  topicParticle: 1.5,
  caseParticle: 2,
  contentBoundary: 4,
  afterQuote: 5,
  noParticle: 5,
  wordBoundary: 9,
  insideQuotePenalty: 3,
  /** 読点をまたいで 1 枚にする */
  acrossComma: 4,
  /** 目的語と動詞の間など、続けて読むほうが自然な所に足す */
  tightPhrase: 2.5,
  /** 「子どもの｜頃」のように、短い名詞だけが次へ落ちる所 */
  beforeBoundNoun: 40,
  /** 続けて 1 つの名詞になる語の間。1 枚に収めるほうを必ず選ぶ */
  insideCompound: 300,
  /** 単語の途中・行頭に来てはいけない文字 */
  forbidden: 1000,
} as const;

/** この文字の前後は、短くても 1 枚のカードにまとめない（掛け合いで話す人が変わる所など） */
export const CAPTION_HARD_BREAK = '\u2028';

const toGraphemes = (value: string): string[] => Array.from(value);

/** 1 文字の横幅の目安（全角を 1 とする） */
const charWidth = (char: string): number => (
  INVISIBLE_IN_CAPTION.test(char) ? 0 : /[\u0020-\u007e\uff61-\uff9f]/u.test(char) ? 0.6 : 1
);

/** キャプションの横幅の目安（全角の文字数） */
export function estimateCaptionWidth(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + (char === ' ' ? 0.4 : charWidth(char)), 0);
}

export function normalizeNarrationCaptionText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** 句読点を除く。途中の読点は、前後の言葉がくっついて読みにくくならないよう空白にする */
function stripCaptionPunctuation(text: string): string {
  return text
    .replace(/(?<!\d),|,(?!\d)|[、，]/gu, ' ')
    .replace(CAPTION_PUNCTUATION, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function splitByStrongBreaks(graphemes: string[]): string[] {
  const segments: string[] = [];
  let start = 0;
  let bracketDepth = 0;
  for (let i = 0; i < graphemes.length; i++) {
    if (OPEN_BRACKET.test(graphemes[i])) bracketDepth += 1;
    if (CLOSE_BRACKET.test(graphemes[i])) bracketDepth = Math.max(0, bracketDepth - 1);
    // カギ括弧の中の句点（「行きます。」と言った）は文の終わりではない
    if (!STRONG_BREAK.test(graphemes[i]) || bracketDepth > 0) continue;
    // 句点の直後にある閉じ括弧・連続する句点は同じ文へ含める
    let end = i + 1;
    while (end < graphemes.length && (CLOSE_BRACKET.test(graphemes[end]) || STRONG_BREAK.test(graphemes[end]))) {
      end += 1;
    }
    const segment = graphemes.slice(start, end).join('').trim();
    if (segment) segments.push(segment);
    start = end;
    i = end - 1;
  }
  const tail = graphemes.slice(start).join('').trim();
  if (tail) segments.push(tail);
  return segments;
}

interface CaptionWord {
  /** 単語の先頭（コードポイント単位の位置） */
  start: number;
  /** 単語の終わり（排他） */
  end: number;
  text: string;
}

type WordSegmenter = (text: string) => Array<{ index: number; segment: string }>;

let cachedSegmenter: WordSegmenter | null | undefined;

/** ICU の日本語辞書による単語分割（使えない環境では null） */
function getJapaneseWordSegmenter(): WordSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const SegmenterCtor = (Intl as unknown as {
      Segmenter?: new (locale: string, options: { granularity: 'word' }) => {
        segment: (input: string) => Iterable<{ index: number; segment: string }>;
      };
    }).Segmenter;
    if (typeof SegmenterCtor !== 'function') {
      cachedSegmenter = null;
      return null;
    }
    const segmenter = new SegmenterCtor('ja', { granularity: 'word' });
    cachedSegmenter = (text: string) => Array.from(segmenter.segment(text));
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/** テスト用: 単語分割の実装を差し替える（null で Intl.Segmenter が無い環境を再現） */
export function __setNarrationCaptionWordSegmenterForTest(segmenter: WordSegmenter | null | undefined): void {
  cachedSegmenter = segmenter;
}

const scriptClassOf = (char: string): string => {
  if (HIRAGANA.test(char)) return 'hiragana';
  if (/[\p{Script=Katakana}ー]/u.test(char)) return 'katakana';
  if (/\p{Script=Han}|[々〆]/u.test(char)) return 'kanji';
  if (/[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]/u.test(char)) return 'alnum';
  return `other:${char}`;
};

function splitIntoWords(graphemes: string[]): CaptionWord[] {
  const text = graphemes.join('');
  const segmenter = getJapaneseWordSegmenter();
  if (segmenter) {
    // Intl.Segmenter の index は UTF-16 単位。コードポイント位置へ換算する。
    const codeUnitToPoint = new Map<number, number>();
    let unit = 0;
    graphemes.forEach((char, point) => {
      codeUnitToPoint.set(unit, point);
      unit += char.length;
    });
    codeUnitToPoint.set(unit, graphemes.length);
    const segments = segmenter(text);
    const words: CaptionWord[] = [];
    for (const segment of segments) {
      const start = codeUnitToPoint.get(segment.index);
      const end = codeUnitToPoint.get(segment.index + segment.segment.length);
      if (start === undefined || end === undefined || end <= start) continue;
      words.push({ start, end, text: segment.segment });
    }
    if (words.length > 0 && words[words.length - 1].end === graphemes.length) return words;
  }

  // フォールバック: 文字種（ひらがな・カタカナ・漢字・英数字）の連続を 1 語とみなす
  const words: CaptionWord[] = [];
  let start = 0;
  for (let i = 1; i <= graphemes.length; i++) {
    if (i < graphemes.length && scriptClassOf(graphemes[i]) === scriptClassOf(graphemes[i - 1])
      && !scriptClassOf(graphemes[i]).startsWith('other:')) {
      continue;
    }
    words.push({ start, end: i, text: graphemes.slice(start, i).join('') });
    start = i;
  }
  return words;
}

/** ひらがなだけの語の末尾が助詞なら、その助詞（なければ null） */
function trailingParticleOf(word: string): { particle: string; isClause: boolean } | null {
  if (!word || !Array.from(word).every((char) => HIRAGANA.test(char))) return null;
  if (CLAUSE_ENDING_PARTICLES.has(word)) return { particle: word, isClause: true };
  if (CASE_PARTICLES.has(word)) return { particle: word, isClause: false };
  if (word === 'の') return { particle: word, isClause: false };
  return null;
}

/** 単語 prev と next の境目で区切ったときのコスト（句読点・空白・括弧の後は含まない） */
function wordBoundaryCost(words: CaptionWord[], index: number): number {
  const prev = words[index].text;
  const next = words[index + 1].text;
  const prevLast = Array.from(prev).pop() ?? '';
  const nextFirst = Array.from(next)[0];
  const isHiraganaWord = (word: string) => Array.from(word).every((char) => HIRAGANA.test(char));
  const nextIsHiragana = isHiraganaWord(next);

  // 次の語が助詞・助動詞なら前の語に付く（「だけ｜の」「省け｜て」「動画｜です」では区切らない）
  if (trailingParticleOf(next) || ATTACHING_AUXILIARIES.has(next)) return BREAK_COST.forbidden;
  const nextAttaches = nextIsHiragana && ATTACHING_HIRAGANA.test(next) && !INDEPENDENT_HIRAGANA.test(next);
  const before = words[index - 1]?.text ?? '';
  // 「ある日」の「ある」は後ろへ続くが、「京都にある｜お寺」の「ある」は動詞
  if (DETERMINERS.has(prev) && !(prev === 'ある' && trailingParticleOf(before))) return BREAK_COST.forbidden;

  const particle = trailingParticleOf(prev);
  // 短いひらがなは、辞書が動詞の活用などを細かく切った続きであることが多い（「選｜ば｜れ｜て」）
  const nextLength = Array.from(next).length;
  if (nextIsHiragana && nextLength < 3 && !DETERMINERS.has(next) && !(particle && nextLength === 2)) {
    return BREAK_COST.forbidden;
  }
  if (particle) {
    // 助詞は、その前に言葉があるときだけ助詞とみなす（「も｜ふもふ」）
    const isReal = before !== '' && !(isHiraganaWord(before) && Array.from(before).length === 1 && !trailingParticleOf(before)
      && !ATTACHING_AUXILIARIES.has(before) && !/[いうくぐすつぬぶむるんっしりきちみびぎえけせてねべめれげば]/u.test(before));
    if (!isReal) return nextIsHiragana ? BREAK_COST.forbidden : BREAK_COST.wordBoundary;
    if (nextAttaches) {
      // 「京都に｜ある」「動画と｜いう」は、ほかに切れ目が無いときだけ区切る
      return particle.particle === 'は' ? BREAK_COST.wordBoundary
        : OBJECT_PARTICLES.has(particle.particle) ? BREAK_COST.wordBoundary * 2 : BREAK_COST.forbidden;
    }
    if (nextIsHiragana && nextLength === 2 && !DETERMINERS.has(next)) {
      return particle.particle === 'て' ? BREAK_COST.forbidden : BREAK_COST.wordBoundary;
    }
    if (particle.particle === 'の') return ATTACHING_KANJI.test(next) ? BREAK_COST.beforeBoundNoun : BREAK_COST.noParticle;
    // 「〜して｜確認する」は区切れるが、「〜して｜いる」「〜して｜きました」は 1 つの述語
    if (particle.particle === 'て') return nextIsHiragana ? BREAK_COST.wordBoundary : BREAK_COST.caseParticle;
    if (particle.particle === 'は') return BREAK_COST.topicParticle;
    // 「〜しか｜知らない」は、必ず後ろの打ち消しと組になる
    if (particle.particle === 'しか') return BREAK_COST.wordBoundary;
    // 「〜から」は、名詞の後（展望台から）なら動詞に続き、動詞の後（使えるから）なら文の切れ目
    if (particle.isClause && !(particle.particle === 'から' && !HIRAGANA.test(Array.from(before).pop() ?? ''))) {
      return BREAK_COST.clauseParticle;
    }
    if (!OBJECT_PARTICLES.has(particle.particle) && particle.particle !== 'から') return BREAK_COST.caseParticle;
    // 「と言う・と思う」は引用なので、とくに切らない
    if (particle.particle === 'と' && /^[言思考呼感]/u.test(next)) return BREAK_COST.wordBoundary;
    const following = words[index + 2]?.text ?? '';
    const nextIsPredicate = (KANJI.test(nextFirst) && HIRAGANA.test(Array.from(next).pop() ?? ''))
      || (KANJI.test(Array.from(next).pop() ?? '') && isHiraganaWord(following) && !trailingParticleOf(following)
        && !ATTACHING_AUXILIARIES.has(following));
    if (!nextIsPredicate) return BREAK_COST.caseParticle;
    // 「カフェで｜飲むコーヒー」は、動詞が後ろの名詞に掛かるので、いっそう切らない
    const modifiesNoun = HIRAGANA.test(Array.from(next).pop() ?? '') && following !== '' && !HIRAGANA.test(following[0])
      && !/[\s\p{P}]/u.test(following[0]);
    return BREAK_COST.caseParticle + BREAK_COST.tightPhrase + (modifiesNoun ? 1.5 : 0);
  }

  if (!HIRAGANA.test(prevLast)) {
    // 漢字・カタカナ・英数字の後: ひらがなが続けば送り仮名などの続き、それ以外は続けて 1 つの名詞
    if (HIRAGANA.test(nextFirst)) return isHiraganaWord(next) ? BREAK_COST.forbidden : BREAK_COST.insideCompound;
    return BREAK_COST.insideCompound;
  }
  const isWholeHiragana = isHiraganaWord(prev);
  if (ATTACHING_KANJI.test(next)) {
    // 「きつね｜色」は 1 語。「見る｜時」は、ほかに切れ目が無いときだけ区切る
    return /[うくぐすつぬぶむるただいな]$/u.test(prev) ? BREAK_COST.beforeBoundNoun : BREAK_COST.forbidden;
  }
  if (nextIsHiragana) {
    // ひらがなの自立語どうし（「おこしいただき｜ありがとう」）
    return nextAttaches || (isWholeHiragana && Array.from(prev).length === 1) ? BREAK_COST.forbidden : BREAK_COST.wordBoundary;
  }
  if (prev === 'し' && !/^(?:続|直|始|終|過|合|出|切|得|尽|方|忘|慣|損)/u.test(next)) {
    // 「速度が向上し｜待ち時間が」（「勉強し｜続ける」「申し｜上げる」は 1 語）
    return /(?:\p{Script=Han}{2}|[\p{Script=Katakana}ー])$/u.test(before) ? BREAK_COST.contentBoundary : BREAK_COST.forbidden;
  }
  if (isWholeHiragana && Array.from(prev).length === 1) {
    // 「撮った｜写真」「急速な｜発展」は区切れるが、「ご｜紹介」は 1 語
    return /[ただなるいくうむすつぬぶぐん]/u.test(prev) ? BREAK_COST.contentBoundary + 1 : BREAK_COST.forbidden;
  }
  if (isWholeHiragana) return BREAK_COST.contentBoundary;
  // 送り仮名で終わる語: 言い切りの形（食べる・新しい・大きく）なら区切れるが、
  // 「振り｜返る」「手作り｜ケーキ」のような形は続けて 1 語
  return /[うくぐすつぬぶむるたいな]/u.test(prevLast) ? BREAK_COST.contentBoundary + 1 : BREAK_COST.insideCompound;
}

/**
 * 各位置（graphemes[p] の直前）で区切ったときのコストを返す。index 0 と末尾は使わない。
 */
function computeBreakCosts(graphemes: string[]): number[] {
  const costs = new Array<number>(graphemes.length + 1).fill(BREAK_COST.forbidden);
  const words = splitIntoWords(graphemes);

  for (let w = 0; w < words.length - 1; w++) {
    const position = words[w].end;
    const prevLast = graphemes[position - 1];
    const next = words[w + 1].text;
    if (SOFT_PUNCTUATION.test(prevLast)) {
      costs[position] = BREAK_COST.punctuation;
    } else if (/\s/u.test(prevLast)) {
      // 「Google AI Studio」のような英語の名前は、空白でもなるべく切らない
      const isName = LATIN.test(graphemes[position - 2] ?? '') && LATIN.test(next);
      costs[position] = isName ? BREAK_COST.wordBoundary + BREAK_COST.insideQuotePenalty : BREAK_COST.space;
    } else if (CLOSE_BRACKET.test(prevLast) && !HIRAGANA.test(graphemes[position])) {
      costs[position] = BREAK_COST.afterQuote;
    } else if (OPEN_BRACKET.test(graphemes[position]) && HIRAGANA.test(prevLast)) {
      costs[position] = BREAK_COST.contentBoundary;
    } else {
      costs[position] = wordBoundaryCost(words, w);
    }
  }

  // 禁則と括弧内・数字の扱い
  let quoteDepth = 0;
  for (let p = 1; p < graphemes.length; p++) {
    const prevChar = graphemes[p - 1];
    if (OPEN_BRACKET.test(prevChar)) quoteDepth += 1;
    if (CLOSE_BRACKET.test(prevChar)) quoteDepth = Math.max(0, quoteDepth - 1);
    const nextChar = graphemes[p];
    if (NO_LINE_START.test(nextChar) || OPEN_BRACKET.test(prevChar) || /\s/u.test(nextChar)
      || (DIGIT.test(prevChar) && !SOFT_PUNCTUATION.test(prevChar))) {
      // 「10｜年」「3｜つ」のような数字と単位の間も、単語の途中と同じ
      costs[p] = BREAK_COST.forbidden;
    } else if (quoteDepth > 0) {
      costs[p] += BREAK_COST.insideQuotePenalty;
    }
  }
  return costs;
}

/** 句読点が無くても、読むときに間が入りやすい位置（助詞の後など）。値は「この文字数の後ろ」 */
export function getCaptionBreakPositions(text: string): number[] {
  return computeBreakCosts(toGraphemes(text))
    .map((cost, position) => (position > 0 && cost <= BREAK_COST.noParticle ? position : -1))
    .filter((position) => position > 0);
}

/**
 * 1 文を、画面に収まり、意味の切れ目で区切られ、長さがなるべく均等な複数行へ分ける。
 * 区切り位置のコスト＋長さのはみ出し・短すぎ・偏りのペナルティが最小になる分け方を、
 * 行数を何通りか試して動的計画法で選ぶ。
 */
function wrapLongSegment(text: string, maxLength: number, hardMax: number): string[] {
  const graphemes = toGraphemes(text);
  const visiblePrefix = [0];
  const commaPrefix = [0];
  for (const char of graphemes) {
    commaPrefix.push(commaPrefix[commaPrefix.length - 1] + (/[、，]/u.test(char) ? 1 : 0));
    visiblePrefix.push(visiblePrefix[visiblePrefix.length - 1] + charWidth(char));
  }
  const n = graphemes.length;
  const totalVisible = visiblePrefix[n];
  if (totalVisible <= maxLength) return text ? [text] : [];

  const breakCosts = computeBreakCosts(graphemes);
  const minComfortable = Math.max(3, Math.round(maxLength * 0.3));
  const minLines = Math.ceil(totalVisible / maxLength);

  let best: { cost: number; breaks: number[] } | null = null;
  for (let lines = 1; lines <= minLines + 2; lines++) {
    const target = totalVisible / lines;
    const segmentCost = (from: number, to: number): number => {
      const length = visiblePrefix[to] - visiblePrefix[from];
      if (length <= 0) return Number.POSITIVE_INFINITY;
      let cost = (length - target) ** 2 * 0.03 + (commaPrefix[to - 1] - commaPrefix[from]) * BREAK_COST.acrossComma;
      if (length > maxLength) cost += (length - maxLength) * 2;
      // 画面に収まらない長さは、名詞や動詞の途中で切るよりはまし、というときだけ選ぶ
      if (length > hardMax) cost += 6 + (length - hardMax) * 6;
      if (length > Math.max(hardMax, MAX_UNBROKEN_GRAPHEMES)) cost += BREAK_COST.forbidden * 2;
      if (length < minComfortable) cost += (minComfortable - length) * 3;
      return cost;
    };
    // dp[j][p]: 先頭から p までを j 行で分けたときの最小コスト
    const dp: number[][] = Array.from({ length: lines + 1 }, () => new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY));
    const from: number[][] = Array.from({ length: lines + 1 }, () => new Array<number>(n + 1).fill(-1));
    dp[0][0] = 0;
    for (let j = 1; j <= lines; j++) {
      for (let p = 1; p <= n; p++) {
        if (j < lines && p === n) continue;
        const endCost = p === n ? 0 : breakCosts[p];
        for (let a = j - 1; a < p; a++) {
          const prevCost = dp[j - 1][a];
          if (!Number.isFinite(prevCost)) continue;
          const cost = prevCost + segmentCost(a, p) + endCost;
          if (cost < dp[j][p]) {
            dp[j][p] = cost;
            from[j][p] = a;
          }
        }
      }
    }
    const total = dp[lines][n] + Math.max(0, lines - minLines) * 4;
    if (!Number.isFinite(total) || (best && total >= best.cost)) continue;
    const breaks: number[] = [];
    let position = n;
    for (let j = lines; j > 0; j--) {
      breaks.unshift(position);
      position = from[j][position];
    }
    best = { cost: total, breaks };
  }

  if (!best) return [text];

  const segments: string[] = [];
  let start = 0;
  for (const end of best.breaks) {
    const segment = graphemes.slice(start, end).join('').trim();
    if (segment) segments.push(segment);
    start = end;
  }
  return segments;
}

/**
 * 句点で文を切り、長い文は読点や文節の切れ目で分ける。句読点はキャプション本文へ残さない。
 * maxGraphemes は 1 枚の長さの目安、hardMaxGraphemes は 1 行で画面に収まる長さ（どちらも全角の文字数）。
 */
export function splitNarrationCaptionText(
  text: string,
  maxGraphemes: number = DEFAULT_CAPTION_GRAPHEMES,
  hardMaxGraphemes?: number,
): string[] {
  if (text.includes(CAPTION_HARD_BREAK)) {
    return text.split(CAPTION_HARD_BREAK)
      .flatMap((part) => splitNarrationCaptionText(part, maxGraphemes, hardMaxGraphemes));
  }
  const normalized = normalizeNarrationCaptionText(text);
  if (!normalized) return [];

  const safeMax = Math.max(4, Math.floor(maxGraphemes));
  const hardMax = Math.max(safeMax, hardMaxGraphemes ?? Math.ceil(safeMax * SOFT_OVERFLOW_RATIO));
  return splitByStrongBreaks(toGraphemes(normalized))
    .flatMap((sentence) => wrapLongSegment(sentence, safeMax, hardMax))
    .map(stripCaptionPunctuation)
    .filter(Boolean);
}
