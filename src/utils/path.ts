/** 渲染进程里的极简路径工具（后端才是路径安全的权威）。 */

export function normalizePath(p: string): string {
  const unified = p.replace(/\//g, '\\');
  const collapsed = unified.replace(/\\{2,}/g, '\\');
  const trimmed = collapsed.length > 3 ? collapsed.replace(/\\+$/, '') : collapsed;
  return trimmed;
}

export function samePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase();
}

export function basename(p: string): string {
  const n = normalizePath(p);
  const i = n.lastIndexOf('\\');
  return i >= 0 ? n.slice(i + 1) : n;
}

export function dirname(p: string): string {
  const n = normalizePath(p);
  const i = n.lastIndexOf('\\');
  if (i < 0) return '.';
  if (i === 0) return n.slice(0, 1);
  const head = n.slice(0, i);
  return head.endsWith(':') ? head + '\\' : head;
}

export function joinPath(a: string, b: string): string {
  const left = normalizePath(a);
  return left.endsWith('\\') ? left + b : left + '\\' + b;
}

export function stripExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export function isMarkdownPath(p: string): boolean {
  return /\.(md|markdown|txt)$/i.test(p);
}

export function isRemote(src: string): boolean {
  return /^(https?:|data:|blob:|asset:)/i.test(src);
}
