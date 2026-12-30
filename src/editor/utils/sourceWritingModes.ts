import { Compartment, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { typewriterScrollDelta } from './writingModes';

/** 源码模式 Markdown「块」的行范围（0 基、两端包含）。 */
export interface LineRange {
  fromLine: number;
  toLine: number;
}

const BLANK_RE = /^\s*$/;
const HEADING_RE = /^\s{0,3}#{1,6}(\s|$)/;

function fenceOpen(line: string): { ch: string; len: number } | null {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  if (!match) return null;
  const marker = match[1]!;
  // CommonMark：反引号围栏的 info 字符串里不能再出现反引号
  if (marker[0] === '`' && line.slice(match[0].length).includes('`')) return null;
  return { ch: marker[0]!, len: marker.length };
}

function isClosingFence(line: string, ch: string, len: number): boolean {
  const re = new RegExp('^\\s{0,3}' + (ch === '`' ? '`' : '~') + '{' + len + ',}\\s*$');
  return re.test(line);
}

/**
 * 源码模式下光标所在的 Markdown 块：
 * - 围栏代码块（``` / ~~~）从开围栏行到闭围栏行为一个块，块内空行不会拆开它；未闭合则一直到文末；
 * - 标题行单独成块；
 * - 其余由连续非空行组成一个块（空行、标题行、围栏起始行都会打断它）；
 * - 光标落在空行上时，该空行自身就是当前块。
 */
export function activeSourceBlock(lines: string[], headLine: number): LineRange | null {
  if (lines.length === 0) return null;
  const head = Math.min(Math.max(Math.trunc(headLine), 0), lines.length - 1);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const open = fenceOpen(line);
    if (open) {
      let end = lines.length - 1;
      for (let j = i + 1; j < lines.length; j++) {
        if (isClosingFence(lines[j]!, open.ch, open.len)) {
          end = j;
          break;
        }
      }
      if (head >= i && head <= end) return { fromLine: i, toLine: end };
      i = end + 1;
      continue;
    }
    if (BLANK_RE.test(line) || HEADING_RE.test(line)) {
      if (head === i) return { fromLine: i, toLine: i };
      i += 1;
      continue;
    }
    let end = i;
    while (end + 1 < lines.length) {
      const next = lines[end + 1]!;
      if (BLANK_RE.test(next) || HEADING_RE.test(next) || fenceOpen(next)) break;
      end += 1;
    }
    if (head >= i && head <= end) return { fromLine: i, toLine: end };
    i = end + 1;
  }
  return null;
}

/** 源码模式专注模式需要淡化的行号（0 基）：当前块之外的非空行。 */
export function dimSourceLines(lines: string[], headLine: number): number[] {
  const active = activeSourceBlock(lines, headLine);
  if (!active) return [];
  const out: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i >= active.fromLine && i <= active.toLine) continue;
    if (lines[i]!.trim() === '') continue;
    out.push(i);
  }
  return out;
}

function buildFocusDecorations(state: EditorState): DecorationSet {
  const lines: string[] = [];
  for (let n = 1; n <= state.doc.lines; n++) lines.push(state.doc.line(n).text);
  const headLine = state.doc.lineAt(state.selection.main.head).number - 1;
  const dimmed = dimSourceLines(lines, headLine);
  if (dimmed.length === 0) return Decoration.none;
  const ranges = dimmed.map((index) =>
    Decoration.line({ class: 'notos-focus-dim' }).range(state.doc.line(index + 1).from),
  );
  return Decoration.set(ranges, true);
}

const sourceFocusField = StateField.define<DecorationSet>({
  create(state) {
    return buildFocusDecorations(state);
  },
  update(value, tr) {
    if (!tr.docChanged && tr.selection === undefined) return value;
    return buildFocusDecorations(tr.state);
  },
  provide: (field) => EditorView.decorations.from(field),
});

function sourceTypewriterPlugin(): Extension {
  return ViewPlugin.fromClass(
    class {
      view: EditorView;
      raf = 0;

      constructor(view: EditorView) {
        this.view = view;
        this.schedule();
      }

      update(update: ViewUpdate) {
        if (update.selectionSet || update.docChanged || update.focusChanged) this.schedule();
      }

      schedule() {
        if (this.raf) return;
        this.raf = requestAnimationFrame(() => {
          this.raf = 0;
          this.recenter();
        });
      }

      recenter() {
        const view = this.view;
        // 只滚动当前正在编辑的窗格；IME 组合输入期间不打断
        if (!view.hasFocus || view.composing) return;
        let coords: { top: number; bottom: number } | null;
        try {
          coords = view.coordsAtPos(view.state.selection.main.head);
        } catch {
          return;
        }
        if (!coords) return;
        const scroller = view.scrollDOM;
        const rect = scroller.getBoundingClientRect();
        if (rect.height <= 0) return;
        const delta = typewriterScrollDelta(coords, rect.top, rect.height);
        if (Math.abs(delta) < 2) return;
        scroller.scrollTop += delta;
      }

      destroy() {
        if (this.raf) cancelAnimationFrame(this.raf);
      }
    },
  );
}

const focusCompartment = new Compartment();
const typewriterCompartment = new Compartment();

/** 初始扩展：按设置决定是否启用源码模式专注 / 打字机。 */
export function sourceFocusExtensions(enabled: boolean): Extension {
  return focusCompartment.of(enabled ? [sourceFocusField] : []);
}

export function sourceTypewriterExtensions(enabled: boolean): Extension {
  return typewriterCompartment.of(enabled ? [sourceTypewriterPlugin()] : []);
}

/** 设置切换时原地重配置，不重建编辑器、不丢光标与撤销历史。 */
export function reconfigureSourceFocus(view: EditorView, enabled: boolean): void {
  view.dispatch({ effects: focusCompartment.reconfigure(enabled ? [sourceFocusField] : []) });
}

export function reconfigureSourceTypewriter(view: EditorView, enabled: boolean): void {
  view.dispatch({ effects: typewriterCompartment.reconfigure(enabled ? [sourceTypewriterPlugin()] : []) });
}
