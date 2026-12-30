import type { UnlistenFn } from '@tauri-apps/api/event';
import { onAiEvent } from './ipc';
import { handleRewriteEvent } from './aiRewrite';
import { useAiStore } from '../stores/aiStore';

let started: Promise<UnlistenFn> | null = null;

/**
 * 启动 AI 事件桥：先订阅 `notos://ai-event`，再初始化 AI store（检测 CLI / 读取会话记录）。
 * 返回取消订阅函数；重复调用复用同一个启动过程。
 */
export function startAiBridge(): Promise<UnlistenFn> {
  if (started) return started;
  started = (async () => {
    let unlisten: UnlistenFn = () => undefined;
    try {
      unlisten = await onAiEvent((event) => {
        handleRewriteEvent(event);
        useAiStore.getState().handleEvent(event);
      });
    } catch (error) {
      console.warn('订阅 AI 事件失败', error);
    }
    try {
      await useAiStore.getState().init();
    } catch (error) {
      console.warn('初始化 AI 失败', error);
    }
    return unlisten;
  })();
  return started;
}
