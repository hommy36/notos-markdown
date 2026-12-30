import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { useDocumentsStore } from '../../stores/documentsStore';
import { usePanesStore } from '../../stores/panesStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUiStore } from '../../stores/uiStore';
import { countWords } from '../../utils/outline';
import { ensureDoc, getAnchors } from '../../services/documentService';
import { buildExtensions, safeTextSelection, textOffsetToPmPos } from '../../editor';
import { createEditorContext } from '../../services/editorContext';
import { createClipboardProps } from '../../services/clipboard';
import {
  getActiveEditor,
  paneDocKey,
  registerEditor,
  setActiveEditor,
  unregisterEditor,
} from '../../services/editorRegistry';
import { handleLink } from '../../services/linkService';
import { rememberCursor, recallCursor } from '../../services/cursorMemory';
import { useIndexStore } from '../../stores/indexStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { ensureFiles } from '../../services/indexService';
import type { WikilinkCandidate } from '../../editor/types';
import { SlashExtension, SlashMenu } from './SlashMenu';
import { WikilinkSuggest, WikilinkSuggestExtension, buildWikilinkSuggestions } from './WikilinkSuggest';
import { BubbleToolbar } from './BubbleToolbar';
import { TableToolbar } from './TableToolbar';
import { BodyContextMenu } from './BodyContextMenu';
import { BlockHandle } from './BlockHandle';
import { FindBar } from './FindBar';
import { DocStatusBar } from './DocStatusBar';
import { statsFromText, type DocStats } from '../../utils/docStats';
import { typewriterScrollDelta } from '../../editor/utils/writingModes';
import { FocusMode } from '../../editor/plugins/focusMode';
import { AiRewrite } from '../../editor/plugins/aiRewrite';
import { EditorKeys } from './EditorKeys';
import { BlockMove } from '../../editor/plugins/blockMove';
import { AiRewriteLayer } from '../ai/AiRewriteLayer';
import { useAiRewriteStore } from '../../services/aiRewrite';
import { ConflictBar } from './ConflictBar';
import { ReaderChrome } from '../reader/ReaderChrome';
import { ReaderContextMenu } from '../reader/ReaderContextMenu';
import { Lightbox, SvgViewer } from '../reader/Lightbox';

const WIDTH_PX: Record<string, number> = { narrow: 620, medium: 760, wide: 960 };

/**
 * wikilink 补全候选：来自索引的文件缓存，按标题/路径相关度排序。
 * 未打开工作区（单文件模式）时返回空数组，补全不触发。
 */
function suggestWikilinkTargets(query: string): WikilinkCandidate[] {
  if (!useWorkspaceStore.getState().root) return [];
  const files = useIndexStore.getState().files;
  if (files.length === 0) {
    void ensureFiles();
    return [];
  }
  return buildWikilinkSuggestions(files, query, 8);
}

export function EditorPane({
  paneId,
  docId,
  reader,
}: {
  paneId: string;
  docId: string;
  reader: boolean;
}) {
  const key = paneDocKey(paneId, docId);
  const session = useDocumentsStore((s) => s.documents[docId]);
  // 查找条只在发起查找的窗格里渲染（阅读模式同用，只是不带替换）
  const findHere = useUiStore((s) => s.findOpen && s.findPaneId === paneId);
  const readerWidth = useSettingsStore((s) => s.readerWidth);
  const readerFontSize = useSettingsStore((s) => s.readerFontSize);
  const readerLineHeight = useSettingsStore((s) => s.readerLineHeight);
  const readerSerif = useSettingsStore((s) => s.readerSerif);
  const focusMode = useSettingsStore((s) => s.focusMode);
  const typewriterMode = useSettingsStore((s) => s.typewriterMode);
  const headingAutoNumber = useSettingsStore((s) => s.headingAutoNumber);

  const docPathRef = useRef<string | null>(null);
  const docIdRef = useRef(docId);
  const paneIdRef = useRef(paneId);
  const readerRef = useRef(reader);
  const appliedRef = useRef(useDocumentsStore.getState().documents[docId]?.version ?? 0);
  const applyingRef = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [initialContent] = useState(() => ensureDoc(docId) ?? { type: 'doc', content: [] });
  const [lightbox, setLightbox] = useState<{ images: { src: string; alt: string }[]; index: number } | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [stats, setStats] = useState<DocStats>({ words: 0, chars: 0, lines: 1 });
  const [selectedWords, setSelectedWords] = useState(0);

  docPathRef.current = session?.path ?? null;
  docIdRef.current = docId;
  paneIdRef.current = paneId;
  readerRef.current = reader;

  const openLightbox = useCallback((src: string, alt: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    const images = Array.from(editor.view.dom.querySelectorAll('img')).map((img) => ({
      src: img.currentSrc || img.src,
      alt: img.alt,
      rawSrc: img.getAttribute('data-notos-src') ?? '',
    }));
    const index = Math.max(
      0,
      images.findIndex((item) => item.rawSrc === src || item.src === src || (alt && item.alt === alt)),
    );
    setLightbox({
      images: images.length > 0 ? images.map(({ src: s, alt: a }) => ({ src: s, alt: a })) : [{ src, alt }],
      index,
    });
  }, []);

  const ctx = useMemo(
    () => ({
      ...createEditorContext({
        getDocPath: () => docPathRef.current,
        onOpenLink: (href) =>
          void handleLink(href, docPathRef.current, {
            docId: docIdRef.current,
            paneId: paneIdRef.current,
          }),
        isReader: () => readerRef.current,
        onImageActivate: (src, alt) => openLightbox(src, alt),
        onMermaidActivate: (value) => setSvg(value),
      }),
      suggestWikilinks: suggestWikilinkTargets,
    }),
    [openLightbox],
  );

  const extensions = useMemo(
    () => [
      ...buildExtensions(ctx),
      EditorKeys,
      BlockMove,
      FocusMode,
      AiRewrite.configure({
        getTarget: () => {
          if (readerRef.current) return null;
          const rewrite = useAiRewriteStore.getState();
          if (
            !rewrite.docId ||
            rewrite.docId !== docIdRef.current ||
            rewrite.paneId !== paneIdRef.current ||
            rewrite.phase === 'idle'
          ) {
            return null;
          }
          return { from: rewrite.from, to: rewrite.to, ready: rewrite.phase === 'ready' };
        },
        subscribe: (listener) => useAiRewriteStore.subscribe(listener),
      }),
      SlashExtension(),
      WikilinkSuggestExtension({ suggest: (query) => ctx.suggestWikilinks?.(query) ?? [] }),
    ],
    [ctx],
  );
  const clipboardProps = useMemo(
    () => createClipboardProps({ getDocPath: () => docPathRef.current }),
    [],
  );

  const editor = useEditor(
    {
      extensions,
      content: initialContent,
      editable: !reader,
      immediatelyRender: false,
      editorProps: {
        ...clipboardProps,
        attributes: { class: 'notos-prose', spellcheck: 'false' },
      },
      onUpdate: ({ editor: instance, transaction }) => {
        if (applyingRef.current) return;
        // setEditable 等非文档变更也会发出 update，不能据此标记未保存
        if (!transaction.docChanged) return;
        const store = useDocumentsStore.getState();
        // 预先登记即将产生的版本号，避免订阅回调把自己的写入再应用回来
        appliedRef.current = (store.documents[docId]?.version ?? 0) + 1;
        store.writeDoc(docId, instance.getJSON());
      },
      onFocus: ({ editor: instance }) => setActiveEditor(instance, docId),
    },
    [extensions],
  );

  editorRef.current = editor ?? null;

  // 底部状态栏的字数 / 字符 / 行数：文档变化后 200ms 刷新，避免每次按键都重算；
  // 选区字数在选区变化时立即刷新
  useEffect(() => {
    if (!editor) return undefined;
    const collect = (from: number, to: number) =>
      editor.state.doc.textBetween(from, to, '\n', (leaf) =>
        leaf.type.name === 'hardBreak' ? '\n' : '',
      );
    const computeSelection = () => {
      const selection = editor.state.selection;
      // 只统计真正的文本选区：选中代码块 / 公式 / 图片等块级节点（NodeSelection）时
      // 并没有可见的文字选区，尤其是代码块编辑态 PM 选区仍停在节点选区上，不能误报「选中 N 字」
      if (!(selection instanceof TextSelection) || selection.empty) {
        setSelectedWords(0);
        return;
      }
      setSelectedWords(countWords(collect(selection.from, selection.to)));
    };
    const compute = () => {
      setStats(statsFromText(collect(0, editor.state.doc.content.size)));
      computeSelection();
    };
    compute();
    let timer: number | null = null;
    const onUpdate = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(compute, 200);
    };
    editor.on('update', onUpdate);
    editor.on('selectionUpdate', computeSelection);
    return () => {
      editor.off('update', onUpdate);
      editor.off('selectionUpdate', computeSelection);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    registerEditor(key, editor);
    return () => {
      rememberCursor(key, { pmPos: editor.state.selection.from });
      unregisterEditor(key);
      if (getActiveEditor() === editor) setActiveEditor(null, null);
    };
  }, [editor, key]);

  // 从源码 / 阅读模式切回编辑模式（或切到新文档）后，若所在窗格处于活动状态，
  // 把焦点交给 ProseMirror，避免焦点停在按钮或 body 上导致直接打字无效
  useEffect(() => {
    if (!editor || reader) return undefined;
    const focusIfActive = () => {
      if (usePanesStore.getState().activePaneId !== paneId) return;
      if (editor.view.hasFocus() || editor.isDestroyed) return;
      const dom = editor.view.dom;
      // jsdom 等无布局环境没有可见矩形，聚焦会触发 ProseMirror 测量报错；真实浏览器中活动窗格必然已布局
      if (!dom.isConnected || typeof dom.getClientRects !== 'function' || dom.getClientRects().length === 0) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('input, textarea, [contenteditable="true"]')) return;
      editor.commands.focus();
    };
    focusIfActive();
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(focusIfActive) : 0;
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [editor, reader, paneId]);

  useEffect(() => {
    // 第二个参数确保触发 update 事件，NodeView 据此刷新阅读/编辑态
    if (editor) editor.setEditable(!reader, true);
  }, [editor, reader]);

  // 专注模式：只在编辑器根节点上切换开关类；需要淡化的块由 FocusMode 插件通过节点装饰标记（仅编辑模式）
  useEffect(() => {
    if (!editor || reader || !focusMode) return undefined;
    const dom = editor.view.dom;
    dom.classList.add('notos-focus-mode');
    return () => dom.classList.remove('notos-focus-mode');
  }, [editor, focusMode, reader]);

  // 视图层标题自动编号（编辑与阅读模式共用，不改动 Markdown 源码）
  useEffect(() => {
    if (!editor) return undefined;
    const dom = editor.view.dom;
    dom.classList.toggle('is-heading-numbered', headingAutoNumber);
    return () => dom.classList.remove('is-heading-numbered');
  }, [editor, headingAutoNumber]);

  // 打字机模式：输入或移动光标后把光标行滚到编辑区垂直居中（仅编辑模式）
  useEffect(() => {
    if (!editor || reader || !typewriterMode) return undefined;
    const dom = editor.view.dom;
    dom.classList.add('notos-typewriter-mode');
    let raf = 0;
    const recenter = () => {
      raf = 0;
      const container = scrollRef.current;
      if (!container) return;
      // 只滚动当前正在编辑的窗格，避免其它分屏因后台更新或选区同步被带着滚动
      if (!editor.view.hasFocus()) return;
      const selection = editor.state.selection;
      // 仅处理文本选区（光标 / 行内选文）；节点选区与块级原子节点（公式 / 图片）不做居中
      if (!(selection instanceof TextSelection)) return;
      // 代码块内部由 CodeMirror 处理光标，coordsAtPos 不可靠，跳过
      if (selection.$head.parent.type.spec.code) return;
      let coords: { top: number; bottom: number };
      try {
        coords = editor.view.coordsAtPos(selection.head);
      } catch {
        return;
      }
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      const delta = typewriterScrollDelta(coords, rect.top, rect.height);
      if (Math.abs(delta) < 2) return;
      container.scrollTop += delta;
    };
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(recenter);
    };
    schedule();
    editor.on('selectionUpdate', schedule);
    editor.on('update', schedule);
    // 由程序设置的选区（如退出代码块编辑）触发时编辑器可能还没拿回焦点，
    // 聚焦后再补一次居中，避免首次居中因后台保护被跳过
    editor.on('focus', schedule);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      editor.off('selectionUpdate', schedule);
      editor.off('update', schedule);
      editor.off('focus', schedule);
      dom.classList.remove('notos-typewriter-mode');
    };
  }, [editor, typewriterMode, reader]);

  // 有工作区时预热文件缓存，让 wikilink 一输入 [[ 就能出候选
  useEffect(() => {
    if (reader) return;
    if (useWorkspaceStore.getState().root) void ensureFiles();
  }, [reader]);

  // 还原源码模式留下的光标
  useEffect(() => {
    if (!editor) return;
    const memory = recallCursor(key);
    const anchors = getAnchors(docId);
    if (memory.textOffset === undefined || anchors.length === 0) return;
    const pos = textOffsetToPmPos(anchors, memory.textOffset, editor.state.doc.content.size);
    editor.commands.setTextSelection(safeTextSelection(editor.state.doc, pos));
  }, [editor, key, docId]);

  // 应用来自其他窗格 / 磁盘重载的内容更新
  useEffect(() => {
    if (!editor) return;
    appliedRef.current = useDocumentsStore.getState().documents[docId]?.version ?? 0;
    return useDocumentsStore.subscribe((state) => {
      const current = state.documents[docId];
      if (!current || current.version <= appliedRef.current) return;
      if (editor.view.composing) return;
      const json = current.pmStale ? ensureDoc(docId) : current.docJSON;
      if (!json) return;
      appliedRef.current = useDocumentsStore.getState().documents[docId]?.version ?? current.version;
      const { from, to } = editor.state.selection;
      applyingRef.current = true;
      try {
        const nextDoc = editor.schema.nodeFromJSON(json);
        const tr = editor.state.tr
          .replaceWith(0, editor.state.doc.content.size, nextDoc.content)
          .setMeta('addToHistory', false);
        editor.view.dispatch(tr);
        editor.commands.setTextSelection(safeTextSelection(editor.state.doc, from, to));
      } finally {
        applyingRef.current = false;
      }
    });
  }, [editor, docId]);

  const rootStyle = reader
    ? ({
        '--notos-reader-width': WIDTH_PX[readerWidth] + 'px',
        '--notos-reader-font-size': readerFontSize + 'px',
        '--notos-reader-line-height': String(readerLineHeight),
      } as React.CSSProperties)
    : undefined;

  return (
    <div
      className={`notos-editor ${reader ? 'is-reader' : ''} ${reader && readerSerif ? 'is-serif' : ''}`}
      style={rootStyle}
    >
      <ConflictBar docId={docId} />
      {!reader ? <BlockHandle editor={editor} /> : null}
      {!reader ? <BubbleToolbar editor={editor} docId={docId} paneId={paneId} /> : null}
      {!reader ? <AiRewriteLayer editor={editor} docId={docId} paneId={paneId} /> : null}
      {findHere ? <FindBar editor={editor} readOnly={reader} /> : null}
      {!reader ? <TableToolbar editor={editor} /> : null}
      {!reader ? (
        <BodyContextMenu
          editor={editor}
          paneId={paneId}
          docId={docId}
          docPath={session?.path ?? null}
          onOpenImage={openLightbox}
        />
      ) : null}
      {reader ? (
        <ReaderContextMenu
          editor={editor}
          paneId={paneId}
          docId={docId}
          docPath={session?.path ?? null}
        />
      ) : null}
      {!reader ? <SlashMenu editor={editor} /> : null}
      {!reader ? <WikilinkSuggest editor={editor} /> : null}
      <div className="notos-canvas" ref={scrollRef}>
        <EditorContent editor={editor} />
      </div>
      {!reader ? (
        <DocStatusBar docId={docId} stats={stats} selected={selectedWords} />
      ) : null}
      {reader ? <ReaderChrome editor={editor} scrollRef={scrollRef} /> : null}
      {lightbox ? (
        <Lightbox
          images={lightbox.images}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
        />
      ) : null}
      {svg ? <SvgViewer svg={svg} onClose={() => setSvg(null)} /> : null}
    </div>
  );
}
