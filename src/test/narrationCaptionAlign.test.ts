import { describe, expect, it } from 'vitest';
import {
  alignCaptionsToVoice,
  computeVoiceEnvelope,
  detectVoiceRuns,
  estimateMoraPerChar,
  planNarrationCaptions,
  type VoiceRun,
} from '../utils/narrationCaptionAlign';
import { buildSpokenChars } from '../utils/narrationDelivery';

const SAMPLE_RATE = 8000;

/** [長さ（秒）, 音量] を順に並べた音 */
function tone(parts: [number, number][]) {
  const samples: number[] = [];
  parts.forEach(([seconds, level]) => {
    for (let i = 0; i < Math.round(seconds * SAMPLE_RATE); i++) {
      samples.push(level * Math.sin((2 * Math.PI * 200 * i) / SAMPLE_RATE));
    }
  });
  return { samples: Float32Array.from(samples), sampleRate: SAMPLE_RATE };
}
const runsOf = (parts: [number, number][]) => detectVoiceRuns(computeVoiceEnvelope(tone(parts)));

describe('声が出ている区間を探す', () => {
  it('間で区切り、っ などの短い静けさと、間の中の小さな息は無視する', () => {
    const runs = runsOf([[0.3, 0], [1, 0.5], [0.05, 0], [1, 0.5], [0.3, 0], [0.2, 0.05], [0.3, 0], [1, 0.5], [0.4, 0]]);
    expect(runs).toHaveLength(2);
    expect(runs[0].start).toBeCloseTo(0.3, 1);
    expect(runs[0].end).toBeCloseTo(2.35, 1);
    expect(runs[1].start).toBeCloseTo(3.15, 1);
    expect(runs[1].end).toBeCloseTo(4.15, 1);
  });

  it('小さい声でも見つけ、無音なら空を返す', () => {
    expect(runsOf([[0.3, 0], [1, 0.02], [0.3, 0], [1, 0.02]])).toHaveLength(2);
    expect(runsOf([[1, 0]])).toEqual([]);
    expect(runsOf([])).toEqual([]);
  });
});

describe('読む長さを見積もる', () => {
  const total = (text: string) => estimateMoraPerChar(text).reduce((sum, value) => sum + value, 0);

  it('小さい「ゃゅょ」は数えず、数字は読み方の長さで数える', () => {
    expect(total('きょうと')).toBe(3);
    expect(total('、。「」')).toBe(0);
    expect(total('2026')).toBeCloseTo(8);
    expect(total('２０２６')).toBeCloseTo(8);
    expect(total('100')).toBeCloseTo(2);
  });
});

describe('原稿と声を突き合わせる', () => {
  const script = 'おはようございます。きょうはうみへいきます。とてもたのしみです。';
  const align = (text: string, runs: VoiceRun[]) => alignCaptionsToVoice(buildSpokenChars(text), runs);

  it('それぞれのキャプションが、読まれている区間に重なる', () => {
    const runs = [{ start: 0.4, end: 1.8 }, { start: 2.5, end: 4.2 }, { start: 5, end: 6.4 }];
    expect(align(script, runs)).toEqual([
      { text: 'おはようございます', voiceStart: 0.4, voiceEnd: 1.8 },
      { text: 'きょうはうみへいきます', voiceStart: 2.5, voiceEnd: 4.2 },
      { text: 'とてもたのしみです', voiceStart: 5, voiceEnd: 6.4 },
    ]);
  });

  it('文の途中に余計な間があっても、後ろの文までずれない', () => {
    const runs = [{ start: 0, end: 1.4 }, { start: 2, end: 2.6 }, { start: 2.8, end: 3.9 }, { start: 4.6, end: 6 }];
    const spans = align(script, runs);
    expect(spans[1]).toMatchObject({ voiceStart: 2, voiceEnd: 3.9 });
    expect(spans[2]).toMatchObject({ voiceStart: 4.6, voiceEnd: 6 });
  });

  it('文と文の間が無い所は、読む長さで割り振る', () => {
    const spans = align(script, [{ start: 0, end: 3.1 }, { start: 3.8, end: 5.2 }]);
    expect(spans[2]).toMatchObject({ voiceStart: 3.8, voiceEnd: 5.2 });
    expect(spans[1].voiceStart).toBeCloseTo(1.4, 0);
    expect(spans[0].voiceEnd).toBeCloseTo(spans[1].voiceStart);
  });

  it('長い原稿でもすぐ終わる', () => {
    const long = script.repeat(40);
    const runs = Array.from({ length: 160 }, (_, i) => ({ start: i * 1.5, end: i * 1.5 + 1.2 }));
    const startedAt = performance.now();
    const spans = align(long, runs);
    expect(performance.now() - startedAt).toBeLessThan(2000);
    expect(spans).toHaveLength(120);
    spans.forEach((span, i) => i > 0 && expect(span.voiceStart).toBeGreaterThanOrEqual(spans[i - 1].voiceEnd));
  });

  it('声か原稿が無ければ空を返す', () => {
    expect(align(script, [])).toEqual([]);
    expect(align('。、', [{ start: 0, end: 1 }])).toEqual([]);
  });
});

describe('キャプションの表示時刻を決める', () => {
  const plan = (overrides: Partial<Parameters<typeof planNarrationCaptions>[0]> = {}) => planNarrationCaptions({
    spoken: buildSpokenChars('おはようございます。きょうはうみへいきます。とてもたのしみです。'),
    runs: [{ start: 0.4, end: 1.8 }, { start: 2, end: 3.7 }, { start: 4.5, end: 5.9 }],
    startTime: 10,
    duration: 6.5,
    trimStart: 0,
    trimEnd: 6.5,
    ...overrides,
  });

  it('短い間では消さずに切り替え、長い間では真ん中だけ消す', () => {
    expect(plan()).toEqual([
      { text: 'おはようございます', startTime: 10.3, endTime: 11.9 },
      { text: 'きょうはうみへいきます', startTime: 11.9, endTime: 13.8 },
      { text: 'とてもたのしみです', startTime: 14.4, endTime: 16.2 },
    ]);
  });

  it('トリミングで使っていない所は除き、残りは動画の上の時刻へ直す', () => {
    expect(plan({ trimStart: 1.9, trimEnd: 4 })).toEqual([
      { text: 'きょうはうみへいきます', startTime: 10, endTime: 12.1 },
    ]);
  });

  it('声を解析できないときは、読む長さの割合で全体に割り振る', () => {
    for (const runs of [null, []]) {
      const items = plan({ runs });
      expect(items).toHaveLength(3);
      expect(items[0].startTime).toBe(10);
      expect(items[1].startTime).toBe(items[0].endTime);
      expect(items[2].endTime).toBe(16.5);
    }
  });
});
