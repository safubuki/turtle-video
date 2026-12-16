/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon-32x32.png', 'favicon-16x16.png', 'apple-touch-icon.png', 'turtle_icon.png'],
      manifest: {
        name: 'タートルビデオ',
        short_name: 'TurtleVideo',
        description: 'ブラウザで動作する動画編集アプリ',
        theme_color: '#1e3a5f',
        background_color: '#0f172a',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/turtle-video/',
        start_url: '/turtle-video/',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // 声の分離の Worker（onnxruntime-web を含む）は、使う人だけが読み込む（実行時キャッシュ）
        globIgnores: ['**/assets/voiceIsolation.worker-*.js'],
        runtimeCaching: [
          {
            // 「BGM の残し具合」の AI モデル（約 8.6MB）と実行環境（WASM）。事前キャッシュには入れず、
            // 初めて使ったときに保存して、次からはオフラインでも使えるようにする。
            urlPattern: /\/(?:models\/deepfilternet3\/.+\.onnx|assets\/.+\.wasm|assets\/voiceIsolation\.worker-.+\.js)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'voice-isolation-model-cache',
              expiration: {
                maxEntries: 12,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1年
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1年
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  // GitHub Pages用のベースパス設定
  base: '/turtle-video/',
  // 声の分離の Worker は onnxruntime-web（import.meta.url を使う ES モジュール）を含むため ES 形式で出す
  worker: {
    format: 'es',
  },
  // 開発サーバー: onnxruntime-web は「背景音の除去」を初めて使ったときに Worker の中で初めて読み込まれるため、
  // 起動時の依存関係の走査で見つからない。見つかった時点で Vite が依存を最適化し直してページ全体を再読み込みし、
  // 読み込んだ素材が消えていた。起動時に最適化しておく（本番ビルドには関係しない）。
  optimizeDeps: {
    include: ['onnxruntime-web/wasm'],
  },
  server: {
    port: 3000,
    open: true,
  },
  // `/*! ... */` の法的コメントをミニファイ後も残す（既定の esbuild は除去する）。
  // 著作権表示を配布物へ残すためだけの設定で、実行時の挙動には影響しない。
  esbuild: {
    legalComments: 'inline',
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      output: {
        // 著作権表示はミニファイでコメントが除去されても残るよう banner で出力へ焼き込む。
        // GPL-3.0-or-later の頒布時告知を満たす目的。表示のみで実行時の挙動には影響しない。
        banner: '/*! Turtle Video | Copyright (C) 2026 safubuki (Turtle Village) | GPL-3.0-or-later | https://github.com/safubuki/turtle-video */',
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    // jsdom の重いテスト群を並列実行した際だけ既定 5 秒を超える誤失敗を防ぐ。
    // 単体実行では 1 秒未満で完了するため、処理の遅延を隠す目的ではない。
    testTimeout: 15_000,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/test/**', 'src/vite-env.d.ts'],
    },
  },
});
