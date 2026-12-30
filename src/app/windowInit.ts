import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { ipc, onCloseRequested, onFsChanged, onOpenFiles } from '../services/ipc';
import { confirmCloseAll, handleFsChange, openPath } from '../services/documentService';
import { isMainWindow, persistSessionNow, restoreSession, skipSessionRestore } from '../services/sessionService';
import { handleDroppedPaths } from '../services/dropService';
import { applyWindowBackdrop } from '../services/windowEffect';
import { subscribeIndexEvents } from '../services/indexService';
import { startAiBridge } from '../services/aiBridge';
import { persistAiThreads } from '../stores/aiStore';
import { initCustomThemes, refreshCustomThemes, subscribeTheme, useThemeStore } from '../stores/themeStore';
import { normalizePath } from '../utils/path';
import { notify } from '../stores/toastStore';

export async function initWindow(): Promise<() => void> {
  const unlisteners: UnlistenFn[] = [];
  let closing = false;
  try {
    unlisteners.push(
      await onOpenFiles((paths) => {
        paths.forEach((path) => void openPath(path));
      }),
    );
    unlisteners.push(
      await onFsChanged((change) => {
        const themesDir = useThemeStore.getState().themesDir;
        if (themesDir) {
          const p = normalizePath(change.path).toLowerCase();
          const d = normalizePath(themesDir).toLowerCase().replace(/\\+$/, '');
          if (p.startsWith(d + '\\') && p.endsWith('.css')) {
            void refreshCustomThemes();
            return;
          }
        }
        void handleFsChange(change);
      }),
    );
    unlisteners.push(
      await onCloseRequested(() => {
        if (closing) return;
        closing = true;
        void confirmCloseAll()
          .then(async (ok) => {
            if (ok) {
              persistSessionNow();
              await persistAiThreads().catch(() => undefined);
              void ipc.confirmWindowClose();
            }
          })
          .finally(() => {
            closing = false;
          });
      }),
    );
    unlisteners.push(
      await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === 'drop') void handleDroppedPaths(event.payload.paths);
      }),
    );
  } catch (error) {
    notify('初始化事件监听失败：' + String(error), 'error');
  }

  try {
    const args = await ipc.getLaunchArgs();
    for (const path of args) await openPath(path);
    // 通过文件关联 / 命令行打开了文件或处于附属窗口时不恢复上次会话；正常启动主窗口时才恢复
    if (isMainWindow()) {
      if (args.length === 0) await restoreSession().catch(() => undefined);
      else skipSessionRestore();
    }
  } catch (error) {
    skipSessionRestore();
    notify('读取启动参数失败：' + String(error), 'error');
  }

  // 索引进度 / 更新事件：切工作区后旧事件会被忽略，订阅常驻
  unlisteners.push(subscribeIndexEvents());

  // AI 事件桥与初始化：无论面板是否打开都先订阅，避免错过后台事件
  try {
    unlisteners.push(await startAiBridge());
  } catch {
    /* 初始化失败不阻塞窗口启动 */
  }

  unlisteners.push(
    subscribeTheme(() => {
      void applyWindowBackdrop().catch(() => undefined);
    }),
  );
  await initCustomThemes().catch(() => undefined);
  await applyWindowBackdrop().catch(() => undefined);

  return () => {
    unlisteners.forEach((fn) => fn());
  };
}
