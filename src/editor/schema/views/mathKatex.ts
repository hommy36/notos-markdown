import { useEffect, useRef, useState } from 'react';

export interface KatexRenderResult {
  html: string;
  error: string | null;
}

export async function renderKatex(latex: string, displayMode: boolean): Promise<KatexRenderResult> {
  const mod = await import('katex');
  const katex = (mod as unknown as { default?: typeof mod }).default ?? mod;
  if (latex.trim() === '') return { html: '', error: null };
  try {
    const html = katex.renderToString(latex, {
      throwOnError: true,
      displayMode,
      output: 'html',
      strict: 'ignore',
    });
    return { html, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let html = '';
    try {
      // 保留 KaTeX 默认的错误渲染（红色标出出错位置），同时把错误文案显示在预览下方
      html = katex.renderToString(latex, {
        throwOnError: false,
        displayMode,
        output: 'html',
        strict: 'ignore',
      });
    } catch {
      html = '';
    }
    return { html, error: message };
  }
}

/** 编辑草稿时的预览防抖（毫秒）：连续输入不逐键触发 KaTeX 重排，提交 / 取消后立即渲染。 */
export const DRAFT_PREVIEW_DELAY_MS = 120;

export function useKatex(latex: string, displayMode: boolean, delayMs = 0) {
  const [result, setResult] = useState<KatexRenderResult>({ html: '', error: null });
  const [pending, setPending] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setPending(true);
    const run = () => {
      renderKatex(latex, displayMode)
        .then((value) => {
          if (cancelled) return;
          setResult(value);
          setPending(false);
        })
        .catch(() => {
          if (cancelled) return;
          setResult({ html: '', error: null });
          setPending(false);
        });
    };
    if (delayMs <= 0) {
      run();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(run, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [latex, displayMode, delayMs]);

  return { html: result.html, error: result.error, pending };
}

/** 轻量编辑态：Esc 取消，失焦或 Ctrl+Enter 提交；draftRef 保证同帧提交不丢最后一次输入。 */
export function useLatexEditor(latex: string, update: (value: string) => void) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraftState] = useState(latex);
  const draftRef = useRef(latex);
  const committed = useRef(latex);

  const setDraft = (value: string) => {
    draftRef.current = value;
    setDraftState(value);
  };

  useEffect(() => {
    if (!editing) {
      committed.current = latex;
      draftRef.current = latex;
      setDraftState(latex);
    }
  }, [latex, editing]);

  const start = () => {
    committed.current = latex;
    draftRef.current = latex;
    setDraftState(latex);
    setEditing(true);
  };

  const cancel = () => {
    draftRef.current = committed.current;
    setDraftState(committed.current);
    setEditing(false);
  };

  const commit = () => {
    const next = draftRef.current;
    // 先记下已提交值，避免卸载时的 blur 再提交一次
    committed.current = next;
    setEditing(false);
    if (next !== latex) update(next);
  };

  return { editing, draft, setDraft, start, cancel, commit };
}
