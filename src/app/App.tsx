import { useEffect } from 'react';
import { AppShell } from './AppShell';
import { FieldContextMenu } from '../components/common/FieldContextMenu';
import { initTheme } from '../stores/themeStore';
import { usePanesStore } from '../stores/panesStore';
import { initWindow } from './windowInit';
import { createShortcutHandler } from './shortcuts';
import { startAutoSave } from '../services/documentService';
import { startSessionPersistence } from '../services/sessionService';

export function App() {
  useEffect(() => {
    initTheme();
    usePanesStore.getState().init();
    let dispose: (() => void) | null = null;
    let cancelled = false;
    void initWindow().then((fn) => {
      if (cancelled) fn();
      else dispose = fn;
    });
    const stopAutoSave = startAutoSave();
    const stopSession = startSessionPersistence();
    const onKey = createShortcutHandler();
    // 捕获阶段注册：应用快捷键必须先于 CodeMirror / ProseMirror 的 keymap 生效，
    // 否则 Ctrl+/ 在源码模式里会先被 CodeMirror 当成 toggleComment 处理。
    window.addEventListener('keydown', onKey, true);
    // 屏蔽 WebView2 原生右键菜单（返回/刷新/另存为/打印）。
    // 注册在冒泡阶段：先让 CodeMirror / 各区域自己的右键菜单处理，
    // 无人处理时再取消默认行为（CodeMirror 会忽略已被 preventDefault 的冒泡事件）。
    const onContextMenu = (event: MouseEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      cancelled = true;
      dispose?.();
      stopAutoSave();
      stopSession();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  return (
    <>
      <AppShell />
      <FieldContextMenu />
    </>
  );
}
