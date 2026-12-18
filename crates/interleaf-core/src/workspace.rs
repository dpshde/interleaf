use crate::parser::{
    format_document, parse_document, Artifact, Blame, ChainDef, DocHeader, ParsedDocument, RuleDef,
};
use crate::refs::compare_canonical_ref;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct LeafSourceFile {
    pub name: String,
    pub source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OrderMode {
    Recent,
    #[default]
    Canonical,
    Chronological,
}

impl OrderMode {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "recent" | "newest" | "date-modified" | "modified" => Some(OrderMode::Recent),
            "canonical" | "bible" | "scripture" => Some(OrderMode::Canonical),
            "chronological" | "chrono" | "oldest" | "date-added" | "added" => Some(OrderMode::Chronological),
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
    out.sort();
    out
}

#[derive(Default)]
struct RefBucket {
    first_pos: usize,
    marks: Vec<(String, Option<String>, Option<String>, Vec<String>, Blame)>,
    xrefs: Vec<(String, bool, String, Blame)>,
    notes: Vec<(String, Vec<String>, Blame)>,
    reads: Vec<(String, Option<String>, Option<String>, Blame)>,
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

/// Produces a strictly deterministic, permutation-invariant canonical `.leaf` file
/// for Git cold storage:
/// - `@REF` blocks sorted in canonical Scripture order (`GEN` -> `REV`)
/// - `#tags` sorted alphabetically on every statement & rule
/// - Statements within each `@REF` sorted deterministically (`read` -> `mark` -> `xref` -> `note`)
/// - `xref` targets sorted in canonical Scripture order; `read` dates sorted ascending
/// - Top-level `chain` and `rule` blocks sorted deterministically
///
/// Any rearrangement of blocks/statements or change in UI sort mode yields the exact
/// same bytes (`0` Git diff lines).
pub fn canonicalize_document(source: &str) -> String {
    order_document(source, OrderMode::Canonical)
}

#[allow(clippy::too_many_arguments)]
fn render_buckets_to_source(
    header_title: Option<&str>,
    header_v11n: &str,
    header_by: &str,
    header_date: Option<&str>,
    mut buckets: BTreeMap<String, RefBucket>,
    refs: Vec<String>,
    mut chains: Vec<ChainDef>,
    mut rules: Vec<RuleDef>,
    canonical_sort: bool,
) -> String {
    let mut lines = Vec::new();
    if let Some(t) = header_title {
        lines.push(format!("title \"{}\"", escape_quoted(t)));
    }
    lines.push(format!("v11n {header_v11n}"));
    lines.push(format!("by {header_by}"));
    if let Some(d) = header_date {
        lines.push(format!("date {d}"));
    }

    for ref_key in refs {
        let Some(mut b) = buckets.remove(&ref_key) else {
            continue;
        };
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
        for g in &mut read_groups {
            g.1.sort();
        }
        if canonical_sort {
            read_groups.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        }
        for (_, dates, plan, tr, blame) in read_groups {
            let meta = build_meta_parts(
                &blame,
                header_by,
                header_date,
                None,
                plan.as_deref(),
                tr.as_deref(),
                false,
            );
            lines.push(format!("  read {}{}", dates.join(", "), meta));
        }

        for m in &mut b.marks {
            m.3.sort();
            m.3.dedup();
        }
        if canonical_sort {
            b.marks.sort_by(|a, b| {
                a.0.cmp(&b.0)
                    .then_with(|| a.1.cmp(&b.1))
                    .then_with(|| a.2.cmp(&b.2))
                    .then_with(|| a.4.by.cmp(&b.4.by))
                    .then_with(|| a.3.cmp(&b.3))
            });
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
                header_by,
                header_date,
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
        if canonical_sort {
            for g in &mut xref_groups {
                g.3.sort_by(|a, b| compare_canonical_ref(a, b));
            }
            xref_groups.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.3.cmp(&b.3)));
        }
        for (_, bidir, rel, targets, blame) in xref_groups {
            let arrow = if bidir { "<->" } else { "->" };
            let meta = build_meta_parts(
                &blame,
                header_by,
                header_date,
                Some(&rel),
                None,
                None,
                true,
            );
            lines.push(format!("  xref {arrow} {}{meta}", targets.join(", ")));
        }

        for n in &mut b.notes {
            n.1.sort();
            n.1.dedup();
        }
        if canonical_sort {
            b.notes.sort_by(|a, b| {
                a.2.by
                    .cmp(&b.2.by)
                    .then_with(|| a.0.cmp(&b.0))
                    .then_with(|| a.1.cmp(&b.1))
            });
        }
        for (text, tags, blame) in b.notes {
            let t = if tags.is_empty() {
                String::new()
            } else {
                format!(" {}", tags.join(" "))
            };
            let meta = build_meta_parts(&blame, header_by, header_date, None, None, None, true);
            lines.push(format!("  note:{t}{meta}"));
            for nl in text.lines() {
                if nl.trim().is_empty() {
                    lines.push(String::new());
                } else {
                    lines.push(format!("    {}", nl.trim_end()));
                }
            }
        }
    }

    for r in &mut rules {
        r.tags.sort();
        r.tags.dedup();
        r.apply_tags.sort();
        r.apply_tags.dedup();
    }
    if canonical_sort {
        chains.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.rel.cmp(&b.rel))
                .then_with(|| a.blame.by.cmp(&b.blame.by))
                .then_with(|| a.refs.cmp(&b.refs))
        });
        rules.sort_by(|a, b| {
            a.name
                .cmp(&b.name)
                .then_with(|| a.where_expr.cmp(&b.where_expr))
                .then_with(|| a.blame.by.cmp(&b.blame.by))
        });
    }

    for c in chains {
        let meta = build_meta_parts(
            &c.blame,
            header_by,
            header_date,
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
        let meta = build_meta_parts(&r.blame, header_by, header_date, None, None, None, true);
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

    format_document(&lines.join("\n"))
}

/// Serializes an in-memory `ParsedDocument` back into formatted `.leaf` UTF-8 text using
/// the single canonical Rust renderer while preserving first-seen `@REF` block order
/// and sorting all statement `#tags` alphabetically.
pub fn serialize_document(doc: &ParsedDocument) -> String {
    let header_title = doc.header.title.as_deref().filter(|s| !s.trim().is_empty());
    let header_v11n = if doc.header.v11n.trim().is_empty() {
        "eng"
    } else {
        doc.header.v11n.as_str()
    };
    let header_by = doc
        .header
        .by
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("human:reader");
    let header_date = doc.header.date.as_deref().filter(|s| !s.trim().is_empty());

    let mut buckets: BTreeMap<String, RefBucket> = BTreeMap::new();
    let mut ref_order: Vec<String> = Vec::new();
    fn bucket_mut<'a>(
        ref_key: &str,
        buckets: &'a mut BTreeMap<String, RefBucket>,
        ref_order: &mut Vec<String>,
    ) -> &'a mut RefBucket {
        if !buckets.contains_key(ref_key) {
            ref_order.push(ref_key.to_string());
            buckets.insert(ref_key.to_string(), RefBucket::default());
        }
        buckets.get_mut(ref_key).unwrap()
    }

    for a in &doc.artifacts {
        match a {
            Artifact::Mark { ref_str, style, quote, tr, tags, blame, .. } => {
                let b = bucket_mut(ref_str, &mut buckets, &mut ref_order);
                b.marks.push((
                    style.clone(),
                    quote.clone(),
                    tr.clone(),
                    merge_tags(tags, &[]),
                    blame.clone(),
                ));
            }
            Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                if *from_chain {
                    continue;
                }
                let b = bucket_mut(from, &mut buckets, &mut ref_order);
                b.xrefs.push((to.clone(), *bidirectional, rel.clone(), blame.clone()));
            }
            Artifact::Note { ref_str, text, tags, blame, .. } => {
                let b = bucket_mut(ref_str, &mut buckets, &mut ref_order);
                b.notes.push((text.clone(), merge_tags(tags, &[]), blame.clone()));
            }
            Artifact::Read { ref_str, date, plan, tr, blame, .. } => {
                let b = bucket_mut(ref_str, &mut buckets, &mut ref_order);
                b.reads.push((date.clone(), plan.clone(), tr.clone(), blame.clone()));
            }
        }
    }

    let rules: Vec<RuleDef> = doc
        .rules
        .iter()
        .map(|r| {
            let mut rc = r.clone();
            rc.tags = merge_tags(&r.tags, &[]);
            rc.apply_tags = merge_tags(&r.apply_tags, &[]);
            rc
        })
        .collect();

    render_buckets_to_source(
        header_title,
        header_v11n,
        header_by,
        header_date,
        buckets,
        ref_order,
        doc.chains.clone(),
        rules,
        false,
    )
}

fn mark_identity_key(
    ref_str: &str,
    style: &str,
    quote: Option<&str>,
    tr: Option<&str>,
    by: &str,
) -> String {
    format!(
        "{ref_str}|{style}|{}|{}|{by}",
        quote.unwrap_or(""),
        tr.unwrap_or(""),
    )
}

fn xref_identity_key(from: &str, to: &str, bidirectional: bool, rel: &str, by: &str) -> String {
    let arrow = if bidirectional { "<->" } else { "->" };
    format!("{from}|{arrow}|{to}|{rel}|{by}")
}

fn note_identity_key(ref_str: &str, text: &str, by: &str) -> String {
    format!("{ref_str}|{}|{by}", text.trim())
}

fn read_identity_key(
    ref_str: &str,
    date: &str,
    plan: Option<&str>,
    tr: Option<&str>,
    by: &str,
) -> String {
    format!(
        "{ref_str}|{date}|{}|{}|{by}",
        plan.unwrap_or(""),
        tr.unwrap_or(""),
    )
}

fn chain_identity_key(c: &ChainDef) -> String {
    format!("{}|{}|{}|{}", c.name, c.rel, c.refs.join("->"), c.blame.by)
}

fn rule_identity_key(
    name: &str,
    where_expr: &str,
    style: Option<&str>,
    norm_apply_tags: &[String],
    by: &str,
) -> String {
    format!(
        "{name}|{where_expr}|{}|{}|{by}",
        style.unwrap_or(""),
        norm_apply_tags.join(","),
    )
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
        .unwrap_or_else(|| "human:reader".to_string());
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
    let mut next_bucket_pos = 0usize;
    let mut seen_marks: HashMap<String, usize> = HashMap::new();
    let mut seen_xrefs: HashMap<String, usize> = HashMap::new();
    let mut seen_notes: HashMap<String, usize> = HashMap::new();
    let mut seen_reads: HashMap<String, usize> = HashMap::new();
    let mut seen_chains: HashMap<String, usize> = HashMap::new();
    let mut seen_rules: HashMap<String, usize> = HashMap::new();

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
                    let key = mark_identity_key(
                        ref_str,
                        style,
                        quote.as_deref(),
                        tr.as_deref(),
                        &blame.by,
                    );
                    if opts.dedupe {
                        if let Some(&idx) = seen_marks.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().marks[idx];
                            existing.3 = merge_tags(&existing.3, &merged);
                            existing.4 = merge_blame(&existing.4, blame);
                            skipped_duplicates += 1;
                            continue;
                        }
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let pos = next_bucket_pos;
                        next_bucket_pos += 1;
                        RefBucket { first_pos: pos, ..Default::default() }
                    });
                    let idx = entry.marks.len();
                    entry.marks.push((
                        style.clone(),
                        quote.clone(),
                        tr.clone(),
                        merged,
                        blame.clone(),
                    ));
                    if opts.dedupe {
                        seen_marks.insert(key, idx);
                    }
                    added += 1;
                }
                Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                    if *from_chain {
                        continue;
                    }
                    let key = xref_identity_key(from, to, *bidirectional, rel, &blame.by);
                    if opts.dedupe {
                        if let Some(&idx) = seen_xrefs.get(&key) {
                            let existing = &mut buckets.get_mut(from).unwrap().xrefs[idx];
                            existing.3 = merge_blame(&existing.3, blame);
                            skipped_duplicates += 1;
                            continue;
                        }
                    }
                    let entry = buckets.entry(from.clone()).or_insert_with(|| {
                        let pos = next_bucket_pos;
                        next_bucket_pos += 1;
                        RefBucket { first_pos: pos, ..Default::default() }
                    });
                    let idx = entry.xrefs.len();
                    entry.xrefs.push((
                        to.clone(),
                        *bidirectional,
                        rel.clone(),
                        blame.clone(),
                    ));
                    if opts.dedupe {
                        seen_xrefs.insert(key, idx);
                    }
                    added += 1;
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = note_identity_key(ref_str, text, &blame.by);
                    if opts.dedupe {
                        if let Some(&idx) = seen_notes.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().notes[idx];
                            existing.1 = merge_tags(&existing.1, &merged);
                            existing.2 = merge_blame(&existing.2, blame);
                            skipped_duplicates += 1;
                            continue;
                        }
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let pos = next_bucket_pos;
                        next_bucket_pos += 1;
                        RefBucket { first_pos: pos, ..Default::default() }
                    });
                    let idx = entry.notes.len();
                    entry.notes.push((
                        text.clone(),
                        merged,
                        blame.clone(),
                    ));
                    if opts.dedupe {
                        seen_notes.insert(key, idx);
                    }
                    added += 1;
                }
                Artifact::Read { ref_str, date, plan, tr, blame, .. } => {
                    let key = read_identity_key(
                        ref_str,
                        date,
                        plan.as_deref(),
                        tr.as_deref(),
                        &blame.by,
                    );
                    if opts.dedupe {
                        if let Some(&idx) = seen_reads.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().reads[idx];
                            existing.3 = merge_blame(&existing.3, blame);
                            skipped_duplicates += 1;
                            continue;
                        }
                    }
                    let entry = buckets.entry(ref_str.clone()).or_insert_with(|| {
                        let pos = next_bucket_pos;
                        next_bucket_pos += 1;
                        RefBucket { first_pos: pos, ..Default::default() }
                    });
                    let idx = entry.reads.len();
                    entry.reads.push((
                        date.clone(),
                        plan.clone(),
                        tr.clone(),
                        blame.clone(),
                    ));
                    if opts.dedupe {
                        seen_reads.insert(key, idx);
                    }
                    added += 1;
                }
            }
        }

        for c in &doc.chains {
            let key = chain_identity_key(c);
            if opts.dedupe {
                if let Some(&idx) = seen_chains.get(&key) {
                    chains[idx].blame = merge_blame(&chains[idx].blame, &c.blame);
                    skipped_duplicates += 1;
                    continue;
                }
            }
            let idx = chains.len();
            chains.push(c.clone());
            if opts.dedupe {
                seen_chains.insert(key, idx);
            }
            added += 1;
        }

        for r in &doc.rules {
            let norm_apply_tags = merge_tags(&r.apply_tags, &[]);
            let key = rule_identity_key(
                &r.name,
                &r.where_expr,
                r.style.as_deref(),
                &norm_apply_tags,
                &r.blame.by,
            );
            if opts.dedupe {
                if let Some(&idx) = seen_rules.get(&key) {
                    if rules[idx].style.is_some() {
                        let incoming_tags = merge_tags(&r.tags, &per_file_tags);
                        rules[idx].tags = merge_tags(&rules[idx].tags, &incoming_tags);
                    }
                    rules[idx].blame = merge_blame(&rules[idx].blame, &r.blame);
                    skipped_duplicates += 1;
                    continue;
                }
            }
            let mut rc = r.clone();
            rc.apply_tags = norm_apply_tags;
            if rc.style.is_some() {
                rc.tags = merge_tags(&r.tags, &per_file_tags);
            }
            let idx = rules.len();
            rules.push(rc);
            if opts.dedupe {
                seen_rules.insert(key, idx);
            }
            added += 1;
        }
    }

    let mut refs: Vec<String> = buckets.keys().cloned().collect();
    refs.sort_by(|a, b| {
        let ba = &buckets[a];
        let bb = &buckets[b];
        match opts.order {
            OrderMode::Recent => {
                let (_, la) = ba.date_bounds();
                let (_, lb) = bb.date_bounds();
                match (la.is_empty(), lb.is_empty()) {
                    (true, true) => ba.first_pos.cmp(&bb.first_pos),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => lb.cmp(&la).then_with(|| ba.first_pos.cmp(&bb.first_pos)),
                }
            }
            OrderMode::Canonical => compare_canonical_ref(a, b),
            OrderMode::Chronological => {
                let (ea, _) = ba.date_bounds();
                let (eb, _) = bb.date_bounds();
                match (ea.is_empty(), eb.is_empty()) {
                    (true, true) => ba.first_pos.cmp(&bb.first_pos),
                    (true, false) => std::cmp::Ordering::Greater,
                    (false, true) => std::cmp::Ordering::Less,
                    (false, false) => ea.cmp(&eb).then_with(|| ba.first_pos.cmp(&bb.first_pos)),
                }
            }
        }
    });

    let source = render_buckets_to_source(
        header_title.as_deref(),
        &header_v11n,
        &header_by,
        header_date.as_deref(),
        buckets,
        refs,
        chains,
        rules,
        opts.order == OrderMode::Canonical,
    );

    CombineResult {
        source,
        added,
        skipped_duplicates,
        files_merged: files.len(),
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncMergeStats {
    pub kept_local: usize,
    pub kept_remote: usize,
    pub respected_deletions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeafSyncMergeResult {
    pub merged: String,
    pub changed: bool,
    pub strategy: &'static str, // "identical" | "fast-forward-local" | "fast-forward-remote" | "merged-3way" | "merged-union"
    pub stats: SyncMergeStats,
}

fn blame_sig(b: &Blame) -> String {
    format!(
        "{}|{}|{}|{}",
        b.by,
        b.verified_by.as_deref().unwrap_or(""),
        b.verified_date.as_deref().unwrap_or(""),
        b.date.as_deref().unwrap_or("")
    )
}

fn merge_blame(local: &Blame, remote: &Blame) -> Blame {
    // Never lose a human verification stamp or original date if either side has one
    let mut out = if local.verified_by.is_some() && remote.verified_by.is_none() {
        local.clone()
    } else if remote.verified_by.is_some() && local.verified_by.is_none() {
        remote.clone()
    } else if local.verified_by.is_some() && remote.verified_by.is_some() {
        if remote.verified_date.as_deref().unwrap_or("") > local.verified_date.as_deref().unwrap_or("") {
            remote.clone()
        } else {
            local.clone()
        }
    } else {
        local.clone()
    };
    if out.date.is_none() {
        out.date = local.date.clone().or_else(|| remote.date.clone());
    }
    out
}

fn merge_keyed_map<T: Clone>(
    base_map: Option<&BTreeMap<String, T>>,
    local_map: &BTreeMap<String, T>,
    remote_map: &BTreeMap<String, T>,
    sig_of: impl Fn(&T) -> String,
    combine_both: impl Fn(&T, &T) -> T,
    stats: &mut SyncMergeStats,
) -> Vec<T> {
    let mut keys: Vec<&String> = local_map.keys().collect();
    for k in remote_map.keys() {
        if !local_map.contains_key(k) {
            keys.push(k);
        }
    }
    keys.sort();
    let mut out = Vec::with_capacity(keys.len());
    for key in keys {
        let l = local_map.get(key);
        let r = remote_map.get(key);
        let b = base_map.and_then(|m| m.get(key));
        match (l, r) {
            (Some(lv), Some(rv)) => {
                if let Some(bv) = b {
                    let b_sig = sig_of(bv);
                    let l_sig = sig_of(lv);
                    let r_sig = sig_of(rv);
                    if l_sig == b_sig && r_sig != b_sig {
                        out.push(rv.clone());
                        continue;
                    }
                    if r_sig == b_sig && l_sig != b_sig {
                        out.push(lv.clone());
                        continue;
                    }
                }
                out.push(combine_both(lv, rv));
            }
            (Some(lv), None) => {
                if b.is_some_and(|bv| sig_of(bv) == sig_of(lv)) {
                    stats.respected_deletions += 1;
                } else {
                    out.push(lv.clone());
                    stats.kept_local += 1;
                }
            }
            (None, Some(rv)) => {
                if b.is_some_and(|bv| sig_of(bv) == sig_of(rv)) {
                    stats.respected_deletions += 1;
                } else {
                    out.push(rv.clone());
                    stats.kept_remote += 1;
                }
            }
            (None, None) => {}
        }
    }
    out
}

fn pick_opt_header(base: Option<&str>, local: Option<&str>, remote: Option<&str>) -> Option<String> {
    match base {
        None => local.or(remote).map(str::to_string),
        Some(b) => {
            let l_changed = local != Some(b);
            let r_changed = remote != Some(b);
            if l_changed && !r_changed {
                local.map(str::to_string)
            } else if r_changed && !l_changed {
                remote.map(str::to_string)
            } else {
                local.or(remote).map(str::to_string)
            }
        }
    }
}

/// Semantic 3-way (or 2-way union) `.leaf` merge shared by the browser, Durable Object
/// study rooms, local folder sync, optional GitHub sync, and the CLI.
pub fn merge_leaf_for_sync(
    local_source: &str,
    remote_source: &str,
    base_source: Option<&str>,
) -> LeafSyncMergeResult {
    let norm = |s: &str| s.replace("\r\n", "\n").trim().to_string();
    let l_norm = norm(local_source);
    let r_norm = norm(remote_source);
    let b_norm = base_source.map(norm);

    if l_norm == r_norm {
        return LeafSyncMergeResult {
            merged: remote_source.to_string(),
            changed: false,
            strategy: "identical",
            stats: SyncMergeStats::default(),
        };
    }
    if b_norm.as_deref() == Some(l_norm.as_str()) {
        return LeafSyncMergeResult {
            merged: remote_source.to_string(),
            changed: true,
            strategy: "fast-forward-remote",
            stats: SyncMergeStats {
                kept_local: 0,
                kept_remote: 1,
                respected_deletions: 0,
            },
        };
    }
    if b_norm.as_deref() == Some(r_norm.as_str()) {
        return LeafSyncMergeResult {
            merged: local_source.to_string(),
            changed: false,
            strategy: "fast-forward-local",
            stats: SyncMergeStats {
                kept_local: 1,
                kept_remote: 0,
                respected_deletions: 0,
            },
        };
    }

    let base_doc = base_source.map(parse_document);
    let local_doc = parse_document(local_source);
    let remote_doc = parse_document(remote_source);

    type MarkVal = (String, String, Option<String>, Option<String>, Vec<String>, Blame);
    type XrefVal = (String, String, bool, String, Blame);
    type NoteVal = (String, String, Vec<String>, Blame);
    type ReadVal = (String, String, Option<String>, Option<String>, Blame);

    struct IndexedDoc {
        marks: BTreeMap<String, MarkVal>,
        xrefs: BTreeMap<String, XrefVal>,
        notes: BTreeMap<String, NoteVal>,
        reads: BTreeMap<String, ReadVal>,
        chains: BTreeMap<String, ChainDef>,
        rules: BTreeMap<String, RuleDef>,
    }

    let index_doc = |doc: &ParsedDocument| {
        let mut idx = IndexedDoc {
            marks: BTreeMap::new(),
            xrefs: BTreeMap::new(),
            notes: BTreeMap::new(),
            reads: BTreeMap::new(),
            chains: BTreeMap::new(),
            rules: BTreeMap::new(),
        };
        for a in &doc.artifacts {
            match a {
                Artifact::Mark { ref_str, style, quote, tr, tags, blame, .. } => {
                    let k = mark_identity_key(
                        ref_str,
                        style,
                        quote.as_deref(),
                        tr.as_deref(),
                        &blame.by,
                    );
                    let norm_tags = merge_tags(tags, &[]);
                    idx.marks
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_tags(&existing.4, &norm_tags);
                            existing.5 = merge_blame(&existing.5, blame);
                        })
                        .or_insert_with(|| {
                            (
                                ref_str.clone(),
                                style.clone(),
                                quote.clone(),
                                tr.clone(),
                                norm_tags,
                                blame.clone(),
                            )
                        });
                }
                Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                    if *from_chain {
                        continue;
                    }
                    let k = xref_identity_key(from, to, *bidirectional, rel, &blame.by);
                    idx.xrefs
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_blame(&existing.4, blame);
                        })
                        .or_insert_with(|| {
                            (from.clone(), to.clone(), *bidirectional, rel.clone(), blame.clone())
                        });
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let k = note_identity_key(ref_str, text, &blame.by);
                    let norm_tags = merge_tags(tags, &[]);
                    idx.notes
                        .entry(k)
                        .and_modify(|existing| {
                            existing.2 = merge_tags(&existing.2, &norm_tags);
                            existing.3 = merge_blame(&existing.3, blame);
                        })
                        .or_insert_with(|| {
                            (ref_str.clone(), text.clone(), norm_tags, blame.clone())
                        });
                }
                Artifact::Read { ref_str, date, plan, tr, blame, .. } => {
                    let k = read_identity_key(
                        ref_str,
                        date,
                        plan.as_deref(),
                        tr.as_deref(),
                        &blame.by,
                    );
                    idx.reads
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_blame(&existing.4, blame);
                        })
                        .or_insert_with(|| {
                            (ref_str.clone(), date.clone(), plan.clone(), tr.clone(), blame.clone())
                        });
                }
            }
        }
        for c in &doc.chains {
            let k = chain_identity_key(c);
            idx.chains
                .entry(k)
                .and_modify(|existing| {
                    existing.blame = merge_blame(&existing.blame, &c.blame);
                })
                .or_insert_with(|| c.clone());
        }
        for r in &doc.rules {
            let mut norm_rule = r.clone();
            norm_rule.tags = merge_tags(&r.tags, &[]);
            norm_rule.apply_tags = merge_tags(&r.apply_tags, &[]);
            let k = rule_identity_key(
                &norm_rule.name,
                &norm_rule.where_expr,
                norm_rule.style.as_deref(),
                &norm_rule.apply_tags,
                &norm_rule.blame.by,
            );
            idx.rules
                .entry(k)
                .and_modify(|existing| {
                    if existing.style.is_some() {
                        existing.tags = merge_tags(&existing.tags, &norm_rule.tags);
                    }
                    existing.blame = merge_blame(&existing.blame, &norm_rule.blame);
                })
                .or_insert(norm_rule);
        }
        idx
    };

    let b_idx = base_doc.as_ref().map(index_doc);
    let l_idx = index_doc(&local_doc);
    let r_idx = index_doc(&remote_doc);

    let mut stats = SyncMergeStats::default();
    let marks = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.marks),
        &l_idx.marks,
        &r_idx.marks,
        |v| format!("{}|{}", v.4.join(","), blame_sig(&v.5)),
        |l, r| (l.0.clone(), l.1.clone(), l.2.clone(), l.3.clone(), merge_tags(&l.4, &r.4), merge_blame(&l.5, &r.5)),
        &mut stats,
    );
    let xrefs = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.xrefs),
        &l_idx.xrefs,
        &r_idx.xrefs,
        |v| blame_sig(&v.4),
        |l, r| (l.0.clone(), l.1.clone(), l.2, l.3.clone(), merge_blame(&l.4, &r.4)),
        &mut stats,
    );
    let notes = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.notes),
        &l_idx.notes,
        &r_idx.notes,
        |v| format!("{}|{}", v.2.join(","), blame_sig(&v.3)),
        |l, r| (l.0.clone(), l.1.clone(), merge_tags(&l.2, &r.2), merge_blame(&l.3, &r.3)),
        &mut stats,
    );
    let reads = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.reads),
        &l_idx.reads,
        &r_idx.reads,
        |v| blame_sig(&v.4),
        |l, r| (l.0.clone(), l.1.clone(), l.2.clone(), l.3.clone(), merge_blame(&l.4, &r.4)),
        &mut stats,
    );
    let chains = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.chains),
        &l_idx.chains,
        &r_idx.chains,
        |c| blame_sig(&c.blame),
        |l, r| {
            let mut out = l.clone();
            out.blame = merge_blame(&l.blame, &r.blame);
            out
        },
        &mut stats,
    );
    let rules = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.rules),
        &l_idx.rules,
        &r_idx.rules,
        |r| format!("{}|{}", r.tags.join(","), blame_sig(&r.blame)),
        |l, r| {
            let mut out = l.clone();
            out.tags = merge_tags(&l.tags, &r.tags);
            out.blame = merge_blame(&l.blame, &r.blame);
            out
        },
        &mut stats,
    );

    let header_title = pick_opt_header(
        base_doc.as_ref().and_then(|d| d.header.title.as_deref()),
        local_doc.header.title.as_deref(),
        remote_doc.header.title.as_deref(),
    );
    let header_v11n = pick_opt_header(
        base_doc.as_ref().map(|d| d.header.v11n.as_str()),
        Some(local_doc.header.v11n.as_str()),
        Some(remote_doc.header.v11n.as_str()),
    )
    .unwrap_or_else(|| "eng".to_string());
    let header_by = pick_opt_header(
        base_doc.as_ref().and_then(|d| d.header.by.as_deref()),
        local_doc.header.by.as_deref(),
        remote_doc.header.by.as_deref(),
    )
    .unwrap_or_else(|| "human:reader".to_string());
    let header_date = pick_opt_header(
        base_doc.as_ref().and_then(|d| d.header.date.as_deref()),
        local_doc.header.date.as_deref(),
        remote_doc.header.date.as_deref(),
    );

    let mut buckets: BTreeMap<String, RefBucket> = BTreeMap::new();
    for (ref_str, style, quote, tr, tags, blame) in marks {
        buckets.entry(ref_str).or_default().marks.push((style, quote, tr, tags, blame));
    }
    for (from, to, bidir, rel, blame) in xrefs {
        buckets.entry(from).or_default().xrefs.push((to, bidir, rel, blame));
    }
    for (ref_str, text, tags, blame) in notes {
        buckets.entry(ref_str).or_default().notes.push((text, tags, blame));
    }
    for (ref_str, date, plan, tr, blame) in reads {
        buckets.entry(ref_str).or_default().reads.push((date, plan, tr, blame));
    }

    let mut refs: Vec<String> = buckets.keys().cloned().collect();
    refs.sort_by(|a, b| compare_canonical_ref(a, b));
    let formatted = render_buckets_to_source(
        header_title.as_deref(),
        &header_v11n,
        &header_by,
        header_date.as_deref(),
        buckets,
        refs,
        chains,
        rules,
        true,
    );
    let changed = norm(&formatted) != l_norm;
    LeafSyncMergeResult {
        merged: formatted,
        changed,
        strategy: if base_doc.is_some() { "merged-3way" } else { "merged-union" },
        stats,
    }
}

// ---------------------------------------------------------------------------
// Single-Source Semantic Diff & Non-Substantive Change Suppression
// ---------------------------------------------------------------------------

fn norm_raw_leaf_for_diff(source: &str) -> String {
    source.replace("\r\n", "\n").trim_end().to_string()
}

fn canonicalize_for_semantic_diff(source: &str) -> (String, bool) {
    let raw_norm = norm_raw_leaf_for_diff(source);
    if raw_norm.trim().is_empty() {
        return (String::new(), true);
    }
    let parsed = parse_document(source);
    if parsed.diagnostics.iter().any(|d| d.severity == "error") {
        return (raw_norm, false);
    }
    let canonical = canonicalize_document(source);
    (norm_raw_leaf_for_diff(&canonical), true)
}

/// Canonicalizes a `.leaf` document when it parses without syntax errors; otherwise returns
/// the normalized raw source untouched so broken edits are never silently stripped.
pub fn safe_canonicalize_document(source: &str) -> String {
    let (text, _) = canonicalize_for_semantic_diff(source);
    if text.is_empty() {
        String::new()
    } else {
        format!("{text}\n")
    }
}

/// Returns `true` ONLY when `before` and `after` have a genuine semantic `.leaf` difference.
/// Pure formatting/ordering churn (block reorderings via `OrderMode`, statement reorderings,
/// tag-order swaps, comments, or whitespace) returns `false`.
/// Falls back to normalized raw comparison whenever either side has parse errors so broken
/// edits are never silently hidden.
pub fn has_semantic_leaf_changes(before: &str, after: &str) -> bool {
    let raw_a = norm_raw_leaf_for_diff(before);
    let raw_b = norm_raw_leaf_for_diff(after);
    if raw_a == raw_b {
        return false;
    }
    let (canon_a, ok_a) = canonicalize_for_semantic_diff(before);
    let (canon_b, ok_b) = canonicalize_for_semantic_diff(after);
    if ok_a && ok_b {
        return canon_a != canon_b;
    }
    true
}

/// Normalizes a `(before, after)` `.leaf` pair into canonical form when both sides parse cleanly
/// (or are empty), eliminating block-order, statement-order, and tag-order noise from diffs.
pub fn prepare_semantic_leaf_diff_pair(before: &str, after: &str) -> (String, String) {
    let raw_a = norm_raw_leaf_for_diff(before);
    let raw_b = norm_raw_leaf_for_diff(after);
    if raw_a == raw_b {
        return (raw_a, raw_b);
    }
    let (canon_a, ok_a) = canonicalize_for_semantic_diff(before);
    let (canon_b, ok_b) = canonicalize_for_semantic_diff(after);
    if ok_a && ok_b {
        return (canon_a, canon_b);
    }
    (raw_a, raw_b)
}
