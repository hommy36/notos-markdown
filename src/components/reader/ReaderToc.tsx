import type { OutlineItem } from '../../utils/outline';

export function ReaderToc({
  items,
  activeId,
  onJump,
}: {
  items: OutlineItem[];
  activeId: string | null;
  onJump: (item: OutlineItem) => void;
}) {
  if (items.length === 0) return null;
  return (
    <nav className="notos-toc" aria-label="目录">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`notos-toc-item ${item.id === activeId ? 'is-active' : ''}`}
          style={{ paddingLeft: 10 + (item.level - 1) * 12 }}
          onClick={() => onJump(item)}
        >
          {item.text}
        </button>
      ))}
    </nav>
  );
}
