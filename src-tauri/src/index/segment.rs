//! 中文友好的分词与 FTS5 查询串构造。
//!
//! FTS5 的 `unicode61` 分词器不切中文：整段中文会被当成一个 token，无法按词检索。
//! 因此写入前把 CJK 字符逐字用空格隔开，查询时对查询串做同样切分：
//! CJK 连续段转成短语查询 `"字1 字2 字3"`，拉丁词用 `token*` 前缀，多段之间 AND。

/// 是否为需要逐字切分的 CJK 字符（中日韩统一表意文字、假名、谚文）。
pub fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF      // 平假名 / 片假名
            | 0x3400..=0x4DBF // 扩展 A
            | 0x4E00..=0x9FFF // 基本区
            | 0xAC00..=0xD7AF // 谚文音节
            | 0xF900..=0xFAFF // 兼容表意文字
            | 0x20000..=0x2A6DF // 扩展 B
    )
}

/// 写入索引前把文本切成 FTS 友好的形式：CJK 字符逐字用空格隔开，其余原样保留。
pub fn segment_for_index(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + text.len() / 2);
    for ch in text.chars() {
        if is_cjk(ch) {
            if !out.is_empty() && !out.ends_with(' ') {
                out.push(' ');
            }
            out.push(ch);
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

/// 解析后的查询：FTS5 MATCH 表达式 + 用于在原文里定位片段的词元。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedQuery {
    /// FTS5 MATCH 表达式；为空串表示没有可用词元（调用方应回退到标签过滤或返回空）。
    pub match_expr: String,
    /// 用于在原文里定位片段的词元（拉丁词已转小写）。
    pub needles: Vec<String>,
}

fn flush_cjk(run: &mut String, parts: &mut Vec<String>, needles: &mut Vec<String>) {
    if run.is_empty() {
        return;
    }
    let spaced = run
        .chars()
        .map(|c| c.to_string())
        .collect::<Vec<_>>()
        .join(" ");
    parts.push(format!("\"{}\"", spaced));
    if !needles.iter().any(|n| n == run) {
        needles.push(run.clone());
    }
    run.clear();
}

fn flush_latin(run: &mut String, parts: &mut Vec<String>, needles: &mut Vec<String>) {
    if run.is_empty() {
        return;
    }
    let token: String = run
        .chars()
        .filter(|c| (c.is_alphanumeric() && !is_cjk(*c)) || *c == '_')
        .collect();
    run.clear();
    if token.is_empty() {
        return;
    }
    // 用双引号包住词元再加 *，避免 AND/OR/NOT/NEAR 等大写保留字被 FTS5 当成运算符。
    parts.push(format!("\"{}\"*", token));
    let lower = token.to_lowercase();
    if !needles.iter().any(|n| n == &lower) {
        needles.push(lower);
    }
}

/// 把用户输入的查询串切成 FTS5 表达式。
///
/// - CJK 连续段 → 短语查询（索引里这些字是相邻 token，短语查询即可命中连续子串）。
/// - 字母 / 数字连续段 → 带双引号的前缀查询（安全转义 FTS5 保留字）。
/// - 其它字符（空白、标点、引号）一律当作分隔符，避免用户输入破坏 FTS5 语法。
pub fn parse_query(query: &str) -> ParsedQuery {
    let mut parts: Vec<String> = Vec::new();
    let mut needles: Vec<String> = Vec::new();
    let mut cjk_run = String::new();
    let mut latin_run = String::new();

    for ch in query.chars() {
        if is_cjk(ch) {
            flush_latin(&mut latin_run, &mut parts, &mut needles);
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() || ch == '_' {
            flush_cjk(&mut cjk_run, &mut parts, &mut needles);
            latin_run.push(ch);
        } else {
            flush_cjk(&mut cjk_run, &mut parts, &mut needles);
            flush_latin(&mut latin_run, &mut parts, &mut needles);
        }
    }
    flush_cjk(&mut cjk_run, &mut parts, &mut needles);
    flush_latin(&mut latin_run, &mut parts, &mut needles);

    ParsedQuery {
        match_expr: parts.join(" AND "),
        needles,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn segments_cjk_per_character() {
        assert_eq!(segment_for_index("中文"), "中 文 ");
        assert_eq!(segment_for_index("中文abc"), "中 文 abc");
        assert_eq!(segment_for_index("hello world"), "hello world");
        assert_eq!(segment_for_index(""), "");
    }

    #[test]
    fn single_cjk_char_query() {
        let q = parse_query("中");
        assert_eq!(q.match_expr, "\"中\"");
        assert_eq!(q.needles, vec!["中".to_string()]);
    }

    #[test]
    fn cjk_run_becomes_phrase() {
        let q = parse_query("知识库");
        assert_eq!(q.match_expr, "\"知 识 库\"");
        assert_eq!(q.needles, vec!["知识库".to_string()]);
    }

    #[test]
    fn mixed_query_ands_segments() {
        let q = parse_query("中文 test");
        assert_eq!(q.match_expr, "\"中 文\" AND \"test\"*");
        assert_eq!(q.needles, vec!["中文".to_string(), "test".to_string()]);
    }

    #[test]
    fn latin_words_use_prefix() {
        let q = parse_query("hello world");
        assert_eq!(q.match_expr, "\"hello\"* AND \"world\"*");
    }

    #[test]
    fn punctuation_and_quotes_are_separators() {
        let q = parse_query("\"a-b\" (c)");
        assert_eq!(q.match_expr, "\"a\"* AND \"b\"* AND \"c\"*");
    }

    #[test]
    fn reserved_fts_operators_are_quoted() {
        let q = parse_query("NOT found AND OR NEAR");
        assert_eq!(
            q.match_expr,
            "\"NOT\"* AND \"found\"* AND \"AND\"* AND \"OR\"* AND \"NEAR\"*"
        );
    }

    #[test]
    fn unicode_latin_and_greek_tokens_are_kept() {
        let q = parse_query("Café α");
        assert_eq!(q.match_expr, "\"Café\"* AND \"α\"*");
        assert_eq!(q.needles, vec!["café".to_string(), "α".to_string()]);
    }

    #[test]
    fn empty_query_has_no_expression() {
        let q = parse_query("   ");
        assert!(q.match_expr.is_empty());
        assert!(q.needles.is_empty());
    }

    #[test]
    fn duplicate_needles_are_collapsed() {
        let q = parse_query("abc ABC");
        assert_eq!(q.needles, vec!["abc".to_string()]);
    }
}
