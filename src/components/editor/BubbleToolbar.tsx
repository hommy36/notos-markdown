import { useEffect, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Link2,
  Highlighter,
  Eraser,
  MessageSquare,
  Sparkles,
  Superscript,
} from 'lucide-react';
import { IconButton } from '../common/Button';
import { promptDialog } from '../../stores/dialogStore';
import { openRewriteComposer } from '../../services/aiRewrite';

/** 下一个可用的数字脚注 label（避免重名）。 */
function nextFootnoteLabel(editor: Editor): string {
  const used = new Set<string>();
  let max = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'footnoteReference' && node.type.name !== 'footnoteDefinition') {
      return true;
    }
    const label = String(node.attrs.label ?? '');
    if (label) used.add(label);
    if (/^\d+$/.test(label)) max = Math.max(max, Number(label));
    return true;
  });
  let next = max + 1;
  while (used.has(String(next))) next += 1;
  return String(next);
}

function hasFootnoteDefinition(editor: Editor, label: string): boolean {
  let found = false;
  editor.state.doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === 'footnoteDefinition' && String(node.attrs.label ?? '') === label) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

export function BubbleToolbar({
  editor,
  docId,
  paneId,
}: {
  editor: Editor | null;
  docId: string;
  paneId: string;
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!editor) return;
    const update = () => {
      const { state, view } = editor;
      if (!view.hasFocus() && !state.selection.empty) {
        /* 允许失焦时仍显示（拖拽选择） */
      }
      // 节点选区（图片 / 公式 / 分隔线等原子节点）没有文字格式可操作，不弹气泡工具栏
      if (state.selection.empty || !editor.isEditable || state.selection instanceof NodeSelection) {
        setPos(null);
        return;
      }
      const from = view.coordsAtPos(state.selection.from);
      const to = view.coordsAtPos(state.selection.to);
      setPos({ left: (from.left + to.right) / 2, top: Math.min(from.top, to.top) - 44 });
    };
    const onBlur = () => setPos(null);
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('blur', onBlur);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('blur', onBlur);
    };
  }, [editor]);

  if (!editor || !pos) return null;

  const setLink = async () => {
    const previous = editor.getAttributes('link').href as string | undefined;
    const url = await promptDialog('插入链接', '留空则取消已有链接', previous ?? 'https://', 'https://example.com');
    if (url === null) return;
    const trimmed = url.trim();
    if (trimmed === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
  };

  const insertComment = async () => {
    // 记下选区末尾：插入位置在选区之后，不替换用户选中的文字
    const at = editor.state.selection.to;
    const text = await promptDialog(
      '插入注释',
      'HTML 注释不会显示在正文里，只在源码中保留',
      '',
      '写点注释…',
    );
    if (text === null) return;
    const body = text.trim().replace(/-->/g, '--');
    editor
      .chain()
      .focus()
      .insertContentAt(at, { type: 'htmlComment', attrs: { text: body ? ` ${body} ` : '' } })
      .run();
  };

  const insertFootnote = async () => {
    // 记下选区末尾：引用插在选区之后，不替换用户选中的文字
    const at = editor.state.selection.to;
    const content = await promptDialog('插入脚注', '脚注内容', '', '补充说明…');
    if (content === null) return;
    const label = nextFootnoteLabel(editor);
    editor
      .chain()
      .focus()
      .insertContentAt(at, { type: 'footnoteReference', attrs: { label } })
      .run();
    if (!hasFootnoteDefinition(editor, label)) {
      const body = content.trim();
      editor
        .chain()
        .insertContentAt(editor.state.doc.content.size, {
          type: 'footnoteDefinition',
          attrs: { label },
          content: [
            {
              type: 'paragraph',
              ...(body ? { content: [{ type: 'text', text: body }] } : {}),
            },
          ],
        })
        .run();
    }
  };

  return (
    <div
      className="notos-bubble"
      style={{ left: Math.max(8, Math.min(pos.left - 150, window.innerWidth - 320)), top: Math.max(8, pos.top) }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <IconButton label="加粗" className={editor.isActive('bold') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold size={14} />
      </IconButton>
      <IconButton label="斜体" className={editor.isActive('italic') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic size={14} />
      </IconButton>
      <IconButton label="删除线" className={editor.isActive('strike') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleStrike().run()}>
        <Strikethrough size={14} />
      </IconButton>
      <IconButton label="行内代码" className={editor.isActive('code') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleCode().run()}>
        <Code size={14} />
      </IconButton>
      <IconButton label="高亮" className={editor.isActive('highlight') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleHighlight().run()}>
        <Highlighter size={14} />
      </IconButton>
      <IconButton label="链接" className={editor.isActive('link') ? 'is-active' : ''} onClick={() => void setLink()}>
        <Link2 size={14} />
      </IconButton>
      <IconButton label="注释" onClick={() => void insertComment()}>
        <MessageSquare size={14} />
      </IconButton>
      <IconButton label="脚注" onClick={() => void insertFootnote()}>
        <Superscript size={14} />
      </IconButton>
      <IconButton
        label="AI 改写"
        onClick={() => {
          if (editor && docId && paneId) openRewriteComposer(editor, docId, paneId);
        }}
      >
        <Sparkles size={14} />
      </IconButton>
      <IconButton label="清除格式" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>
        <Eraser size={14} />
      </IconButton>
    </div>
  );
}
