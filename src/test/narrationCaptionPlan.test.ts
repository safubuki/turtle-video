import { describe, expect, it } from 'vitest';
import {
  estimateCaptionWidth,
  normalizeNarrationCaptionText,
  splitNarrationCaptionText,
  __setNarrationCaptionWordSegmenterForTest,
} from '../utils/narrationCaptionPlan';

describe('narrationCaptionPlan', () => {
  it('改行のない長文を複数の通常カードへ分割する', () => {
    const segments = splitNarrationCaptionText(
      'これは改行のない長いナレーションですが、聞きやすい位置で複数のキャプションへ自動的に分割できます。',
      18
    );

    expect(segments.length).toBeGreaterThan(1);
    expect(segments.join('')).toBe(
      'これは改行のない長いナレーションですが聞きやすい位置で複数のキャプションへ自動的に分割できます'
    );
    expect(segments[0]).toBe('これは改行のない長いナレーションですが');
  });

  it('句点で文を切り、長い文は画面に収まる長さへ折り返し句読点は残さない', () => {
    const segments = splitNarrationCaptionText(
      'ボタンを押し続けるだけで数値が自動でカウントアップ。いちいち連打する手間が省けて、作業効率がグンとアップします。入力作業がスムーズになりますよ。'
    );

    // 「…自動で｜カウントアップ」（長い1枚＋短い残り）ではなく、意味の切れ目で長さをそろえる
    expect(segments).toEqual([
      'ボタンを押し続けるだけで',
      '数値が自動でカウントアップ',
      'いちいち連打する手間が省けて',
      '作業効率がグンとアップします',
      '入力作業がスムーズになりますよ',
    ]);
    expect(segments.every((segment) => Array.from(segment).length <= 20)).toBe(true);
    expect(segments.join('').includes('。') || segments.join('').includes('、')).toBe(false);
  });

  it('句点のない長文は読点または上限で分割する', () => {
    const segments = splitNarrationCaptionText('あ'.repeat(45));

    expect(segments.length).toBeGreaterThan(1);
    expect(segments.join('')).toBe('あ'.repeat(45));
    expect(segments.every((segment) => Array.from(segment).length <= 30)).toBe(true);
  });

  it('横幅の目安は、半角を短く数える', () => {
    expect(estimateCaptionWidth('清水寺')).toBe(3);
    expect(estimateCaptionWidth('Turtle')).toBeCloseTo(3.6);
  });

  it('元原稿は保持しつつキャプション用の空白だけ正規化する', () => {
    const original = '  1行目。\n\n2行目。  ';
    expect(normalizeNarrationCaptionText(original)).toBe('1行目。 2行目。');
    expect(original).toBe('  1行目。\n\n2行目。  ');
  });

  describe('意味の切れ目で区切る（中途半端な位置で別カードにしない）', () => {
    const cases: Array<{ text: string; expected: string[] }> = [
      {
        text: '私たちは東京の大学で10年間ことばの研究を続けてきました。',
        expected: ['私たちは東京の大学で', '10年間ことばの研究を続けてきました'],
      },
      {
        text: '新しいアップデートでは動画の書き出し速度が大幅に向上し待ち時間がこれまでの半分以下になりました。',
        expected: ['新しいアップデートでは', '動画の書き出し速度が大幅に向上し', '待ち時間がこれまでの半分以下になりました'],
      },
      {
        text: 'あなたの大切な思い出を、世界にひとつだけの特別な動画として残してみませんか。',
        expected: ['あなたの大切な思い出を', '世界にひとつだけの特別な動画として', '残してみませんか'],
      },
    ];
    for (const { text, expected } of cases) {
      it(text, () => {
        expect(splitNarrationCaptionText(text)).toEqual(expected);
      });
    }

    it('単語の途中・数字と単位の間・助詞や助動詞の直前では区切らない', () => {
      const texts = [
        '今日は朝から雨が降っていたので傘を持って出かけましたが途中でやんでしまいました。',
        'この機能を使えば、誰でも簡単にプロ並みの動画を作ることができます。',
        '「タートルビデオ」はスマホでもパソコンでも使える無料の動画編集アプリです。',
        '毎日たった3分のストレッチを続けるだけで体の調子が驚くほど良くなります。',
      ];
      const badStarts = /^(の|は|が|を|に|へ|と|も|で|て|た|だ|です|ます|ない|ー|っ|ゃ|ゅ|ょ|年|分|つ)/u;
      for (const text of texts) {
        const segments = splitNarrationCaptionText(text);
        expect(segments.length).toBeGreaterThan(1);
        expect(segments.join('').replace(/ /gu, '')).toBe(text.replace(/[。、]/gu, ''));
        for (const segment of segments.slice(1)) {
          expect(segment).not.toMatch(badStarts);
        }
        for (const segment of segments) {
          expect(Array.from(segment).length).toBeLessThanOrEqual(23);
        }
      }
    });

    // 名詞・動詞の途中（この 2 語の間）では、画面の幅が狭くても区切らない
    const unbreakable: Array<[string, string[]]> = [
      ['今回ご紹介するのは、最新型ワイヤレスイヤホンのノイズキャンセリング機能です。', ['最新型ワイヤレスイヤホンの', 'ノイズキャンセリング機能です', 'ご紹介する']],
      ['電子レンジ調理対応の耐熱ガラス製保存容器なので作り置きにも便利です。', ['電子レンジ調理対応の', '耐熱ガラス製保存容器なので', '作り置きにも']],
      ['静岡県富士宮市の白糸の滝は日本の滝百選にも選ばれている名所です。', ['静岡県富士宮市の', '滝百選にも', '選ばれている']],
      ['2026年12月25日のクリスマスは家族みんなで手作りケーキを囲みました。', ['2026年12月25日の', '手作りケーキを', '囲みました']],
      ['玉ねぎをみじん切りにして、きつね色になるまでじっくり炒めましょう。', ['みじん切りにして', 'きつね色に', '炒めましょう']],
      ['応援してくださった皆さまへ、子どもの頃の写真を振り返りながらお礼を伝えます。', ['応援してくださった', '子どもの頃の', '振り返りながら']],
      ['ご覧いただいた皆さまに、心から感謝申し上げます。', ['ご覧いただいた', '感謝申し上げます']],
      ['もふもふのしっぽをふりふりしながらこちらに近づいてきました。', ['もふもふの', 'ふりふりしながら', '近づいてきました']],
    ];
    for (const [text, words] of unbreakable) {
      it(`言葉の途中で次のカードへ行かない: ${text}`, () => {
        for (const width of [20, 15, 12, 9, 6, 4]) {
          const segments = splitNarrationCaptionText(text, width, width);
          for (const word of words) {
            expect(segments.some((segment) => segment.includes(word)), `${width}文字: ${segments.join('｜')} に「${word}」`).toBe(true);
          }
        }
      });
    }

    it('読点で優先して分け、1 枚に残る読点は空白にする', () => {
      expect(splitNarrationCaptionText('みなさんはどんな休日を過ごしていますか、ぜひコメントで教えてください。'))
        .toEqual(['みなさんはどんな休日を過ごしていますか', 'ぜひコメントで教えてください']);
      expect(splitNarrationCaptionText('朝なら、ゆっくり見られますね。値段は1,000円です。'))
        .toEqual(['朝なら ゆっくり見られますね', '値段は1000円です']);
    });

    it('別の文どうしは、短くても 1 枚にまとめない', () => {
      expect(splitNarrationCaptionText('とても楽しかったです。また行きたい！')).toEqual(['とても楽しかったです', 'また行きたい']);
    });

    it('句点の直後の閉じ括弧は同じカードに残す', () => {
      const segments = splitNarrationCaptionText('彼は「行きます。」と言った。そして静かに部屋を出ていった。');
      expect(segments.some((segment) => segment.startsWith('」'))).toBe(false);
      expect(segments[0]).toBe('彼は「行きます」と言った');
    });

    it('Intl.Segmenter が使えない環境でも、文字種の切れ目で区切れる', () => {
      __setNarrationCaptionWordSegmenterForTest(null);
      try {
        const segments = splitNarrationCaptionText('新しいアップデートでは動画の書き出し速度が大幅に向上し待ち時間がこれまでの半分以下になりました。');
        expect(segments.length).toBeGreaterThan(1);
        expect(segments.every((segment) => Array.from(segment).length <= 23)).toBe(true);
        for (const segment of segments.slice(1)) {
          expect(segment).not.toMatch(/^(の|は|が|を|に|で|て|た|ー)/u);
        }
      } finally {
        __setNarrationCaptionWordSegmenterForTest(undefined);
      }
    });
  });
});
