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

fn format_blame_note(blame: &Blame, header_by: Option<&str>) -> Option<String> {
    let is_ai = blame.by.starts_with("ai:");
    let is_diff_author = header_by.map(|h| h != blame.by).unwrap_or(true);
    if is_ai {
        if let Some(ref vb) = blame.verified_by {
            match blame.verified_date {
                Some(ref vd) => Some(format!("{} · verified {} {}", blame.by, vb, vd)),
                None => Some(format!("{} · verified {}", blame.by, vb)),
            }
        } else {
            Some(format!("{} · proposed", blame.by))
        }
    } else if is_diff_author {
        Some(blame.by.clone())
    } else {
        None
    }
}

fn format_ref_link(canon_ref: &str, wikilinks: bool) -> String {
    if wikilinks {
        format!("[[{canon_ref}]]")
    } else {
        human_ref_label(canon_ref)
    }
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

fn render_ref_section(
    out: &mut String,
    ref_key: &str,
    sec: &RefSection<'_>,
    header_by: Option<&str>,
    wikilinks: bool,
) {
    let heading = human_ref_label(ref_key);
    out.push_str("## ");
    out.push_str(&heading);
    out.push_str("\n\n");

    // 1. Highlights / marks
    for (style, quote, tr, tags, blame) in &sec.marks {
        let mut meta_parts: Vec<String> = Vec::new();
        if let Some(t) = tr {
            meta_parts.push(format!("({t})"));
        }
        if !tags.is_empty() {
            meta_parts.push(tags.join(" "));
        }
        if let Some(bn) = format_blame_note(blame, header_by) {
            meta_parts.push(format!("*({bn})*"));
        }
        let suffix = if meta_parts.is_empty() {
            String::new()
        } else {
            format!(" {}", meta_parts.join(" "))
        };
        out.push_str(&format!("Highlight: {style}{suffix}\n"));
        if let Some(q) = quote {
            out.push_str(&format!("> \"{q}\"\n"));
        }
        out.push('\n');
    }

    // 2. Margin notes
    for (text, tags, blame) in &sec.notes {
        let mut meta_line: Vec<String> = Vec::new();
        if !tags.is_empty() {
            let missing_tags: Vec<&String> = tags
                .iter()
                .filter(|t| !text.contains(t.as_str()))
                .collect();
            if !missing_tags.is_empty() {
                meta_line.push(
                    missing_tags
                        .iter()
                        .map(|t| t.as_str())
                        .collect::<Vec<_>>()
                        .join(" "),
                );
            }
        }
        if let Some(bn) = format_blame_note(blame, header_by) {
            meta_line.push(format!("*({bn})*"));
        }

        if text.contains('\n') {
            out.push_str(text);
            out.push('\n');
            if !meta_line.is_empty() {
                out.push_str(&meta_line.join(" · "));
                out.push('\n');
            }
            out.push('\n');
        } else if meta_line.is_empty() {
            out.push_str(text);
            out.push_str("\n\n");
        } else {
            out.push_str(text);
            out.push(' ');
            out.push_str(&meta_line.join(" · "));
            out.push_str("\n\n");
        }
    }

    // 3. Cross-references (grouped by rel + arrow + blame)
    let mut xref_groups: Vec<(String, bool, &str, Vec<&str>, &Blame)> = Vec::new();
    for (to, bidir, rel, blame) in &sec.xrefs {
        let gk = format!(
            "{}|{}|{}|{}",
            if *bidir { "<->" } else { "->" },
            rel,
            blame.by,
            blame.verified_by.as_deref().unwrap_or("")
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
        for (_, _bidir, rel, targets, blame) in xref_groups {
            let links: Vec<String> = targets
                .iter()
                .map(|t| format_ref_link(t, wikilinks))
                .collect();
            let mut details = Vec::new();
            if rel != "see" {
                details.push(rel.to_string());
            }
            if let Some(bn) = format_blame_note(blame, header_by) {
                details.push(bn);
            }
            if details.is_empty() {
                out.push_str(&format!("Xref: {}\n", links.join(", ")));
            } else {
                out.push_str(&format!("Xref: {} *({})*\n", links.join(", "), details.join(" · ")));
            }
        }
        out.push('\n');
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
        for (_, mut dates, plan, tr, blame) in read_groups {
            dates.sort();
            let mut details = Vec::new();
            if let Some(p) = plan {
                details.push(format!("plan \"{p}\""));
            }
            if let Some(t) = tr {
                details.push(t.to_string());
            }
            if let Some(bn) = format_blame_note(blame, header_by) {
                details.push(bn);
            }
            if details.is_empty() {
                out.push_str(&format!("Read: {}\n", dates.join(", ")));
            } else {
                out.push_str(&format!("Read: {} *({})*\n", dates.join(", "), details.join(" · ")));
            }
        }
        out.push('\n');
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

fn render_chain_block(out: &mut String, c: &ChainDef, header_by: Option<&str>, wikilinks: bool) {
    out.push_str(&format!("### {}", c.name));
    let mut details = Vec::new();
    if c.rel != "see" {
        details.push(c.rel.clone());
    }
    if let Some(bn) = format_blame_note(&c.blame, header_by) {
        details.push(bn);
    }
    if !details.is_empty() {
        out.push_str(&format!(" *({})*", details.join(" · ")));
    }
    out.push('\n');
    let hops: Vec<String> = c
        .refs
        .iter()
        .map(|r| format_ref_link(r, wikilinks))
        .collect();
    out.push_str(&format!("- {}\n\n", hops.join(" → ")));
}

fn render_rule_block(out: &mut String, r: &RuleDef, header_by: Option<&str>) {
    out.push_str(&format!("- **{}**", r.name));
    if let Some(bn) = format_blame_note(&r.blame, header_by) {
        out.push_str(&format!(" *({bn})*"));
    }
    out.push_str(&format!(": `where {}`", r.where_expr));
    if let Some(ref st) = r.style {
        out.push_str(&format!(" → mark `{st}`"));
    }
    if !r.apply_tags.is_empty() {
        out.push_str(&format!(" → tag {}", r.apply_tags.join(" ")));
    }
    out.push('\n');
}

/// Exports a `.leaf` document into one clean, human-readable Markdown file
/// with optional YAML frontmatter and `[[wikilinks]]`.
pub fn export_to_markdown(source: &str, opts: &ExportMarkdownOptions) -> String {
    let doc = parse_document(source);
    let sections = collect_sections(&doc);
    let title = doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Bible Study".to_string());
    let all_tags = collect_all_tags(&doc);

    let mut out = String::with_capacity(source.len() + 512);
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
        if !all_tags.is_empty() {
            out.push_str(&format!("tags: [{}]\n", all_tags.join(", ")));
        }
        out.push_str("interleaf-generated: true\n");
        out.push_str("---\n\n");
    }

    out.push_str(&format!("# {title}\n\n"));

    let mut refs: Vec<String> = sections.keys().cloned().collect();
    refs.sort_by(|a, b| compare_canonical_ref(a, b));

    for r in &refs {
        if let Some(sec) = sections.get(r) {
            render_ref_section(&mut out, r, sec, doc.header.by.as_deref(), opts.wikilinks);
        }
    }

    if !doc.chains.is_empty() {
        out.push_str("## Chains\n\n");
        for c in &doc.chains {
            render_chain_block(&mut out, c, doc.header.by.as_deref(), opts.wikilinks);
        }
    }

    if opts.include_rules && !doc.rules.is_empty() {
        out.push_str("## Rules\n\n");
        for r in &doc.rules {
            render_rule_block(&mut out, r, doc.header.by.as_deref());
        }
        out.push('\n');
    }

    let trimmed = out.trim_end();
    format!("{trimmed}\n")
}

/// Exports a `.leaf` document into an idiomatic Obsidian vault directory layout:
/// - `Index.md` (Map of Content linking every annotated book and chain)
/// - `Books/<Book Name>.md` (one clean note per book with YAML frontmatter & `[[wikilinks]]`)
/// - `Chains/<Chain Name>.md` (one note per thematic chain)
pub fn export_to_obsidian_vault(
    source: &str,
    opts: &ExportMarkdownOptions,
) -> ObsidianVaultExport {
    let doc = parse_document(source);
    let sections = collect_sections(&doc);
    let title = doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Bible Study".to_string());

    // Group refs by canonical book code in Scripture order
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

    let mut files: Vec<ObsidianVaultFile> = Vec::new();

    // 1. Per-book notes under Books/<Book>.md
    let mut book_links: Vec<(String, String, usize)> = Vec::new();
    for (_, (book_code, book_name, refs)) in &mut by_book {
        refs.sort_by(|a, b| compare_canonical_ref(a, b));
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
        for r in refs.iter() {
            if let Some(sec) = sections.get(r) {
                render_ref_section(&mut md, r, sec, doc.header.by.as_deref(), true);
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
        if let Some(bn) = format_blame_note(&c.blame, doc.header.by.as_deref()) {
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
            render_rule_block(&mut idx_md, r, doc.header.by.as_deref());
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
