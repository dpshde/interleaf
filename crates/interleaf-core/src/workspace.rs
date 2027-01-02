use crate::parser::{
    draft_fence_open, format_actor, format_document, is_draft_fence_close_with,
    is_placeholder_actor, parse_actor, parse_document, ActorKind, Artifact, Blame, ChainDef,
    DocHeader, ParsedDocument, RuleDef,
};
use crate::refs::compare_canonical_ref;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;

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
    pub via: Option<String>,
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
        // Strip apostrophes inside words (`God's Word!` -> `#gods-word`, `don't` -> `#dont`)
        if matches!(ch, '\'' | '\u{2019}' | '\u{2018}' | '\u{02BC}') {
            continue;
        }
        if ch.is_alphanumeric() || (!out.is_empty() && crate::phrase::is_combining_word_mark(ch)) || ch == '_' || ch == '-' {
            if ch == '-' {
                if !last_dash && !out.is_empty() {
                    out.push('-');
                    last_dash = true;
                }
            } else {
                for lc in ch.to_lowercase() {
                    out.push(lc);
                }
                last_dash = false;
            }
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
    }
    let clean = out.trim_matches('-');
    if clean.is_empty() {
        return None;
    }
    if clean.chars().next().is_some_and(char::is_alphabetic) {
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
            drafts: Vec::new(),
            diagnostics: Vec::new(),
        };
    }

    let mut primary_header: Option<DocHeader> = None;
    let mut artifacts = Vec::new();
    let mut chains = Vec::new();
    let mut rules = Vec::new();
    let mut drafts = Vec::new();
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
        for mut dr in doc.drafts {
            dr.source_file = Some(f.name.clone());
            drafts.push(dr);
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
        drafts,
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
        parts.push(format!("by {}", format_actor(&blame.by)));
    }
    if let Some(ref via) = blame.via {
        parts.push(format!("via {}", format_actor(via)));
    }
    if let Some(ref vb) = blame.verified_by {
        let fvb = format_actor(vb);
        match blame.verified_date {
            Some(ref vd) => parts.push(format!("verified {fvb} {vd}")),
            None => parts.push(format!("verified {fvb}")),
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
    for ext in &blame.extra_meta {
        let trimmed = ext.trim();
        if !trimmed.is_empty() && !parts.iter().any(|p| p == trimmed) {
            parts.push(trimmed.to_string());
        }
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
    reads: Vec<(String, Option<String>, Option<String>, Vec<String>, Blame)>,
}

impl RefBucket {
    fn date_bounds(&self) -> (String, String) {
        let mut dates: Vec<&str> = Vec::new();
        for (d, _, _, _, _) in &self.reads {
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

#[derive(Debug, Clone, Default)]
struct DocComments {
    header: Vec<String>,
    by_block: BTreeMap<String, Vec<String>>,
    trailing: Vec<String>,
    draft_blocks: Vec<String>,
    /// Indented `  ::: ... :::` draft blocks owned by a specific canonical `@REF` block.
    ref_draft_blocks: BTreeMap<String, Vec<String>>,
}

fn extract_quoted_block_name(rest: &str) -> Option<String> {
    let s = rest.trim_start();
    if !s.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut escaped = false;
    for ch in s[1..].chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            return Some(out);
        }
        out.push(ch);
    }
    None
}

fn extract_doc_comments(source: &str) -> DocComments {
    let mut out = DocComments::default();
    let lines: Vec<&str> = source.lines().collect();
    let mut pending: Vec<String> = Vec::new();
    let mut seen_any_block = false;
    let mut in_note = false;
    let mut note_indent = 0usize;
    let mut active_ref: Option<String> = None;
    let mut draft_fence: Option<(usize, usize, Option<String>)> = None;
    let mut cur_draft_lines: Vec<String> = Vec::new();

    for (idx, raw) in lines.iter().enumerate() {
        if let Some((open_indent, min_colons, ref owner_ref)) = draft_fence {
            if is_draft_fence_close_with(raw, open_indent, min_colons) {
                if let Some(canon) = owner_ref {
                    cur_draft_lines.push(format!("  {}", raw.trim()));
                    out.ref_draft_blocks
                        .entry(canon.clone())
                        .or_default()
                        .push(cur_draft_lines.join("\n"));
                } else {
                    cur_draft_lines.push(raw.trim().to_string());
                    out.draft_blocks.push(cur_draft_lines.join("\n"));
                }
                cur_draft_lines.clear();
                draft_fence = None;
            } else {
                cur_draft_lines.push(raw.trim_end().to_string());
            }
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim();

        if in_note {
            if trimmed.is_empty() {
                let mut next_indent = 0usize;
                for later in &lines[idx + 1..] {
                    if !later.trim().is_empty() {
                        next_indent = later.len() - later.trim_start().len();
                        break;
                    }
                }
                if next_indent > note_indent {
                    continue;
                }
                in_note = false;
                continue;
            }
            if indent > note_indent {
                continue;
            }
            in_note = false;
        }

        if let Some((open_indent, colons, _)) = draft_fence_open(raw) {
            seen_any_block = true;
            cur_draft_lines.clear();
            let owner = if open_indent > 0 { active_ref.clone() } else { None };
            if owner.is_some() {
                cur_draft_lines.push(format!("  {}", raw.trim()));
            } else {
                active_ref = None;
                if !pending.is_empty() {
                    out.trailing.append(&mut pending);
                }
                cur_draft_lines.push(raw.trim().to_string());
            }
            draft_fence = Some((open_indent, colons, owner));
            continue;
        }

        if trimmed.is_empty() {
            if !pending.is_empty() && !seen_any_block {
                out.header.append(&mut pending);
            }
            continue;
        }

        if indent == 0 && trimmed.starts_with('#') {
            pending.push(trimmed.to_string());
            continue;
        }

        if indent == 0 {
            let low = trimmed.to_ascii_lowercase();
            let is_header_kw = low.starts_with("title ")
                || low.starts_with("v11n ")
                || low.starts_with("by ")
                || low.starts_with("date ")
                || low.starts_with("translation ")
                || low.starts_with("status ");
            if is_header_kw {
                if !pending.is_empty() {
                    out.header.append(&mut pending);
                }
                continue;
            }
            if let Some(raw_ref) = trimmed.strip_prefix('@') {
                seen_any_block = true;
                let ref_head = raw_ref.split(" #").next().unwrap_or(raw_ref);
                let norm_ref = ref_head.replace(['\u{2013}', '\u{2014}'], "-");
                let canon = crate::refs::parse_ref_canonical(&norm_ref)
                    .unwrap_or_else(|| norm_ref.trim().to_string());
                active_ref = Some(canon.clone());
                if !pending.is_empty() {
                    out.by_block
                        .entry(format!("@{canon}"))
                        .or_default()
                        .append(&mut pending);
                }
                continue;
            }
            if low.starts_with("chain ") {
                seen_any_block = true;
                active_ref = None;
                if !pending.is_empty() {
                    if let Some(name) = extract_quoted_block_name(&trimmed[6..]) {
                        out.by_block
                            .entry(format!("chain:{name}"))
                            .or_default()
                            .append(&mut pending);
                    } else {
                        out.trailing.append(&mut pending);
                    }
                }
                continue;
            }
            if low.starts_with("rule ") {
                seen_any_block = true;
                active_ref = None;
                if !pending.is_empty() {
                    if let Some(name) = extract_quoted_block_name(&trimmed[5..]) {
                        out.by_block
                            .entry(format!("rule:{name}"))
                            .or_default()
                            .append(&mut pending);
                    } else {
                        out.trailing.append(&mut pending);
                    }
                }
                continue;
            }
        } else {
            let low = trimmed.to_ascii_lowercase();
            if low == "note:" || low.starts_with("note: ") || low.starts_with("note :") {
                in_note = true;
                note_indent = indent;
            }
        }
    }

    if !pending.is_empty() {
        if !seen_any_block {
            out.header.append(&mut pending);
        } else {
            out.trailing.append(&mut pending);
        }
    }
    out
}

fn merge_vec_3way(b_opt: Option<&Vec<String>>, l: &[String], r: &[String]) -> Vec<String> {
    let base_set: HashSet<&str> = b_opt
        .map(|v| v.iter().map(String::as_str).collect())
        .unwrap_or_default();
    let remote_set: HashSet<&str> = r.iter().map(String::as_str).collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for item in l {
        let keep = remote_set.contains(item.as_str()) || !base_set.contains(item.as_str());
        if keep && seen.insert(item.clone()) {
            out.push(item.clone());
        }
    }
    for item in r {
        let keep = !base_set.contains(item.as_str());
        if keep && seen.insert(item.clone()) {
            out.push(item.clone());
        }
    }
    out
}

fn merge_doc_comments_3way(
    base: Option<&DocComments>,
    local: &DocComments,
    remote: &DocComments,
) -> DocComments {
    // 3-way set merge for comments and closed draft blocks so deleting, editing, or
    // converting a comment/draft on one side never resurrects the old copy from the other,
    // while additions on either side (and 2-way unions when base is None) are preserved.
    let mut merged = DocComments {
        header: merge_vec_3way(
            base.map(|b| &b.header),
            &local.header,
            &remote.header,
        ),
        by_block: BTreeMap::new(),
        trailing: merge_vec_3way(
            base.map(|b| &b.trailing),
            &local.trailing,
            &remote.trailing,
        ),
        draft_blocks: merge_vec_3way(
            base.map(|b| &b.draft_blocks),
            &local.draft_blocks,
            &remote.draft_blocks,
        ),
        ref_draft_blocks: BTreeMap::new(),
    };

    let mut block_keys: BTreeSet<&String> = BTreeSet::new();
    for k in local.by_block.keys().chain(remote.by_block.keys()) {
        block_keys.insert(k);
    }
    for k in block_keys {
        let l = local.by_block.get(k).map(Vec::as_slice).unwrap_or(&[]);
        let r = remote.by_block.get(k).map(Vec::as_slice).unwrap_or(&[]);
        let b = base.and_then(|bm| bm.by_block.get(k));
        let mv = merge_vec_3way(b, l, r);
        if !mv.is_empty() {
            merged.by_block.insert(k.clone(), mv);
        }
    }

    let mut ref_keys: BTreeSet<&String> = BTreeSet::new();
    for k in local.ref_draft_blocks.keys().chain(remote.ref_draft_blocks.keys()) {
        ref_keys.insert(k);
    }
    for k in ref_keys {
        let l = local.ref_draft_blocks.get(k).map(Vec::as_slice).unwrap_or(&[]);
        let r = remote.ref_draft_blocks.get(k).map(Vec::as_slice).unwrap_or(&[]);
        let b = base.and_then(|bm| bm.ref_draft_blocks.get(k));
        let mv = merge_vec_3way(b, l, r);
        if !mv.is_empty() {
            merged.ref_draft_blocks.insert(k.clone(), mv);
        }
    }
    merged
}

pub fn order_document(source: &str, mode: OrderMode) -> String {
    let comments = extract_doc_comments(source);
    let has_comments = !comments.header.is_empty()
        || !comments.by_block.is_empty()
        || !comments.trailing.is_empty()
        || !comments.draft_blocks.is_empty()
        || !comments.ref_draft_blocks.is_empty();
    combine_documents_to_source_inner(
        &[LeafSourceFile {
            name: "study.leaf".into(),
            source: source.to_string(),
        }],
        &CombineOptions {
            dedupe: true,
            order: mode,
            ..Default::default()
        },
        if has_comments { Some(&comments) } else { None },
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
/// Any rearrangement of blocks/statements, comments, or change in UI sort mode yields the exact
/// same bytes (`0` Git diff lines).
pub fn canonicalize_document(source: &str) -> String {
    let extracted = extract_doc_comments(source);
    let drafts_only = if extracted.draft_blocks.is_empty() && extracted.ref_draft_blocks.is_empty() {
        None
    } else {
        let mut draft_blocks = extracted.draft_blocks;
        draft_blocks.sort();
        draft_blocks.dedup();
        let mut ref_draft_blocks = extracted.ref_draft_blocks;
        for v in ref_draft_blocks.values_mut() {
            v.sort();
            v.dedup();
        }
        Some(DocComments {
            draft_blocks,
            ref_draft_blocks,
            ..Default::default()
        })
    };
    combine_documents_to_source_inner(
        &[LeafSourceFile {
            name: "study.leaf".into(),
            source: source.to_string(),
        }],
        &CombineOptions {
            dedupe: true,
            order: OrderMode::Canonical,
            ..Default::default()
        },
        drafts_only.as_ref(),
    )
    .source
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
    chains_before_refs: bool,
    comments: Option<&DocComments>,
) -> String {
    let mut lines = Vec::new();
    if let Some(c) = comments {
        for h in &c.header {
            lines.push(h.clone());
        }
    }
    if let Some(t) = header_title {
        lines.push(format!("title \"{}\"", escape_quoted(t)));
    }
    lines.push(format!("v11n {header_v11n}"));
    lines.push(format!("by {}", format_actor(header_by)));
    if let Some(d) = header_date {
        lines.push(format!("date {d}"));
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

    let push_chains_and_rules = |lines: &mut Vec<String>, chains: &[ChainDef], rules: &[RuleDef]| {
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
            if let Some(cm) = comments {
                if let Some(block_lines) = cm.by_block.get(&format!("chain:{}", c.name)) {
                    for cl in block_lines {
                        lines.push(cl.clone());
                    }
                }
            }
            lines.push(format!("chain \"{}\"{meta}", escape_quoted(&c.name)));
            lines.push(format!("  {}", c.refs.join(" -> ")));
        }

        for r in rules {
            let meta = build_meta_parts(&r.blame, header_by, header_date, None, None, None, true);
            lines.push(String::new());
            if let Some(cm) = comments {
                if let Some(block_lines) = cm.by_block.get(&format!("rule:{}", r.name)) {
                    for cl in block_lines {
                        lines.push(cl.clone());
                    }
                }
            }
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
    };

    if chains_before_refs {
        push_chains_and_rules(&mut lines, &chains, &rules);
    }

    let mut rendered_refs: HashSet<String> = HashSet::new();
    for ref_key in refs {
        let Some(mut b) = buckets.remove(&ref_key) else {
            continue;
        };
        rendered_refs.insert(ref_key.clone());
        lines.push(String::new());
        if let Some(c) = comments {
            if let Some(block_lines) = c.by_block.get(&format!("@{ref_key}")) {
                for cl in block_lines {
                    lines.push(cl.clone());
                }
            }
        }
        lines.push(format!("@{ref_key}"));

        // Compact read lines grouped by (plan, tr, sorted tags, full blame signature)
        let mut read_groups: Vec<(
            String,
            Vec<String>,
            Option<String>,
            Option<String>,
            Vec<String>,
            Blame,
        )> = Vec::new();
        for (dt, plan, tr, mut rtags, blame) in b.reads {
            rtags.sort();
            rtags.dedup();
            let gk = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}",
                plan.as_deref().unwrap_or(""),
                tr.as_deref().unwrap_or(""),
                rtags.join(","),
                blame.by,
                blame.via.as_deref().unwrap_or(""),
                blame.status,
                blame.verified_by.as_deref().unwrap_or(""),
                blame.verified_date.as_deref().unwrap_or(""),
                blame.extra_meta.join("\x1f"),
            );
            if let Some(existing) = read_groups.iter_mut().find(|g| g.0 == gk) {
                if !existing.1.contains(&dt) {
                    existing.1.push(dt);
                }
            } else {
                read_groups.push((gk, vec![dt], plan, tr, rtags, blame));
            }
        }
        for g in &mut read_groups {
            g.1.sort();
        }
        if canonical_sort {
            read_groups.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        }
        for (_, dates, plan, tr, rtags, blame) in read_groups {
            let t = if rtags.is_empty() {
                String::new()
            } else {
                format!(" {}", rtags.join(" "))
            };
            let meta = build_meta_parts(
                &blame,
                header_by,
                header_date,
                None,
                plan.as_deref(),
                tr.as_deref(),
                false,
            );
            lines.push(format!("  read {}{t}{meta}", dates.join(", ")));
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
            let st_part = if style == "none" {
                String::new()
            } else {
                format!(" {style}")
            };
            lines.push(format!("  mark{st_part}{q}{t}{meta}"));
        }

        // Group xrefs with identical arrow/rel/full blame signature (including via/status/extra_meta)
        let mut xref_groups: Vec<(String, bool, String, Vec<String>, Blame)> = Vec::new();
        for (to, bidir, rel, blame) in b.xrefs {
            let gk = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}",
                if bidir { "<->" } else { "->" },
                rel,
                blame.by,
                blame.via.as_deref().unwrap_or(""),
                blame.status,
                blame.verified_by.as_deref().unwrap_or(""),
                blame.verified_date.as_deref().unwrap_or(""),
                blame.date.as_deref().unwrap_or(""),
                blame.extra_meta.join("\x1f"),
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
        if let Some(cm) = comments {
            if let Some(rdrafts) = cm.ref_draft_blocks.get(&ref_key) {
                for blk in rdrafts {
                    lines.push(String::new());
                    for dl in blk.split('\n') {
                        lines.push(dl.to_string());
                    }
                }
            }
        }
    }

    if !chains_before_refs {
        push_chains_and_rules(&mut lines, &chains, &rules);
    }

    // Emit any `@REF` block that currently holds ONLY indented `  :::` draft block(s)
    // strictly beneath all valid artifacts, chains, and rules.
    if let Some(cm) = comments {
        for (rkey, rdrafts) in &cm.ref_draft_blocks {
            if !rendered_refs.contains(rkey.as_str()) {
                lines.push(String::new());
                lines.push(format!("@{rkey}"));
                for blk in rdrafts {
                    for dl in blk.split('\n') {
                        lines.push(dl.to_string());
                    }
                }
            }
        }
    }

    if let Some(cm) = comments {
        if !cm.trailing.is_empty() {
            lines.push(String::new());
            for tl in &cm.trailing {
                lines.push(tl.clone());
            }
        }
        for blk in &cm.draft_blocks {
            lines.push(String::new());
            for dl in blk.split('\n') {
                lines.push(dl.to_string());
            }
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
            Artifact::Read { ref_str, date, plan, tr, tags, blame, .. } => {
                let b = bucket_mut(ref_str, &mut buckets, &mut ref_order);
                b.reads.push((date.clone(), plan.clone(), tr.clone(), merge_tags(tags, &[]), blame.clone()));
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
        false,
        None,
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
    let mut draft_blocks: Vec<String> = Vec::new();
    let mut ref_draft_blocks: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for f in files {
        let cm = extract_doc_comments(&f.source);
        for blk in cm.draft_blocks {
            if !draft_blocks.contains(&blk) {
                draft_blocks.push(blk);
            }
        }
        for (rkey, blks) in cm.ref_draft_blocks {
            let entry = ref_draft_blocks.entry(rkey).or_default();
            for blk in blks {
                if !entry.contains(&blk) {
                    entry.push(blk);
                }
            }
        }
    }
    let comments = if draft_blocks.is_empty() && ref_draft_blocks.is_empty() {
        None
    } else {
        Some(DocComments {
            draft_blocks,
            ref_draft_blocks,
            ..Default::default()
        })
    };
    combine_documents_to_source_inner(files, opts, comments.as_ref())
}

fn mediate_proposal_blame(blame: &Blame, via_actor: Option<&str>) -> Blame {
    let mut out = blame.clone();
    let Some(via) = via_actor else {
        return out;
    };
    let already_mediated = out
        .via
        .as_deref()
        .and_then(parse_actor)
        .is_some_and(|(k, _)| matches!(k, ActorKind::Ai | ActorKind::Tool));
    if !already_mediated
        && !matches!(out.actor_kind, ActorKind::Ai | ActorKind::Tool | ActorKind::Source)
    {
        out.via = Some(via.to_string());
    }
    out.verified_by = None;
    out.verified_date = None;
    out.status = "proposed";
    out
}

fn combine_documents_to_source_inner(
    files: &[LeafSourceFile],
    opts: &CombineOptions,
    comments: Option<&DocComments>,
) -> CombineResult {
    let parsed: Vec<(&LeafSourceFile, ParsedDocument)> =
        files.iter().map(|f| (f, parse_document(&f.source))).collect();

    let via_actor_owned: Option<String> = opts
        .via
        .as_deref()
        .and_then(|raw| {
            let trimmed = raw.trim();
            parse_actor(trimmed)
                .filter(|(k, _)| matches!(k, ActorKind::Ai | ActorKind::Tool))
                .map(|_| format_actor(trimmed).into_owned())
        });
    let via_actor = via_actor_owned.as_deref();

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
                    let eff_blame = mediate_proposal_blame(blame, via_actor);
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = mark_identity_key(
                        ref_str,
                        style,
                        quote.as_deref(),
                        tr.as_deref(),
                        &eff_blame.by,
                    );
                    if opts.dedupe {
                        if let Some(&idx) = seen_marks.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().marks[idx];
                            existing.3 = merge_tags(&existing.3, &merged);
                            existing.4 = merge_blame(&existing.4, &eff_blame);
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
                        eff_blame,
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
                    let eff_blame = mediate_proposal_blame(blame, via_actor);
                    let key = xref_identity_key(from, to, *bidirectional, rel, &eff_blame.by);
                    if opts.dedupe {
                        if let Some(&idx) = seen_xrefs.get(&key) {
                            let existing = &mut buckets.get_mut(from).unwrap().xrefs[idx];
                            existing.3 = merge_blame(&existing.3, &eff_blame);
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
                        eff_blame,
                    ));
                    if opts.dedupe {
                        seen_xrefs.insert(key, idx);
                    }
                    added += 1;
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let eff_blame = mediate_proposal_blame(blame, via_actor);
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = note_identity_key(ref_str, text, &eff_blame.by);
                    if opts.dedupe {
                        if let Some(&idx) = seen_notes.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().notes[idx];
                            existing.1 = merge_tags(&existing.1, &merged);
                            existing.2 = merge_blame(&existing.2, &eff_blame);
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
                        eff_blame,
                    ));
                    if opts.dedupe {
                        seen_notes.insert(key, idx);
                    }
                    added += 1;
                }
                Artifact::Read { ref_str, date, plan, tr, tags, blame, .. } => {
                    let eff_blame = mediate_proposal_blame(blame, via_actor);
                    let merged = merge_tags(tags, &per_file_tags);
                    let key = read_identity_key(
                        ref_str,
                        date,
                        plan.as_deref(),
                        tr.as_deref(),
                        &eff_blame.by,
                    );
                    if opts.dedupe {
                        if let Some(&idx) = seen_reads.get(&key) {
                            let existing = &mut buckets.get_mut(ref_str).unwrap().reads[idx];
                            existing.3 = merge_tags(&existing.3, &merged);
                            existing.4 = merge_blame(&existing.4, &eff_blame);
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
                        merged,
                        eff_blame,
                    ));
                    if opts.dedupe {
                        seen_reads.insert(key, idx);
                    }
                    added += 1;
                }
            }
        }

        for c in &doc.chains {
            let mut cc = c.clone();
            cc.blame = mediate_proposal_blame(&c.blame, via_actor);
            let key = chain_identity_key(&cc);
            if opts.dedupe {
                if let Some(&idx) = seen_chains.get(&key) {
                    chains[idx].blame = merge_blame(&chains[idx].blame, &cc.blame);
                    skipped_duplicates += 1;
                    continue;
                }
            }
            let idx = chains.len();
            chains.push(cc);
            if opts.dedupe {
                seen_chains.insert(key, idx);
            }
            added += 1;
        }

        for r in &doc.rules {
            let norm_apply_tags = merge_tags(&r.apply_tags, &[]);
            let eff_blame = mediate_proposal_blame(&r.blame, via_actor);
            let key = rule_identity_key(
                &r.name,
                &r.where_expr,
                r.style.as_deref(),
                &norm_apply_tags,
                &eff_blame.by,
            );
            if opts.dedupe {
                if let Some(&idx) = seen_rules.get(&key) {
                    if rules[idx].style.is_some() {
                        let incoming_tags = merge_tags(&r.tags, &per_file_tags);
                        rules[idx].tags = merge_tags(&rules[idx].tags, &incoming_tags);
                    }
                    rules[idx].blame = merge_blame(&rules[idx].blame, &eff_blame);
                    skipped_duplicates += 1;
                    continue;
                }
            }
            let mut rc = r.clone();
            rc.blame = eff_blame;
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
                    (true, false) => std::cmp::Ordering::Less,
                    (false, true) => std::cmp::Ordering::Greater,
                    (false, false) => la.cmp(&lb).then_with(|| ba.first_pos.cmp(&bb.first_pos)),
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
        opts.order == OrderMode::Recent,
        comments,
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
    let mut extras = b.extra_meta.clone();
    extras.sort();
    format!(
        "{}|{}|{}|{}|{}|{}",
        b.by,
        b.via.as_deref().unwrap_or(""),
        b.verified_by.as_deref().unwrap_or(""),
        b.verified_date.as_deref().unwrap_or(""),
        b.date.as_deref().unwrap_or(""),
        extras.join(",")
    )
}

fn union_extra_meta(local: &[String], remote: &[String]) -> Vec<String> {
    let mut out = local.to_vec();
    for ext in remote {
        if !out.iter().any(|existing| existing == ext) {
            out.push(ext.clone());
        }
    }
    out
}

fn merge_blame(local: &Blame, remote: &Blame) -> Blame {
    // Never lose a human verification stamp, original date, or extension metadata if either side carries it.
    // Also never demote an independently verified direct human artifact by copying `via` from a proposed side.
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
    } else if local.status == "verified" && remote.status != "verified" {
        local.clone()
    } else if remote.status == "verified" && local.status != "verified" {
        remote.clone()
    } else {
        local.clone()
    };
    if out.via.is_none() && (out.verified_by.is_some() || out.status != "verified") {
        out.via = local.via.clone().or_else(|| remote.via.clone());
    }
    if out.date.is_none() {
        out.date = local.date.clone().or_else(|| remote.date.clone());
    }
    out.extra_meta = union_extra_meta(&local.extra_meta, &remote.extra_meta);
    out
}

fn note_word_tokens(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            for low in ch.to_lowercase() {
                cur.push(low);
            }
        } else if !cur.is_empty() {
            out.insert(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.insert(cur);
    }
    out
}

fn note_edit_similarity(a: &str, b: &str) -> f64 {
    let ta = a.trim();
    let tb = b.trim();
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    let la = ta.to_lowercase();
    let lb = tb.to_lowercase();
    let min_len = la.len().min(lb.len());
    if min_len >= 24 && (la.contains(&lb) || lb.contains(&la)) {
        return 0.9;
    }
    let wa = note_word_tokens(ta);
    let wb = note_word_tokens(tb);
    let total = wa.len() + wb.len();
    if total == 0 {
        return 0.0;
    }
    let shared = wa.iter().filter(|w| wb.contains(*w)).count();
    (2.0 * shared as f64) / (total as f64)
}

fn merge_tag_delta(edited_tags: &[String], base_tags: &[String], other_tags: &[String]) -> Vec<String> {
    let mut out = merge_tags(edited_tags, &[]);
    for t in other_tags {
        if !base_tags.contains(t) && !out.contains(t) {
            out.push(t.clone());
        }
    }
    for t in base_tags {
        if !other_tags.contains(t) {
            out.retain(|x| x != t);
        }
    }
    out.sort();
    out
}

type SyncNoteVal = (String, String, Vec<String>, Blame);

fn merge_notes_smart(
    base_map: Option<&BTreeMap<String, SyncNoteVal>>,
    local_map: &BTreeMap<String, SyncNoteVal>,
    remote_map: &BTreeMap<String, SyncNoteVal>,
    stats: &mut SyncMergeStats,
) -> Vec<SyncNoteVal> {
    let sig_of = |v: &SyncNoteVal| format!("{}|{}", v.2.join(","), blame_sig(&v.3));
    let mut keys: Vec<&String> = local_map.keys().collect();
    for k in remote_map.keys() {
        if !local_map.contains_key(k) {
            keys.push(k);
        }
    }
    keys.sort();

    let mut out: Vec<SyncNoteVal> = Vec::with_capacity(keys.len());
    let mut local_added: Vec<SyncNoteVal> = Vec::new();
    let mut remote_added: Vec<SyncNoteVal> = Vec::new();
    let mut remote_changed_local_missing: Vec<(SyncNoteVal, SyncNoteVal)> = Vec::new(); // (base, remote)
    let mut local_changed_remote_missing: Vec<(SyncNoteVal, SyncNoteVal)> = Vec::new(); // (base, local)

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
                out.push((
                    lv.0.clone(),
                    lv.1.clone(),
                    merge_tags(&lv.2, &rv.2),
                    merge_blame(&lv.3, &rv.3),
                ));
            }
            (Some(lv), None) => {
                if let Some(bv) = b {
                    if sig_of(bv) == sig_of(lv) {
                        stats.respected_deletions += 1;
                    } else {
                        local_changed_remote_missing.push((bv.clone(), lv.clone()));
                    }
                } else {
                    local_added.push(lv.clone());
                }
            }
            (None, Some(rv)) => {
                if let Some(bv) = b {
                    if sig_of(bv) == sig_of(rv) {
                        stats.respected_deletions += 1;
                    } else {
                        remote_changed_local_missing.push((bv.clone(), rv.clone()));
                    }
                } else {
                    remote_added.push(rv.clone());
                }
            }
            (None, None) => {}
        }
    }

    // 3-way reconciliation: if one side edited a note's text while the other side only edited
    // its tags/blame, fold the tag/blame delta onto the edited note instead of duplicating it.
    let mut consumed_local_added = vec![false; local_added.len()];
    for (bv, rv) in remote_changed_local_missing {
        let same_group: Vec<usize> = local_added
            .iter()
            .enumerate()
            .filter(|(i, lv)| !consumed_local_added[*i] && lv.0 == bv.0 && lv.3.by == bv.3.by)
            .map(|(i, _)| i)
            .collect();
        let best = same_group
            .into_iter()
            .map(|i| (i, note_edit_similarity(&bv.1, &local_added[i].1)))
            .filter(|(_, sim)| *sim >= 0.45)
            .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(i, _)| i);
        if let Some(idx) = best {
            consumed_local_added[idx] = true;
            let lv = &local_added[idx];
            out.push((
                lv.0.clone(),
                lv.1.clone(),
                merge_tag_delta(&lv.2, &bv.2, &rv.2),
                merge_blame(&lv.3, &rv.3),
            ));
            stats.kept_local += 1;
            stats.respected_deletions += 1;
        } else {
            out.push(rv);
            stats.kept_remote += 1;
        }
    }

    let mut consumed_remote_added = vec![false; remote_added.len()];
    for (bv, lv) in local_changed_remote_missing {
        let same_group: Vec<usize> = remote_added
            .iter()
            .enumerate()
            .filter(|(i, rv)| !consumed_remote_added[*i] && rv.0 == bv.0 && rv.3.by == bv.3.by)
            .map(|(i, _)| i)
            .collect();
        let best = same_group
            .into_iter()
            .map(|i| (i, note_edit_similarity(&bv.1, &remote_added[i].1)))
            .filter(|(_, sim)| *sim >= 0.45)
            .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(i, _)| i);
        if let Some(idx) = best {
            consumed_remote_added[idx] = true;
            let rv = &remote_added[idx];
            out.push((
                rv.0.clone(),
                rv.1.clone(),
                merge_tag_delta(&rv.2, &bv.2, &lv.2),
                merge_blame(&lv.3, &rv.3),
            ));
            stats.kept_remote += 1;
            stats.respected_deletions += 1;
        } else {
            out.push(lv);
            stats.kept_local += 1;
        }
    }

    // 2-way union coalescing when no base is available: merge high-similarity in-place edits
    // by the same author on the same @REF instead of keeping both drafts forever.
    if base_map.is_none() {
        for (li, lv) in local_added.iter().enumerate() {
            if consumed_local_added[li] {
                continue;
            }
            let best_remote = remote_added
                .iter()
                .enumerate()
                .filter(|(ri, rv)| !consumed_remote_added[*ri] && rv.0 == lv.0 && rv.3.by == lv.3.by)
                .map(|(ri, rv)| (ri, note_edit_similarity(&lv.1, &rv.1)))
                .filter(|(_, sim)| *sim >= 0.75)
                .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(ri, _)| ri);
            if let Some(ri) = best_remote {
                consumed_local_added[li] = true;
                consumed_remote_added[ri] = true;
                let rv = &remote_added[ri];
                let chosen_text = if rv.1.len() > lv.1.len() {
                    rv.1.clone()
                } else {
                    lv.1.clone()
                };
                out.push((
                    lv.0.clone(),
                    chosen_text,
                    merge_tags(&lv.2, &rv.2),
                    merge_blame(&lv.3, &rv.3),
                ));
                stats.kept_local += 1;
            }
        }
    }

    for (li, lv) in local_added.into_iter().enumerate() {
        if !consumed_local_added[li] {
            out.push(lv);
            stats.kept_local += 1;
        }
    }
    for (ri, rv) in remote_added.into_iter().enumerate() {
        if !consumed_remote_added[ri] {
            out.push(rv);
            stats.kept_remote += 1;
        }
    }
    out
}

fn merge_chain_refs(local_refs: &[String], remote_refs: &[String]) -> Vec<String> {
    if remote_refs.len() >= local_refs.len() && remote_refs.starts_with(local_refs) {
        return remote_refs.to_vec();
    }
    if local_refs.len() >= remote_refs.len() && local_refs.starts_with(remote_refs) {
        return local_refs.to_vec();
    }
    let mut out = local_refs.to_vec();
    for r in remote_refs {
        if !out.contains(r) {
            out.push(r.clone());
        }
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

fn is_scratch_header(header: &DocHeader) -> bool {
    header
        .title
        .as_deref()
        .map_or(true, |t| t.trim().is_empty())
        && is_placeholder_actor(header.by.as_deref().unwrap_or(""))
}

fn pick_header_by(
    base: Option<&str>,
    local: Option<&str>,
    remote: Option<&str>,
    prefer_remote_on_union: bool,
) -> String {
    match base {
        None => {
            let l_real = local.filter(|s| !is_placeholder_actor(s));
            let r_real = remote.filter(|s| !is_placeholder_actor(s));
            let chosen = if prefer_remote_on_union {
                r_real.or(l_real).or(remote).or(local)
            } else {
                l_real.or(r_real).or(local).or(remote)
            };
            chosen.unwrap_or("human:reader").to_string()
        }
        Some(_) => pick_opt_header(base, local, remote).unwrap_or_else(|| "human:reader".to_string()),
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

    // Guard against mid-typing silent data loss during 3-way sync: if local has hard parse errors
    // (e.g. half-typed `@ROM.8.99` or unclosed quote), defer merge rather than dropping the unparsed block.
    if base_source.is_some()
        && local_doc
            .diagnostics
            .iter()
            .any(|d| d.severity == "error")
    {
        return LeafSyncMergeResult {
            merged: local_source.to_string(),
            changed: false,
            strategy: "local-parse-error-deferred",
            stats: SyncMergeStats {
                kept_local: 1,
                kept_remote: 0,
                respected_deletions: 0,
            },
        };
    }

    type MarkVal = (String, String, Option<String>, Option<String>, Vec<String>, Blame);
    type XrefVal = (String, String, bool, String, Blame);
    type NoteVal = (String, String, Vec<String>, Blame);
    type ReadVal = (String, String, Option<String>, Option<String>, Vec<String>, Blame);

    // During a 2-way union (`base_source == None`), an untitled anonymous scratch buffer
    // (`by human:reader`) must never clobber an established study's `title`, `by`, or `date`,
    // and its placeholder-authored entries adopt the resolved real owner's `by` header cleanly.
    let prefer_remote_header = base_doc.is_none()
        && is_scratch_header(&local_doc.header)
        && !is_scratch_header(&remote_doc.header);
    let pick_union_aware = |b: Option<&str>, l: Option<&str>, r: Option<&str>| -> Option<String> {
        if prefer_remote_header {
            r.or(l).map(str::to_string)
        } else {
            pick_opt_header(b, l, r)
        }
    };
    let header_title = pick_union_aware(
        base_doc.as_ref().and_then(|d| d.header.title.as_deref()),
        local_doc.header.title.as_deref(),
        remote_doc.header.title.as_deref(),
    );
    let header_v11n = pick_union_aware(
        base_doc.as_ref().map(|d| d.header.v11n.as_str()),
        Some(local_doc.header.v11n.as_str()),
        Some(remote_doc.header.v11n.as_str()),
    )
    .unwrap_or_else(|| "eng".to_string());
    let header_by = pick_header_by(
        base_doc.as_ref().and_then(|d| d.header.by.as_deref()),
        local_doc.header.by.as_deref(),
        remote_doc.header.by.as_deref(),
        prefer_remote_header,
    );
    let header_date = pick_union_aware(
        base_doc.as_ref().and_then(|d| d.header.date.as_deref()),
        local_doc.header.date.as_deref(),
        remote_doc.header.date.as_deref(),
    );

    let adopt_placeholder_by = base_doc.is_none() && !is_placeholder_actor(&header_by);
    let normalize_blame = |b: &Blame| -> Blame {
        if adopt_placeholder_by && b.actor_kind == ActorKind::Human && is_placeholder_actor(&b.by) {
            let mut next = b.clone();
            next.by = header_by.clone();
            next
        } else {
            b.clone()
        }
    };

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
                    let norm_blame = normalize_blame(blame);
                    let k = mark_identity_key(
                        ref_str,
                        style,
                        quote.as_deref(),
                        tr.as_deref(),
                        &norm_blame.by,
                    );
                    let norm_tags = merge_tags(tags, &[]);
                    idx.marks
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_tags(&existing.4, &norm_tags);
                            existing.5 = merge_blame(&existing.5, &norm_blame);
                        })
                        .or_insert_with(|| {
                            (
                                ref_str.clone(),
                                style.clone(),
                                quote.clone(),
                                tr.clone(),
                                norm_tags,
                                norm_blame,
                            )
                        });
                }
                Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                    if *from_chain {
                        continue;
                    }
                    let norm_blame = normalize_blame(blame);
                    let k = xref_identity_key(from, to, *bidirectional, rel, &norm_blame.by);
                    idx.xrefs
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_blame(&existing.4, &norm_blame);
                        })
                        .or_insert_with(|| {
                            (from.clone(), to.clone(), *bidirectional, rel.clone(), norm_blame)
                        });
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let norm_blame = normalize_blame(blame);
                    let k = note_identity_key(ref_str, text, &norm_blame.by);
                    let norm_tags = merge_tags(tags, &[]);
                    idx.notes
                        .entry(k)
                        .and_modify(|existing| {
                            existing.2 = merge_tags(&existing.2, &norm_tags);
                            existing.3 = merge_blame(&existing.3, &norm_blame);
                        })
                        .or_insert_with(|| {
                            (ref_str.clone(), text.clone(), norm_tags, norm_blame)
                        });
                }
                Artifact::Read { ref_str, date, plan, tr, tags, blame, .. } => {
                    let norm_blame = normalize_blame(blame);
                    let norm_tags = merge_tags(tags, &[]);
                    let k = read_identity_key(
                        ref_str,
                        date,
                        plan.as_deref(),
                        tr.as_deref(),
                        &norm_blame.by,
                    );
                    idx.reads
                        .entry(k)
                        .and_modify(|existing| {
                            existing.4 = merge_tags(&existing.4, &norm_tags);
                            existing.5 = merge_blame(&existing.5, &norm_blame);
                        })
                        .or_insert_with(|| {
                            (ref_str.clone(), date.clone(), plan.clone(), tr.clone(), norm_tags, norm_blame)
                        });
                }
            }
        }
        for c in &doc.chains {
            let mut norm_chain = c.clone();
            norm_chain.blame = normalize_blame(&c.blame);
            let k = format!("{}|{}", norm_chain.name, norm_chain.blame.by);
            idx.chains
                .entry(k)
                .and_modify(|existing| {
                    existing.refs = merge_chain_refs(&existing.refs, &norm_chain.refs);
                    if existing.rel == "see" && norm_chain.rel != "see" {
                        existing.rel = norm_chain.rel.clone();
                    }
                    existing.blame = merge_blame(&existing.blame, &norm_chain.blame);
                })
                .or_insert(norm_chain);
        }
        for r in &doc.rules {
            let mut norm_rule = r.clone();
            norm_rule.blame = normalize_blame(&r.blame);
            norm_rule.tags = merge_tags(&r.tags, &[]);
            norm_rule.apply_tags = merge_tags(&r.apply_tags, &[]);
            let k = format!("{}|{}", norm_rule.name, norm_rule.blame.by);
            idx.rules
                .entry(k)
                .and_modify(|existing| {
                    if existing.style.is_none() {
                        existing.style = norm_rule.style.clone();
                    }
                    existing.tags = merge_tags(&existing.tags, &norm_rule.tags);
                    existing.apply_tags = merge_tags(&existing.apply_tags, &norm_rule.apply_tags);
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
    let notes = merge_notes_smart(
        b_idx.as_ref().map(|x| &x.notes),
        &l_idx.notes,
        &r_idx.notes,
        &mut stats,
    );
    let reads = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.reads),
        &l_idx.reads,
        &r_idx.reads,
        |v| format!("{}|{}", v.4.join(","), blame_sig(&v.5)),
        |l, r| (l.0.clone(), l.1.clone(), l.2.clone(), l.3.clone(), merge_tags(&l.4, &r.4), merge_blame(&l.5, &r.5)),
        &mut stats,
    );
    let chains = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.chains),
        &l_idx.chains,
        &r_idx.chains,
        |c| format!("{}|{}|{}", c.rel, c.refs.join("->"), blame_sig(&c.blame)),
        |l, r| {
            let mut out = l.clone();
            out.refs = merge_chain_refs(&l.refs, &r.refs);
            if out.rel == "see" && r.rel != "see" {
                out.rel = r.rel.clone();
            }
            out.blame = merge_blame(&l.blame, &r.blame);
            out
        },
        &mut stats,
    );
    let rules = merge_keyed_map(
        b_idx.as_ref().map(|x| &x.rules),
        &l_idx.rules,
        &r_idx.rules,
        |r| {
            format!(
                "{}|{}|{}|{}|{}",
                r.where_expr,
                r.style.as_deref().unwrap_or(""),
                r.tags.join(","),
                r.apply_tags.join(","),
                blame_sig(&r.blame)
            )
        },
        |l, r| {
            let mut out = l.clone();
            if out.style.is_none() {
                out.style = r.style.clone();
            }
            out.tags = merge_tags(&l.tags, &r.tags);
            out.apply_tags = merge_tags(&l.apply_tags, &r.apply_tags);
            out.blame = merge_blame(&l.blame, &r.blame);
            out
        },
        &mut stats,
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
    for (ref_str, date, plan, tr, tags, blame) in reads {
        buckets.entry(ref_str).or_default().reads.push((date, plan, tr, tags, blame));
    }

    let mut local_ref_order: Vec<String> = Vec::new();
    let mut local_ref_seen: HashSet<String> = HashSet::new();
    for a in &local_doc.artifacts {
        let r = match a {
            Artifact::Mark { ref_str, .. }
            | Artifact::Note { ref_str, .. }
            | Artifact::Read { ref_str, .. } => ref_str,
            Artifact::Xref { from, from_chain, .. } if !from_chain => from,
            _ => continue,
        };
        if local_ref_seen.insert(r.clone()) {
            local_ref_order.push(r.clone());
        }
    }
    let local_is_canonical = local_ref_order
        .windows(2)
        .all(|w| compare_canonical_ref(&w[0], &w[1]) != std::cmp::Ordering::Greater);

    let mut chains_before_refs = false;
    let refs: Vec<String> = if local_is_canonical || local_ref_order.len() < 2 {
        let mut sorted: Vec<String> = buckets.keys().cloned().collect();
        sorted.sort_by(|a, b| compare_canonical_ref(a, b));
        sorted
    } else {
        // Preserve local's custom / Recent / Chronological block order while placing new remote blocks cleanly
        let mut kept_local: Vec<String> = local_ref_order
            .into_iter()
            .filter(|r| buckets.contains_key(r))
            .collect();
        let kept_set: HashSet<String> = kept_local.iter().cloned().collect();
        let mut new_remote: Vec<String> = buckets
            .keys()
            .filter(|k| !kept_set.contains(*k))
            .cloned()
            .collect();
        // Check if local looks Recent-ordered (non-decreasing latest dates, most recent at bottom)
        let local_dates: Vec<String> = kept_local
            .iter()
            .map(|r| buckets[r].date_bounds().1)
            .filter(|d| !d.is_empty())
            .collect();
        let local_looks_recent = local_dates.len() >= 2
            && local_dates.windows(2).all(|w| w[0] <= w[1])
            && local_dates.first() < local_dates.last();
        if local_looks_recent {
            chains_before_refs = true;
            // Merge new remote refs into Recent order (most recent at bottom)
            for (idx, r) in kept_local.iter().enumerate() {
                if let Some(b) = buckets.get_mut(r) {
                    b.first_pos = idx;
                }
            }
            new_remote.sort_by(|a, b| compare_canonical_ref(a, b));
            let base_pos = kept_local.len();
            for (idx, r) in new_remote.iter().enumerate() {
                if let Some(b) = buckets.get_mut(r) {
                    b.first_pos = base_pos + idx;
                }
            }
            let mut combined = kept_local;
            combined.extend(new_remote);
            combined.sort_by(|a, b| {
                let (_, la) = buckets[a].date_bounds();
                let (_, lb) = buckets[b].date_bounds();
                match (la.is_empty(), lb.is_empty()) {
                    (true, true) => buckets[a].first_pos.cmp(&buckets[b].first_pos),
                    (true, false) => std::cmp::Ordering::Less,
                    (false, true) => std::cmp::Ordering::Greater,
                    (false, false) => la
                        .cmp(&lb)
                        .then_with(|| buckets[a].first_pos.cmp(&buckets[b].first_pos)),
                }
            });
            combined
        } else {
            new_remote.sort_by(|a, b| compare_canonical_ref(a, b));
            kept_local.extend(new_remote);
            kept_local
        }
    };

    let base_comments = base_source.map(extract_doc_comments);
    let local_comments = extract_doc_comments(local_source);
    let remote_comments = extract_doc_comments(remote_source);
    let merged_comments =
        merge_doc_comments_3way(base_comments.as_ref(), &local_comments, &remote_comments);
    let has_comments = !merged_comments.header.is_empty()
        || !merged_comments.by_block.is_empty()
        || !merged_comments.trailing.is_empty()
        || !merged_comments.draft_blocks.is_empty()
        || !merged_comments.ref_draft_blocks.is_empty();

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
        chains_before_refs,
        if has_comments { Some(&merged_comments) } else { None },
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
