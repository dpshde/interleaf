use interleaf_core::{
    compare_canonical_ref, human_ref_label, lookup_book, parse_document, parse_ref, Artifact,
    Blame, ChainDef, ParsedDocument, RuleDef,
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Default)]
pub struct ExportMarkdownOptions {
    pub wikilinks: bool,
    pub include_rules: bool,
    pub include_frontmatter: bool,
}

impl ExportMarkdownOptions {
    pub fn markdown_default() -> Self {
        Self {
            wikilinks: false,
            include_rules: true,
            include_frontmatter: true,
        }
    }

    pub fn obsidian_default() -> Self {
        Self {
            wikilinks: true,
            include_rules: true,
            include_frontmatter: true,
        }
    }
}

#[derive(Debug, Clone)]
pub struct ObsidianVaultFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ObsidianVaultExport {
    pub files: Vec<ObsidianVaultFile>,
    pub book_count: usize,
    pub chain_count: usize,
    pub artifact_count: usize,
}

#[derive(Default)]
struct RefSection<'a> {
    marks: Vec<(&'a str, Option<&'a str>, Option<&'a str>, &'a [String], &'a Blame)>,
    notes: Vec<(&'a str, &'a [String], &'a Blame)>,
    xrefs: Vec<(&'a str, bool, &'a str, &'a Blame)>,
    reads: Vec<(&'a str, Option<&'a str>, Option<&'a str>, &'a Blame)>,
}

/// Computes a standard GitHub-Flavored Markdown (GFM) heading anchor slug.
/// Works identically across GitHub, Obsidian, VS Code, Marked, Typora, and GitLab.
pub fn gfm_slug(heading: &str) -> String {
    let mut out = String::with_capacity(heading.len());
    for ch in heading.trim().chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
        } else if ch == ' ' || ch == '-' {
            out.push('-');
        } else if ch == '_' {
            out.push('_');
        }
    }
    out
}

fn sanitize_filename(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
            out.push('-');
        } else {
            out.push(ch);
        }
    }
    let clean = out.trim().trim_matches('.').to_string();
    if clean.is_empty() {
        "Untitled".to_string()
    } else {
        clean
    }
}

fn escape_yaml_str(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn format_blame_note(
    blame: &Blame,
    header_by: Option<&str>,
    header_date: Option<&str>,
    include_date: bool,
) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let is_ai = blame.by.starts_with("ai:");
    let is_diff_author = header_by.map(|h| h != blame.by).unwrap_or(true);
    if is_ai {
        if let Some(ref vb) = blame.verified_by {
            match blame.verified_date {
                Some(ref vd) => parts.push(format!("{} · verified {} {}", blame.by, vb, vd)),
                None => parts.push(format!("{} · verified {}", blame.by, vb)),
            }
        } else {
            parts.push(format!("{} · proposed", blame.by));
        }
    } else if is_diff_author {
        parts.push(blame.by.clone());
    }
    if include_date {
        if let Some(ref d) = blame.date {
            if header_date != Some(d.as_str()) {
                parts.push(d.clone());
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" · "))
    }
}

fn format_tag_md(tag: &str, wikilinks: bool) -> String {
    if wikilinks {
        tag.to_string()
    } else {
        format!("`{tag}`")
    }
}

const ROUTE_BIBLE_BASE: &str = "https://route.bible";

/// Builds the canonical `grab-bcv` / `route.bible` resolver URL for a canonical `.leaf` ref.
/// Returns `None` for book-only refs (no chapter).
pub fn route_bible_url(canon_ref: &str) -> Option<String> {
    let p = parse_ref(canon_ref)?;
    let ch = p.chapter?;
    let book = p.book.to_ascii_lowercase();
    let ech = p.end_chapter.unwrap_or(ch);
    let path = match p.verse_start {
        None => {
            if ech != ch {
                format!("{book}.{ch}-{ech}")
            } else {
                format!("{book}.{ch}")
            }
        }
        Some(vs) => {
            let ve = p.verse_end.unwrap_or(vs);
            if ech != ch {
                format!("{book}.{ch}.{vs}-{book}.{ech}.{ve}")
            } else if ve != vs {
                format!("{book}.{ch}.{vs}-{ve}")
            } else {
                format!("{book}.{ch}.{vs}")
            }
        }
    };
    Some(format!("{ROUTE_BIBLE_BASE}/{path}"))
}

fn format_ref_link(canon_ref: &str, wikilinks: bool) -> String {
    if wikilinks {
        format!("[[{canon_ref}]]")
    } else {
        let label = human_ref_label(canon_ref);
        match route_bible_url(canon_ref) {
            Some(url) => format!("[{label}]({url})"),
            None => label,
        }
    }
}

/// Auto-links plain-text Bible references in a single Markdown line to `https://route.bible/<ref>`,
/// skipping inline code spans, existing Markdown links, Obsidian wikilinks, and URLs.
fn linkify_inline_refs_line(line: &str) -> String {
    if !line.chars().any(|c| c.is_ascii_alphabetic()) || !line.chars().any(|c| c.is_ascii_digit()) {
        return line.to_string();
    }

    // Collect protected byte ranges: `...`, [[...]], [...](...), https://...
    let bytes = line.as_bytes();
    let mut protected: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            if let Some(rel) = line[i + 1..].find('`') {
                protected.push((i, i + 1 + rel + 1));
                i = i + 1 + rel + 1;
                continue;
            }
        } else if line[i..].starts_with("[[") {
            if let Some(rel) = line[i + 2..].find("]]") {
                protected.push((i, i + 2 + rel + 2));
                i = i + 2 + rel + 2;
                continue;
            }
        } else if bytes[i] == b'[' {
            if let Some(rel_close) = line[i + 1..].find("](") {
                let after = i + 1 + rel_close + 2;
                if let Some(rel_end) = line[after..].find(')') {
                    protected.push((i, after + rel_end + 1));
                    i = after + rel_end + 1;
                    continue;
                }
            }
        } else if line[i..].starts_with("http://") || line[i..].starts_with("https://") {
            let mut end = i;
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                end += 1;
            }
            protected.push((i, end));
            i = end;
            continue;
        }
        let step = line[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        i += step;
    }

    let is_protected = |s: usize, e: usize| protected.iter().any(|&(a, b)| s < b && e > a);

    // Tokenize into words with byte spans so we can test 2..5-word Bible ref phrases cleanly
    let mut words: Vec<(usize, usize, &str)> = Vec::new();
    let mut idx = 0usize;
    while idx < bytes.len() {
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        let start = idx;
        while idx < bytes.len() && !bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if start < idx {
            words.push((start, idx, &line[start..idx]));
        }
    }

    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    let mut wi = 0usize;
    while wi < words.len() {
        let mut matched: Option<(usize, usize, String, usize)> = None;
        // Prefer longest valid match (up to 4 tokens, e.g. `Song of Solomon 2:1`, `1 Corinthians 5:13`)
        let max_len = 4.min(words.len() - wi);
        for span_len in (1..=max_len).rev() {
            let raw_start = words[wi].0;
            let raw_end = words[wi + span_len - 1].1;
            let raw_slice = &line[raw_start..raw_end];

            // Trim leading/trailing wrapper punctuation
            let lead_trim = raw_slice
                .bytes()
                .take_while(|b| matches!(b, b'(' | b'[' | b'{' | b'"' | b'\'' | b'`'))
                .count();
            let trimmed_lead = &raw_slice[lead_trim..];
            let trail_trim = trimmed_lead
                .bytes()
                .rev()
                .take_while(|b| matches!(b, b')' | b']' | b'}' | b'"' | b',' | b';' | b'.' | b'!' | b'?' | b'\'' | b'`'))
                .count();
            let s = raw_start + lead_trim;
            let e = raw_end - trail_trim;
            if s >= e || is_protected(s, e) {
                continue;
            }
            let candidate = &line[s..e];
            // Must contain both a letter and a digit (skip pure words or bare numbers)
            if !candidate.chars().any(|c| c.is_ascii_alphabetic())
                || !candidate.chars().any(|c| c.is_ascii_digit())
            {
                continue;
            }
            // Skip single-token `Book` without a dot/colon/digit-after-book (e.g. `H2617`, `G4102`)
            if span_len == 1 && !candidate.contains('.') && !candidate.contains(':') {
                continue;
            }
            // Skip actors like `ai:gemini-4-neon` or `source:tsk`
            if candidate.contains(':') && !candidate.chars().any(|c| c.is_ascii_whitespace()) && !candidate.contains('.') {
                continue;
            }
            if let Some((canon, _)) = crate::normalize_external_ref(candidate) {
                if let Some(url) = route_bible_url(&canon) {
                    matched = Some((s, e, format!("[{candidate}]({url})"), span_len));
                    break;
                }
            }
        }
        if let Some((s, e, md, span_len)) = matched {
            replacements.push((s, e, md));
            wi += span_len;
        } else {
            wi += 1;
        }
    }

    if replacements.is_empty() {
        return line.to_string();
    }
    let mut out = String::with_capacity(line.len() + replacements.len() * 32);
    let mut cursor = 0usize;
    for (s, e, md) in replacements {
        if s > cursor {
            out.push_str(&line[cursor..s]);
        }
        out.push_str(&md);
        cursor = e;
    }
    if cursor < line.len() {
        out.push_str(&line[cursor..]);
    }
    out
}

/// Converts legacy route.bible outline dashes (`-- text`, `--- text`) into standard
/// indented Markdown nested bullets (`  - text`, `    - text`), auto-links inline
/// Bible references to `https://route.bible/<ref>`, and leaves fenced code blocks untouched.
fn normalize_note_markdown(text: &str) -> String {
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            out_lines.push(line.trim_end().to_string());
            continue;
        }
        if in_fence {
            out_lines.push(line.trim_end().to_string());
            continue;
        }
        let normalized = if !line.starts_with(' ') && !line.starts_with('\t') {
            let dash_count = line.bytes().take_while(|&b| b == b'-').count();
            if dash_count >= 2 && dash_count <= 6 {
                let rest = &line[dash_count..];
                if let Some(item) = rest.strip_prefix(' ') {
                    let indent = "  ".repeat(dash_count - 1);
                    format!("{indent}- {item}")
                } else {
                    line.trim_end().to_string()
                }
            } else {
                line.trim_end().to_string()
            }
        } else {
            line.trim_end().to_string()
        };
        out_lines.push(linkify_inline_refs_line(&normalized));
    }
    out_lines.join("\n")
}

fn collect_sections<'a>(doc: &'a ParsedDocument) -> BTreeMap<String, RefSection<'a>> {
    let mut map: BTreeMap<String, RefSection<'a>> = BTreeMap::new();
    for a in &doc.artifacts {
        match a {
            Artifact::Mark {
                ref_str,
                style,
                quote,
                tr,
                tags,
                blame,
                ..
            } => {
                map.entry(ref_str.clone()).or_default().marks.push((
                    style.as_str(),
                    quote.as_deref(),
                    tr.as_deref(),
                    tags.as_slice(),
                    blame,
                ));
            }
            Artifact::Note {
                ref_str,
                text,
                tags,
                blame,
                ..
            } => {
                map.entry(ref_str.clone()).or_default().notes.push((
                    text.as_str(),
                    tags.as_slice(),
                    blame,
                ));
            }
            Artifact::Xref {
                from,
                to,
                bidirectional,
                rel,
                blame,
                from_chain,
                ..
            } => {
                if *from_chain {
                    continue;
                }
                map.entry(from.clone()).or_default().xrefs.push((
                    to.as_str(),
                    *bidirectional,
                    rel.as_str(),
                    blame,
                ));
            }
            Artifact::Read {
                ref_str,
                date,
                plan,
                tr,
                blame,
                ..
            } => {
                map.entry(ref_str.clone()).or_default().reads.push((
                    date.as_str(),
                    plan.as_deref(),
                    tr.as_deref(),
                    blame,
                ));
            }
        }
    }
    map
}

fn group_refs_by_book(
    sections: &BTreeMap<String, RefSection<'_>>,
) -> BTreeMap<usize, (String, String, Vec<String>)> {
    let mut by_book: BTreeMap<usize, (String, String, Vec<String>)> = BTreeMap::new();
    for ref_key in sections.keys() {
        let book_code = parse_ref(ref_key)
            .map(|p| p.book)
            .unwrap_or_else(|| ref_key.split('.').next().unwrap_or("MISC").to_string());
        let (order, book_name) = lookup_book(&book_code)
            .map(|b| (b.order, b.name.to_string()))
            .unwrap_or((999, book_code.clone()));
        by_book
            .entry(order)
            .or_insert_with(|| (book_code, book_name, Vec::new()))
            .2
            .push(ref_key.clone());
    }
    for (_, (_, _, refs)) in &mut by_book {
        refs.sort_by(|a, b| compare_canonical_ref(a, b));
    }
    by_book
}

fn render_ref_section(
    out: &mut String,
    ref_key: &str,
    sec: &RefSection<'_>,
    header_by: Option<&str>,
    header_date: Option<&str>,
    wikilinks: bool,
    heading_level: usize,
) {
    let heading = human_ref_label(ref_key);
    for _ in 0..heading_level.clamp(2, 6) {
        out.push('#');
    }
    out.push(' ');
    match route_bible_url(ref_key) {
        Some(url) => out.push_str(&format!("[{heading}]({url})")),
        None => out.push_str(&heading),
    }
    out.push_str("\n\n");

    // 1. Highlights / marks (using standard `==highlight==` Markdown with color noted)
    for (style, quote, tr, tags, blame) in &sec.marks {
        let mut meta_parts: Vec<String> = Vec::new();
        if let Some(t) = tr {
            meta_parts.push(t.to_string());
        }
        if !tags.is_empty() {
            let formatted_tags: Vec<String> = tags
                .iter()
                .map(|t| format_tag_md(t, wikilinks))
                .collect();
            meta_parts.push(formatted_tags.join(" "));
        }
        if let Some(bn) = format_blame_note(blame, header_by, header_date, true) {
            meta_parts.push(bn);
        }

        if let Some(q) = quote {
            out.push_str(&format!("> =={q}==\n"));
            if meta_parts.is_empty() {
                out.push_str(&format!("> — *Highlight: {style}*\n\n"));
            } else {
                out.push_str(&format!(
                    "> — *Highlight: {style} · {}*\n\n",
                    meta_parts.join(" · ")
                ));
            }
        } else if meta_parts.is_empty() {
            out.push_str(&format!("- ==Highlight== *({style})*\n\n"));
        } else {
            out.push_str(&format!(
                "- ==Highlight== *({style} · {})*\n\n",
                meta_parts.join(" · ")
            ));
        }
    }

    // 2. Margin notes
    for (idx, (text, tags, blame)) in sec.notes.iter().enumerate() {
        if idx > 0 {
            out.push_str("---\n\n");
        }
        let body = normalize_note_markdown(text);
        out.push_str(&body);
        out.push_str("\n\n");

        let mut footer_parts: Vec<String> = Vec::new();
        if !tags.is_empty() {
            let missing_tags: Vec<String> = tags
                .iter()
                .filter(|t| !text.contains(t.as_str()))
                .map(|t| format_tag_md(t, wikilinks))
                .collect();
            if !missing_tags.is_empty() {
                footer_parts.push(missing_tags.join(" "));
            }
        }
        if let Some(bn) = format_blame_note(blame, header_by, header_date, true) {
            footer_parts.push(format!("*({bn})*"));
        }
        if !footer_parts.is_empty() {
            out.push_str(&footer_parts.join(" · "));
            out.push_str("\n\n");
        }
    }

    // 3. Cross-references (grouped by arrow + rel + blame + verification + date)
    let mut xref_groups: Vec<(String, bool, &str, Vec<&str>, &Blame)> = Vec::new();
    for (to, bidir, rel, blame) in &sec.xrefs {
        let gk = format!(
            "{}|{}|{}|{}|{}|{}",
            if *bidir { "<->" } else { "->" },
            rel,
            blame.by,
            blame.verified_by.as_deref().unwrap_or(""),
            blame.verified_date.as_deref().unwrap_or(""),
            blame.date.as_deref().unwrap_or("")
        );
        if let Some(g) = xref_groups.iter_mut().find(|x| x.0 == gk) {
            if !g.3.contains(to) {
                g.3.push(to);
            }
        } else {
            xref_groups.push((gk, *bidir, *rel, vec![*to], *blame));
        }
    }
    if !xref_groups.is_empty() {
        let format_group = |bidir: bool, rel: &str, targets: &[&str], blame: &Blame| -> String {
            let arrow = if bidir { "↔" } else { "→" };
            let links: Vec<String> = targets
                .iter()
                .map(|t| format_ref_link(t, wikilinks))
                .collect();
            let mut details = Vec::new();
            if rel != "see" {
                details.push(rel.to_string());
            }
            if let Some(bn) = format_blame_note(blame, header_by, header_date, true) {
                details.push(bn);
            }
            if details.is_empty() {
                format!("{arrow} {}", links.join(", "))
            } else {
                format!("{arrow} {} *({})*", links.join(", "), details.join(" · "))
            }
        };

        if xref_groups.len() == 1 {
            let (_, bidir, rel, targets, blame) = &xref_groups[0];
            out.push_str(&format!(
                "- **Cross-references:** {}\n\n",
                format_group(*bidir, rel, targets, blame)
            ));
        } else {
            out.push_str("- **Cross-references:**\n");
            for (_, bidir, rel, targets, blame) in &xref_groups {
                out.push_str(&format!(
                    "  - {}\n",
                    format_group(*bidir, rel, targets, blame)
                ));
            }
            out.push('\n');
        }
    }

    // 4. Reading log entries (grouped by plan + tr + blame)
    let mut read_groups: Vec<(String, Vec<&str>, Option<&str>, Option<&str>, &Blame)> = Vec::new();
    for (dt, plan, tr, blame) in &sec.reads {
        let gk = format!(
            "{}|{}|{}",
            plan.unwrap_or(""),
            tr.unwrap_or(""),
            blame.by
        );
        if let Some(g) = read_groups.iter_mut().find(|x| x.0 == gk) {
            if !g.1.contains(dt) {
                g.1.push(dt);
            }
        } else {
            read_groups.push((gk, vec![*dt], *plan, *tr, *blame));
        }
    }
    if !read_groups.is_empty() {
        let format_read = |dates: &mut Vec<&str>,
                           plan: Option<&str>,
                           tr: Option<&str>,
                           blame: &Blame|
         -> String {
            dates.sort();
            let mut details = Vec::new();
            if let Some(p) = plan {
                details.push(format!("plan \"{p}\""));
            }
            if let Some(t) = tr {
                details.push(t.to_string());
            }
            if let Some(bn) = format_blame_note(blame, header_by, header_date, false) {
                details.push(bn);
            }
            if details.is_empty() {
                dates.join(", ")
            } else {
                format!("{} *({})*", dates.join(", "), details.join(" · "))
            }
        };

        if read_groups.len() == 1 {
            let (_, mut dates, plan, tr, blame) = read_groups.remove(0);
            out.push_str(&format!(
                "- **Read:** {}\n\n",
                format_read(&mut dates, plan, tr, blame)
            ));
        } else {
            out.push_str("- **Read:**\n");
            for (_, mut dates, plan, tr, blame) in read_groups {
                out.push_str(&format!(
                    "  - {}\n",
                    format_read(&mut dates, plan, tr, blame)
                ));
            }
            out.push('\n');
        }
    }
}

fn collect_all_tags(doc: &ParsedDocument) -> Vec<String> {
    let mut set = BTreeSet::new();
    for a in &doc.artifacts {
        match a {
            Artifact::Mark { tags, .. } | Artifact::Note { tags, .. } => {
                for t in tags {
                    set.insert(t.trim_start_matches('#').to_string());
                }
            }
            _ => {}
        }
    }
    set.into_iter().collect()
}

fn render_chain_block(
    out: &mut String,
    c: &ChainDef,
    header_by: Option<&str>,
    header_date: Option<&str>,
    wikilinks: bool,
) {
    out.push_str(&format!("### {}\n\n", c.name));
    let hops: Vec<String> = c
        .refs
        .iter()
        .map(|r| format_ref_link(r, wikilinks))
        .collect();
    let mut details = Vec::new();
    if c.rel != "see" {
        details.push(c.rel.clone());
    }
    if let Some(bn) = format_blame_note(&c.blame, header_by, header_date, true) {
        details.push(bn);
    }
    if details.is_empty() {
        out.push_str(&format!("{}\n\n", hops.join(" → ")));
    } else {
        out.push_str(&format!(
            "{} *({})*\n\n",
            hops.join(" → "),
            details.join(" · ")
        ));
    }
}

fn render_rule_block(
    out: &mut String,
    r: &RuleDef,
    header_by: Option<&str>,
    header_date: Option<&str>,
    wikilinks: bool,
) {
    out.push_str(&format!("- **{}**", r.name));
    if let Some(bn) = format_blame_note(&r.blame, header_by, header_date, true) {
        out.push_str(&format!(" *({bn})*"));
    }
    out.push_str(&format!(": `where {}`", r.where_expr));
    if let Some(ref st) = r.style {
        out.push_str(&format!(" → mark `{st}`"));
        if !r.tags.is_empty() {
            let formatted: Vec<String> = r
                .tags
                .iter()
                .map(|t| format_tag_md(t, wikilinks))
                .collect();
            out.push_str(&format!(" {}", formatted.join(" ")));
        }
    }
    if !r.apply_tags.is_empty() {
        let formatted: Vec<String> = r
            .apply_tags
            .iter()
            .map(|t| format_tag_md(t, wikilinks))
            .collect();
        out.push_str(&format!(" → tag {}", formatted.join(" ")));
    }
    out.push('\n');
}

/// Exports a `.leaf` document into one clean, human-readable Markdown file
/// with Book hierarchy, a linked GFM Table of Contents, optional YAML frontmatter,
/// and lossless semantic round-trip support back into `.leaf`.
pub fn export_to_markdown(source: &str, opts: &ExportMarkdownOptions) -> String {
    let doc = parse_document(source);
    let sections = collect_sections(&doc);
    let by_book = group_refs_by_book(&sections);
    let total_passages: usize = by_book.values().map(|(_, _, refs)| refs.len()).sum();
    let has_rules = opts.include_rules && !doc.rules.is_empty();
    let title = doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Bible Study".to_string());

    let mut out = String::with_capacity(source.len() + 1024);
    if opts.include_frontmatter {
        out.push_str("---\n");
        out.push_str(&format!("title: \"{}\"\n", escape_yaml_str(&title)));
        if let Some(ref by) = doc.header.by {
            out.push_str(&format!("by: {by}\n"));
        }
        out.push_str(&format!("v11n: {}\n", doc.header.v11n));
        if let Some(ref date) = doc.header.date {
            out.push_str(&format!("date: {date}\n"));
        }
        out.push_str("---\n\n");
    }

    out.push_str(&format!("# {title}\n\n"));

    // Concise summary strip
    let mut stats: Vec<String> = Vec::new();
    if !by_book.is_empty() {
        let noun = if by_book.len() == 1 { "book" } else { "books" };
        stats.push(format!("{} {noun}", by_book.len()));
    }
    if total_passages > 0 {
        let noun = if total_passages == 1 {
            "passage"
        } else {
            "passages"
        };
        stats.push(format!("{total_passages} {noun}"));
    }
    if !doc.chains.is_empty() {
        let noun = if doc.chains.len() == 1 {
            "chain"
        } else {
            "chains"
        };
        stats.push(format!("{} {noun}", doc.chains.len()));
    }
    if has_rules {
        let noun = if doc.rules.len() == 1 {
            "rule"
        } else {
            "rules"
        };
        stats.push(format!("{} {noun}", doc.rules.len()));
    }
    // Scale-aware collapsible, muted Table of Contents:
    // - Standard Markdown: `<details><summary><em>...</em></summary>` with muted `>` blockquote links
    // - Obsidian mode (`wikilinks`): native folded callout `> [!summary]- ...`
    let show_toc = total_passages >= 2 || by_book.len() >= 2 || !doc.chains.is_empty() || has_rules;
    if show_toc {
        let summary_label = if stats.is_empty() {
            "Contents".to_string()
        } else {
            format!("Contents · {}", stats.join(" · "))
        };
        let inline_passages = total_passages <= 20;
        let mut toc_lines: Vec<String> = Vec::new();
        for (_, (_, book_name, refs)) in &by_book {
            let slug = gfm_slug(book_name);
            toc_lines.push(format!("- [{book_name}](#{slug}) *({})*", refs.len()));
            if inline_passages {
                for r in refs {
                    let label = human_ref_label(r);
                    let rslug = gfm_slug(&label);
                    toc_lines.push(format!("  - [{label}](#{rslug})"));
                }
            }
        }
        if !doc.chains.is_empty() {
            toc_lines.push(format!("- [Chains](#chains) *({})*", doc.chains.len()));
        }
        if has_rules {
            toc_lines.push(format!("- [Rules](#rules) *({})*", doc.rules.len()));
        }

        if opts.wikilinks {
            out.push_str(&format!("> [!summary]- {summary_label}\n"));
            for line in &toc_lines {
                out.push_str(&format!("> {line}\n"));
            }
            out.push('\n');
        } else {
            out.push_str("<details>\n");
            out.push_str(&format!("<summary><em>{summary_label}</em></summary>\n\n"));
            for line in &toc_lines {
                out.push_str(&format!("> {line}\n"));
            }
            out.push_str("\n</details>\n\n");
        }
    } else if !stats.is_empty() {
        out.push_str(&format!("*{}*\n\n", stats.join(" · ")));
    }

    // Book-grouped passage sections
    for (_, (_, book_name, refs)) in &by_book {
        out.push_str(&format!("## {book_name}\n\n"));
        for r in refs {
            if let Some(sec) = sections.get(r) {
                render_ref_section(
                    &mut out,
                    r,
                    sec,
                    doc.header.by.as_deref(),
                    doc.header.date.as_deref(),
                    opts.wikilinks,
                    3,
                );
            }
        }
    }

    if !doc.chains.is_empty() || has_rules {
        if !by_book.is_empty() {
            out.push_str("---\n\n");
        }
    }

    if !doc.chains.is_empty() {
        out.push_str("## Chains\n\n");
        for c in &doc.chains {
            render_chain_block(
                &mut out,
                c,
                doc.header.by.as_deref(),
                doc.header.date.as_deref(),
                opts.wikilinks,
            );
        }
    }

    if has_rules {
        out.push_str("## Rules\n\n");
        for r in &doc.rules {
            render_rule_block(
                &mut out,
                r,
                doc.header.by.as_deref(),
                doc.header.date.as_deref(),
                opts.wikilinks,
            );
        }
        out.push('\n');
    }

    let trimmed = out.trim_end();
    format!("{trimmed}\n")
}

/// Exports a `.leaf` document into an idiomatic Obsidian vault directory layout:
/// - `Index.md` (Map of Content linking every annotated book and chain)
/// - `Books/<Book Name>.md` (one clean note per book with YAML frontmatter, ToC & `[[wikilinks]]`)
/// - `Chains/<Chain Name>.md` (one note per thematic chain)
pub fn export_to_obsidian_vault(
    source: &str,
    opts: &ExportMarkdownOptions,
) -> ObsidianVaultExport {
    let doc = parse_document(source);
    let sections = collect_sections(&doc);
    let by_book = group_refs_by_book(&sections);
    let title = doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Bible Study".to_string());

    let mut files: Vec<ObsidianVaultFile> = Vec::new();

    // 1. Per-book notes under Books/<Book>.md
    let mut book_links: Vec<(String, String, usize)> = Vec::new();
    for (_, (book_code, book_name, refs)) in &by_book {
        let mut book_tags = BTreeSet::new();
        let mut count = 0usize;
        for r in refs.iter() {
            if let Some(sec) = sections.get(r) {
                count += sec.marks.len() + sec.notes.len() + sec.xrefs.len() + sec.reads.len();
                for (_, _, _, tags, _) in &sec.marks {
                    for t in *tags {
                        book_tags.insert(t.trim_start_matches('#').to_string());
                    }
                }
                for (_, tags, _) in &sec.notes {
                    for t in *tags {
                        book_tags.insert(t.trim_start_matches('#').to_string());
                    }
                }
            }
        }

        let file_stem = sanitize_filename(book_name);
        let rel_path = format!("Books/{file_stem}.md");
        book_links.push((format!("Books/{file_stem}"), book_name.clone(), count));

        let mut md = String::new();
        if opts.include_frontmatter {
            md.push_str("---\n");
            md.push_str(&format!("title: \"{}\"\n", escape_yaml_str(book_name)));
            md.push_str(&format!("aliases: [\"{book_code}\"]\n"));
            md.push_str(&format!("interleaf-book: {book_code}\n"));
            if let Some(ref by) = doc.header.by {
                md.push_str(&format!("by: {by}\n"));
            }
            if !book_tags.is_empty() {
                let tag_list: Vec<String> = book_tags.into_iter().collect();
                md.push_str(&format!("tags: [{}]\n", tag_list.join(", ")));
            }
            md.push_str("interleaf-generated: true\n");
            md.push_str("---\n\n");
        }
        md.push_str(&format!("# {book_name}\n\n"));
        if refs.len() >= 3 && refs.len() <= 40 {
            md.push_str(&format!("> [!summary]- Contents · {} passages\n", refs.len()));
            for r in refs.iter() {
                let label = human_ref_label(r);
                let slug = gfm_slug(&label);
                md.push_str(&format!("> - [{label}](#{slug})\n"));
            }
            md.push('\n');
        }
        for r in refs.iter() {
            if let Some(sec) = sections.get(r) {
                render_ref_section(
                    &mut md,
                    r,
                    sec,
                    doc.header.by.as_deref(),
                    doc.header.date.as_deref(),
                    true,
                    2,
                );
            }
        }
        files.push(ObsidianVaultFile {
            path: rel_path,
            content: format!("{}\n", md.trim_end()),
        });
    }

    // 2. Per-chain notes under Chains/<Chain>.md
    let mut chain_links: Vec<(String, String, usize)> = Vec::new();
    for c in &doc.chains {
        let stem = sanitize_filename(&c.name);
        let rel_path = format!("Chains/{stem}.md");
        chain_links.push((format!("Chains/{stem}"), c.name.clone(), c.refs.len()));

        let mut md = String::new();
        if opts.include_frontmatter {
            md.push_str("---\n");
            md.push_str(&format!("title: \"{}\"\n", escape_yaml_str(&c.name)));
            md.push_str(&format!("rel: {}\n", c.rel));
            md.push_str(&format!("by: {}\n", c.blame.by));
            md.push_str("interleaf-generated: true\n");
            md.push_str("---\n\n");
        }
        md.push_str(&format!("# {}\n\n", c.name));
        if let Some(bn) = format_blame_note(&c.blame, doc.header.by.as_deref(), doc.header.date.as_deref(), true) {
            md.push_str(&format!("*Provenance: {bn}*\n\n"));
        }
        for (idx, r) in c.refs.iter().enumerate() {
            let label = human_ref_label(r);
            md.push_str(&format!("{}. [[{r}|{label}]]\n", idx + 1));
        }
        files.push(ObsidianVaultFile {
            path: rel_path,
            content: format!("{}\n", md.trim_end()),
        });
    }

    // 3. Index.md Map of Content
    let all_tags = collect_all_tags(&doc);
    let mut idx_md = String::new();
    if opts.include_frontmatter {
        idx_md.push_str("---\n");
        idx_md.push_str(&format!("title: \"{}\"\n", escape_yaml_str(&title)));
        if let Some(ref by) = doc.header.by {
            idx_md.push_str(&format!("by: {by}\n"));
        }
        idx_md.push_str(&format!("v11n: {}\n", doc.header.v11n));
        if let Some(ref date) = doc.header.date {
            idx_md.push_str(&format!("date: {date}\n"));
        }
        if !all_tags.is_empty() {
            idx_md.push_str(&format!("tags: [{}]\n", all_tags.join(", ")));
        }
        idx_md.push_str("interleaf-generated: true\n");
        idx_md.push_str("---\n\n");
    }
    idx_md.push_str(&format!("# {title}\n\n"));
    idx_md.push_str(&format!(
        "Canonical source: `study.leaf` · {} books · {} chains · {} artifacts.\n\n",
        book_links.len(),
        chain_links.len(),
        doc.artifacts.len()
    ));

    if !book_links.is_empty() {
        idx_md.push_str("## Books\n\n");
        for (target, name, count) in &book_links {
            let noun = if *count == 1 { "entry" } else { "entries" };
            idx_md.push_str(&format!("- [[{target}|{name}]] ({count} {noun})\n"));
        }
        idx_md.push('\n');
    }

    if !chain_links.is_empty() {
        idx_md.push_str("## Chains\n\n");
        for (target, name, hops) in &chain_links {
            idx_md.push_str(&format!("- [[{target}|{name}]] ({hops} passages)\n"));
        }
        idx_md.push('\n');
    }

    if opts.include_rules && !doc.rules.is_empty() {
        idx_md.push_str("## Rules\n\n");
        for r in &doc.rules {
            render_rule_block(
                &mut idx_md,
                r,
                doc.header.by.as_deref(),
                doc.header.date.as_deref(),
                true,
            );
        }
        idx_md.push('\n');
    }

    files.insert(
        0,
        ObsidianVaultFile {
            path: "Index.md".to_string(),
            content: format!("{}\n", idx_md.trim_end()),
        },
    );

    ObsidianVaultExport {
        files,
        book_count: book_links.len(),
        chain_count: chain_links.len(),
        artifact_count: doc.artifacts.len(),
    }
}
