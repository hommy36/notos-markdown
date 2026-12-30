import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { List, Settings2 } from 'lucide-react';
import { useSettingsStore, type ReaderWidth } from '../../stores/settingsStore';
import { outlineFromEditor, countWords, type OutlineItem } from '../../utils/outline';
import { ReadingProgress } from './ReadingProgress';
import { ReaderToc } from './ReaderToc';
import { documentHasToc } from '../../utils/tocDocument';
import { Popover } from '../common/Popover';
import { IconButton } from '../common/Button';
import { Segmented, type SegmentedOption } from '../common/Segmented';
import { RangeSlider } from '../common/RangeSlider';

const WIDTH_OPTIONS: SegmentedOption<ReaderWidth>[] = [
  { id: 'narrow', label: '窄' },
  { id: 'medium', label: '适中' },
  { id: 'wide', label: '宽' },
];

export function ReaderChrome({
  editor,
  scrollRef,
}: {
  editor: Editor | null;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [progress, setProgress] = useState(0);
  const [words, setWords] = useState(0);
  const [items, setItems] = useState<OutlineItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // 文档自带 [TOC] 时默认收起内置浮动目录，避免双份目录与窄窗格遮挡；用户手动切换后不再自动改动
  const [tocOpen, setTocOpen] = useState(() => !(editor && documentHasToc(editor.state.doc)));
  const [prefsOpen, setPrefsOpen] = useState(false);
  const settings = useSettingsStore();
  const timerRef = useRef<number | null>(null);
  const tocToggledRef = useRef(false);

  useEffect(() => {
    if (!editor) return;
    const refresh = () => {
      setItems(outlineFromEditor(editor));
      setWords(countWords(editor.state.doc.textContent));
      if (!tocToggledRef.current) setTocOpen(!documentHasToc(editor.state.doc));
    };
    refresh();
    const onUpdate = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(refresh, 200);
    };
    editor.on('update', onUpdate);
    return () => {
      editor.off('update', onUpdate);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [editor]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !editor) return;
    const onScroll = () => {
      const max = container.scrollHeight - container.clientHeight;
      setProgress(max > 0 ? container.scrollTop / max : 0);
      const containerTop = container.getBoundingClientRect().top;
      let current: string | null = null;
      for (const item of items) {
        if (item.nodePos < 0) continue;
        const dom = editor.view.nodeDOM(item.nodePos);
        if (!(dom instanceof HTMLElement)) continue;
        const top = dom.getBoundingClientRect().top - containerTop;
        if (top <= 120) current = item.id;
        else break;
      }
      setActiveId(current);
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => container.removeEventListener('scroll', onScroll);
  }, [editor, items, scrollRef]);

  const minutes = Math.max(1, Math.round(words / 300));

  const jump = (item: OutlineItem) => {
    if (!editor) return;
    if (item.nodePos >= 0) {
      const dom = editor.view.nodeDOM(item.nodePos);
      if (dom instanceof HTMLElement) {
        dom.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    if (item.pos >= 0) {
      editor.chain().focus().setTextSelection(item.pos).scrollIntoView().run();
    }
  };

  return (
    <>
      <ReadingProgress value={progress} />
      <div className="notos-reader-bar">
        <span className="notos-reader-stats">
          {words} 字 · 约 {minutes} 分钟
        </span>
        <div className="notos-reader-tools">
          <IconButton
            label={tocOpen ? '隐藏目录' : '显示目录'}
            onClick={() => {
              tocToggledRef.current = true;
              setTocOpen((v) => !v);
            }}
          >
            <List size={15} />
          </IconButton>
          <div className="notos-popover-anchor">
            <IconButton label="阅读偏好" onClick={() => setPrefsOpen((v) => !v)}>
              <Settings2 size={15} />
            </IconButton>
            <Popover open={prefsOpen} onClose={() => setPrefsOpen(false)}>
              <div className="notos-prefs">
                <label className="notos-pref-row">
                  <span>版心宽度</span>
                  <Segmented
                    ariaLabel="版心宽度"
                    value={settings.readerWidth}
                    options={WIDTH_OPTIONS}
                    onChange={(next) => settings.set('readerWidth', next)}
                  />
                </label>
                <label className="notos-pref-row">
                  <span>字号</span>
                  <RangeSlider
                    ariaLabel="字号"
                    min={14}
                    max={24}
                    step={1}
                    value={settings.readerFontSize}
                    onChange={(next) => settings.set('readerFontSize', next)}
                  />
                </label>
                <label className="notos-pref-row">
                  <span>行距</span>
                  <RangeSlider
                    ariaLabel="行距"
                    min={1.4}
                    max={2.2}
                    step={0.05}
                    value={settings.readerLineHeight}
                    onChange={(next) => settings.set('readerLineHeight', next)}
                  />
                </label>
                <label className="notos-pref-row">
                  <span>衬线字体</span>
                  <input
                    type="checkbox"
                    checked={settings.readerSerif}
                    onChange={(e) => settings.set('readerSerif', e.target.checked)}
                  />
                </label>
              </div>
            </Popover>
          </div>
        </div>
      </div>
      {tocOpen ? <ReaderToc items={items} activeId={activeId} onJump={jump} /> : null}
    </>
  );
}
