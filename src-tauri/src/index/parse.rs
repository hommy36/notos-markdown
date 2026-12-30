//! Markdown 解析：标题、md 链接、wikilink、标签、正文纯文本与字数。
//!
//! 约定（与前端 `editor/markdown/transform.ts` 保持一致）：
//! - wikilink `[[target|alias]]` 与 `#标签` 只在 pulldown-cmark 的 **text 事件**里扫描，
//!   因此天然跳过代码块、行内代码、链接 URL 与 frontmatter。
//! - 链接文本内部不做 wikilink / 标签扫描（前端 `SKIP_CHILDREN` 含 `link`）。
//! - 行号一律 1 起始，由事件的源码字节偏移换算。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use pulldown_cmark::{Event, LinkType, Options, Parser, Tag, TagEnd};
use regex::Regex;

/// 链接类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkKind {
    Md,
    WikiLink,
}

impl LinkKind {
    pub fn as_str(self) -> &'static str {
        match self {
            LinkKind::Md => "md",
            LinkKind::WikiLink => "wikilink",
        }
    }
}

/// 标题。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub anchor: String,
    /// 1 起始的行号。
    pub line: usize,
}

/// 一条出链。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedLink {
    /// 原始目标（md 链接保留 `#anchor` 部分，wikilink 已去掉别名）。
    pub target_raw: String,
    pub kind: LinkKind,
    /// 1 起始的行号。
    pub line: usize,
}

/// 单个文档的解析结果。
#[derive(Clone, Debug, Default)]
pub struct ParsedDoc {
    pub title: String,
    pub headings: Vec<Heading>,
    pub links: Vec<ParsedLink>,
    pub tags: Vec<String>,
    /// 用于全文检索的纯文本。
    pub body: String,
    pub word_count: usize,
}

/// 极简 frontmatter：只认扁平 `key: value`、`tags: [a, b]` 与 `- a` 列表。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Frontmatter {
    pub title: Option<String>,
    pub tags: Vec<String>,
}

/// 字节偏移 → 行号的换算表。
struct LineIndex {
    starts: Vec<usize>,
}

impl LineIndex {
    fn new(text: &str) -> Self {
        let mut starts = vec![0usize];
        for (i, b) in text.bytes().enumerate() {
            if b == b'\n' {
                starts.push(i + 1);
            }
        }
        Self { starts }
    }

    /// 1 起始的行号。
    fn line_of(&self, offset: usize) -> usize {
        match self.starts.binary_search(&offset) {
            Ok(i) => i + 1,
            Err(i) => i.max(1),
        }
    }
}

fn wikilink_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]").expect("wikilink 正则应当合法")
    })
}

fn unquote(value: &str) -> String {
    let t = value.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn push_tag(out: &mut Vec<String>, raw: &str) {
    let value = unquote(raw.trim());
    let value = value.trim_start_matches('#').trim().to_string();
    if !value.is_empty() && !out.contains(&value) {
        out.push(value);
    }
}

/// 解析文件开头的 `---` … `---` 块；未闭合或不存在时返回空。
pub fn parse_frontmatter(text: &str) -> Frontmatter {
    let mut fm = Frontmatter::default();
    let mut lines = text.lines();
    let Some(first) = lines.next() else {
        return fm;
    };
    if first.trim_start_matches('\u{feff}').trim_end() != "---" {
        return fm;
    }

    let mut block: Vec<&str> = Vec::new();
    let mut closed = false;
    for line in lines {
        let trimmed = line.trim_end();
        if trimmed == "---" || trimmed == "..." {
            closed = true;
            break;
        }
        block.push(line);
    }
    if !closed {
        return Frontmatter::default();
    }

    let mut current_key = String::new();
    for raw in block {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("- ") {
            if current_key == "tags" {
                push_tag(&mut fm.tags, rest);
            }
            continue;
        }
        let Some(pos) = line.find(':') else {
            continue;
        };
        let key = line[..pos].trim().to_ascii_lowercase();
        let value = line[pos + 1..].trim();
        current_key = key.clone();
        match key.as_str() {
            "title" => {
                let v = unquote(value);
                if !v.is_empty() {
                    fm.title = Some(v);
                }
            }
            "tags" => {
                if value.starts_with('[') && value.ends_with(']') && value.len() >= 2 {
                    for part in value[1..value.len() - 1].split(',') {
                        push_tag(&mut fm.tags, part);
                    }
                } else if !value.is_empty() {
                    push_tag(&mut fm.tags, value);
                }
            }
            _ => {}
        }
    }
    fm
}

/// GitHub 风格 slug：小写、去标点、空白转 `-`、保留 CJK 与字母数字。
pub fn slugify(text: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in text.trim().chars() {
        if ch.is_whitespace() {
            pending_dash = !out.is_empty();
            continue;
        }
        if ch == '-' || ch == '_' {
            if pending_dash && !out.is_empty() {
                out.push('-');
                pending_dash = false;
            }
            if !out.ends_with('-') || ch == '_' {
                out.push(ch);
            }
            continue;
        }
        if ch.is_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
        }
        // 其它标点直接丢弃
    }
    out.trim_matches('-').to_string()
}

/// 与前端 `utils/outline.ts` 的 `countWords` 同口径：CJK 逐字计数 + 拉丁词数。
pub fn count_words(text: &str) -> usize {
    let mut count = 0usize;
    let mut in_word = false;
    for ch in text.chars() {
        let code = ch as u32;
        if (0x4E00..=0x9FFF).contains(&code) || (0x3400..=0x4DBF).contains(&code) {
            count += 1;
            in_word = false;
        } else if ch.is_ascii_alphanumeric() || ch == '_' || ch == '\'' || ch == '-' {
            if !in_word {
                count += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    count
}

/// 只保留可能指向 Markdown 的本地链接目标；外链、纯锚点、图片等一律丢弃。
fn normalize_md_target(dest: &str) -> Option<String> {
    let raw = dest.trim();
    if raw.is_empty() || raw.starts_with('#') {
        return None;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("://")
        || lower.starts_with("mailto:")
        || lower.starts_with("tel:")
        || lower.starts_with("data:")
        || lower.starts_with("//")
    {
        return None;
    }
    let path_part = raw.split('#').next().unwrap_or("").trim();
    if path_part.is_empty() {
        return None;
    }
    let name = path_part.rsplit(['/', '\\']).next().unwrap_or(path_part);
    if let Some(dot) = name.rfind('.') {
        let ext = &name[dot + 1..];
        if !(ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")) {
            return None;
        }
    }
    Some(raw.to_string())
}

/// 在一段 text 事件里扫描 wikilink 与标签。
fn scan_inline(
    text: &str,
    base_offset: usize,
    lines: &LineIndex,
    links: &mut Vec<ParsedLink>,
    tags: &mut Vec<String>,
) {
    for caps in wikilink_re().captures_iter(text) {
        let Some(whole) = caps.get(0) else {
            continue;
        };
        let target = caps.get(1).map(|g| g.as_str().trim()).unwrap_or("");
        if target.is_empty() {
            continue;
        }
        links.push(ParsedLink {
            target_raw: target.to_string(),
            kind: LinkKind::WikiLink,
            line: lines.line_of(base_offset + whole.start()),
        });
    }

    // 标签：'#' 之前必须是文本起点或空白（对应前端的 (?<=^|\s)）。
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    for (idx, (_, ch)) in chars.iter().enumerate() {
        if *ch != '#' {
            continue;
        }
        let prev_ok = idx == 0 || chars[idx - 1].1.is_whitespace();
        if !prev_ok {
            continue;
        }
        let mut name = String::new();
        for (_, c) in chars.iter().skip(idx + 1) {
            if c.is_alphanumeric() || *c == '_' || *c == '/' || *c == '-' {
                name.push(*c);
            } else {
                break;
            }
        }
        if !name.is_empty() {
            tags.push(name);
        }
    }
}

/// 扫描并清空累积的文本（门控关闭时只清空，不扫描）。
fn flush_pending(
    pending: &mut String,
    start: usize,
    gate: bool,
    lines: &LineIndex,
    links: &mut Vec<ParsedLink>,
    tags: &mut Vec<String>,
) {
    if pending.is_empty() {
        return;
    }
    if gate {
        scan_inline(pending.as_str(), start, lines, links, tags);
    }
    pending.clear();
}

/// 解析一篇 Markdown。
///
/// `fallback_title` 是文件名（去扩展名），frontmatter `title` 与第一个 H1 都缺失时使用。
pub fn parse_document(text: &str, fallback_title: &str) -> ParsedDoc {
    // 去掉首部 BOM（BOM 位于第 1 行行首，去掉后不改变行号，也不破坏 YAML frontmatter 的 --- 识别）。
    let source: &str = text.strip_prefix('\u{feff}').unwrap_or(text);

    let lines = LineIndex::new(source);
    let fm = parse_frontmatter(source);

    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_FOOTNOTES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    options.insert(Options::ENABLE_YAML_STYLE_METADATA_BLOCKS);

    let mut headings: Vec<Heading> = Vec::new();
    let mut links: Vec<ParsedLink> = Vec::new();
    let mut tags: Vec<String> = fm.tags.clone();
    let mut body = String::new();

    let mut in_metadata = false;
    let mut code_depth = 0usize;
    let mut link_depth = 0usize;
    let mut image_depth = 0usize;
    let mut heading: Option<(u8, usize, String)> = None;

    // pulldown-cmark 会把 `[[x]]` 这类未解析的链接候选拆成多个 text 事件，
    // 必须合并连续 text 之后再扫描 wikilink / 标签，否则正则永远匹配不到。
    let mut pending = String::new();
    let mut pending_start = 0usize;

    for (event, range) in Parser::new_ext(source, options).into_offset_iter() {
        if !matches!(event, Event::Text(_)) {
            let gate = !in_metadata && code_depth == 0 && link_depth == 0 && image_depth == 0;
            flush_pending(
                &mut pending,
                pending_start,
                gate,
                &lines,
                &mut links,
                &mut tags,
            );
        }
        match event {
            Event::Start(Tag::MetadataBlock(_)) => in_metadata = true,
            Event::End(TagEnd::MetadataBlock(_)) => in_metadata = false,
            Event::Start(Tag::Heading { level, .. }) => {
                heading = Some((level as u8, lines.line_of(range.start), String::new()));
            }
            Event::End(TagEnd::Heading(_)) => {
                if let Some((level, line, text)) = heading.take() {
                    headings.push(Heading {
                        level,
                        text: text.trim().to_string(),
                        anchor: String::new(),
                        line,
                    });
                }
                body.push('\n');
            }
            Event::Start(Tag::CodeBlock(_)) => code_depth += 1,
            Event::End(TagEnd::CodeBlock) => {
                code_depth = code_depth.saturating_sub(1);
                body.push('\n');
            }
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                ..
            }) => {
                link_depth += 1;
                if !matches!(link_type, LinkType::Autolink | LinkType::Email) {
                    if let Some(target) = normalize_md_target(&dest_url) {
                        links.push(ParsedLink {
                            target_raw: target,
                            kind: LinkKind::Md,
                            line: lines.line_of(range.start),
                        });
                    }
                }
            }
            Event::End(TagEnd::Link) => link_depth = link_depth.saturating_sub(1),
            Event::Start(Tag::Image { .. }) => image_depth += 1,
            Event::End(TagEnd::Image) => image_depth = image_depth.saturating_sub(1),
            Event::Text(t) => {
                if in_metadata {
                    continue;
                }
                if pending.is_empty() {
                    pending_start = range.start;
                }
                pending.push_str(&t);
                if let Some((_, _, htext)) = heading.as_mut() {
                    htext.push_str(&t);
                }
                body.push_str(&t);
            }
            Event::Code(t) => {
                if in_metadata {
                    continue;
                }
                if let Some((_, _, htext)) = heading.as_mut() {
                    htext.push_str(&t);
                }
                body.push_str(&t);
            }
            Event::SoftBreak | Event::HardBreak => {
                if in_metadata {
                    continue;
                }
                body.push('\n');
                if let Some((_, _, htext)) = heading.as_mut() {
                    htext.push(' ');
                }
            }
            Event::End(TagEnd::Paragraph)
            | Event::End(TagEnd::Item)
            | Event::End(TagEnd::List(_))
            | Event::End(TagEnd::TableRow)
            | Event::End(TagEnd::TableCell)
            | Event::End(TagEnd::BlockQuote(_))
            | Event::End(TagEnd::FootnoteDefinition) => body.push('\n'),
            _ => {}
        }
    }
    let gate = !in_metadata && code_depth == 0 && link_depth == 0 && image_depth == 0;
    flush_pending(
        &mut pending,
        pending_start,
        gate,
        &lines,
        &mut links,
        &mut tags,
    );

    let title = fm
        .title
        .clone()
        .or_else(|| headings.iter().find(|h| h.level == 1).map(|h| h.text.clone()))
        .unwrap_or_else(|| fallback_title.to_string());
    let title = if title.trim().is_empty() {
        fallback_title.to_string()
    } else {
        title.trim().to_string()
    };

    // 锚点：同一文档内重复标题追加 -1 / -2
    let mut seen: HashMap<String, usize> = HashMap::new();
    for h in headings.iter_mut() {
        let base = slugify(&h.text);
        let base = if base.is_empty() {
            "section".to_string()
        } else {
            base
        };
        let count = seen.entry(base.clone()).or_insert(0);
        h.anchor = if *count == 0 {
            base.clone()
        } else {
            format!("{}-{}", base, count)
        };
        *count += 1;
    }

    // 标签去重（保持首次出现顺序）
    let mut uniq: Vec<String> = Vec::new();
    let mut set: HashSet<String> = HashSet::new();
    for tag in tags {
        if set.insert(tag.clone()) {
            uniq.push(tag);
        }
    }

    let word_count = count_words(&body);

    ParsedDoc {
        title,
        headings,
        links,
        tags: uniq,
        body,
        word_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headings_have_levels_lines_and_anchors() {
        let doc = parse_document("# 第一章\n\n正文\n\n## 小节 Two\n", "fallback");
        assert_eq!(doc.headings.len(), 2);
        assert_eq!(doc.headings[0].level, 1);
        assert_eq!(doc.headings[0].text, "第一章");
        assert_eq!(doc.headings[0].line, 1);
        assert_eq!(doc.headings[0].anchor, "第一章");
        assert_eq!(doc.headings[1].level, 2);
        assert_eq!(doc.headings[1].line, 5);
        assert_eq!(doc.headings[1].anchor, "小节-two");
        assert_eq!(doc.title, "第一章");
    }

    #[test]
    fn duplicate_headings_get_suffixes() {
        let doc = parse_document("# A\n\n# A\n\n# A\n", "x");
        let anchors: Vec<&str> = doc.headings.iter().map(|h| h.anchor.as_str()).collect();
        assert_eq!(anchors, vec!["a", "a-1", "a-2"]);
    }

    #[test]
    fn md_links_are_collected_with_lines() {
        let doc = parse_document("见 [A](notes/a.md) 与 [外链](https://x.dev)\n[锚](notes/b.md#sec)\n", "x");
        let md: Vec<&ParsedLink> = doc.links.iter().filter(|l| l.kind == LinkKind::Md).collect();
        assert_eq!(md.len(), 2);
        assert_eq!(md[0].target_raw, "notes/a.md");
        assert_eq!(md[0].line, 1);
        assert_eq!(md[1].target_raw, "notes/b.md#sec");
        assert_eq!(md[1].line, 2);
    }

    #[test]
    fn non_markdown_and_anchor_links_are_dropped() {
        let doc = parse_document("[图](a.png) [页](#sec) [邮](mailto:a@b.c) [压](a.zip)\n", "x");
        assert!(doc.links.iter().all(|l| l.kind != LinkKind::Md));
    }

    #[test]
    fn wikilinks_and_aliases() {
        let doc = parse_document("参见 [[目标页面]] 与 [[另一页|别名]]。\n", "x");
        let wiki: Vec<&ParsedLink> = doc
            .links
            .iter()
            .filter(|l| l.kind == LinkKind::WikiLink)
            .collect();
        assert_eq!(wiki.len(), 2);
        assert_eq!(wiki[0].target_raw, "目标页面");
        assert_eq!(wiki[1].target_raw, "另一页");
        assert_eq!(wiki[0].line, 1);
    }

    #[test]
    fn tags_need_whitespace_or_line_start() {
        let doc = parse_document("#标签一 正文 #tag-2\nC# 不是标签\n", "x");
        assert_eq!(doc.tags, vec!["标签一".to_string(), "tag-2".to_string()]);
    }

    #[test]
    fn code_blocks_and_inline_code_are_not_scanned() {
        let doc = parse_document("行内 `[[x]] #y`\n\n```\n[[z]] #w\n```\n", "x");
        assert!(doc.links.is_empty());
        assert!(doc.tags.is_empty());
    }

    #[test]
    fn link_text_is_not_scanned() {
        let doc = parse_document("[说明 [[x]] #y](a.md)\n", "x");
        assert!(doc.links.iter().all(|l| l.kind == LinkKind::Md));
        assert!(doc.tags.is_empty());
    }

    #[test]
    fn frontmatter_title_and_tags() {
        let text = "---\ntitle: 我的标题\ntags: [a, b]\n---\n\n# H1\n";
        let doc = parse_document(text, "fallback");
        assert_eq!(doc.title, "我的标题");
        assert_eq!(doc.tags, vec!["a".to_string(), "b".to_string()]);
        // frontmatter 不进正文
        assert!(!doc.body.contains("我的标题"));
    }

    #[test]
    fn frontmatter_list_tags() {
        let text = "---\ntags:\n  - alpha\n  - beta\n---\n\n正文\n";
        let doc = parse_document(text, "fallback");
        assert_eq!(doc.tags, vec!["alpha".to_string(), "beta".to_string()]);
        assert_eq!(doc.title, "fallback");
    }

    #[test]
    fn unclosed_frontmatter_is_ignored() {
        let doc = parse_document("---\ntitle: X\n\n正文\n", "fallback");
        assert_eq!(doc.title, "fallback");
    }

    #[test]
    fn bom_keeps_line_numbers() {
        let doc = parse_document("\u{feff}# 标题\n\n[[目标]]\n", "x");
        assert_eq!(doc.headings[0].line, 1);
        assert_eq!(doc.links[0].line, 3);
    }

    #[test]
    fn bom_preserves_frontmatter() {
        let doc = parse_document(
            "\u{feff}---\ntitle: BOM标题\ntags: [t1]\n---\n\n# H1\n\n正文\n",
            "x",
        );
        assert_eq!(doc.title, "BOM标题");
        assert_eq!(doc.tags, vec!["t1".to_string()]);
        assert!(!doc.body.contains("BOM标题"));
        assert_eq!(doc.headings[0].line, 6);
    }

    #[test]
    fn headings_separate_words_from_next_block() {
        let doc = parse_document("# Title\n\nBody\n\n## Sub\n", "x");
        assert!(doc.body.contains("Title\nBody"));
        assert_eq!(doc.word_count, 3);
    }

    #[test]
    fn word_count_matches_frontend_rules() {
        assert_eq!(count_words("中文abc"), 3);
        assert_eq!(count_words("hello world"), 2);
        assert_eq!(count_words("don't stop"), 2);
        assert_eq!(count_words(""), 0);
    }

    #[test]
    fn slugify_keeps_cjk_and_drops_punctuation() {
        assert_eq!(slugify("Hello, World!"), "hello-world");
        assert_eq!(slugify("第一章：起点"), "第一章起点");
        assert_eq!(slugify("  a  b  "), "a-b");
    }
}
