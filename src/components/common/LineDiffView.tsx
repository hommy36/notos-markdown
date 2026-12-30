import { useMemo } from 'react';
import { diffLines, diffStats } from '../../utils/lineDiff';

const MAX_RENDER_LINES = 2000;

export interface LineDiffViewProps {
  oldText: string;
  newText: string;
  oldLabel: string;
  newLabel: string;
  emptyText?: string;
}

/** 可复用的行级差异视图（供本地历史快照弹窗与 Git 差异弹窗共同使用）。 */
export function LineDiffView({
  oldText,
  newText,
  oldLabel,
  newLabel,
  emptyText = '两侧内容一致。',
}: LineDiffViewProps) {
  const lines = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  const stats = useMemo(() => diffStats(lines), [lines]);
  const rendered = lines.length > MAX_RENDER_LINES ? lines.slice(0, MAX_RENDER_LINES) : lines;
  const truncated = lines.length > MAX_RENDER_LINES;

  return (
    <div className="notos-diff-view">
      <div className="notos-diff-header">
        <span className="notos-diff-labels">
          {oldLabel} → {newLabel}
        </span>
        <span className="notos-diff-stats">
          <span className="notos-diff-added">+{stats.added}</span>
          <span className="notos-diff-removed">−{stats.removed}</span>
        </span>
      </div>
      <div className="notos-diff-body">
        {lines.length === 0 ? (
          <p className="notos-diff-hint">{emptyText}</p>
        ) : (
          rendered.map((line, index) => (
            <div key={index} className={`notos-diff-line is-${line.type}`}>
              <span className="notos-diff-gutter">{line.oldLine ?? ''}</span>
              <span className="notos-diff-gutter">{line.newLine ?? ''}</span>
              <span className="notos-diff-sign" aria-hidden="true">
                {line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}
              </span>
              <span className="notos-diff-text">{line.text === '' ? ' ' : line.text}</span>
            </div>
          ))
        )}
        {truncated ? (
          <p className="notos-diff-hint">差异过多，仅显示前 {MAX_RENDER_LINES} 行。</p>
        ) : null}
      </div>
    </div>
  );
}
