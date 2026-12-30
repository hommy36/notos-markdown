import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { minimalSetup } from 'codemirror';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { useDocumentsStore } from '../../stores/documentsStore';
import { ensureText, getAnchors } from '../../services/documentService';
import { pmPosToTextOffset } from '../../editor';
import { paneDocKey, registerSourceView, unregisterSourceView } from '../../services/editorRegistry';
import { rememberCursor, recallCursor } from '../../services/cursorMemory';
import { ConflictBar } from '../editor/ConflictBar';
import { DocStatusBar } from '../editor/DocStatusBar';
import { AiRewriteLayer } from '../ai/AiRewriteLayer';
import { statsFromText } from '../../utils/docStats';
import { countWords } from '../../utils/outline';
import { sourceImageHandlers } from '../../services/sourceImageInsert';
import { useSettingsStore } from '../../stores/settingsStore';
import {
  reconfigureSourceFocus,
  reconfigureSourceTypewriter,
  sourceFocusExtensions,
  sourceTypewriterExtensions,
} from '../../editor/utils/sourceWritingModes';
import { usePanesStore } from '../../stores/panesStore';
import { notify } from '../../stores/toastStore';
import { ContextMenu, useContextMenu } from '../common/ContextMenu';
import { buildCmTextMenuItems } from '../../editor/utils/cmTextMenu';
import { codeHighlighting } from '../../editor/utils/codeHighlight';
import { sourceEditorTheme } from '../../editor/utils/sourceTheme';
import { cmSearchPhrases } from '../../editor/utils/cmPhrases';

export function SourcePane({ paneId, docId }: { paneId: string; docId: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const appliedRef = useRef(useDocumentsStore.getState().documents[docId]?.version ?? 0);
  const applyingRef = useRef(false);
  const key = paneDocKey(paneId, docId);
  const [initialText] = useState(() => ensureText(docId));
  const liveText = useDocumentsStore((s) => s.documents[docId]?.text ?? initialText);
  const stats = useMemo(() => statsFromText(liveText), [liveText]);
  // 状态栏的「选中 N 字」：跟随 CodeMirror 选区变化，值不变时不触发重渲染
  const [selectedWords, setSelectedWords] = useState(0);
  const selectionWordsRef = useRef(0);
  const onSelectionChangeRef = useRef<(view: EditorView) => void>(() => {});
  onSelectionChangeRef.current = (view: EditorView) => {
    const { from, to } = view.state.selection.main;
    const next = from === to ? 0 : countWords(view.state.sliceDoc(from, to));
    if (next === selectionWordsRef.current) return;
    selectionWordsRef.current = next;
    setSelectedWords(next);
  };
  const focusMode = useSettingsStore((s) => s.focusMode);
  const typewriterMode = useSettingsStore((s) => s.typewriterMode);

  // 源码模式右键菜单：CodeMirror 内容区被全局屏蔽了原生菜单，需要提供剪切 / 复制 / 粘贴 / 全选
  const { menu, openMenu, closeMenu } = useContextMenu();
  const showMenuRef = useRef<(view: EditorView, event: MouseEvent) => boolean>(() => false);
  showMenuRef.current = (view, event) => {
    event.preventDefault();
    event.stopPropagation();
    openMenu(event, buildCmTextMenuItems(view, event, notify));
    return true;
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: initialText,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        minimalSetup,
        markdown(),
        cmSearchPhrases(),
        codeHighlighting(),
        sourceEditorTheme(),
        EditorView.domEventHandlers({
          contextmenu: (event, view) => showMenuRef.current(view, event),
        }),
        keymap.of([indentWithTab, ...searchKeymap]),
        EditorView.lineWrapping,
        // 源码模式下粘贴 / 拖入图片：保存到资源目录并在光标处插入独立成块的 Markdown 图片语法
        sourceImageHandlers(() => useDocumentsStore.getState().documents[docId]?.path ?? null),
        // 写作模式：专注（按 Markdown 块淡化其它行）与打字机（光标行居中），可在设置里即时切换
        sourceFocusExtensions(useSettingsStore.getState().focusMode),
        sourceTypewriterExtensions(useSettingsStore.getState().typewriterMode),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            onSelectionChangeRef.current(update.view);
          }
        }),
      ],
    });
    const view = new EditorView({
      state,
      parent: host,
      dispatch: (transaction) => {
        view.update([transaction]);
        if (!transaction.docChanged || applyingRef.current) return;
        const store = useDocumentsStore.getState();
        appliedRef.current = (store.documents[docId]?.version ?? 0) + 1;
        store.writeText(docId, view.state.doc.toString());
      },
    });
    viewRef.current = view;
    registerSourceView(key, view);

    // 切换进源码模式后把焦点交给 CodeMirror，否则直接打字 / Ctrl+F 都不会进编辑器
    const focusIfActive = () => {
      if (usePanesStore.getState().activePaneId !== paneId) return;
      if (!view.hasFocus) view.focus();
    };
    focusIfActive();
    const focusRaf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(focusIfActive) : 0;

    // 还原编辑模式留下的光标
    const memory = recallCursor(key);
    const anchors = getAnchors(docId);
    let offset = memory.textOffset ?? 0;
    if (memory.textOffset === undefined && memory.pmPos !== undefined && anchors.length > 0) {
      offset = pmPosToTextOffset(anchors, memory.pmPos, view.state.doc.length);
    }
    const safe = Math.max(0, Math.min(offset, view.state.doc.length));
    view.dispatch({ selection: { anchor: safe }, scrollIntoView: true });

    const saveCursor = () => {
      const head = view.state.selection.main.head;
      rememberCursor(key, { textOffset: head });
    };
    view.dom.addEventListener('keyup', saveCursor);
    view.dom.addEventListener('mouseup', saveCursor);

    return () => {
      if (focusRaf) cancelAnimationFrame(focusRaf);
      saveCursor();
      view.dom.removeEventListener('keyup', saveCursor);
      view.dom.removeEventListener('mouseup', saveCursor);
      unregisterSourceView(key);
      view.destroy();
      viewRef.current = null;
    };
  }, [docId, key, initialText, paneId]);

  // 设置切换时原地重配置专注 / 打字机，不重建 CodeMirror（保住光标与撤销历史）
  useEffect(() => {
    const view = viewRef.current;
    if (view) reconfigureSourceFocus(view, focusMode);
  }, [focusMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (view) reconfigureSourceTypewriter(view, typewriterMode);
  }, [typewriterMode]);

  // 应用来自其他窗格 / 磁盘重载的内容更新
  useEffect(() => {
    appliedRef.current = useDocumentsStore.getState().documents[docId]?.version ?? 0;
    return useDocumentsStore.subscribe((state) => {
      const current = state.documents[docId];
      const view = viewRef.current;
      if (!current || !view || current.version <= appliedRef.current) return;
      const text = current.textStale ? ensureText(docId) : current.text;
      appliedRef.current = useDocumentsStore.getState().documents[docId]?.version ?? current.version;
      const head = view.state.selection.main.head;
      applyingRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          selection: { anchor: Math.max(0, Math.min(head, text.length)) },
        });
      } finally {
        applyingRef.current = false;
      }
    });
  }, [docId]);

  return (
    <div
      className={`notos-source-wrap${focusMode ? ' notos-focus-mode' : ''}${typewriterMode ? ' notos-typewriter-mode' : ''}`}
    >
      <ConflictBar docId={docId} />
      <AiRewriteLayer mode="source" sourceView={viewRef.current} docId={docId} paneId={paneId} />
      <div className="notos-source" ref={hostRef} />
      <DocStatusBar docId={docId} stats={stats} selected={selectedWords} />
      {menu ? createPortal(<ContextMenu menu={menu} onClose={closeMenu} keepFocus />, document.body) : null}
    </div>
  );
}
