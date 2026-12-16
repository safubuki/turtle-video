# DeepFilterNet3（声の強調モデル）

動画カードの「BGM の残し具合」で、声と BGM を分けるために使う公式モデルです。

- 出典: https://github.com/Rikorose/DeepFilterNet （`models/DeepFilterNet3_onnx.tar.gz` の `tmp/export/` を展開したもの。2026-12-16 取得）
- 著作権: Copyright (c) 2021 Hendrik Schröter
- ライセンス: MIT または Apache-2.0 のどちらか（同梱の `LICENSE-MIT` / `LICENSE-APACHE`）
- ファイルと SHA-256:
  - `enc.onnx` 7c5399d3da8a50ebef1c1a0ae421b33376aa5e45d0e92df16da7e83c9c131916
  - `erb_dec.onnx` ab669a1d10afe20911728b33053a452071042317a90581092b325da7b2f9d895
  - `df_dec.onnx` 23114ce3b0f6464b763ee62f7bb8aab6b2a129a21eabd5bcfe59413db05f278a
  - `config.ini`（モデルの設定。信号処理の値は `src/flavors/standard/voiceIsolation/dfnDsp.ts` の `DFN_CONFIG` と同じ）

PWA の事前キャッシュには入れず、機能を初めて使ったときに読み込みます（実行時キャッシュ）。
