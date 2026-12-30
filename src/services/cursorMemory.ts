interface CursorMemory {
  pmPos?: number;
  textOffset?: number;
}

const memory = new Map<string, CursorMemory>();

/** 记录（窗格 × 文档）在编辑/源码模式间切换时的光标，用于近似还原。 */
export function rememberCursor(key: string, patch: CursorMemory): void {
  memory.set(key, { ...(memory.get(key) ?? {}), ...patch });
}

export function recallCursor(key: string): CursorMemory {
  return memory.get(key) ?? {};
}

export function forgetCursor(key: string): void {
  memory.delete(key);
}
