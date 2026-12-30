import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { focusAfterNode, focusBeforeNode, getCtx, selectNodeView, useReaderMode } from './common';
import { CodeSurface } from './CodeSurface';

interface YamlEntry {
  key: string;
  value: string;
}

/** 极简 YAML 解析：只取顶层的 key: value（不引入额外依赖）。 */
export function parseFrontmatter(yaml: string): YamlEntry[] {
  const entries: YamlEntry[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue;
    const index = line.indexOf(':');
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!key) continue;
    entries.push({ key, value });
  }
  return entries;
}

/**
 * frontmatter 视图：默认折叠为属性卡片，展开后内嵌 CodeMirror 编辑 YAML 原文
 * （实时高亮、括号配对、查找、中文右键菜单）。
 * 与 LaTeX 公式块 / 代码块一致：Ctrl+Enter 完成并收起，Esc 取消并收起，失焦提交并收起；
 * 卡片内除编辑器外的点击不会丢失焦点（不会误关闭）。
 */
export function FrontmatterView(props: ReactNodeViewProps) {
  const { node, updateAttributes, editor, getPos } = props;
  const ctx = getCtx(props);
  const reader = useReaderMode(ctx, editor);
  const yaml = String(node.attrs.yaml ?? '');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(yaml);
  const draftRef = useRef(yaml);
  const [scheme, setScheme] = useState<'light' | 'dark'>(ctx?.colorScheme() ?? 'light');
  // 一旦提交 / 取消，卸载编辑器触发的 blur 不再重复提交
  const closingRef = useRef(false);
  const entries = useMemo(() => parseFrontmatter(yaml), [yaml]);

  useEffect(() => {
    if (!open) {
      draftRef.current = yaml;
      setDraft(yaml);
    }
  }, [yaml, open]);

  useEffect(() => {
    if (!ctx) return undefined;
    return ctx.subscribeTheme(() => {
      setScheme(ctx.colorScheme());
    });
  }, [ctx]);

  /** 提交并收起；returnFocus 用于 Ctrl+Enter / 收起按钮，把光标交给块后的内容（失焦提交不抢焦点）。 */
  const closeAndCommit = (returnFocus = false) => {
    if (closingRef.current) return;
    closingRef.current = true;
    const next = draftRef.current;
    if (next !== yaml) updateAttributes({ yaml: next });
    setOpen(false);
    if (returnFocus) {
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos === 'number') focusAfterNode(editor, pos);
      else editor.commands.focus();
    }
  };

  const openEditor = () => {
    closingRef.current = false;
    draftRef.current = yaml;
    setDraft(yaml);
    setOpen(true);
  };

  const cancel = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    draftRef.current = yaml;
    setDraft(yaml);
    setOpen(false);
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number') focusBeforeNode(editor, pos);
    else editor.commands.focus();
  };

  return (
    <NodeViewWrapper
      as="div"
      className="notos-frontmatter"
      data-notos-node="frontmatter"
      data-open={open ? 'true' : 'false'}
      data-editing={open && !reader ? '1' : undefined}
      onMouseDown={(event: ReactMouseEvent<HTMLElement>) => {
        // 编辑中点击卡片自身（标题 / 属性摘要）不让编辑器失焦；否则会触发失焦提交并收起
        if (!open) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target && target.closest('.cm-editor')) return;
        event.preventDefault();
      }}
    >
      <div className="notos-frontmatter-header" contentEditable={false}>
        <button
          type="button"
          onClick={() => (open ? closeAndCommit(true) : openEditor())}
        >
          {open ? '收起' : '属性'}
        </button>
        {open && !reader ? (
          <span className="notos-edit-hint">Ctrl+Enter 完成 · Esc 取消</span>
        ) : !open ? (
          <span className="notos-frontmatter-summary">
            {entries.length > 0
              ? entries.map((entry) => entry.key).join(' · ')
              : 'Front Matter'}
          </span>
        ) : null}
      </div>
      {open && (
        <div className="notos-frontmatter-body">
          <dl className="notos-frontmatter-entries">
            {entries.map((entry, index) => (
              <div key={`${entry.key}-${index}`} className="notos-frontmatter-entry">
                <dt>{entry.key}</dt>
                <dd>{entry.value}</dd>
              </div>
            ))}
          </dl>
          {!reader && (
            <CodeSurface
              code={yaml}
              lang="yaml"
              scheme={scheme}
              ctx={ctx}
              className="notos-frontmatter-cm"
              placeholder="输入 YAML，Ctrl+Enter 完成，Esc 取消"
              keepFocusSelector=".notos-frontmatter"
              onFocus={() =>
                selectNodeView(
                  editor,
                  typeof getPos === 'function' ? getPos() : undefined,
                  node.nodeSize,
                )
              }
              onDraftChange={(value) => {
                draftRef.current = value;
                setDraft(value);
              }}
              onCommit={() => closeAndCommit(true)}
              onCancel={cancel}
              onBlur={() => closeAndCommit(false)}
            />
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}
