import { useDocumentsStore } from '../../stores/documentsStore';
import type { DocStats } from '../../utils/docStats';

type SaveState = 'saved' | 'dirty' | 'conflict' | 'deleted';

const SAVE_LABEL: Record<SaveState, string> = {
  saved: '已保存',
  dirty: '未保存',
  conflict: '保存冲突',
  deleted: '磁盘已删除',
};

/** 编辑 / 源码模式底部状态栏：字数、字符数、行数、选中字数与保存状态。 */
export function DocStatusBar({
  docId,
  stats,
  selected = 0,
}: {
  docId: string;
  stats: DocStats;
  /** 当前选区字数；无选区或选区为 0 时不显示。 */
  selected?: number;
}) {
  const session = useDocumentsStore((s) => s.documents[docId]);
  if (!session) return null;
  const state: SaveState = session.conflict
    ? 'conflict'
    : session.deletedOnDisk
      ? 'deleted'
      : session.dirty
        ? 'dirty'
        : 'saved';
  return (
    <footer className="notos-statusbar" data-save-state={state} aria-label="文档状态">
      <span className="notos-status-stats">
        字数 {stats.words} · 字符 {stats.chars} · 行 {stats.lines}
      </span>
      {selected > 0 ? (
        <span className="notos-status-selection">选中 {selected} 字</span>
      ) : null}
      <span className="notos-status-save">{SAVE_LABEL[state]}</span>
    </footer>
  );
}
