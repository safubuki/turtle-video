# Docs の案内

タートルビデオの文書の置き場です。まず次の3つを見ると、全体がつかめます。

| 知りたいこと | 文書 |
|---|---|
| 何ができるアプリか | [図で見る機能一覧](features/README.md) |
| どういう仕様か | [spec.md](spec.md)（仕様書と実装計画の正本） |
| コードがどう分かれているか | [プラットフォーム分離構造概要](architecture/2026-04-12_プラットフォーム分離構造概要.md) |

## フォルダの分け方

| フォルダ | 入れるもの |
|---|---|
| [features/](features/) | 図で見る機能一覧（機能追加に合わせて継続更新） |
| [architecture/](architecture/) | 全体の構造、Android・PC と iPhone・iPad の分け方 |
| [guides/](guides/) | 開発と運用の手順 |
| [specs/](specs/) | 機能を作るときの仕様。下の分野ごとに分ける |
| [reports/](reports/) | 不具合の調査と修正の記録。specs と同じ分野で分ける |
| [release/](release/) | リリースノート |
| [review/](review/) | PRレビューの基準。`AGENTS.md` から参照される |
| [archive/](archive/README.md) | 役目を終えた計画・記録・設定。消さずに残す |

specs と reports の分野: `clip`（動画・画像）、`caption`（文字）、`audio`（音）、`logo`（ロゴ）、`preview-export`（確認と書き出し）、`app`（保存・ヘルプなど全体）、`ios-safari`（iPhone・iPad）。

## 文書の一覧

### architecture

- [プラットフォーム分離構造概要](architecture/2026-04-12_プラットフォーム分離構造概要.md) — 分離後の構造と、共有のまま残したもの
- [プラットフォーム分離再設計方針](architecture/2026-04-12_プラットフォーム分離再設計方針.md) — 分離の考え方と受け入れ条件
- [PC / Android / iOS 分岐図](architecture/platform-route-diagram.md) — 書き出し経路の分かれ方

### guides

- [開発者ガイド](guides/developer_guide.md) — 動画解析の環境と使い方
- [GitHub Issue 運用ガイド](guides/github_issue_workflow.md) — Issue の登録手順
- [ライセンス対応の記録と運用ガイド](guides/2026-09-27_license-compliance-guide.md) — リリース時の確認手順

### specs

**clip**
- [動画・ナレーションの簡単コピー](specs/clip/2026-07-18_f2-clip-narration-duplicate.md)
- [クリップ間トランジション](specs/clip/2026-07-18_f6-clip-transitions.md)
- [動画カードの倍速再生](specs/clip/2026-08-01_video-playback-speed.md)
- [カードの折りたたみとプレビュー追従](specs/clip/2026-09-22_clip-card-disclosure.md)
- [ズームの倍率入力と引き継ぎ（#249 / #250）](specs/clip/2026-10-04_issue-249-250-zoom.md)

**caption**
- [端末のフォントを使う](specs/caption/2026-07-18_f1-caption-system-fonts.md)
- [長い文章の簡単入力](specs/caption/2026-07-18_f4-caption-bulk-input.md)
- [キャプションの重点改善](specs/caption/2026-07-18_f5-caption-brushup.md)
- [キャプション・音声のタイムライン操作](specs/caption/2026-07-20_caption-audio-timeline-usability.md)

**audio**
- [複数BGM](specs/audio/2026-07-18_f3-multi-bgm.md)
- [背景音の除去](specs/audio/2026-12-16_bgm-removal.md)

**logo**
- [ウォーターマーク（#210）](specs/logo/2026-07-27_issue-210-watermark-overlay.md)
- [エンドロールロゴ](specs/logo/2026-08-08_endroll-logo.md)

**preview-export**
- [キャプションだけの書き出し（#114）](specs/preview-export/2026-08-01_issue-114-caption-layer-export.md)
- [スマホの追従ミニプレビュー（#236）](specs/preview-export/2026-10-04_issue-236-floating-preview.md)

**app**
- [手動保存の3枠](specs/app/2026-09-24_manual-save-three-slots.md)
- [セクションヘルプ](specs/app/2026-09-26_section-help-system.md)

### reports

**clip**
- [サムネイルへの拡大縮小の反映（#229）](reports/clip/2026-10-03_issue-229-thumbnail-scale.md)
- [ズームの対応と検証（#249 / #250）](reports/clip/2026-10-04_issue-249-250-zoom.md)
- [静止画のサイズ調整後の位置変更](reports/clip/2026-10-10-image-position-after-scale.md)
- [トリム後のズーム終了プレビュー](reports/clip/2026-10-10-zoom-endpoint-preview.md)

**caption**
- [タイミング打ち中の表示（#237）](reports/caption/2026-10-04_issue-237-caption-stamp-preview.md)
- [タイミング打ちの1秒シークと再生表示（#238）](reports/caption/2026-10-05_issue-238-caption-stamp-playback.md)

**audio**
- [音声波形のスクロール誤検知（#233）](reports/audio/2026-10-03_issue-233-waveform-scroll.md)
- [BGMの開始点・終了点の表示（#242）](reports/audio/2026-10-05_issue-242-bgm-trim-labels.md)
- [BGM書き出しの音声品質](reports/audio/2026-10-12-export-audio-quality.md)

**preview-export**
- [追従ミニプレビューの検証（#236）](reports/preview-export/2026-10-04_issue-236-floating-preview.md)
- [ミニプレビューの表示サイズ（#236）](reports/preview-export/2026-10-04_issue-236-mini-preview-compact.md)
- [ボタン連打後の再生停止（#236）](reports/preview-export/2026-10-04_issue-236-mini-preview-seek-repeat.md)
- [書き出し動画の先頭フレームの連続性](reports/preview-export/2026-10-07-export-first-frame-continuity.md)

**ios-safari**
- [プレビューと書き出しが成功した時点の記録](reports/ios-safari/2026-05-26_success_ios-safari-preview-export.md) — 動かなくなったときの復旧チェックリストつき
- [プレビュー安定化の概要（v5.1.11〜v5.1.14）](reports/ios-safari/2026-05-23_ios-safari-preview-stabilization-overview.md)
- [正式対応の事前調査](reports/ios-safari/2026-03-11_report_ios.md)
- [音声書き出しの修正](reports/ios-safari/ios-safari-audio-export-fix-report.md)

### release

- [v6.0.1](release/v6.0.1.md) ／ [v6.0.0](release/v6.0.0.md)

### review

- [AIレビュー運用ガイド](review/README.md) ／ [機能要件の観点](review/functional-review-checklist.md) ／ [非機能・デグレの観点](review/non-functional-and-regression-checklist.md)

## 新しい文書を置くとき

- 作る前に決めたことは `specs/<分野>/`、調べたことと直したことは `reports/<分野>/` に置く。
- ファイル名は `YYYY-MM-DD_内容.md`。Issue があれば `YYYY-MM-DD_issue-番号-内容.md`。
- 置いたら、この一覧に1行足す。`Docs/` の直下には `README.md` と `spec.md` だけを置く。
- 役目を終えた文書は消さずに `archive/` へ移し、[archive/README.md](archive/README.md) に1行足す。
- `Docs/blog/` は手元だけの下書きで、Git には入らない。
