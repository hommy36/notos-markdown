import { Extension, getSchema, type AnyExtension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { StarterKit } from '@tiptap/starter-kit';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { Link } from '@tiptap/extension-link';
import { Highlight } from '@tiptap/extension-highlight';
import { Placeholder } from '@tiptap/extension-placeholder';
import type { Schema } from '@tiptap/pm/model';
import type { EditorContext } from '../types';
import { BlockKey, ListAttributes } from './attributes';
import { createCustomNodes } from './nodes';
import { BlockRules, MathRules, TableRules } from '../input-rules';
import { InlineRules } from '../input-rules/inlineRules';
import { TableEdges } from '../plugins/tableEdges';
import { AutoPair } from '../plugins/autoPair';
import { FindHighlight } from '../plugins/findHighlight';

/**
 * Ctrl / Cmd + 点击链接 -> 交给外壳处理。
 */
const NotosLinkClick = Extension.create({
  name: 'notosLinkClick',
  addOptions() {
    return { ctx: null as EditorContext | null };
  },
  addProseMirrorPlugins() {
    const ctx = this.options.ctx;
    if (!ctx) return [];
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            click: (view, event) => {
              // 阅读（不可编辑）模式下 ProseMirror 不会进入 handleClick，
              // 这里直接接管链接点击；编辑模式仍由 handleClick 处理 Ctrl / Cmd + 点击
              if (view.editable) return false;
              const target = event.target instanceof Element ? event.target : null;
              const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
              if (!anchor || !view.dom.contains(anchor)) return false;
              const href = anchor.getAttribute('href') ?? '';
              if (!href) return false;
              event.preventDefault();
              ctx.onOpenLink(href);
              return true;
            },
          },
          handleClick: (view, pos, event) => {
            if (!event.ctrlKey && !event.metaKey) return false;
            const $pos = view.state.doc.resolve(pos);
            const link = $pos.marks().find((mark) => mark.type.name === 'link');
            if (!link) return false;
            const href = String(link.attrs.href ?? '');
            if (!href) return false;
            ctx.onOpenLink(href);
            return true;
          },
        },
      }),
    ];
  },
});

/**
 * 阅读模式下任务列表的复选框仍然可以切换。
 *
 * TipTap 自带的 TaskItem 在编辑器不可编辑时会把勾选状态回滚，
 * 这里自己派发事务，保证 checked 真的写进文档。
 */
const NotosTaskToggle = Extension.create({
  name: 'notosTaskToggle',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        props: {
          // 用 handleDOMEvents：编辑器不可编辑时 ProseMirror 不会走 handleClick，
          // 但 DOM 事件仍然会派发到这里。
          handleDOMEvents: {
            click: (view, event) => {
            // 编辑模式交给 TipTap 自带的逻辑
            if (editor.isEditable) return false;

            const target = event.target as HTMLElement | null;
            if (!target || target.tagName !== 'INPUT') return false;
            const input = target as HTMLInputElement;
            if (input.type !== 'checkbox') return false;

            // 复选框在 NodeView 的 dom 里、contentDOM 之外，
            // 直接从 DOM 反查对应的 taskItem 位置。
            let nodePos = -1;
            view.state.doc.descendants((node, pos) => {
              if (node.type.name !== 'taskItem') return true;
              const dom = view.nodeDOM(pos);
              if (dom instanceof HTMLElement && dom.contains(target)) {
                nodePos = pos;
                return false;
              }
              return true;
            });
            if (nodePos < 0) return false;

            const node = view.state.doc.nodeAt(nodePos);
            if (!node) return false;
            const checked = !node.attrs.checked;
            view.dispatch(
              view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, checked }),
            );
            // 不调用 preventDefault，保留浏览器对复选框的默认切换
            return true;
            },
          },
        },
      }),
    ];
  },
});

function buildExtensionList(ctx: EditorContext | null): AnyExtension[] {
  return [
    // 自研输入规则放在最前面：输入规则插件按顺序取第一个命中的规则，
    // 这样与 StarterKit 自带规则共存时行为确定、不会重复触发。
    BlockRules,
    MathRules,
    TableRules,
    InlineRules,
    AutoPair,
    FindHighlight,
    TableEdges,

    StarterKit.configure({
      // 代码块换成自研的 Shiki 版本
      codeBlock: false,
      // 换行换成自研版本（区分软换行与硬换行，避免编辑后把软换行写成 \\\n）
      hardBreak: false,
      // 链接由单独的 Link 扩展提供（需要 Ctrl+点击 -> ctx.onOpenLink）
      link: false,
      // Markdown 没有下划线语法，开启会导致保存时丢内容
      underline: false,
      // 避免在文档末尾自动补一个空段落，破坏与原文的字节级一致
      trailingNode: false,
    }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({
      nested: true,
      // 阅读模式：允许勾选状态变化（由 NotosTaskToggle 派发事务）
      onReadOnlyChecked: () => true,
    }),
    NotosTaskToggle,
    Link.configure({
      openOnClick: false,
      autolink: true,
      HTMLAttributes: {
        rel: 'noopener noreferrer nofollow',
        target: '_blank',
      },
    }),
    NotosLinkClick.configure({ ctx }),
    Highlight,
    Placeholder.configure({ placeholder: '写点什么…' }),

    BlockKey,
    ListAttributes,

    ...createCustomNodes(ctx),
  ];
}

/**
 * 构造编辑器需要的全部扩展。
 * 自研节点在 ctx 非空时挂 React NodeView，为空时只保留节点规格（供解析 / 序列化）。
 */
export function buildExtensions(ctx: EditorContext): AnyExtension[] {
  return buildExtensionList(ctx);
}

/**
 * 与 buildExtensions 使用同一份节点 / 标记规格，但不挂 React NodeView。
 * 供 Markdown 解析与序列化使用。
 */
export function createSchema(): Schema {
  return getSchema(buildExtensionList(null));
}
