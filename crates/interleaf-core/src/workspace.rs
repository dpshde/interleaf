use crate::parser::{
    format_document, parse_document, Artifact, Blame, ChainDef, DocHeader, ParsedDocument, RuleDef,
};
use crate::refs::compare_canonical_ref;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct LeafSourceFile {
    pub name: String,
    pub source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OrderMode {
    #[default]
    Canonical,
    Chronological,
    Recent,
    DateAdded,
    DateModified,
}

impl OrderMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "canonical" | "bible" | "scripture" => Some(OrderMode::Canonical),
            "chronological" | "chrono" | "oldest" => Some(OrderMode::Chronological),
            "recent" | "newest" => Some(OrderMode::Recent),
            "date-added" | "added" => Some(OrderMode::DateAdded),
            "date-modified" | "modified" => Some(OrderMode::DateModified),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct CombineOptions {
    pub title: Option<String>,
    pub by: Option<String>,
    pub date: Option<String>,
    pub extra_tags: Vec<String>,
    pub tag_from_filename: bool,
    pub dedupe: bool,
    pub order: OrderMode,
}

#[derive(Debug, Clone)]
pub struct CombineResult {
    pub source: String,
    pub added: usize,
    pub skipped_duplicates: usize,
    pub files_merged: usize,
}

pub fn normalize_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    let mut out = String::new();
    let mut last_dash = false;
    for ch in trimmed.chars() {
        let low = ch.to_ascii_lowercase();
        if low.is_ascii_alphanumeric() || low == '_' || low == '-' {
            out.push(low);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let clean = out.trim_matches('-');
    if clean.is_empty() {
        return None;
    }
    if clean.as_bytes()[0].is_ascii_alphabetic() {
        Some(format!("#{clean}"))
    } else {
        Some(format!("#t-{clean}"))
    }
}

pub fn tag_from_filename(filename: &str) -> Option<String> {
    let p = Path::new(filename);
    let stem = p.file_stem()?.to_str()?;
    normalize_tag(stem)
}

/// Expands a list of file and/or directory paths into a deterministically sorted list of `.leaf` files.
/// Single files are returned as-is; directories are walked recursively for `*.leaf` files.
pub fn collect_leaf_paths(inputs: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    for raw in inputs {
        let p = Path::new(raw);
        if !p.exists() {
            return Err(format!("Path does not exist: '{raw}'"));
        }
        if p.is_file() {
            out.push(p.to_path_buf());
        } else if p.is_dir() {
            let mut found = Vec::new();
            walk_leaf_dir(p, &mut found)?;
            found.sort();
            out.extend(found);
        }
    }
    Ok(out)
}

fn walk_leaf_dir(dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("Failed to read dir '{}': {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Dir entry error in '{}': {e}", dir.display()))?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str == "node_modules" || name_str == "target" {
            continue;
        }
        if path.is_dir() {
            walk_leaf_dir(&path, out)?;
        } else if path.is_file() && path.extension().and_then(|s| s.to_str()) == Some("leaf") {
            out.push(path);
        }
    }
    Ok(())
}

/// Composes one or more `.leaf` files into a single queryable `ParsedDocument` without mutating files.
/// Each artifact, chain, rule, and diagnostic carries `source_file: Some(name)`.
pub fn merge_documents(files: &[LeafSourceFile]) -> ParsedDocument {
    if files.is_empty() {
        return ParsedDocument {
            header: DocHeader {
                title: None,
                v11n: "eng".into(),
                by: None,
                date: None,
            },
            artifacts: Vec::new(),
            chains: Vec::new(),
            rules: Vec::new(),
            diagnostics: Vec::new(),
        };
    }

    let mut primary_header: Option<DocHeader> = None;
    let mut artifacts = Vec::new();
    let mut chains = Vec::new();
    let mut rules = Vec::new();
    let mut diagnostics = Vec::new();

    for f in files {
        let doc = parse_document(&f.source);
        if primary_header.is_none() {
            primary_header = Some(doc.header);
        }
        for mut a in doc.artifacts {
            a.set_source_file(Some(f.name.clone()));
            artifacts.push(a);
        }
        for mut c in doc.chains {
            c.source_file = Some(f.name.clone());
            chains.push(c);
        }
        for mut r in doc.rules {
            r.source_file = Some(f.name.clone());
            rules.push(r);
        }
        for mut d in doc.diagnostics {
            d.source_file = Some(f.name.clone());
            diagnostics.push(d);
        }
    }

    ParsedDocument {
        header: primary_header.unwrap_or_else(|| DocHeader {
            title: None,
            v11n: "eng".into(),
            by: None,
            date: None,
        }),
        artifacts,
        chains,
        rules,
        diagnostics,
    }
}

fn escape_quoted(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn build_meta_parts(
    blame: &Blame,
    header_by: &str,
    header_date: Option<&str>,
    rel: Option<&str>,
    plan: Option<&str>,
    tr: Option<&str>,
    include_date: bool,
) -> String {
    let mut parts = Vec::new();
    if let Some(r) = rel {
        if r != "see" {
            parts.push(format!("rel {r}"));
        }
    }
    if let Some(p) = plan {
        parts.push(format!("plan \"{}\"", escape_quoted(p)));
    }
    if !blame.by.is_empty() && blame.by != header_by {
        parts.push(format!("by {}", blame.by));
    }
    if let Some(ref vb) = blame.verified_by {
        match blame.verified_date {
            Some(ref vd) => parts.push(format!("verified {vb} {vd}")),
            None => parts.push(format!("verified {vb}")),
        }
    }
    if include_date {
        if let Some(ref dt) = blame.date {
            if header_date != Some(dt.as_str()) {
                parts.push(format!("date {dt}"));
            }
        }
    }
    if let Some(t) = tr {
        parts.push(format!("tr {t}"));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", parts.join(", "))
    }
}

fn merge_tags(base: &[String], extra: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in base.iter().chain(extra.iter()) {
        if let Some(t) = normalize_tag(raw) {
            if seen.insert(t.clone()) {
                out.push(t);
            }
        }
    }
    out
}

#[derive(Default)]
struct RefBucket {
    marks: Vec<(String, Option<String>, Option<String>, Vec<String>, Blame)>,
    xrefs: Vec<(String, bool, String, Blame)>,
    notes: Vec<(String, Vec<String>, Blame)>,
    reads: Vec<(String, Option<String>, Option<String>, Blame)>,
    first_order: usize,
}

impl RefBucket {
    fn date_bounds(&self) -> (String, String) {
        let mut dates: Vec<&str> = Vec::new();
        for (d, _, _, _) in &self.reads {
            dates.push(d.as_str());
        }
        for (_, _, _, _, b) in &self.marks {
            if let Some(ref d) = b.date { dates.push(d.as_str()); }
            if let Some(ref vd) = b.verified_date { dates.push(vd.as_str()); }
        }
        for (_, _, _, b) in &self.xrefs {
            if let Some(ref d) = b.date { dates.push(d.as_str()); }
            if let Some(ref vd) = b.verified_date { dates.push(vd.as_str()); }
        }
        for (_, _, b) in &self.notes {
            if let Some(ref d) = b.date { dates.push(d.as_str()); }
            if let Some(ref vd) = b.verified_date { dates.push(vd.as_str()); }
        }
        if dates.is_empty() {
            return (String::new(), String::new());
        }
        dates.sort();
        (dates[0].to_string(), dates[dates.len() - 1].to_string())
    }
}

pub fn order_document(source: &str, mode: OrderMode) -> String {
    combine_documents_to_source(
        &[LeafSourceFile {
            name: "study.leaf".into(),
            source: source.to_string(),
        }],
        &CombineOptions {
            dedupe: true,
            order: mode,
            ..Default::default()
        },
    )
    .source
}

/// Collapses one or more `.leaf` files into ONE canonical, deduplicated single `.leaf` document
/// sorted by canonical Scripture reference — preserving strict per-statement provenance (`by`,
/// `verified`, `date`, `tr`, `plan`, `rel`) and optionally tagging statements per source file.
pub fn combine_documents_to_source(
    files: &[LeafSourceFile],
    opts: &CombineOptions,
) -> CombineResult {
    let parsed: Vec<(&LeafSourceFile, ParsedDocument)> =
        files.iter().map(|f| (f, parse_document(&f.source))).collect();

    let first_hdr = parsed.first().map(|(_, d)| &d.header);
    let header_title = opts
        .title
        .clone()
        .or_else(|| first_hdr.and_then(|h| h.title.clone()));
    let header_v11n = first_hdr
        .map(|h| h.v11n.clone())
        .unwrap_or_else(|| "eng".to_string());
    let header_by = opts
        .by
        .clone()
        .or_else(|| first_hdr.and_then(|h| h.by.clone()))
        .unwrap_or_else(|| "human:dylan".to_string());
    let header_date = opts
        .date
        .clone()
        .or_else(|| first_hdr.and_then(|h| h.date.clone()));

    let global_tags: Vec<String> = opts
        .extra_tags
        .iter()
        .filter_map(|t| normalize_tag(t))
        .collect();

    let mut buckets: BTreeMap<String, RefBucket> = BTreeMap::new();
    let mut next_order = 0usize;
    let mut seen_marks = HashSet::new();
    let mut seen_xrefs = HashSet::new();
    let mut seen_notes = HashSet::new();
    let mut seen_reads = HashSet::new();
    let mut seen_chains = HashSet::new();
    let mut seen_rules = HashSet::new();

    let mut chains: Vec<ChainDef> = Vec::new();
    let mut rules: Vec<RuleDef> = Vec::new();
    let mut added = 0usize;
    let mut skipped_duplicates = 0usize;

    for (file, doc) in &parsed {
        let mut per_file_tags = global_tags.clone();
        if opts.tag_from_filename {
            if let Some(ft) = tag_from_filename(&file.name) {
                per_file_tags.push(ft);
            }
        }

        for a in &doc.artifacts {
            match a {
                Artifact::Mark { ref_str, style, quote, tr, tags, blame, .. } => {
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = format!(
                        "{ref_str}|{style}|{}|{}|{}|{}",
                        quote.as_deref().unwrap_or(""),
                        tr.as_deref().unwrap_or(""),
                        blame.by,
                        merged.join(",")
                    );
                    if opts.dedupe && !seen_marks.insert(key) {
                        skipped_duplicates += 1;
                        continue;
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let o = next_order;
                        next_order += 1;
                        RefBucket { first_order: o, ..Default::default() }
                    });
                    entry.marks.push((
                        style.clone(),
                        quote.clone(),
                        tr.clone(),
                        merged,
                        blame.clone(),
                    ));
                    added += 1;
                }
                Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                    if *from_chain {
                        continue;
                    }
                    let arrow = if *bidirectional { "<->" } else { "->" };
                    let key = format!("{from}|{arrow}|{to}|{rel}|{}", blame.by);
                    if opts.dedupe && !seen_xrefs.insert(key) {
                        skipped_duplicates += 1;
                        continue;
                    }
                    let entry = buckets.entry(from.clone()).or_insert_with(|| {
                        let o = next_order;
                        next_order += 1;
                        RefBucket { first_order: o, ..Default::default() }
                    });
                    entry.xrefs.push((
                        to.clone(),
                        *bidirectional,
                        rel.clone(),
                        blame.clone(),
                    ));
                    added += 1;
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = format!("{ref_str}|{}|{}", text.trim(), blame.by);
                    if opts.dedupe && !seen_notes.insert(key) {
                        skipped_duplicates += 1;
                        continue;
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let o = next_order;
                        next_order += 1;
                        RefBucket { first_order: o, ..Default::default() }
                    });
                    entry.notes.push((
                        text.clone(),
                        merged,
                        blame.clone(),
                    ));
                    added += 1;
                }
                Artifact::Read { ref_str, date, plan, tr, blame, .. } => {
                    let key = format!(
                        "{ref_str}|{date}|{}|{}|{}",
                        plan.as_deref().unwrap_or(""),
                        tr.as_deref().unwrap_or(""),
                        blame.by
                    );
                    if opts.dedupe && !seen_reads.insert(key) {
                        skipped_duplicates += 1;
                        continue;
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let o = next_order;
                        next_order += 1;
                        RefBucket { first_order: o, ..Default::default() }
                    });
                    entry.reads.push((
                        date.clone(),
                        plan.clone(),
                        tr.clone(),
                        blame.clone(),
                    ));
                    added += 1;
                }
            }
        }

        for c in &doc.chains {
            let key = format!("{}|{}|{}|{}", c.name, c.rel, c.refs.join("->"), c.blame.by);
            if opts.dedupe && !seen_chains.insert(key) {
                skipped_duplicates += 1;
                continue;
            }
            chains.push(c.clone());
            added += 1;
        }

        for r in &doc.rules {
            let key = format!(
                "{}|{}|{}|{}|{}",
                r.name,
                r.where_expr,
                r.style.as_deref().unwrap_or(""),
                r.apply_tags.join(","),
                r.blame.by
            );
            if opts.dedupe && !seen_rules.insert(key) {
                skipped_duplicates += 1;
                continue;
            }
            let mut rc = r.clone();
            if rc.style.is_some() {
                rc.tags = merge_tags(&r.tags, &per_file_tags);
            }
            rules.push(rc);
            added += 1;
        }
    }

    let mut lines = Vec::new();
    if let Some(ref t) = header_title {
        lines.push(format!("title \"{}\"", escape_quoted(t)));
    }
    lines.push(format!("v11n {header_v11n}"));
    lines.push(format!("by {header_by}"));
    if let Some(ref d) = header_date {
        lines.push(format!("date {d}"));
    }

    let mut refs: Vec<String> = buckets.keys().cloned().collect();
    refs.sort_by(|a, b| {
        let ba = &buckets[a];
        let bb = &buckets[b];
        match opts.order {
            OrderMode::Canonical => compare_canonical_ref(a, b),
            OrderMode::Chronological => {
                let (ea, _) = ba.date_bounds();
                let (eb, _) = bb.date_bounds();
                match (ea.is_empty(), eb.is_empty()) {
                    (true, true) => compare_canonical_ref(a, b),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => ea.cmp(&eb).then_with(|| compare_canonical_ref(a, b)),
                }
            }
            OrderMode::Recent => {
                let (_, la) = ba.date_bounds();
                let (_, lb) = bb.date_bounds();
                match (la.is_empty(), lb.is_empty()) {
                    (true, true) => compare_canonical_ref(a, b),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => lb.cmp(&la).then_with(|| compare_canonical_ref(a, b)),
                }
            }
            OrderMode::DateAdded => {
                let (ea, _) = ba.date_bounds();
                let (eb, _) = bb.date_bounds();
                match (ea.is_empty(), eb.is_empty()) {
                    (true, true) => ba.first_order.cmp(&bb.first_order),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => ea.cmp(&eb).then_with(|| ba.first_order.cmp(&bb.first_order)),
                }
            }
            OrderMode::DateModified => {
                let (_, la) = ba.date_bounds();
                let (_, lb) = bb.date_bounds();
                match (la.is_empty(), lb.is_empty()) {
                    (true, true) => bb.first_order.cmp(&ba.first_order),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => lb.cmp(&la).then_with(|| bb.first_order.cmp(&ba.first_order)),
                }
            }
        }
    });

    for ref_key in refs {
        let b = buckets.remove(&ref_key).unwrap();
        lines.push(String::new());
        lines.push(format!("@{ref_key}"));

        // Compact read lines grouped by (plan, tr, blame)
        let mut read_groups: Vec<(String, Vec<String>, Option<String>, Option<String>, Blame)> =
            Vec::new();
        for (dt, plan, tr, blame) in b.reads {
            let gk = format!(
                "{}|{}|{}|{}",
                plan.as_deref().unwrap_or(""),
                tr.as_deref().unwrap_or(""),
                blame.by,
                blame.verified_by.as_deref().unwrap_or("")
            );
            if let Some(existing) = read_groups.iter_mut().find(|g| g.0 == gk) {
                if !existing.1.contains(&dt) {
                    existing.1.push(dt);
                }
            } else {
                read_groups.push((gk, vec![dt], plan, tr, blame));
            }
        }
        for (_, mut dates, plan, tr, blame) in read_groups {
            dates.sort();
            let meta = build_meta_parts(
                &blame,
                &header_by,
                header_date.as_deref(),
                None,
                plan.as_deref(),
                tr.as_deref(),
                false,
            );
            lines.push(format!("  read {}{}", dates.join(", "), meta));
        }

        for (style, quote, tr, tags, blame) in b.marks {
            let q = quote
                .as_deref()
                .map(|s| format!(" \"{}\"", escape_quoted(s)))
                .unwrap_or_default();
            let t = if tags.is_empty() {
                String::new()
            } else {
                format!(" {}", tags.join(" "))
            };
            let meta = build_meta_parts(
                &blame,
                &header_by,
                header_date.as_deref(),
                None,
                None,
                tr.as_deref(),
                true,
            );
            lines.push(format!("  mark {style}{q}{t}{meta}"));
        }

        // Group xrefs with identical arrow/rel/blame
        let mut xref_groups: Vec<(String, bool, String, Vec<String>, Blame)> = Vec::new();
        for (to, bidir, rel, blame) in b.xrefs {
            let gk = format!(
                "{}|{}|{}|{}|{}|{}",
                if bidir { "<->" } else { "->" },
                rel,
                blame.by,
                blame.verified_by.as_deref().unwrap_or(""),
                blame.verified_date.as_deref().unwrap_or(""),
                blame.date.as_deref().unwrap_or("")
            );
            if let Some(existing) = xref_groups.iter_mut().find(|g| g.0 == gk) {
                if !existing.3.contains(&to) {
                    existing.3.push(to);
                }
            } else {
                xref_groups.push((gk, bidir, rel, vec![to], blame));
            }
        }
        for (_, bidir, rel, targets, blame) in xref_groups {
            let arrow = if bidir { "<->" } else { "->" };
            let meta = build_meta_parts(
                &blame,
                &header_by,
                header_date.as_deref(),
                Some(&rel),
                None,
                None,
                true,
            );
            lines.push(format!("  xref {arrow} {}{meta}", targets.join(", ")));
        }

        for (text, tags, blame) in b.notes {
            let t = if tags.is_empty() {
                String::new()
            } else {
                format!(" {}", tags.join(" "))
            };
            let meta = build_meta_parts(
                &blame,
                &header_by,
                header_date.as_deref(),
                None,
                None,
                None,
                true,
            );
            if text.contains('\n') || text.contains('"') {
                lines.push(format!("  note:{t}{meta}"));
                for nl in text.lines() {
                    if nl.trim().is_empty() {
                        lines.push(String::new());
                    } else {
                        lines.push(format!("    {}", nl.trim()));
                    }
                }
            } else {
                lines.push(format!("  note \"{}\"{t}{meta}", escape_quoted(&text)));
            }
        }
    }

    for c in chains {
        let meta = build_meta_parts(
            &c.blame,
            &header_by,
            header_date.as_deref(),
            Some(&c.rel),
            None,
            None,
            true,
        );
        lines.push(String::new());
        lines.push(format!("chain \"{}\"{meta}", escape_quoted(&c.name)));
        lines.push(format!("  {}", c.refs.join(" -> ")));
    }

    for r in rules {
        let meta = build_meta_parts(
            &r.blame,
            &header_by,
            header_date.as_deref(),
            None,
            None,
            None,
            true,
        );
        lines.push(String::new());
        lines.push(format!("rule \"{}\"{meta}", escape_quoted(&r.name)));
        lines.push(format!("  where {}", r.where_expr));
        if let Some(ref st) = r.style {
            let t = if r.tags.is_empty() {
                String::new()
            } else {
                format!(" {}", r.tags.join(" "))
            };
            lines.push(format!("  mark {st}{t}"));
        }
        if !r.apply_tags.is_empty() {
            lines.push(format!("  tag {}", r.apply_tags.join(" ")));
        }
    }

    CombineResult {
        source: format_document(&lines.join("\n")),
        added,
        skipped_duplicates,
        files_merged: files.len(),
    }
}
