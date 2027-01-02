use interleaf_core::{
    compare_canonical_ref, format_document, human_ref_label, lookup_book, parse_document,
    parse_ref, serialize_document, Artifact, Blame, ChainDef, DraftDef, ParsedDocument, RuleDef,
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
    reads: Vec<(&'a str, Option<&'a str>, Option<&'a str>, &'a [String], &'a Blame)>,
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
                tags,
                blame,
                ..
            } => {
                map.entry(ref_str.clone()).or_default().reads.push((
                    date.as_str(),
                    plan.as_deref(),
                    tr.as_deref(),
                    tags.as_slice(),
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

    // 4. Reading log entries (grouped by plan + tr + tags + blame)
    let mut read_groups: Vec<(String, Vec<&str>, Option<&str>, Option<&str>, Vec<String>, &Blame)> = Vec::new();
    for (dt, plan, tr, tags, blame) in &sec.reads {
        let mut sorted_tags: Vec<String> = tags.iter().cloned().collect();
        sorted_tags.sort();
        sorted_tags.dedup();
        let gk = format!(
            "{}|{}|{}|{}",
            plan.unwrap_or(""),
            tr.unwrap_or(""),
            sorted_tags.join(" "),
            blame.by
        );
        if let Some(g) = read_groups.iter_mut().find(|x| x.0 == gk) {
            if !g.1.contains(dt) {
                g.1.push(dt);
            }
        } else {
            read_groups.push((gk, vec![*dt], *plan, *tr, sorted_tags, *blame));
        }
    }
    if !read_groups.is_empty() {
        let format_read = |dates: &mut Vec<&str>,
                           plan: Option<&str>,
                           tr: Option<&str>,
                           tags: &[String],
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
            if !tags.is_empty() {
                let formatted_tags: Vec<String> = tags
                    .iter()
                    .map(|t| format_tag_md(t, wikilinks))
                    .collect();
                details.push(formatted_tags.join(" "));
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
            let (_, mut dates, plan, tr, tags, blame) = read_groups.remove(0);
            out.push_str(&format!(
                "- **Read:** {}\n\n",
                format_read(&mut dates, plan, tr, &tags, blame)
            ));
        } else {
            out.push_str("- **Read:**\n");
            for (_, mut dates, plan, tr, tags, blame) in read_groups {
                out.push_str(&format!(
                    "  - {}\n",
                    format_read(&mut dates, plan, tr, &tags, blame)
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
            Artifact::Mark { tags, .. }
            | Artifact::Note { tags, .. }
            | Artifact::Read { tags, .. } => {
                for t in tags {
                    set.insert(t.trim_start_matches('#').to_string());
                }
            }
            _ => {}
        }
    }
    for d in &doc.drafts {
        for t in &d.tags {
            set.insert(t.trim_start_matches('#').to_string());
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

fn render_draft_block(
    out: &mut String,
    d: &DraftDef,
    wikilinks: bool,
) {
    let mut header_parts: Vec<String> = Vec::new();
    if let Some(ref anchor) = d.owner_ref.as_ref().or(d.hint.as_ref()) {
        header_parts.push(format_ref_link(anchor, wikilinks));
    }
    if !d.tags.is_empty() {
        let formatted: Vec<String> = d
            .tags
            .iter()
            .map(|t| format_tag_md(t, wikilinks))
            .collect();
        header_parts.push(formatted.join(" "));
    }
    if !header_parts.is_empty() {
        out.push_str(&format!("### {}\n\n", header_parts.join(" · ")));
    }
    let body = normalize_note_markdown(&d.text);
    out.push_str(&body);
    out.push_str("\n\n");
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
    if !doc.drafts.is_empty() {
        let noun = if doc.drafts.len() == 1 {
            "draft"
        } else {
            "drafts"
        };
        stats.push(format!("{} {noun}", doc.drafts.len()));
    }
    // Scale-aware collapsible, muted Table of Contents:
    // - Standard Markdown: `<details><summary><em>...</em></summary>` with muted `>` blockquote links
    // - Obsidian mode (`wikilinks`): native folded callout `> [!summary]- ...`
    let show_toc =
        total_passages >= 2 || by_book.len() >= 2 || !doc.chains.is_empty() || has_rules || !doc.drafts.is_empty();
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
        if !doc.drafts.is_empty() {
            toc_lines.push(format!("- [Open Drafts](#open-drafts) *({})*", doc.drafts.len()));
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

    if !doc.chains.is_empty() || has_rules || !doc.drafts.is_empty() {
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

    if !doc.drafts.is_empty() {
        out.push_str("## Open Drafts\n\n");
        for (idx, d) in doc.drafts.iter().enumerate() {
            if idx > 0 {
                out.push_str("---\n\n");
            }
            render_draft_block(&mut out, d, opts.wikilinks);
        }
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
                for (_, _, _, tags, _) in &sec.reads {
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

    if !doc.drafts.is_empty() {
        let mut dmd = String::new();
        if opts.include_frontmatter {
            dmd.push_str("---\n");
            dmd.push_str("title: \"Open Drafts\"\n");
            if let Some(ref by) = doc.header.by {
                dmd.push_str(&format!("by: {by}\n"));
            }
            dmd.push_str("interleaf-generated: true\n");
            dmd.push_str("---\n\n");
        }
        dmd.push_str("# Open Drafts\n\n");
        for (idx, d) in doc.drafts.iter().enumerate() {
            if idx > 0 {
                dmd.push_str("---\n\n");
            }
            render_draft_block(&mut dmd, d, true);
        }
        files.push(ObsidianVaultFile {
            path: "Drafts.md".to_string(),
            content: format!("{}\n", dmd.trim_end()),
        });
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

    if !doc.drafts.is_empty() {
        let noun = if doc.drafts.len() == 1 { "draft" } else { "drafts" };
        idx_md.push_str("## Open Drafts\n\n");
        idx_md.push_str(&format!("- [[Drafts|Open Drafts]] ({} {noun})\n\n", doc.drafts.len()));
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

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 16);
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn resolve_html_ref_href(
    canon_ref: &str,
    local_anchors: &BTreeMap<String, String>,
) -> Option<String> {
    if let Some(anchor) = local_anchors.get(canon_ref) {
        return Some(anchor.clone());
    }
    route_bible_url(canon_ref)
}

fn render_inline_html(raw: &str, local_anchors: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(raw.len() + 32);
    let mut rest = raw;
    while let Some(open) = rest.find("[[") {
        out.push_str(&escape_html(&rest[..open]));
        let after = &rest[open + 2..];
        if let Some(close) = after.find("]]") {
            let inner = after[..close].trim();
            if let Some((canon, _)) = crate::normalize_external_ref(inner) {
                let label = human_ref_label(&canon);
                if let Some(url) = resolve_html_ref_href(&canon, local_anchors) {
                    out.push_str(&format!(
                        "<a class=\"ref-link\" href=\"{}\">{}</a>",
                        escape_html(&url),
                        escape_html(&label)
                    ));
                } else {
                    out.push_str(&escape_html(&label));
                }
            } else {
                out.push_str(&escape_html(&rest[open..open + 2 + close + 2]));
            }
            rest = &after[close + 2..];
        } else {
            out.push_str(&escape_html(&rest[open..]));
            return out;
        }
    }
    out.push_str(&escape_html(rest));
    out
}

fn render_note_body_html(
    out: &mut String,
    text: &str,
    local_anchors: &BTreeMap<String, String>,
) {
    let mut in_list = false;
    let mut para_buf: Vec<String> = Vec::new();

    let flush_para = |buf: &mut Vec<String>, dst: &mut String| {
        if buf.is_empty() {
            return;
        }
        dst.push_str("<p>");
        for (i, line) in buf.iter().enumerate() {
            if i > 0 {
                dst.push_str("<br>");
            }
            dst.push_str(&render_inline_html(line, local_anchors));
        }
        dst.push_str("</p>\n");
        buf.clear();
    };

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            flush_para(&mut para_buf, out);
            if in_list {
                out.push_str("</ul>\n");
                in_list = false;
            }
            continue;
        }

        // Handle `- item`, `* item`, and legacy `-- item` / `--- item` outline bullets
        let bullet_text: Option<&str> = if let Some(b) = trimmed.strip_prefix("- ").or_else(|| trimmed.strip_prefix("* ")) {
            Some(b.trim())
        } else {
            let dashes = trimmed.bytes().take_while(|&b| b == b'-').count();
            if (2..=6).contains(&dashes) {
                trimmed[dashes..].strip_prefix(' ').map(str::trim)
            } else {
                None
            }
        };

        if let Some(item) = bullet_text {
            flush_para(&mut para_buf, out);
            if !in_list {
                out.push_str("<ul class=\"note-list\">\n");
                in_list = true;
            }
            out.push_str(&format!("<li>{}</li>\n", render_inline_html(item, local_anchors)));
        } else {
            if in_list {
                out.push_str("</ul>\n");
                in_list = false;
            }
            para_buf.push(trimmed.to_string());
        }
    }
    flush_para(&mut para_buf, out);
    if in_list {
        out.push_str("</ul>\n");
    }
}

fn render_provenance_badge_html(
    blame: &Blame,
    header_by: Option<&str>,
    header_date: Option<&str>,
    include_date: bool,
) -> Option<String> {
    let label = format_blame_note(blame, header_by, header_date, include_date)?;
    let cls = if blame.by.starts_with("ai:") {
        if blame.verified_by.is_some() {
            "prov prov-verified"
        } else {
            "prov prov-ai"
        }
    } else {
        "prov"
    };
    Some(format!("<span class=\"{cls}\">{}</span>", escape_html(&label)))
}

fn style_class_safe(style: &str) -> &'static str {
    match style {
        "gold" => "gold",
        "blue" => "blue",
        "green" => "green",
        "pink" => "pink",
        "purple" => "purple",
        "orange" => "orange",
        "underline" => "underline",
        _ => "gold",
    }
}

/// Exports a `.leaf` document into a single self-contained, zero-dependency HTML5 file
/// with book typography, `@media print` rules for saving as PDF or printing and binding,
/// local `#passage` anchor resolution for intra-study links, and an embedded print-hidden
/// canonical `.leaf` source block for 100% lossless round-trip re-import.
pub fn export_to_html(source: &str, include_rules: bool) -> String {
    let mut doc = parse_document(source);
    let sections = collect_sections(&doc);
    let by_book = group_refs_by_book(&sections);
    let local_anchors: BTreeMap<String, String> = sections
        .keys()
        .map(|r| (r.clone(), format!("#{}", gfm_slug(&human_ref_label(r)))))
        .collect();
    let total_passages: usize = by_book.values().map(|(_, _, refs)| refs.len()).sum();
    let has_rules = include_rules && !doc.rules.is_empty();
    let title = doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Bible Study".to_string());

    let mut meta_parts: Vec<String> = Vec::new();
    if let Some(ref by) = doc.header.by {
        meta_parts.push(by.clone());
    }
    meta_parts.push(format!("v11n {}", doc.header.v11n));
    if let Some(ref date) = doc.header.date {
        meta_parts.push(date.clone());
    }
    if !by_book.is_empty() {
        meta_parts.push(format!(
            "{} {}",
            by_book.len(),
            if by_book.len() == 1 { "book" } else { "books" }
        ));
    }
    if total_passages > 0 {
        meta_parts.push(format!(
            "{total_passages} {}",
            if total_passages == 1 { "passage" } else { "passages" }
        ));
    }
    if !doc.chains.is_empty() {
        meta_parts.push(format!(
            "{} {}",
            doc.chains.len(),
            if doc.chains.len() == 1 { "chain" } else { "chains" }
        ));
    }
    if has_rules {
        meta_parts.push(format!(
            "{} {}",
            doc.rules.len(),
            if doc.rules.len() == 1 { "rule" } else { "rules" }
        ));
    }

    let mut out = String::with_capacity(source.len() * 2 + 4096);
    out.push_str("<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n");
    out.push_str("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n");
    out.push_str("<meta name=\"generator\" content=\"Interleaf (.leaf)\">\n");
    out.push_str("<link rel=\"icon\" type=\"image/svg+xml\" href=\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100' fill='none'%3E%3Crect width='100' height='100' rx='22' fill='%23F8F6E7'/%3E%3Cg transform='translate(-0.34 0.15) rotate(14 50 50)'%3E%3Cpath d='M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z' fill='%231B1A18'/%3E%3Cdefs%3E%3CclipPath id='il-exp-nib'%3E%3Cpath d='M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z'/%3E%3C/clipPath%3E%3C/defs%3E%3Cg clip-path='url(%23il-exp-nib)'%3E%3Cpolygon points='15,20 50,20 50,69 15,63.5' fill='%23C33D29'/%3E%3Cpolygon points='50,20 85,20 85,63.5 50,69' fill='%23942818'/%3E%3Cpolygon points='15,63.5 50,69 85,63.5 50,92' fill='%23C9A24E'/%3E%3Cpolyline points='20,63.5 50,69 80,63.5' fill='none' stroke='%23F8F6E7' stroke-width='3'/%3E%3Cg transform='translate(50 46.5) scale(0.75) translate(-50 -46.5)'%3E%3Cpath d='M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z' fill='%23F8F6E7'/%3E%3C/g%3E%3Cpolygon points='48.40,53.63 51.60,53.63 51.00,90 49.00,90' fill='%23F8F6E7'/%3E%3C/g%3E%3C/g%3E%3Crect x='0.75' y='0.75' width='98.5' height='98.5' rx='21.25' fill='none' stroke='rgba(26,26,26,0.12)' stroke-width='1.5'/%3E%3C/svg%3E\">\n");
    out.push_str(&format!("<title>{}</title>\n", escape_html(&title)));
    out.push_str(
        "<style>\n\
:root{--bg:#faf8f1;--subtle:#f2ede2;--ink:#1a1a1a;--soft:#5c5851;--rule:rgba(26,26,26,.14);--accent:#c33d29;--accent-ink:#9d2b1b;--ai:#683ea1;--ai-soft:rgba(104,62,161,.1);--ok:#1d6840;--ok-soft:rgba(29,104,64,.1);--hl-gold:rgba(195,140,41,.22);--hl-blue:rgba(84,148,224,.24);--hl-green:rgba(56,142,92,.22);--hl-pink:rgba(209,88,128,.22);--hl-purple:rgba(130,88,196,.22);--hl-orange:rgba(214,118,52,.22);}\n\
*{box-sizing:border-box;}\n\
html{background:var(--bg);color:var(--ink);font-family:\"Newsreader\",\"Literata\",\"Iowan Old Style\",Georgia,serif;font-size:17px;line-height:1.62;-webkit-font-smoothing:antialiased;}\n\
body{margin:0 auto;max-width:44rem;padding:2.5rem 1.5rem 4rem;}\n\
a{color:var(--accent-ink);text-decoration:none;border-bottom:1px solid rgba(157,43,27,.28);}\n\
a:hover{border-bottom-color:var(--accent);}\n\
.doc-head{border-bottom:1.5px solid var(--accent);padding-bottom:1.1rem;margin-bottom:1.75rem;display:flex;justify-content:space-between;align-items:flex-end;gap:1rem;flex-wrap:wrap;}\n\
.doc-head h1{margin:0 0 .35rem;font-size:2rem;line-height:1.15;letter-spacing:-.02em;font-weight:700;}\n\
.doc-meta{margin:0;font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.78rem;color:var(--soft);font-variant-numeric:tabular-nums;}\n\
.print-btn{font-family:-apple-system,BlinkMacSystemFont,\"Source Sans 3\",sans-serif;font-size:.82rem;font-weight:600;padding:.45rem .85rem;border:1px solid rgba(26,26,26,.24);border-radius:4px;background:#fffefa;color:var(--ink);cursor:pointer;white-space:nowrap;}\n\
.print-btn:hover{border-color:var(--accent);color:var(--accent-ink);}\n\
.toc{margin:0 0 2rem;padding:.9rem 1.1rem;background:var(--subtle);border:1px solid var(--rule);border-radius:4px;font-family:-apple-system,BlinkMacSystemFont,\"Source Sans 3\",sans-serif;font-size:.86rem;}\n\
.toc-title{margin:0 0 .45rem;font-size:.74rem;text-transform:uppercase;letter-spacing:.08em;color:var(--soft);font-weight:600;}\n\
.toc ul{margin:0;padding-left:1.15rem;columns:2;column-gap:1.5rem;}\n\
.toc li{margin:.15rem 0;break-inside:avoid;}\n\
.book{margin-top:2.2rem;}\n\
.book h2,.section-h2{margin:0 0 1rem;padding-bottom:.35rem;border-bottom:1px solid var(--rule);font-size:1.35rem;letter-spacing:-.01em;}\n\
.passage{margin:0 0 1.45rem;padding-bottom:1.1rem;border-bottom:1px solid var(--rule);break-inside:avoid;}\n\
.passage:last-child{border-bottom:none;}\n\
.passage h3{margin:0 0 .55rem;font-size:1.05rem;font-weight:700;}\n\
.hl{margin:.45rem 0 .75rem;padding:.5rem .85rem;border-left:3px solid var(--accent);background:var(--subtle);}\n\
.hl mark,.hl-whole mark{background:var(--hl-gold);color:inherit;padding:.08em .22em;border-radius:2px;-webkit-box-decoration-break:clone;box-decoration-break:clone;}\n\
.hl-blue mark{background:var(--hl-blue);}.hl-green mark{background:var(--hl-green);}.hl-pink mark{background:var(--hl-pink);}.hl-purple mark{background:var(--hl-purple);}.hl-orange mark{background:var(--hl-orange);}\n\
.hl-underline mark{background:transparent;border-bottom:1.5px solid var(--ink);border-radius:0;padding:0;}\n\
.hl footer,.meta-line,.note-foot{margin-top:.35rem;font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.75rem;color:var(--soft);font-variant-numeric:tabular-nums;}\n\
.hl-whole{margin:.4rem 0 .65rem;font-size:.92rem;}\n\
.note{margin:.55rem 0 .75rem;}\n\
.note p{margin:.35rem 0;}\n\
.note-list{margin:.35rem 0;padding-left:1.3rem;}\n\
.note-list li{margin:.2rem 0;}\n\
.tag{display:inline-block;font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.74rem;color:var(--accent-ink);margin-right:.35rem;}\n\
.prov{display:inline-block;font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.73rem;color:var(--soft);}\n\
.prov-ai{color:var(--ai);background:var(--ai-soft);padding:.05rem .35rem;border-radius:3px;}\n\
.prov-verified{color:var(--ok);background:var(--ok-soft);padding:.05rem .35rem;border-radius:3px;}\n\
.meta-row{margin:.45rem 0;font-size:.9rem;}\n\
.meta-row ul{margin:.25rem 0 0;padding-left:1.25rem;}\n\
.chain-item{margin:0 0 1.1rem;break-inside:avoid;}\n\
.chain-item h3{margin:0 0 .25rem;font-size:1.02rem;}\n\
.rule-list{padding-left:1.25rem;font-size:.9rem;}\n\
.rule-list code{font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.82rem;background:var(--subtle);padding:.08rem .3rem;border-radius:3px;}\n\
.raw-leaf{margin-top:2.5rem;border:1px solid var(--rule);border-radius:4px;background:var(--subtle);}\n\
.raw-leaf summary{cursor:pointer;padding:.65rem .9rem;font-family:-apple-system,BlinkMacSystemFont,\"Source Sans 3\",sans-serif;font-size:.82rem;font-weight:600;color:var(--soft);user-select:none;}\n\
.raw-leaf summary:hover{color:var(--ink);}\n\
.raw-leaf pre{margin:0;padding:1rem 1.1rem;overflow-x:auto;background:#1d1c1a;color:#e8e4dc;font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.78rem;line-height:1.55;border-top:1px solid var(--rule);border-radius:0 0 3px 3px;white-space:pre;}\n\
.colophon{margin-top:3rem;padding-top:1rem;border-top:1px solid var(--rule);font-family:ui-monospace,\"Helix Mono\",Menlo,monospace;font-size:.74rem;color:var(--soft);}\n\
@page{margin:18mm 16mm;}\n\
@media (max-width:600px){.toc ul{columns:1;}}\n\
@media print{html{background:#fff;color:#111;font-size:11pt;line-height:1.5;}body{max-width:none;padding:0;}.no-print{display:none!important;}a{color:#111;border-bottom:none;}.hl,.hl mark,.hl-whole mark,.prov-ai,.prov-verified{-webkit-print-color-adjust:exact;print-color-adjust:exact;}.toc{background:#fff;}h2,h3{break-after:avoid;}}\n\
</style>\n</head>\n<body>\n",
    );

    // Header
    out.push_str("<header class=\"doc-head\">\n<div>\n");
    out.push_str(&format!("<h1>{}</h1>\n", escape_html(&title)));
    if !meta_parts.is_empty() {
        out.push_str(&format!(
            "<p class=\"doc-meta\">{}</p>\n",
            escape_html(&meta_parts.join(" · "))
        ));
    }
    out.push_str("</div>\n<button type=\"button\" class=\"print-btn no-print\" onclick=\"window.print()\">Print / Save PDF</button>\n</header>\n");

    // Table of contents
    let show_toc = by_book.len() >= 2 || total_passages >= 4 || !doc.chains.is_empty() || has_rules;
    if show_toc {
        out.push_str("<nav class=\"toc\" aria-label=\"Table of contents\">\n<p class=\"toc-title\">Contents</p>\n<ul>\n");
        for (_, (_, book_name, refs)) in &by_book {
            let slug = gfm_slug(book_name);
            out.push_str(&format!(
                "<li><a href=\"#{}\">{}</a> <span class=\"doc-meta\">({})</span></li>\n",
                escape_html(&slug),
                escape_html(book_name),
                refs.len()
            ));
        }
        if !doc.chains.is_empty() {
            out.push_str(&format!(
                "<li><a href=\"#chains\">Chains</a> <span class=\"doc-meta\">({})</span></li>\n",
                doc.chains.len()
            ));
        }
        if has_rules {
            out.push_str(&format!(
                "<li><a href=\"#rules\">Rules</a> <span class=\"doc-meta\">({})</span></li>\n",
                doc.rules.len()
            ));
        }
        out.push_str("</ul>\n</nav>\n");
    }

    // Books & passages
    let header_by = doc.header.by.as_deref();
    let header_date = doc.header.date.as_deref();
    for (_, (_, book_name, refs)) in &by_book {
        let slug = gfm_slug(book_name);
        out.push_str(&format!(
            "<section class=\"book\" id=\"{}\">\n<h2>{}</h2>\n",
            escape_html(&slug),
            escape_html(book_name)
        ));
        for r in refs {
            let Some(sec) = sections.get(r) else { continue };
            let label = human_ref_label(r);
            let rslug = gfm_slug(&label);
            out.push_str(&format!("<article class=\"passage\" id=\"{}\">\n", escape_html(&rslug)));
            if let Some(url) = route_bible_url(r) {
                out.push_str(&format!(
                    "<h3><a href=\"{}\">{}</a></h3>\n",
                    escape_html(&url),
                    escape_html(&label)
                ));
            } else {
                out.push_str(&format!("<h3>{}</h3>\n", escape_html(&label)));
            }

            // Highlights
            for (style, quote, tr, tags, blame) in &sec.marks {
                let st = style_class_safe(style);
                let mut foot: Vec<String> = Vec::new();
                foot.push(format!("Highlight: {}", escape_html(st)));
                if let Some(t) = tr {
                    foot.push(escape_html(t));
                }
                if !tags.is_empty() {
                    let t_html: Vec<String> = tags
                        .iter()
                        .map(|t| format!("<span class=\"tag\">{}</span>", escape_html(t)))
                        .collect();
                    foot.push(t_html.join(" "));
                }
                if let Some(badge) = render_provenance_badge_html(blame, header_by, header_date, true) {
                    foot.push(badge);
                }
                if let Some(q) = quote {
                    out.push_str(&format!(
                        "<blockquote class=\"hl hl-{st}\"><mark>{}</mark><footer>— {}</footer></blockquote>\n",
                        escape_html(q),
                        foot.join(" · ")
                    ));
                } else {
                    out.push_str(&format!(
                        "<p class=\"hl-whole hl-{st}\"><mark>Highlight</mark> <span class=\"meta-line\">({})</span></p>\n",
                        foot.join(" · ")
                    ));
                }
            }

            // Margin notes
            for (text, tags, blame) in &sec.notes {
                out.push_str("<div class=\"note\">\n");
                render_note_body_html(&mut out, text, &local_anchors);
                let mut foot: Vec<String> = Vec::new();
                if !tags.is_empty() {
                    let t_html: Vec<String> = tags
                        .iter()
                        .filter(|t| !text.contains(t.as_str()))
                        .map(|t| format!("<span class=\"tag\">{}</span>", escape_html(t)))
                        .collect();
                    if !t_html.is_empty() {
                        foot.push(t_html.join(" "));
                    }
                }
                if let Some(badge) = render_provenance_badge_html(blame, header_by, header_date, true) {
                    foot.push(badge);
                }
                if !foot.is_empty() {
                    out.push_str(&format!("<div class=\"note-foot\">{}</div>\n", foot.join(" · ")));
                }
                out.push_str("</div>\n");
            }

            // Cross-references
            if !sec.xrefs.is_empty() {
                out.push_str("<div class=\"meta-row\"><strong>Cross-references:</strong>");
                if sec.xrefs.len() == 1 {
                    let (to, bidir, rel, blame) = sec.xrefs[0];
                    let arrow = if bidir { "↔" } else { "→" };
                    let to_label = human_ref_label(to);
                    let to_html = match resolve_html_ref_href(to, &local_anchors) {
                        Some(u) => format!("<a href=\"{}\">{}</a>", escape_html(&u), escape_html(&to_label)),
                        None => escape_html(&to_label),
                    };
                    let mut det = Vec::new();
                    if rel != "see" {
                        det.push(escape_html(rel));
                    }
                    if let Some(badge) = render_provenance_badge_html(blame, header_by, header_date, true) {
                        det.push(badge);
                    }
                    if det.is_empty() {
                        out.push_str(&format!(" {arrow} {to_html}</div>\n"));
                    } else {
                        out.push_str(&format!(" {arrow} {to_html} <span class=\"meta-line\">({})</span></div>\n", det.join(" · ")));
                    }
                } else {
                    out.push_str("<ul>\n");
                    for (to, bidir, rel, blame) in &sec.xrefs {
                        let arrow = if *bidir { "↔" } else { "→" };
                        let to_label = human_ref_label(to);
                        let to_html = match resolve_html_ref_href(to, &local_anchors) {
                            Some(u) => format!("<a href=\"{}\">{}</a>", escape_html(&u), escape_html(&to_label)),
                            None => escape_html(&to_label),
                        };
                        let mut det = Vec::new();
                        if *rel != "see" {
                            det.push(escape_html(rel));
                        }
                        if let Some(badge) = render_provenance_badge_html(blame, header_by, header_date, true) {
                            det.push(badge);
                        }
                        if det.is_empty() {
                            out.push_str(&format!("<li>{arrow} {to_html}</li>\n"));
                        } else {
                            out.push_str(&format!("<li>{arrow} {to_html} <span class=\"meta-line\">({})</span></li>\n", det.join(" · ")));
                        }
                    }
                    out.push_str("</ul></div>\n");
                }
            }

            // Reading log
            if !sec.reads.is_empty() {
                let mut parts = Vec::new();
                for (dt, plan, tr, tags, blame) in &sec.reads {
                    let mut det = Vec::new();
                    if let Some(p) = plan {
                        det.push(format!("plan &quot;{}&quot;", escape_html(p)));
                    }
                    if let Some(t) = tr {
                        det.push(escape_html(t));
                    }
                    if !tags.is_empty() {
                        let th: Vec<String> = tags
                            .iter()
                            .map(|t| format!("<span class=\"tag\">{}</span>", escape_html(t)))
                            .collect();
                        det.push(th.join(" "));
                    }
                    if let Some(badge) = render_provenance_badge_html(blame, header_by, header_date, false) {
                        det.push(badge);
                    }
                    if det.is_empty() {
                        parts.push(escape_html(dt));
                    } else {
                        parts.push(format!("{} <span class=\"meta-line\">({})</span>", escape_html(dt), det.join(" · ")));
                    }
                }
                out.push_str(&format!(
                    "<div class=\"meta-row\"><strong>Read:</strong> {}</div>\n",
                    parts.join(", ")
                ));
            }

            out.push_str("</article>\n");
        }
        out.push_str("</section>\n");
    }

    // Chains
    if !doc.chains.is_empty() {
        out.push_str("<section class=\"book\" id=\"chains\">\n<h2 class=\"section-h2\">Chains</h2>\n");
        for c in &doc.chains {
            let hops: Vec<String> = c
                .refs
                .iter()
                .map(|r| {
                    let lbl = human_ref_label(r);
                    match resolve_html_ref_href(r, &local_anchors) {
                        Some(u) => format!("<a href=\"{}\">{}</a>", escape_html(&u), escape_html(&lbl)),
                        None => escape_html(&lbl),
                    }
                })
                .collect();
            let mut det = Vec::new();
            if c.rel != "see" {
                det.push(escape_html(&c.rel));
            }
            if let Some(badge) = render_provenance_badge_html(&c.blame, header_by, header_date, true) {
                det.push(badge);
            }
            out.push_str("<div class=\"chain-item\">\n");
            out.push_str(&format!("<h3>{}</h3>\n", escape_html(&c.name)));
            if det.is_empty() {
                out.push_str(&format!("<p>{}</p>\n", hops.join(" → ")));
            } else {
                out.push_str(&format!(
                    "<p>{} <span class=\"meta-line\">({})</span></p>\n",
                    hops.join(" → "),
                    det.join(" · ")
                ));
            }
            out.push_str("</div>\n");
        }
        out.push_str("</section>\n");
    }

    // Rules
    if has_rules {
        out.push_str("<section class=\"book\" id=\"rules\">\n<h2 class=\"section-h2\">Rules</h2>\n<ul class=\"rule-list\">\n");
        for r in &doc.rules {
            out.push_str(&format!("<li><strong>{}</strong>", escape_html(&r.name)));
            if let Some(badge) = render_provenance_badge_html(&r.blame, header_by, header_date, true) {
                out.push_str(&format!(" {badge}"));
            }
            out.push_str(&format!(": <code>where {}</code>", escape_html(&r.where_expr)));
            if let Some(ref st) = r.style {
                out.push_str(&format!(" → mark <code>{}</code>", escape_html(st)));
                for t in &r.tags {
                    out.push_str(&format!(" <span class=\"tag\">{}</span>", escape_html(t)));
                }
            }
            if !r.apply_tags.is_empty() {
                out.push_str(" → tag");
                for t in &r.apply_tags {
                    out.push_str(&format!(" <span class=\"tag\">{}</span>", escape_html(t)));
                }
            }
            out.push_str("</li>\n");
        }
        out.push_str("</ul>\n</section>\n");
    }

    let canonical_source = if !include_rules && !doc.rules.is_empty() {
        doc.rules.clear();
        format_document(&serialize_document(&doc))
    } else {
        format_document(source)
    };
    if !canonical_source.trim().is_empty() {
        out.push_str("<details class=\"raw-leaf no-print\">\n<summary>Raw .leaf source (lossless archive)</summary>\n<pre id=\"interleaf-source\" data-format=\"interleaf-v1\">");
        out.push_str(&escape_html(&canonical_source));
        out.push_str("</pre>\n</details>\n");
    }

    out.push_str("<footer class=\"colophon\">Interleaf (.leaf) · Self-contained archival HTML — opens offline in any browser, prints cleanly to paper or PDF, and embeds the lossless .leaf source for re-import.</footer>\n</body>\n</html>\n");
    out
}

fn push_csv_cell(out: &mut String, val: &str) {
    let needs_quote = val.contains(',') || val.contains('"') || val.contains('\n') || val.contains('\r');
    if !needs_quote {
        out.push_str(val);
        return;
    }
    out.push('"');
    for ch in val.chars() {
        if ch == '"' {
            out.push_str("\"\"");
        } else {
            out.push(ch);
        }
    }
    out.push('"');
}

fn push_csv_row(out: &mut String, cells: &[&str]) {
    for (i, cell) in cells.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_csv_cell(out, cell);
    }
    out.push('\n');
}

/// Exports all non-chain-derived `.leaf` artifacts into RFC 4180 CSV for spreadsheets,
/// Airtable, Notion, Anki, and round-trip re-import.
pub fn export_to_csv(source: &str) -> String {
    let doc = parse_document(source);
    let mut rows: Vec<(String, u8, [String; 14])> = Vec::new();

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
                rows.push((
                    ref_str.clone(),
                    0,
                    [
                        ref_str.clone(),
                        "mark".into(),
                        style.clone(),
                        quote.clone().unwrap_or_default(),
                        String::new(),
                        String::new(),
                        String::new(),
                        tags.join(" "),
                        tr.clone().unwrap_or_default(),
                        blame.date.clone().unwrap_or_default(),
                        String::new(),
                        blame.by.clone(),
                        blame.verified_by.clone().unwrap_or_default(),
                        blame.verified_date.clone().unwrap_or_default(),
                    ],
                ));
            }
            Artifact::Note {
                ref_str,
                text,
                tags,
                blame,
                ..
            } => {
                rows.push((
                    ref_str.clone(),
                    1,
                    [
                        ref_str.clone(),
                        "note".into(),
                        String::new(),
                        String::new(),
                        text.clone(),
                        String::new(),
                        String::new(),
                        tags.join(" "),
                        String::new(),
                        blame.date.clone().unwrap_or_default(),
                        String::new(),
                        blame.by.clone(),
                        blame.verified_by.clone().unwrap_or_default(),
                        blame.verified_date.clone().unwrap_or_default(),
                    ],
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
                let target = if *bidirectional {
                    format!("<-> {to}")
                } else {
                    to.clone()
                };
                rows.push((
                    from.clone(),
                    2,
                    [
                        from.clone(),
                        "xref".into(),
                        String::new(),
                        String::new(),
                        String::new(),
                        target,
                        rel.clone(),
                        String::new(),
                        String::new(),
                        blame.date.clone().unwrap_or_default(),
                        String::new(),
                        blame.by.clone(),
                        blame.verified_by.clone().unwrap_or_default(),
                        blame.verified_date.clone().unwrap_or_default(),
                    ],
                ));
            }
            Artifact::Read {
                ref_str,
                date,
                plan,
                tr,
                tags,
                blame,
                ..
            } => {
                rows.push((
                    ref_str.clone(),
                    3,
                    [
                        ref_str.clone(),
                        "read".into(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        tags.join(" "),
                        tr.clone().unwrap_or_default(),
                        date.clone(),
                        plan.clone().unwrap_or_default(),
                        blame.by.clone(),
                        blame.verified_by.clone().unwrap_or_default(),
                        blame.verified_date.clone().unwrap_or_default(),
                    ],
                ));
            }
        }
    }

    rows.sort_by(|a, b| compare_canonical_ref(&a.0, &b.0).then_with(|| a.1.cmp(&b.1)));

    let mut out = String::with_capacity(rows.len() * 96 + 128);
    push_csv_row(
        &mut out,
        &[
            "Reference",
            "Kind",
            "Style",
            "Quote",
            "Note",
            "Xref",
            "Rel",
            "Tags",
            "Translation",
            "Date",
            "Plan",
            "By",
            "Verified",
            "VerifiedDate",
        ],
    );
    for (_, _, r) in &rows {
        let refs: [&str; 14] = [
            &r[0], &r[1], &r[2], &r[3], &r[4], &r[5], &r[6], &r[7], &r[8], &r[9], &r[10], &r[11],
            &r[12], &r[13],
        ];
        push_csv_row(&mut out, &refs);
    }
    out
}

/// Exports the parsed `.leaf` document IR as structured JSON (symmetric with `import --from json`).
pub fn export_to_json(source: &str) -> String {
    let mut json = parse_document(source).to_json();
    json.push('\n');
    json
}
