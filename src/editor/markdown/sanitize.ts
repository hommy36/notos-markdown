import DOMPurify from 'dompurify';

/** 允许保留的常见安全标签。 */
const ALLOWED_TAGS = [
  'a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'caption', 'cite', 'code',
  'col', 'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em', 'figcaption',
  'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd',
  'li', 'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section',
  'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody',
  'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul', 'var', 'wbr',
];

/** 允许保留的属性。 */
const ALLOWED_ATTR = [
  'align', 'alt', 'checked', 'cite', 'colspan', 'color', 'controls', 'datetime',
  'dir', 'disabled', 'height', 'href', 'lang', 'loading', 'name', 'rel',
  'reversed', 'rowspan', 'scope', 'span', 'src', 'start', 'style', 'target',
  'title', 'type', 'value', 'width',
];

const SAFE_URI_RE =
  /^(?:(?:https?|mailto|tel|callto|sms|cid|xmpp):|data:image\/(?:png|jpe?g|gif|webp|avif);|#|\/|\.\.?\/|[^a-z]|[a-z0-9+.-]+(?:[^a-z0-9+.-:]|$))/i;

/**
 * 用 DOMPurify 白名单清洗 HTML：禁止 script、on* 事件属性、javascript: URL，
 * 保留 mark / kbd / sub / sup / details / summary / table 等常见安全标签。
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: SAFE_URI_RE,
    FORBID_TAGS: [
      'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button',
      'link', 'meta', 'base', 'noscript', 'template', 'svg', 'math', 'applet',
      'frame', 'frameset', 'audio', 'video', 'source', 'track', 'portal',
    ],
    FORBID_ATTR: ['srcset', 'formaction', 'background', 'ping'],
    RETURN_TRUSTED_TYPE: false,
  });
}
