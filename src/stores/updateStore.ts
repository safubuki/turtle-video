import { create } from 'zustand';

/**
 * 更新の確認結果。preparing は「新しい版は見つかったが、まだ読み込み中」
 * （終わると ReloadPrompt が知らせる）。
 */
export type UpdateCheckResult = 'update-found' | 'preparing' | 'up-to-date' | 'unavailable' | 'error';

/** 新しい版が見つからないと判断するまでの待ち時間（見つかると、ほぼ同時に installing が入る） */
const UPDATE_DISCOVERY_TIMEOUT_MS = 1500;
/** 見つかった新しい版の読み込みを、確認中のまま待つ時間 */
const UPDATE_INSTALL_TIMEOUT_MS = 8000;
const UPDATE_APPLY_RESET_MS = 3000;

const clearedUpdateSignals = {
  needRefresh: false,
  offlineReady: false,
  isCheckingForUpdate: false,
  pendingUpdateCheckAfterRegister: false,
  isApplyingUpdate: false,
} as const;

const noopUpdateServiceWorker = async () => {};

/** 前回までに登録済みの Service Worker。起動直後は、このページでの登録が終わる前でもこれで確認できる */
async function findExistingRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return await navigator.serviceWorker.getRegistration().catch(() => undefined) ?? null;
}

function waitForServiceWorkerUpdate(registration: ServiceWorkerRegistration): Promise<UpdateCheckResult> {
  return new Promise((resolve) => {
    let installingWorker: ServiceWorker | null = null;
    let timeoutId: number | undefined;

    const finalize = (result: UpdateCheckResult) => {
      window.clearTimeout(timeoutId);
      registration.removeEventListener('updatefound', bindInstallingWorker);
      installingWorker?.removeEventListener('statechange', handleStateChange);
      resolve(registration.waiting ? 'update-found' : result);
    };

    function handleStateChange() {
      if (installingWorker?.state === 'installed') finalize('update-found');
      else if (installingWorker?.state === 'activated') finalize('up-to-date');
      // 読み込みに失敗した（通信が途切れたなど）
      else if (installingWorker?.state === 'redundant') finalize('error');
    }

    function bindInstallingWorker() {
      if (!registration.installing || registration.installing === installingWorker) return;
      installingWorker?.removeEventListener('statechange', handleStateChange);
      installingWorker = registration.installing;
      installingWorker.addEventListener('statechange', handleStateChange);
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => finalize('preparing'), UPDATE_INSTALL_TIMEOUT_MS);
    }

    registration.addEventListener('updatefound', bindInstallingWorker);
    timeoutId = window.setTimeout(() => finalize('up-to-date'), UPDATE_DISCOVERY_TIMEOUT_MS);
    bindInstallingWorker();
  });
}

interface UpdateState {
    needRefresh: boolean;
    offlineReady: boolean;
    registration: ServiceWorkerRegistration | null;
    isCheckingForUpdate: boolean;
    pendingUpdateCheckAfterRegister: boolean;
  isApplyingUpdate: boolean;
    /** 設定画面を開いている間 true。メイン画面の案内（ReloadPrompt）を出さない */
    isPromptSuppressed: boolean;
    updateServiceWorker: (reloadPage?: boolean) => Promise<void>;
  updateServiceWorkerImpl: (reloadPage?: boolean) => Promise<void>;
    setPromptSuppressed: (value: boolean) => void;
    setNeedRefresh: (value: boolean) => void;
    setOfflineReady: (value: boolean) => void;
    setRegistration: (registration: ServiceWorkerRegistration | undefined) => void;
    checkForUpdate: () => Promise<UpdateCheckResult>;
    queueUpdateCheckAfterRegister: () => void;
    clearPendingUpdateCheck: () => void;
    clearUpdateSignals: () => void;
    setUpdateServiceWorker: (fn: (reloadPage?: boolean) => Promise<void>) => void;
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
    needRefresh: false,
    offlineReady: false,
    registration: null,
    isCheckingForUpdate: false,
    pendingUpdateCheckAfterRegister: false,
  isApplyingUpdate: false,
  isPromptSuppressed: false,
  updateServiceWorkerImpl: noopUpdateServiceWorker,
  updateServiceWorker: async (reloadPage = true) => {
    const { isApplyingUpdate, updateServiceWorkerImpl } = get();

    if (isApplyingUpdate) {
      return;
    }

    set({ isApplyingUpdate: true, needRefresh: false });

    try {
      await updateServiceWorkerImpl(reloadPage);
      window.setTimeout(() => {
        set((state) => (state.isApplyingUpdate ? clearedUpdateSignals : {}));
      }, UPDATE_APPLY_RESET_MS);
    } catch (error) {
      set({ isApplyingUpdate: false, needRefresh: true });
      throw error;
    }
  },
    setPromptSuppressed: (value) => set({ isPromptSuppressed: value }),
    setNeedRefresh: (value) => set({ needRefresh: value }),
    setOfflineReady: (value) => set({ offlineReady: value }),
    setRegistration: (registration) => set({ registration: registration ?? null }),
    checkForUpdate: async () => {
        set({ isCheckingForUpdate: true });
        const registration = get().registration ?? await findExistingRegistration();
        if (!registration) {
            set({ isCheckingForUpdate: false });
            return 'unavailable';
        }

        try {
            await registration.update();
            const result = registration.waiting ? 'update-found' : await waitForServiceWorkerUpdate(registration);
            set({ isCheckingForUpdate: false, ...(result === 'update-found' ? { needRefresh: true } : {}) });
            return result;
        } catch (error) {
            console.error('Update check failed:', error);
            set({ isCheckingForUpdate: false });
            return 'error';
        }
    },
    queueUpdateCheckAfterRegister: () => set({ pendingUpdateCheckAfterRegister: true }),
    clearPendingUpdateCheck: () => set({ pendingUpdateCheckAfterRegister: false }),
    clearUpdateSignals: () => set(clearedUpdateSignals),
    setUpdateServiceWorker: (fn) => set({ updateServiceWorkerImpl: fn }),
}));
