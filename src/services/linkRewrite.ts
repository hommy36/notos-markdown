import { basename, dirname, isRemote, samePath, stripExt } from '../utils/path';

function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

function normalizePosix(path: string): string {
  const raw = toPosix(path);
  const driveMatch = raw.match(/^([A-Za-z]:)(\/.*|$)/);
  const prefix = driveMatch ? driveMatch[1]! : raw.startsWith('/') ? '/' : '';
  const body = driveMatch ? driveMatch[2]! : raw;
  const parts: string[] = [];
  for (const part of body.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else if (!prefix) parts.push('..');
    } else {
      parts.push(part);
    }
  }
  if (driveMatch) return prefix + '/' + parts.join('/');
  if (prefix === '/') return '/' + parts.join('/');
  return parts.join('/');
}

function resolvePosix(baseDir: string, relative: string): string {
  if (/^[A-Za-z]:[\\/]/.test(relative) || relative.startsWith('/')) {
    return normalizePosix(relative);
  }
  return normalizePosix(toPosix(baseDir) + '/' + toPosix(relative));
}

function relativePosix(fromDir: string, toPath: string): string {
  const from = normalizePosix(fromDir).split('/').filter(Boolean);
  const to = normalizePosix(toPath).split('/').filter(Boolean);
  const sameRoot =
    from.length > 0 &&
    to.length > 0 &&
    from[0]!.toLowerCase() === to[0]!.toLowerCase();
  if (!sameRoot) return toPosix(toPath);
  let i = 0;
  while (i < from.length && i < to.length && from[i]!.toLowerCase() === to[i]!.toLowerCase()) {
    i += 1;
  }
  const ups = Array(from.length - i).fill('..');
  const rest = to.slice(i);
  const joined = [...ups, ...rest].join('/');
  return joined || '.';
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function encodeSpacesIfNeeded(originalHref: string, nextPath: string): string {
  if (/%20/i.test(originalHref)) return nextPath.replace(/ /g, '%20');
  return nextPath;
}

function stripMdExt(path: string): string {
  return path.replace(/\.(md|markdown)$/i, '');
}

function workspaceRelNoExt(filePath: string, workspaceRoot?: string | null): string | null {
  if (!workspaceRoot) return null;
  const root = normalizePosix(workspaceRoot).replace(/\/+$/, '');
  const full = normalizePosix(filePath);
  const lowerRoot = root.toLowerCase();
  const lowerFull = full.toLowerCase();
  if (!lowerFull.startsWith(lowerRoot + '/')) return null;
  return stripMdExt(full.slice(root.length + 1));
}

/**
 * 把 Markdown 文本切分为「受保护的代码片段」（围栏代码块 / 行内代码）和「可改写的正文片段」。
 */
function transformOutsideCode(
  content: string,
  transform: (prose: string) => { text: string; count: number },
): { text: string; count: number } {
  const lines = content.split(/(\r?\n)/);
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let total = 0;
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i] ?? '';
    const eol = lines[i + 1] ?? '';

    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceChar) {
      out.push(line, eol);
      if (
        fenceMatch &&
        fenceMatch[1]![0] === fenceChar &&
        fenceMatch[1]!.length >= fenceLen &&
        line.trim().slice(fenceMatch[1]!.length).trim() === ''
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (fenceMatch) {
      fenceChar = fenceMatch[1]![0]!;
      fenceLen = fenceMatch[1]!.length;
      out.push(line, eol);
      continue;
    }

    // 行内切分反引号代码段
    let cursor = 0;
    let rewritten = '';
    while (cursor < line.length) {
      const tickStart = line.indexOf('`', cursor);
      if (tickStart === -1) {
        const res = transform(line.slice(cursor));
        rewritten += res.text;
        total += res.count;
        break;
      }
      if (tickStart > cursor) {
        const res = transform(line.slice(cursor, tickStart));
        rewritten += res.text;
        total += res.count;
      }
      let tickLen = 1;
      while (line[tickStart + tickLen] === '`') tickLen += 1;
      const delim = '`'.repeat(tickLen);
      let closeIdx = line.indexOf(delim, tickStart + tickLen);
      while (closeIdx !== -1) {
        if (line[closeIdx + tickLen] === '`' || (closeIdx > 0 && line[closeIdx - 1] === '`')) {
          closeIdx = line.indexOf(delim, closeIdx + 1);
          continue;
        }
        break;
      }
      if (closeIdx === -1) {
        // 未闭合的反引号按普通字符保留，不再继续吞后续正文
        rewritten += delim;
        cursor = tickStart + tickLen;
      } else {
        rewritten += line.slice(tickStart, closeIdx + tickLen);
        cursor = closeIdx + tickLen;
      }
    }
    out.push(rewritten, eol);
  }

  return { text: out.join(''), count: total };
}

/**
 * 重命名目标文件后，同步更新引用文档里的 `[[wikilink]]` 与 `[label](href)` 链接。
 * 自动跳过围栏代码块和行内代码；保留 `#anchor`、` |alias`、`./` 前缀风格以及链接标题。
 */
export function rewriteMarkdownLinksForRename(
  content: string,
  sourceFilePath: string,
  oldTargetPath: string,
  newTargetPath: string,
  workspaceRoot?: string | null,
): { text: string; count: number } {
  const oldNorm = normalizePosix(oldTargetPath);
  const newNorm = normalizePosix(newTargetPath);
  if (oldNorm.toLowerCase() === newNorm.toLowerCase()) {
    return { text: content, count: 0 };
  }

  const oldStem = stripExt(basename(oldNorm));
  const newStem = stripExt(basename(newNorm));
  const oldStemLower = oldStem.toLowerCase();
  const oldRelNoExt = workspaceRelNoExt(oldNorm, workspaceRoot);
  const newRelNoExt = workspaceRelNoExt(newNorm, workspaceRoot);
  const sourceDir = dirname(sourceFilePath);

  const matchTargetPath = (candidate: string): boolean => {
    const c = normalizePosix(candidate).toLowerCase();
    const o = oldNorm.toLowerCase();
    if (c === o) return true;
    return c + '.md' === o || c + '.markdown' === o;
  };

  return transformOutsideCode(content, (prose) => {
    let count = 0;

    // 1) [[target#anchor|alias]]
    let next = prose.replace(/\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g, (full, rawTarget: string, anchor = '', alias = '') => {
      const target = rawTarget.trim();
      if (!target) return full;
      const targetPosix = toPosix(target);
      const targetNoExt = stripMdExt(targetPosix);
      const targetLower = targetNoExt.toLowerCase();

      if (targetPosix.includes('/')) {
        if (oldRelNoExt && targetLower === oldRelNoExt.toLowerCase() && newRelNoExt) {
          count += 1;
          const hadExt = /\.(md|markdown)$/i.test(targetPosix);
          const extMatch = targetPosix.match(/\.(md|markdown)$/i);
          const replacement = hadExt && extMatch ? newRelNoExt + extMatch[0] : newRelNoExt;
          return `[[${replacement}${anchor}${alias}]]`;
        }
        const resolved = resolvePosix(sourceDir, targetPosix);
        if (matchTargetPath(resolved)) {
          count += 1;
          const hadExt = /\.(md|markdown)$/i.test(targetPosix);
          const rel = relativePosix(sourceDir, hadExt ? newNorm : stripMdExt(newNorm));
          const prefixed = targetPosix.startsWith('./') && !rel.startsWith('.') ? './' + rel : rel;
          return `[[${prefixed}${anchor}${alias}]]`;
        }
        return full;
      }

      if (targetLower === oldStemLower) {
        count += 1;
        const extMatch = targetPosix.match(/\.(md|markdown)$/i);
        const replacement = extMatch ? newStem + extMatch[0] : newStem;
        return `[[${replacement}${anchor}${alias}]]`;
      }
      return full;
    });

    // 2) [label](href "title") — 跳过图片语法 ![alt](src)
    next = next.replace(/(!)?\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*"|\s+'[^']*')?)\)/g, (full, bang: string | undefined, label: string, rawHref: string, title = '') => {
      if (bang) return full;
      if (isRemote(rawHref) || rawHref.startsWith('#') || rawHref.startsWith('data:') || rawHref.startsWith('mailto:')) {
        return full;
      }
      const hashIdx = rawHref.indexOf('#');
      const pathPart = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
      const hashPart = hashIdx >= 0 ? rawHref.slice(hashIdx) : '';
      if (!pathPart) return full;
      const decoded = safeDecode(pathPart);
      if (!matchTargetPath(resolvePosix(sourceDir, decoded))) return full;

      count += 1;
      const nextRel = relativePosix(sourceDir, newNorm);
      const keepDotSlash = pathPart.startsWith('./') && !nextRel.startsWith('.');
      const formatted = encodeSpacesIfNeeded(pathPart, keepDotSlash ? './' + nextRel : nextRel);
      return `[${label}](${formatted}${hashPart}${title})`;
    });

    return { text: next, count };
  });
}

/**
 * 文档跨目录移动后，同步更新文档内相对路径图片引用（`![alt](src)` 与 `<img src="...">`）。
 * 同目录重命名直接返回原文。
 */
export function rewriteRelativeAssetsForMove(
  content: string,
  oldDocPath: string,
  newDocPath: string,
): { text: string; count: number } {
  const oldDir = dirname(oldDocPath);
  const newDir = dirname(newDocPath);
  if (samePath(oldDir, newDir)) {
    return { text: content, count: 0 };
  }

  const rewriteSrc = (rawSrc: string): string | null => {
    const trimmed = rawSrc.trim();
    if (!trimmed || isRemote(trimmed) || trimmed.startsWith('data:') || trimmed.startsWith('asset:')) {
      return null;
    }
    if (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/')) {
      return null;
    }
    const qIdx = trimmed.search(/[?#]/);
    const pathPart = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
    const suffix = qIdx >= 0 ? trimmed.slice(qIdx) : '';
    const decoded = safeDecode(pathPart);
    const targetAbs = resolvePosix(oldDir, decoded);
    const nextRel = relativePosix(newDir, targetAbs);
    const keepDotSlash = pathPart.startsWith('./') && !nextRel.startsWith('.');
    const formatted = encodeSpacesIfNeeded(pathPart, keepDotSlash ? './' + nextRel : nextRel);
    return formatted + suffix;
  };

  return transformOutsideCode(content, (prose) => {
    let count = 0;
    let next = prose.replace(/!\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*"|\s+'[^']*')?)\)/g, (full, alt: string, rawSrc: string, title = '') => {
      const updated = rewriteSrc(rawSrc);
      if (!updated || updated === rawSrc) return full;
      count += 1;
      return `![${alt}](${updated}${title})`;
    });
    next = next.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi, (full, prefix: string, quote: string, rawSrc: string) => {
      const updated = rewriteSrc(rawSrc);
      if (!updated || updated === rawSrc) return full;
      count += 1;
      return `${prefix}${quote}${updated}${quote}`;
    });
    return { text: next, count };
  });
}
