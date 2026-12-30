import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Editor } from '@tiptap/core';
import type { EditorView } from '@codemirror/view';
import { AlertTriangle, Check, Loader2, RotateCcw, Send, Sparkles, X } from 'lucide-react';
import {
  acceptRewrite,
  cancelRewrite,
  refineRewrite,
  revertPrevDraft,
  setRewriteInstruction,
  submitRewrite,
  useAiRewriteStore,
  type SlashAiPreset,
} from '../../services/aiRewrite';
import { diffText, textDiffStats } from '../../utils/textDiff';
import { getSourceView, paneDocKey } from '../../services/editorRegistry';
import { Button } from '../common/Button';

const QUICK_ACTIONS = ['润色', '更精简', '扩写', '更正式', '修正语病'];

const SLASH_PLACEHOLDER: Record<SlashAiPreset, string> = {
  continue: '补充续写要求（可选）…',
  table: '描述要生成的表格主题（Enter 生成）',
  mermaid: '描述要绘制的流程图 / 时序图（Enter 生成）',
  math: '描述要生成的 LaTeX 公式（Enter 生成）',
};

const SLASH_TITLE: Record<SlashAiPreset, string> = {
  continue: 'AI 续写建议',
  table: 'AI 生成表格',
  mermaid: 'AI 生成 Mermaid 图表',
  math: 'AI 生成 LaTeX 公式',
};

function quotePreview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 28 ? flat.slice(0, 28) + '…' : flat;
}

/**
 * 行内 AI 改写 / `/ai` 生成浮层：
 * 支持 ProseMirror 编辑模式与 CodeMirror 源码模式，以及多轮追问微调与回退上一版。
 */
export function AiRewriteLayer({
  editor = null,
  sourceView = null,
  mode = 'editor',
  docId,
  paneId,
}: {
  editor?: Editor | null;
  sourceView?: EditorView | null;
  mode?: 'editor' | 'source';
  docId: string;
  paneId: string;
}) {
  const phase = useAiRewriteStore((s) => s.phase);
  const targetMode = useAiRewriteStore((s) => s.targetMode);
  const stateDocId = useAiRewriteStore((s) => s.docId);
  const statePaneId = useAiRewriteStore((s) => s.paneId);
  const from = useAiRewriteStore((s) => s.from);
  const to = useAiRewriteStore((s) => s.to);
  const sourceFrom = useAiRewriteStore((s) => s.sourceFrom);
  const sourceTo = useAiRewriteStore((s) => s.sourceTo);
  const isInsert = useAiRewriteStore((s) => s.isInsert);
  const slashPreset = useAiRewriteStore((s) => s.slashPreset);
  const original = useAiRewriteStore((s) => s.original);
  const instruction = useAiRewriteStore((s) => s.instruction);
  const suggested = useAiRewriteStore((s) => s.suggested);
  const draftHistory = useAiRewriteStore((s) => s.draftHistory);
  const error = useAiRewriteStore((s) => s.error);

  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [followUp, setFollowUp] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const refineRef = useRef<HTMLInputElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const active =
    phase !== 'idle' &&
    targetMode === mode &&
    stateDocId === docId &&
    statePaneId === paneId;

  useEffect(() => {
    if (!active) setFollowUp('');
  }, [active, phase]);

  useEffect(() => {
    if (!active) {
      setPos(null);
      return undefined;
    }
    const update = () => {
      try {
        let startCoords: { left: number; right: number; top: number; bottom: number } | null = null;
        let endCoords: { left: number; right: number; top: number; bottom: number } | null = null;
        if (mode === 'source') {
          const sv = sourceView ?? getSourceView(paneDocKey(paneId, docId));
          if (!sv) {
            setPos(null);
            return;
          }
          const len = sv.state.doc.length;
          const a = Math.max(0, Math.min(sourceFrom, len));
          const b = Math.max(a, Math.min(sourceTo, len));
          startCoords = sv.coordsAtPos(a);
          endCoords = sv.coordsAtPos(b) ?? startCoords;
        } else {
          if (!editor || editor.isDestroyed) {
            setPos(null);
            return;
          }
          const size = editor.state.doc.content.size;
          const fromPos = Math.max(0, Math.min(from, size));
          const toPos = Math.max(fromPos, Math.min(to, size));
          startCoords = editor.view.coordsAtPos(fromPos);
          endCoords = editor.view.coordsAtPos(toPos);
        }
        if (!startCoords || !endCoords) {
          setPos(null);
          return;
        }
        const width = 360;
        const left = Math.max(
          8,
          Math.min((startCoords.left + endCoords.right) / 2 - width / 2, window.innerWidth - width - 8),
        );
        const estimate = phase === 'ready' ? 280 : phase === 'composer' ? 112 : 56;
        let top = Math.max(startCoords.bottom, endCoords.bottom) + 8;
        if (top + estimate > window.innerHeight - 8) {
          top = Math.max(8, Math.min(startCoords.top, endCoords.top) - estimate - 8);
        }
        setPos({ left, top });
      } catch {
        setPos(null);
      }
    };
    update();
    if (mode === 'editor' && editor) {
      editor.on('transaction', update);
      editor.on('selectionUpdate', update);
    }
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      if (mode === 'editor' && editor) {
        editor.off('transaction', update);
        editor.off('selectionUpdate', update);
      }
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [active, mode, editor, sourceView, from, to, sourceFrom, sourceTo, phase]);

  useEffect(() => {
    if (phase === 'composer' && active) {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [phase, active]);

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelRewrite();
        return;
      }
      if (phase !== 'ready') return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        event.stopPropagation();
        acceptRewrite(editor ?? undefined, sourceView ?? undefined);
        return;
      }
      if (event.key !== 'Enter') return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest('button, input, textarea, select, a')) return;
      event.preventDefault();
      event.stopPropagation();
      acceptRewrite(editor ?? undefined, sourceView ?? undefined);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, phase, editor, sourceView]);

  useEffect(() => {
    if (!active || (phase !== 'composer' && phase !== 'error')) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (layerRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.notos-menu, .notos-popover')) return;
      cancelRewrite();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [active, phase]);

  useEffect(() => {
    return () => {
      const state = useAiRewriteStore.getState();
      if (
        state.phase === 'composer' &&
        state.targetMode === mode &&
        state.docId === docId &&
        state.paneId === paneId
      ) {
        cancelRewrite();
      }
    };
  }, [mode, docId, paneId]);

  const segments = useMemo(
    () => (!isInsert && suggested !== null ? diffText(original, suggested) : []),
    [isInsert, original, suggested],
  );
  const stats = useMemo(() => textDiffStats(segments), [segments]);

  if (!active || !pos) return null;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (phase !== 'composer') return;
    void submitRewrite();
  };

  const onRefine = (event: FormEvent) => {
    event.preventDefault();
    if (!followUp.trim()) return;
    const ask = followUp.trim();
    setFollowUp('');
    void refineRewrite(ask);
  };

  return (
    <div
      ref={layerRef}
      className="notos-ai-rewrite-layer"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {phase === 'composer' ? (
        <div className="notos-ai-rewrite-card is-composer">
          <form className="notos-ai-rewrite-form" onSubmit={onSubmit}>
            <Sparkles size={13} className="notos-ai-rewrite-spark" />
            <input
              ref={inputRef}
              className="notos-ai-rewrite-input"
              value={instruction}
              placeholder={
                isInsert && slashPreset
                  ? SLASH_PLACEHOLDER[slashPreset]
                  : '怎么改写这段文字？（Enter 开始）'
              }
              onChange={(event) => setRewriteInstruction(event.target.value)}
            />
            <button type="submit" className="notos-ai-rewrite-go">
              {isInsert ? '生成' : '改写'}
            </button>
            <button
              type="button"
              className="notos-ai-rewrite-close"
              title="关闭 (Esc)"
              aria-label="关闭改写框"
              onClick={() => cancelRewrite()}
            >
              <X size={13} />
            </button>
          </form>
          {!isInsert ? (
            <div className="notos-ai-rewrite-chips">
              {QUICK_ACTIONS.map((action) => (
                <button
                  key={action}
                  type="button"
                  className="notos-ai-rewrite-chip"
                  onClick={() => void submitRewrite(action)}
                >
                  {action}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {phase === 'running' ? (
        <div className="notos-ai-rewrite-card is-running">
          <Loader2 size={14} className="notos-ai-spin" />
          <span className="notos-ai-rewrite-running-text">
            {isInsert
              ? 'AI 正在生成内容…'
              : `AI 正在改写“${quotePreview(original)}”…`}
          </span>
          <button type="button" className="notos-ai-rewrite-cancel" onClick={() => cancelRewrite()}>
            取消
          </button>
        </div>
      ) : null}

      {phase === 'ready' && suggested !== null ? (
        <div className="notos-ai-rewrite-card is-diff">
          <div className="notos-ai-rewrite-head">
            <Sparkles size={13} />
            <span className="notos-ai-rewrite-title">
              {isInsert && slashPreset ? SLASH_TITLE[slashPreset] : 'AI 改写建议'}
            </span>
            {!isInsert ? (
              <span className="notos-ai-diff-stats">
                <span className="notos-ai-diff-add">+{stats.added}</span>
                <span className="notos-ai-diff-del">-{stats.removed}</span>
              </span>
            ) : null}
            {draftHistory.length > 0 ? (
              <button
                type="button"
                className="notos-ai-rewrite-close"
                title="回退上一版草稿"
                aria-label="回退上一版草稿"
                onClick={() => revertPrevDraft()}
              >
                <RotateCcw size={12} />
              </button>
            ) : null}
            <button
              type="button"
              className="notos-ai-rewrite-close"
              title="拒绝 (Esc)"
              aria-label="拒绝"
              onClick={() => cancelRewrite()}
            >
              <X size={13} />
            </button>
          </div>
          {isInsert ? (
            <pre className="notos-ai-rewrite-diff is-insert">{suggested}</pre>
          ) : (
            <div className="notos-ai-rewrite-diff" title="删除线为原文，高亮为改写后">
              {segments.map((seg, index) =>
                seg.type === 'equal' ? (
                  <span key={index}>{seg.text}</span>
                ) : (
                  <span
                    key={index}
                    className={seg.type === 'remove' ? 'is-remove' : 'is-add'}
                  >
                    {seg.text}
                  </span>
                ),
              )}
            </div>
          )}
          <form className="notos-ai-rewrite-refine" onSubmit={onRefine}>
            <input
              ref={refineRef}
              className="notos-ai-rewrite-input"
              value={followUp}
              placeholder="继续微调（如：更口语化、缩短一半）…"
              onChange={(event) => setFollowUp(event.target.value)}
            />
            <button
              type="submit"
              className="notos-ai-rewrite-refine-btn"
              disabled={!followUp.trim()}
              title="提交微调"
              aria-label="提交微调"
            >
              <Send size={12} />
            </button>
          </form>
          <div className="notos-ai-rewrite-actions">
            <span className="notos-ai-rewrite-hint">Ctrl+Enter 接受 · Esc 拒绝</span>
            <span className="notos-ai-rewrite-action-btns">
              <Button variant="ghost" onClick={() => cancelRewrite()}>
                拒绝
              </Button>
              <Button
                variant="primary"
                onClick={() => acceptRewrite(editor ?? undefined, sourceView ?? undefined)}
              >
                <Check size={13} />
                {isInsert ? '插入' : '接受'}
              </Button>
            </span>
          </div>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className="notos-ai-rewrite-card is-error">
          <div className="notos-ai-rewrite-error-row">
            <AlertTriangle size={14} />
            <span className="notos-ai-rewrite-error-text">{error || '改写失败'}</span>
          </div>
          <div className="notos-ai-rewrite-actions">
            <span className="notos-ai-rewrite-hint">Esc 关闭</span>
            <span className="notos-ai-rewrite-action-btns">
              {error && !error.includes('原文') ? (
                <Button onClick={() => void submitRewrite(instruction)}>重试</Button>
              ) : null}
              <Button variant="ghost" onClick={() => cancelRewrite()}>
                关闭
              </Button>
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
