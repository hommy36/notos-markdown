import { openUrl } from '@tauri-apps/plugin-opener';
import type { Editor } from '@tiptap/core';
import { ipc } from './ipc';
import { openPath } from './documentService';
import { getActiveDocId, getActiveEditor, getEditor, paneDocKey } from './editorRegistry';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { usePanesStore } from '../stores/panesStore';
import { useUiStore } from '../stores/uiStore';
import { useIndexStore } from '../stores/indexStore';
import { notify } from '../stores/toastStore';
import { basename, dirname, isMarkdownPath, joinPath, normalizePath, stripExt } from '../utils/path';
import { headingSlugs } from '../utils/slug';
import type { FileEntry, TreeNode } from '../types/ipc';

function findByName(node: TreeNode, name: string): string | null {
  if (!node.is_dir && node.name.replace(/\.md$|\.markdown$/i, '').toLowerCase() === name.toLowerCase()) {
    return node.path;
  }
  for (const child of node.children ?? []) {
    const hit = findByName(child, name);
    if (hit) return hit;
  }
  return null;
}

/** 安全解码（非法百分号编码时原样返回）。 */
function decodeText(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 解码锚点（允许 #中文标题 或 #%E4%B8%AD…）。 */
function decodeSlug(raw: string): string {
  const value = raw.startsWith('#') ? raw.slice(1) : raw;
  return decodeText(value);
}

/** 在当前文档里按 slug 找标题节点位置。 */
function findHeadingBySlug(editor: Editor, slug: string): number | null {
  const headings: { pos: number; text: string }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') headings.push({ pos, text: node.textContent });
    return true;
  });
  if (headings.length === 0) return null;
  const slugs = headingSlugs(headings.map((heading) => heading.text));
  const index = slugs.findIndex((value) => value === slug);
  return index >= 0 ? headings[index]!.pos : null;
}

/** 把光标落到标题并滚动到可见位置。阅读模式只滚动，不改动只读选区。 */
function scrollToHeading(editor: Editor, pos: number): void {
  const size = editor.state.doc.content.size;
  const target = Math.max(1, Math.min(pos + 1, size));
  if (editor.isEditable) editor.commands.setTextSelection(target);
  const dom = editor.view.nodeDOM(pos);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else {
    editor.commands.scrollIntoView();
  }
}

/**
 * 取某个文档对应窗格里的编辑器实例。
 * 阅读模式点击链接时窗格可能还不是活动窗格，优先用来源窗格（preferredPaneId）精确查找。
 */
function editorForDoc(docId: string, preferredPaneId?: string | null): Editor | null {
  if (preferredPaneId) {
    const direct = getEditor(paneDocKey(preferredPaneId, docId));
    if (direct) return direct;
  }
  const paneId = usePanesStore.getState().paneOf(docId);
  if (paneId) {
    const editor = getEditor(paneDocKey(paneId, docId));
    if (editor) return editor;
  }
  return getActiveEditor();
}

/**
 * 滚动到锚点。刚打开的文件编辑器是异步挂载的，这里做短暂重试。
 * 返回是否找到目标标题。
 */
async function scrollToSlug(
  docId: string | null,
  slug: string,
  preferredPaneId?: string | null,
): Promise<boolean> {
  if (!slug) return false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const editor = docId ? editorForDoc(docId, preferredPaneId) : getActiveEditor();
    if (editor) {
      const pos = findHeadingBySlug(editor, slug);
      if (pos === null) return false;
      scrollToHeading(editor, pos);
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return false;
}

function normalizeRelSegments(input: string): string | null {
  const parts: string[] = [];
  for (const seg of input.split(/[/\\]/)) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.length > 0 ? parts.join('/') : null;
}

function candidateRelPaths(baseDir: string, target: string): string[] {
  const joined = baseDir ? `${baseDir}/${target}` : target;
  const norm = normalizeRelSegments(joined);
  if (!norm) return [];
  const lower = norm.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return [norm];
  return [norm, `${norm}.md`, `${norm}.markdown`];
}

function docRelativeDir(docPath: string | null, root: string | null): string {
  if (!docPath || !root) return '';
  const dir = normalizePath(dirname(docPath));
  const r = normalizePath(root).replace(/\\+$/, '');
  const dLower = dir.toLowerCase();
  const rLower = r.toLowerCase();
  if (dLower === rLower) return '';
  if (!dLower.startsWith(rLower + '\\')) return '';
  return dir.slice(r.length + 1).replace(/\\/g, '/');
}

function resolveWikilinkFromFiles(
  files: readonly FileEntry[],
  target: string,
  docPath: string | null,
  root: string | null,
): string | null {
  if (files.length === 0 || !target) return null;
  const byRel = new Map<string, string>();
  for (const file of files) {
    byRel.set(file.rel_path.replace(/\\/g, '/').toLowerCase(), file.path);
  }
  const sourceDir = docRelativeDir(docPath, root);
  for (const base of sourceDir ? [sourceDir, ''] : ['']) {
    for (const candidate of candidateRelPaths(base, target)) {
      const hit = byRel.get(candidate.toLowerCase());
      if (hit) return hit;
    }
  }
  const stem = (target.split(/[/\\]/).pop() ?? target).trim().toLowerCase();
  if (!stem) return null;
  const matches = files.filter(
    (file) => stripExt(basename(file.rel_path)).toLowerCase() === stem,
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => a.rel_path.length - b.rel_path.length || a.rel_path.localeCompare(b.rel_path));
  return matches[0]!.path;
}

/** 滚动到指定文档的标题锚点（供链接服务与侧栏出链复用）。 */
export async function scrollToHeadingSlug(docId: string | null, rawHash: string): Promise<boolean> {
  return scrollToSlug(docId, decodeSlug(rawHash));
}

/** 发起链接跳转的来源窗格 / 文档（阅读模式点击时窗格未必是活动窗格）。 */
export interface LinkSource {
  docId?: string | null;
  paneId?: string | null;
}

export async function handleLink(
  href: string,
  docPath: string | null,
  source?: LinkSource,
): Promise<void> {
  if (!href) return;
  if (href.startsWith('wikilink:')) {
    const raw = href.slice('wikilink:'.length);
    const hashAt = raw.indexOf('#');
    const target = (hashAt >= 0 ? raw.slice(0, hashAt) : raw).trim();
    const rawHash = hashAt >= 0 ? raw.slice(hashAt + 1).trim() : '';
    const root = useWorkspaceStore.getState().root;
    const files = useIndexStore.getState().files;
    const tree = useWorkspaceStore.getState().tree;

    let resolved = resolveWikilinkFromFiles(files, target, docPath, root);
    if (!resolved && tree) {
      const stem = target.split(/[/\\]/).pop() ?? target;
      resolved = findByName(tree, stem);
    }
    if (!resolved) {
      const candidates: string[] = [];
      const hasMdExt = /\.(md|markdown)$/i.test(target);
      if (docPath) {
        const dir = dirname(docPath);
        candidates.push(normalizePath(joinPath(dir, hasMdExt ? target : target + '.md')));
      }
      if (root) {
        candidates.push(normalizePath(joinPath(root, hasMdExt ? target : target + '.md')));
      }
      for (const guess of candidates) {
        try {
          await ipc.readMarkdown(guess);
          resolved = guess;
          break;
        } catch {
          /* fallthrough */
        }
      }
    }
    if (resolved) {
      const openedId = await openPath(resolved);
      if (rawHash && openedId) {
        const found = await scrollToSlug(openedId, decodeSlug('#' + rawHash));
        if (!found) notify('未找到标题：' + rawHash, 'info');
      }
      return;
    }
    notify('未找到页面：' + target, 'error');
    return;
  }
  if (href.startsWith('tag:')) {
    const name = href.slice('tag:'.length).trim();
    // 切到侧栏「搜索」页签并按 tag: 检索
    useUiStore.getState().requestSearch('tag:' + name);
    return;
  }
  if (/^https?:\/\//i.test(href)) {
    try {
      await openUrl(href);
    } catch (error) {
      notify('无法打开链接：' + String(error), 'error');
    }
    return;
  }
  // 同文档锚点：#slug -> 滚动到对应标题（优先使用发起链接的文档与窗格）
  if (href.startsWith('#')) {
    const slug = decodeSlug(href);
    const docId = source?.docId ?? getActiveDocId();
    const found = await scrollToSlug(docId, slug, source?.paneId);
    if (!found) notify('未找到标题：' + (slug || href), 'info');
    return;
  }
  // 带锚点的相对链接（`文件.md#slug`，块手柄「复制链接」的产物）也要能跳转，
  // 所以扩展名判断只看 `#` 之前的路径部分。
  const [rawTarget, rawHash] = href.split('#');
  if (docPath && isMarkdownPath(rawTarget ?? '')) {
    const target = normalizePath(
      joinPath(dirname(docPath), decodeText(rawTarget ?? '')),
    );
    const openedId = await openPath(target);
    // 跨文件锚点：打开目标文件后滚动到对应标题
    if (rawHash && openedId) {
      const found = await scrollToSlug(openedId, decodeSlug('#' + rawHash));
      if (!found) notify('未找到标题：' + rawHash, 'info');
    }
    return;
  }
  notify('不支持的链接：' + basename(href), 'info');
}
