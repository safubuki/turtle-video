import { useMemo } from 'react';

import AppShell from '../../app/AppShell';
import { PlatformCapabilitiesProvider } from '../../app/PlatformCapabilitiesContext';
import TurtleVideo from '../../components/TurtleVideo';
import { standardExportRuntime } from './standardExportRuntime';
import {
  getStandardPreviewPlatformCapabilities,
  standardPreviewRuntime,
} from './standardPreviewRuntime';
import { standardSaveRuntime } from './standardSaveRuntime';
import { setVoiceSeparationEngineFactory } from '../../utils/voiceIsolationService';

// 動画カードの「背景音の除去」「人の声の除去」: 声の分離エンジン（DeepFilterNet3）を登録する。
// 実体（onnxruntime-web・モデル）は初めて使うときにだけ読み込む。
setVoiceSeparationEngineFactory(() => (
  import('./voiceIsolation/dfnWorkerEngine').then((module) => module.createDfnWorkerEngine())
));

function StandardApp() {
  // 共有コンポーネントにも standard 固定（isIosSafari=false）の capabilities を配る
  const platformCapabilities = useMemo(() => getStandardPreviewPlatformCapabilities(), []);

  return (
    <PlatformCapabilitiesProvider capabilities={platformCapabilities}>
      <AppShell>
        <TurtleVideo
          appFlavor="standard"
          previewRuntime={standardPreviewRuntime}
          exportRuntime={standardExportRuntime}
          saveRuntime={standardSaveRuntime}
        />
      </AppShell>
    </PlatformCapabilitiesProvider>
  );
}

export default StandardApp;