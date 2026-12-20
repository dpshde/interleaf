//! Single-source-of-truth semantic `.leaf` commit diff and human-readable
//! commit message generator shared by Web, Cloudflare Worker / DO cold backups,
//! native iOS (C-FFI), and Go CLI/TUI (WASM).
//!
//! Compares parsed `.leaf` ASTs (ignoring pure formatting noise such as tag
//! ordering, whitespace, comments, or block/statement ordering) so:
//! 1. Non-substantive formatting/ordering churn produces `has_changes == false`.
//! 2. Every commit gets an accurate `<= 72`-char subject line plus an itemized
//!    body describing the actual study changes (title/metadata, reads, marks,
//!    notes, xrefs, chains, and rules).

use crate::json::{push_json_escaped, push_json_str_array, push_json_usize};
use crate::parser::{parse_document, Artifact, Blame, ChainDef, RuleDef};
use crate::refs::{book_short_label, compare_canonical_ref, parse_ref};
use std::collections::{BTreeSet, HashMap, HashSet};

const MAX_SUBJECT_LEN: usize = 72;
const MAX_BODY_LINES: usize = 25;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderChange {
    pub field: &'static str,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone)]
pub struct MarkEntry {
    pub ref_str: String,
    pub style: String,
    pub quote: Option<String>,
    pub tr: Option<String>,
    pub tags: Vec<String>,
    pub blame: Blame,
}

#[derive(Debug, Clone)]
pub struct NoteEntry {
    pub ref_str: String,
    pub text: String,
    pub tags: Vec<String>,
    pub blame: Blame,
}

#[derive(Debug, Clone)]
pub struct ReadEntry {
    pub ref_str: String,
    pub date: String,
    pub plan: Option<String>,
    pub tr: Option<String>,
    pub blame: Blame,
}

#[derive(Debug, Clone)]
pub struct XrefEntry {
    pub from: String,
    pub to: String,
    pub bidirectional: bool,
    pub rel: String,
    pub blame: Blame,
}

#[derive(Debug, Clone)]
pub struct LeafCommitDiff {
    pub is_initial: bool,
    pub header_changes: Vec<HeaderChange>,
    pub reads_added: Vec<ReadEntry>,
    pub reads_removed: Vec<ReadEntry>,
    pub marks_added: Vec<MarkEntry>,
    pub marks_updated: Vec<(MarkEntry, MarkEntry)>,
    pub marks_removed: Vec<MarkEntry>,
    pub notes_added: Vec<NoteEntry>,
    pub notes_updated: Vec<(NoteEntry, NoteEntry)>,
    pub notes_removed: Vec<NoteEntry>,
    pub xrefs_added: Vec<XrefEntry>,
    pub xrefs_removed: Vec<XrefEntry>,
    pub chains_added: Vec<ChainDef>,
    pub chains_updated: Vec<(ChainDef, ChainDef)>,
    pub chains_removed: Vec<ChainDef>,
    pub rules_added: Vec<RuleDef>,
    pub rules_updated: Vec<(RuleDef, RuleDef)>,
    pub rules_removed: Vec<RuleDef>,
    pub total_changes: usize,
}

#[derive(Debug, Clone)]
pub struct LeafCommitDescription {
    pub subject: String,
    pub body: Vec<String>,
    pub message: String,
    pub has_changes: bool,
    pub is_initial: bool,
    pub total_changes: usize,
    pub diff: LeafCommitDiff,
}

fn norm_tags(tags: &[String]) -> Vec<String> {
    let mut set = BTreeSet::new();
    for raw in tags {
        let t = raw.trim().to_ascii_lowercase();
        if !t.is_empty() {
            set.insert(t);
        }
    }
    set.into_iter().collect()
}

fn norm_note_text(text: &str) -> String {
    text.replace("\r\n", "\n").trim().to_string()
}

fn collapse_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = false;
    for ch in s.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

fn norm_quote(quote: Option<&str>) -> String {
    match quote {
        Some(q) => collapse_ws(q),
        None => String::new(),
    }
}

fn truncate_text(text: &str, max_len: usize) -> String {
    let char_count = text.chars().count();
    if char_count <= max_len {
        return text.to_string();
    }
    if max_len <= 1 {
        return "…".to_string();
    }
    let prefix: String = text.chars().take(max_len - 1).collect();
    format!("{}…", prefix.trim_end())
}

fn note_excerpt(text: &str, max_len: usize) -> String {
    let normalized = text.replace("\r\n", "\n");
    let first = normalized
        .lines()
        .map(|l| {
            let t = l.trim();
            let stripped = t.trim_start_matches(|c| c == '-' || c == '*' || c == '•');
            if stripped.len() < t.len() && stripped.starts_with(char::is_whitespace) {
                stripped.trim_start()
            } else {
                t
            }
        })
        .find(|l| !l.is_empty())
        .unwrap_or("");
    truncate_text(&collapse_ws(first), max_len)
}

/// Formats canonical USFM references like `ROM.8.28` or `1CO.5.3-5` into `Rom 8:28`, `1 Cor 5:3-5`.
/// Backed by the canonical 85-book catalog in `crate::refs`.
pub fn format_readable_ref(raw_ref: &str) -> String {
    let trimmed = raw_ref.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(p) = parse_ref(trimmed) {
        let book = book_short_label(&p.book);
        return match (p.chapter, p.verse_start, p.end_chapter, p.verse_end) {
            (Some(c1), Some(v1), Some(c2), Some(v2)) if c2 != c1 => {
                format!("{book} {c1}:{v1}-{c2}:{v2}")
            }
            (Some(c), Some(v1), _, Some(v2)) if v2 != v1 => format!("{book} {c}:{v1}-{v2}"),
            (Some(c), Some(v), _, _) => format!("{book} {c}:{v}"),
            (Some(c1), None, Some(c2), None) if c2 != c1 => format!("{book} {c1}-{c2}"),
            (Some(c), None, _, _) => format!("{book} {c}"),
            (None, _, _, _) => book.to_string(),
        };
    }
    let upper = trimmed.to_ascii_uppercase();
    let book = book_short_label(&upper);
    if book != upper {
        return book.to_string();
    }
    upper.replace('.', " ")
}

/// Collapses consecutive chapter refs (`GEN.1`, `GEN.2`, `GEN.3` -> `Gen 1-3`)
/// and consecutive same-chapter verse refs (`ROM.8.1`, `ROM.8.2` -> `Rom 8:1-2`).
pub fn collapse_readable_refs(raw_refs: &[String]) -> Vec<String> {
    let mut unique: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for r in raw_refs {
        let u = r.trim().to_ascii_uppercase();
        if !u.is_empty() && seen.insert(u.clone()) {
            unique.push(u);
        }
    }
    if unique.len() <= 1 {
        return unique.iter().map(|r| format_readable_ref(r)).collect();
    }
    unique.sort_by(|a, b| compare_canonical_ref(a, b));

    let parsed: Vec<Option<crate::refs::ParsedRef>> =
        unique.iter().map(|r| parse_ref(r)).collect();

    let mut out = Vec::new();
    let mut i = 0usize;
    while i < unique.len() {
        if let Some(ref cur) = parsed[i] {
            // Single whole chapter: GEN.1
            if let (Some(start_ch), None, None) = (cur.chapter, cur.verse_start, cur.verse_end) {
                if cur.end_chapter.unwrap_or(start_ch) == start_ch {
                    let mut end_ch = start_ch;
                    while i + 1 < unique.len() {
                        if let Some(ref nxt) = parsed[i + 1] {
                            if nxt.book == cur.book
                                && nxt.verse_start.is_none()
                                && nxt.verse_end.is_none()
                                && nxt.chapter == Some(end_ch + 1)
                                && nxt.end_chapter.unwrap_or(end_ch + 1) == end_ch + 1
                            {
                                end_ch += 1;
                                i += 1;
                                continue;
                            }
                        }
                        break;
                    }
                    let label = book_short_label(&cur.book);
                    if end_ch > start_ch {
                        out.push(format!("{label} {start_ch}-{end_ch}"));
                    } else {
                        out.push(format!("{label} {start_ch}"));
                    }
                    i += 1;
                    continue;
                }
            }
            // Single verse: ROM.8.1
            if let (Some(ch), Some(start_v)) = (cur.chapter, cur.verse_start) {
                if cur.end_chapter.unwrap_or(ch) == ch && cur.verse_end.unwrap_or(start_v) == start_v {
                    let mut end_v = start_v;
                    while i + 1 < unique.len() {
                        if let Some(ref nxt) = parsed[i + 1] {
                            if nxt.book == cur.book
                                && nxt.chapter == Some(ch)
                                && nxt.end_chapter.unwrap_or(ch) == ch
                                && nxt.verse_start == Some(end_v + 1)
                                && nxt.verse_end.unwrap_or(end_v + 1) == end_v + 1
                            {
                                end_v += 1;
                                i += 1;
                                continue;
                            }
                        }
                        break;
                    }
                    let label = book_short_label(&cur.book);
                    if end_v > start_v {
                        out.push(format!("{label} {ch}:{start_v}-{end_v}"));
                    } else {
                        out.push(format!("{label} {ch}:{start_v}"));
                    }
                    i += 1;
                    continue;
                }
            }
        }
        out.push(format_readable_ref(&unique[i]));
        i += 1;
    }
    out
}

fn summarize_ref_list(raw_refs: &[String], max_show: usize) -> String {
    let collapsed = collapse_readable_refs(raw_refs);
    if collapsed.is_empty() {
        return String::new();
    }
    if collapsed.len() <= max_show {
        return collapsed.join(", ");
    }
    let shown = collapsed[..max_show].join(", ");
    format!("{shown}, +{}", collapsed.len() - max_show)
}

fn mark_sig(m: &MarkEntry) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        m.ref_str,
        m.style,
        norm_quote(m.quote.as_deref()),
        m.tr.as_deref().unwrap_or(""),
        norm_tags(&m.tags).join(","),
        m.blame.by,
        m.blame.via.as_deref().unwrap_or(""),
        m.blame.verified_by.as_deref().unwrap_or(""),
        m.blame.verified_date.as_deref().unwrap_or(""),
        m.blame.date.as_deref().unwrap_or("")
    )
}

fn mark_identity(m: &MarkEntry) -> String {
    format!(
        "{}|{}|{}|{}",
        m.ref_str,
        norm_quote(m.quote.as_deref()),
        m.tr.as_deref().unwrap_or(""),
        m.blame.by
    )
}

fn note_sig(n: &NoteEntry) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}",
        n.ref_str,
        norm_note_text(&n.text),
        norm_tags(&n.tags).join(","),
        n.blame.by,
        n.blame.via.as_deref().unwrap_or(""),
        n.blame.verified_by.as_deref().unwrap_or(""),
        n.blame.verified_date.as_deref().unwrap_or(""),
        n.blame.date.as_deref().unwrap_or("")
    )
}

fn note_identity(n: &NoteEntry) -> String {
    format!("{}|{}", n.ref_str, n.blame.by)
}

fn read_sig(r: &ReadEntry) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}",
        r.ref_str,
        r.date,
        r.plan.as_deref().unwrap_or(""),
        r.tr.as_deref().unwrap_or(""),
        r.blame.by,
        r.blame.via.as_deref().unwrap_or(""),
        r.blame.verified_by.as_deref().unwrap_or("")
    )
}

fn xref_sig(x: &XrefEntry) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}",
        x.from,
        if x.bidirectional { "<->" } else { "->" },
        x.to,
        if x.rel.is_empty() { "see" } else { x.rel.as_str() },
        x.blame.by,
        x.blame.via.as_deref().unwrap_or(""),
        x.blame.verified_by.as_deref().unwrap_or(""),
        x.blame.verified_date.as_deref().unwrap_or(""),
        x.blame.date.as_deref().unwrap_or("")
    )
}

fn chain_key(c: &ChainDef) -> String {
    format!("{}|{}", c.name, c.blame.by)
}

fn chain_sig(c: &ChainDef) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}",
        c.name,
        if c.rel.is_empty() { "see" } else { c.rel.as_str() },
        c.refs.join("->"),
        c.blame.by,
        c.blame.via.as_deref().unwrap_or(""),
        c.blame.verified_by.as_deref().unwrap_or(""),
        c.blame.verified_date.as_deref().unwrap_or(""),
        c.blame.date.as_deref().unwrap_or("")
    )
}

fn rule_key(r: &RuleDef) -> String {
    format!("{}|{}", r.name, r.blame.by)
}

fn rule_sig(r: &RuleDef) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
        r.name,
        r.where_expr.trim(),
        r.style.as_deref().unwrap_or(""),
        norm_tags(&r.tags).join(","),
        norm_tags(&r.apply_tags).join(","),
        r.blame.by,
        r.blame.via.as_deref().unwrap_or(""),
        r.blame.verified_by.as_deref().unwrap_or(""),
        r.blame.verified_date.as_deref().unwrap_or(""),
        r.blame.date.as_deref().unwrap_or("")
    )
}

/// Deterministic insertion-ordered key/value table (preserves document order, overwrites on duplicate key).
struct OrderedMap<V> {
    items: Vec<(String, V)>,
    index: HashMap<String, usize>,
}

impl<V> OrderedMap<V> {
    fn new() -> Self {
        Self { items: Vec::new(), index: HashMap::new() }
    }
    fn insert(&mut self, key: String, val: V) {
        if let Some(&idx) = self.index.get(&key) {
            self.items[idx].1 = val;
        } else {
            let idx = self.items.len();
            self.index.insert(key.clone(), idx);
            self.items.push((key, val));
        }
    }
    fn contains_key(&self, key: &str) -> bool {
        self.index.contains_key(key)
    }
    fn get(&self, key: &str) -> Option<&V> {
        self.index.get(key).map(|&idx| &self.items[idx].1)
    }
    fn iter(&self) -> impl Iterator<Item = (&str, &V)> {
        self.items.iter().map(|(k, v)| (k.as_str(), v))
    }
}

fn pair_updates<T: Clone>(
    removed: Vec<T>,
    added: Vec<T>,
    identity_fn: impl Fn(&T) -> String,
) -> (Vec<T>, Vec<T>, Vec<(T, T)>) {
    let mut rem_counts: HashMap<String, Vec<usize>> = HashMap::new();
    let mut add_counts: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, r) in removed.iter().enumerate() {
        rem_counts.entry(identity_fn(r)).or_default().push(i);
    }
    for (i, a) in added.iter().enumerate() {
        add_counts.entry(identity_fn(a)).or_default().push(i);
    }

    let mut matched_rem = vec![false; removed.len()];
    let mut matched_add = vec![false; added.len()];
    let mut updated = Vec::new();

    for (ri, r) in removed.iter().enumerate() {
        let k = identity_fn(r);
        let r_list = &rem_counts[&k];
        if r_list.len() == 1 {
            if let Some(a_list) = add_counts.get(&k) {
                if a_list.len() == 1 {
                    let ai = a_list[0];
                    matched_rem[ri] = true;
                    matched_add[ai] = true;
                    updated.push((r.clone(), added[ai].clone()));
                }
            }
        }
    }

    let remaining_removed = removed
        .into_iter()
        .enumerate()
        .filter_map(|(i, r)| if matched_rem[i] { None } else { Some(r) })
        .collect();
    let remaining_added = added
        .into_iter()
        .enumerate()
        .filter_map(|(i, a)| if matched_add[i] { None } else { Some(a) })
        .collect();
    (remaining_removed, remaining_added, updated)
}

/// Computes a semantic diff between two `.leaf` source strings.
/// Tag-order, whitespace, comment, and block/statement-ordering differences produce `total_changes == 0`.
pub fn diff_leaf_for_commit(prev_source: Option<&str>, next_source: &str) -> LeafCommitDiff {
    let next_doc = parse_document(next_source);
    let prev_doc = prev_source.map(parse_document);

    let mut header_changes = Vec::new();
    if let Some(ref prev) = prev_doc {
        let prev_title = prev.header.title.as_deref().unwrap_or("").trim();
        let next_title = next_doc.header.title.as_deref().unwrap_or("").trim();
        if prev_title != next_title {
            header_changes.push(HeaderChange {
                field: "title",
                before: prev_title.to_string(),
                after: next_title.to_string(),
            });
        }
        let prev_by = prev.header.by.as_deref().unwrap_or("").trim();
        let next_by = next_doc.header.by.as_deref().unwrap_or("").trim();
        if prev_by != next_by {
            header_changes.push(HeaderChange {
                field: "by",
                before: prev_by.to_string(),
                after: next_by.to_string(),
            });
        }
        let prev_v11n = {
            let t = prev.header.v11n.trim();
            if t.is_empty() { "eng" } else { t }
        };
        let next_v11n = {
            let t = next_doc.header.v11n.trim();
            if t.is_empty() { "eng" } else { t }
        };
        if prev_v11n != next_v11n {
            header_changes.push(HeaderChange {
                field: "v11n",
                before: prev_v11n.to_string(),
                after: next_v11n.to_string(),
            });
        }
    }

    let mut prev_marks = OrderedMap::new();
    let mut prev_notes = OrderedMap::new();
    let mut prev_reads = OrderedMap::new();
    let mut prev_xrefs = OrderedMap::new();
    let mut prev_chains = OrderedMap::new();
    let mut prev_rules = OrderedMap::new();

    let index_doc = |doc: &crate::parser::ParsedDocument,
                     marks: &mut OrderedMap<MarkEntry>,
                     notes: &mut OrderedMap<NoteEntry>,
                     reads: &mut OrderedMap<ReadEntry>,
                     xrefs: &mut OrderedMap<XrefEntry>,
                     chains: &mut OrderedMap<ChainDef>,
                     rules: &mut OrderedMap<RuleDef>| {
        for a in &doc.artifacts {
            match a {
                Artifact::Mark { ref_str, style, quote, tr, tags, blame, .. } => {
                    let e = MarkEntry {
                        ref_str: ref_str.clone(),
                        style: style.clone(),
                        quote: quote.clone(),
                        tr: tr.clone(),
                        tags: tags.clone(),
                        blame: blame.clone(),
                    };
                    marks.insert(mark_sig(&e), e);
                }
                Artifact::Note { ref_str, text, tags, blame, .. } => {
                    let e = NoteEntry {
                        ref_str: ref_str.clone(),
                        text: text.clone(),
                        tags: tags.clone(),
                        blame: blame.clone(),
                    };
                    notes.insert(note_sig(&e), e);
                }
                Artifact::Read { ref_str, date, plan, tr, blame, .. } => {
                    let e = ReadEntry {
                        ref_str: ref_str.clone(),
                        date: date.clone(),
                        plan: plan.clone(),
                        tr: tr.clone(),
                        blame: blame.clone(),
                    };
                    reads.insert(read_sig(&e), e);
                }
                Artifact::Xref { from, to, bidirectional, rel, blame, from_chain, .. } => {
                    if !*from_chain {
                        let e = XrefEntry {
                            from: from.clone(),
                            to: to.clone(),
                            bidirectional: *bidirectional,
                            rel: rel.clone(),
                            blame: blame.clone(),
                        };
                        xrefs.insert(xref_sig(&e), e);
                    }
                }
            }
        }
        for c in &doc.chains {
            chains.insert(chain_key(c), c.clone());
        }
        for r in &doc.rules {
            rules.insert(rule_key(r), r.clone());
        }
    };

    if let Some(ref prev) = prev_doc {
        index_doc(
            prev,
            &mut prev_marks,
            &mut prev_notes,
            &mut prev_reads,
            &mut prev_xrefs,
            &mut prev_chains,
            &mut prev_rules,
        );
    }

    let mut next_marks = OrderedMap::new();
    let mut next_notes = OrderedMap::new();
    let mut next_reads = OrderedMap::new();
    let mut next_xrefs = OrderedMap::new();
    let mut next_chains = OrderedMap::new();
    let mut next_rules = OrderedMap::new();
    index_doc(
        &next_doc,
        &mut next_marks,
        &mut next_notes,
        &mut next_reads,
        &mut next_xrefs,
        &mut next_chains,
        &mut next_rules,
    );

    let raw_marks_added: Vec<MarkEntry> = next_marks
        .iter()
        .filter(|(sig, _)| !prev_marks.contains_key(sig))
        .map(|(_, m)| m.clone())
        .collect();
    let raw_marks_removed: Vec<MarkEntry> = prev_marks
        .iter()
        .filter(|(sig, _)| !next_marks.contains_key(sig))
        .map(|(_, m)| m.clone())
        .collect();
    let (marks_removed, marks_added, marks_updated) =
        pair_updates(raw_marks_removed, raw_marks_added, mark_identity);

    let raw_notes_added: Vec<NoteEntry> = next_notes
        .iter()
        .filter(|(sig, _)| !prev_notes.contains_key(sig))
        .map(|(_, n)| n.clone())
        .collect();
    let raw_notes_removed: Vec<NoteEntry> = prev_notes
        .iter()
        .filter(|(sig, _)| !next_notes.contains_key(sig))
        .map(|(_, n)| n.clone())
        .collect();
    let (notes_removed, notes_added, notes_updated) =
        pair_updates(raw_notes_removed, raw_notes_added, note_identity);

    let reads_added: Vec<ReadEntry> = next_reads
        .iter()
        .filter(|(sig, _)| !prev_reads.contains_key(sig))
        .map(|(_, r)| r.clone())
        .collect();
    let reads_removed: Vec<ReadEntry> = prev_reads
        .iter()
        .filter(|(sig, _)| !next_reads.contains_key(sig))
        .map(|(_, r)| r.clone())
        .collect();

    let xrefs_added: Vec<XrefEntry> = next_xrefs
        .iter()
        .filter(|(sig, _)| !prev_xrefs.contains_key(sig))
        .map(|(_, x)| x.clone())
        .collect();
    let xrefs_removed: Vec<XrefEntry> = prev_xrefs
        .iter()
        .filter(|(sig, _)| !next_xrefs.contains_key(sig))
        .map(|(_, x)| x.clone())
        .collect();

    let mut chains_added = Vec::new();
    let mut chains_updated = Vec::new();
    let mut chains_removed = Vec::new();
    for (k, c) in next_chains.iter() {
        match prev_chains.get(k) {
            None => chains_added.push(c.clone()),
            Some(prev) if chain_sig(prev) != chain_sig(c) => {
                chains_updated.push((prev.clone(), c.clone()));
            }
            _ => {}
        }
    }
    for (k, c) in prev_chains.iter() {
        if !next_chains.contains_key(k) {
            chains_removed.push(c.clone());
        }
    }

    let mut rules_added = Vec::new();
    let mut rules_updated = Vec::new();
    let mut rules_removed = Vec::new();
    for (k, r) in next_rules.iter() {
        match prev_rules.get(k) {
            None => rules_added.push(r.clone()),
            Some(prev) if rule_sig(prev) != rule_sig(r) => {
                rules_updated.push((prev.clone(), r.clone()));
            }
            _ => {}
        }
    }
    for (k, r) in prev_rules.iter() {
        if !next_rules.contains_key(k) {
            rules_removed.push(r.clone());
        }
    }

    let total_changes = header_changes.len()
        + reads_added.len()
        + reads_removed.len()
        + marks_added.len()
        + marks_updated.len()
        + marks_removed.len()
        + notes_added.len()
        + notes_updated.len()
        + notes_removed.len()
        + xrefs_added.len()
        + xrefs_removed.len()
        + chains_added.len()
        + chains_updated.len()
        + chains_removed.len()
        + rules_added.len()
        + rules_updated.len()
        + rules_removed.len();

    LeafCommitDiff {
        is_initial: prev_doc.is_none(),
        header_changes,
        reads_added,
        reads_removed,
        marks_added,
        marks_updated,
        marks_removed,
        notes_added,
        notes_updated,
        notes_removed,
        xrefs_added,
        xrefs_removed,
        chains_added,
        chains_updated,
        chains_removed,
        rules_added,
        rules_updated,
        rules_removed,
        total_changes,
    }
}

fn plural(n: usize, singular: &str) -> String {
    if n == 1 {
        format!("{n} {singular}")
    } else {
        format!("{n} {singular}s")
    }
}

fn format_mark_change_detail(before: &MarkEntry, after: &MarkEntry) -> String {
    let mut diffs = Vec::new();
    if before.style != after.style {
        diffs.push(format!("{} -> {}", before.style, after.style));
    }
    let b_tags: BTreeSet<String> = norm_tags(&before.tags).into_iter().collect();
    let a_tags: BTreeSet<String> = norm_tags(&after.tags).into_iter().collect();
    for t in &a_tags {
        if !b_tags.contains(t) {
            diffs.push(format!("+{t}"));
        }
    }
    for t in &b_tags {
        if !a_tags.contains(t) {
            diffs.push(format!("-{t}"));
        }
    }
    if before.blame.date != after.blame.date {
        if let Some(ref d) = after.blame.date {
            diffs.push(format!("date {d}"));
        }
    }
    if diffs.is_empty() {
        after.style.clone()
    } else {
        diffs.join(", ")
    }
}

fn build_body_lines(diff: &LeafCommitDiff) -> Vec<String> {
    let mut lines = Vec::new();

    for h in &diff.header_changes {
        if h.field == "title" {
            if !h.before.is_empty() {
                lines.push(format!("~ title: \"{}\" -> \"{}\"", h.before, h.after));
            } else {
                lines.push(format!("+ title: \"{}\"", h.after));
            }
        } else {
            let b = if h.before.is_empty() { "(none)" } else { h.before.as_str() };
            let a = if h.after.is_empty() { "(none)" } else { h.after.as_str() };
            lines.push(format!("~ {}: {b} -> {a}", h.field));
        }
    }

    for r in &diff.reads_added {
        let plan_part = match r.plan.as_deref() {
            Some(p) if !p.is_empty() => format!(", plan \"{p}\""),
            _ => String::new(),
        };
        lines.push(format!("+ read @{} ({}{plan_part})", r.ref_str, r.date));
    }
    for r in &diff.reads_removed {
        let plan_part = match r.plan.as_deref() {
            Some(p) if !p.is_empty() => format!(", plan \"{p}\""),
            _ => String::new(),
        };
        lines.push(format!("- read @{} ({}{plan_part})", r.ref_str, r.date));
    }

    for m in &diff.marks_added {
        let quote_part = match m.quote.as_deref() {
            Some(q) if !q.trim().is_empty() => {
                format!(" \"{}\"", truncate_text(&norm_quote(Some(q)), 40))
            }
            _ => String::new(),
        };
        let tags = norm_tags(&m.tags);
        let tag_part = if tags.is_empty() { String::new() } else { format!(" {}", tags.join(" ")) };
        lines.push(format!("+ mark {} @{}{quote_part}{tag_part}", m.style, m.ref_str));
    }
    for (before, after) in &diff.marks_updated {
        lines.push(format!("~ mark @{} ({})", after.ref_str, format_mark_change_detail(before, after)));
    }
    for m in &diff.marks_removed {
        lines.push(format!("- mark {} @{}", m.style, m.ref_str));
    }

    for n in &diff.notes_added {
        let snippet = note_excerpt(&n.text, 56);
        if snippet.is_empty() {
            lines.push(format!("+ note @{}", n.ref_str));
        } else {
            lines.push(format!("+ note @{}: \"{snippet}\"", n.ref_str));
        }
    }
    for (_, after) in &diff.notes_updated {
        let snippet = note_excerpt(&after.text, 56);
        if snippet.is_empty() {
            lines.push(format!("~ note @{}", after.ref_str));
        } else {
            lines.push(format!("~ note @{}: \"{snippet}\"", after.ref_str));
        }
    }
    for n in &diff.notes_removed {
        let snippet = note_excerpt(&n.text, 48);
        if snippet.is_empty() {
            lines.push(format!("- note @{}", n.ref_str));
        } else {
            lines.push(format!("- note @{}: \"{snippet}\"", n.ref_str));
        }
    }

    for x in &diff.xrefs_added {
        let arrow = if x.bidirectional { "<->" } else { "->" };
        let rel_part = if !x.rel.is_empty() && x.rel != "see" {
            format!(" ({})", x.rel)
        } else {
            String::new()
        };
        lines.push(format!("+ xref @{} {arrow} @{}{rel_part}", x.from, x.to));
    }
    for x in &diff.xrefs_removed {
        let arrow = if x.bidirectional { "<->" } else { "->" };
        lines.push(format!("- xref @{} {arrow} @{}", x.from, x.to));
    }

    for c in &diff.chains_added {
        let refs: Vec<String> = c.refs.iter().map(|r| format_readable_ref(r)).collect();
        lines.push(format!("+ chain \"{}\" ({})", c.name, refs.join(" -> ")));
    }
    for (_, after) in &diff.chains_updated {
        let refs: Vec<String> = after.refs.iter().map(|r| format_readable_ref(r)).collect();
        lines.push(format!("~ chain \"{}\" ({})", after.name, refs.join(" -> ")));
    }
    for c in &diff.chains_removed {
        lines.push(format!("- chain \"{}\"", c.name));
    }

    for r in &diff.rules_added {
        lines.push(format!("+ rule \"{}\" (where {})", r.name, truncate_text(&r.where_expr, 44)));
    }
    for (_, after) in &diff.rules_updated {
        lines.push(format!("~ rule \"{}\"", after.name));
    }
    for r in &diff.rules_removed {
        lines.push(format!("- rule \"{}\"", r.name));
    }

    if lines.len() <= MAX_BODY_LINES {
        return lines;
    }
    let hidden = lines.len() - MAX_BODY_LINES;
    let mut trimmed = lines[..MAX_BODY_LINES].to_vec();
    trimmed.push(format!("... and {}", plural(hidden, "more change")));
    trimmed
}

fn build_focused_subject(diff: &LeafCommitDiff) -> Option<String> {
    let mut active: Vec<&'static str> = Vec::new();
    if !diff.reads_added.is_empty() { active.push("readsAdded"); }
    if !diff.reads_removed.is_empty() { active.push("readsRemoved"); }
    if !diff.marks_added.is_empty() { active.push("marksAdded"); }
    if !diff.marks_updated.is_empty() { active.push("marksUpdated"); }
    if !diff.marks_removed.is_empty() { active.push("marksRemoved"); }
    if !diff.notes_added.is_empty() { active.push("notesAdded"); }
    if !diff.notes_updated.is_empty() { active.push("notesUpdated"); }
    if !diff.notes_removed.is_empty() { active.push("notesRemoved"); }
    if !diff.xrefs_added.is_empty() { active.push("xrefsAdded"); }
    if !diff.xrefs_removed.is_empty() { active.push("xrefsRemoved"); }
    if !diff.chains_added.is_empty() { active.push("chainsAdded"); }
    if !diff.chains_updated.is_empty() { active.push("chainsUpdated"); }
    if !diff.chains_removed.is_empty() { active.push("chainsRemoved"); }
    if !diff.rules_added.is_empty() { active.push("rulesAdded"); }
    if !diff.rules_updated.is_empty() { active.push("rulesUpdated"); }
    if !diff.rules_removed.is_empty() { active.push("rulesRemoved"); }
    if !diff.header_changes.is_empty() { active.push("header"); }

    if active.len() != 1 {
        return None;
    }

    match active[0] {
        "readsAdded" => {
            let refs: Vec<String> = diff.reads_added.iter().map(|r| r.ref_str.clone()).collect();
            let ref_summary = summarize_ref_list(&refs, 3);
            let unique_plans: BTreeSet<&str> = diff
                .reads_added
                .iter()
                .filter_map(|r| r.plan.as_deref().filter(|p| !p.is_empty()))
                .collect();
            let base = format!("Read {ref_summary}");
            if unique_plans.len() == 1 {
                let plan = *unique_plans.iter().next().unwrap();
                let with_plan = format!("{base} ({plan})");
                if with_plan.chars().count() <= MAX_SUBJECT_LEN {
                    return Some(with_plan);
                }
            }
            Some(truncate_text(&base, MAX_SUBJECT_LEN))
        }
        "readsRemoved" => {
            let refs: Vec<String> = diff.reads_removed.iter().map(|r| r.ref_str.clone()).collect();
            Some(truncate_text(&format!("Unmark read {}", summarize_ref_list(&refs, 3)), MAX_SUBJECT_LEN))
        }
        "marksAdded" => {
            if diff.marks_added.len() == 1 {
                let m = &diff.marks_added[0];
                return Some(truncate_text(
                    &format!("Mark {} ({})", format_readable_ref(&m.ref_str), m.style),
                    MAX_SUBJECT_LEN,
                ));
            }
            let refs: Vec<String> = diff.marks_added.iter().map(|m| m.ref_str.clone()).collect();
            Some(truncate_text(&format!("Mark {}", summarize_ref_list(&refs, 3)), MAX_SUBJECT_LEN))
        }
        "marksUpdated" => {
            if diff.marks_updated.len() == 1 {
                let (before, after) = &diff.marks_updated[0];
                return Some(truncate_text(
                    &format!(
                        "Update mark {} ({})",
                        format_readable_ref(&after.ref_str),
                        format_mark_change_detail(before, after)
                    ),
                    MAX_SUBJECT_LEN,
                ));
            }
            let refs: Vec<String> = diff.marks_updated.iter().map(|(_, a)| a.ref_str.clone()).collect();
            Some(truncate_text(
                &format!(
                    "Update {} ({})",
                    plural(diff.marks_updated.len(), "mark"),
                    summarize_ref_list(&refs, 3)
                ),
                MAX_SUBJECT_LEN,
            ))
        }
        "marksRemoved" => {
            let refs: Vec<String> = diff.marks_removed.iter().map(|m| m.ref_str.clone()).collect();
            let noun = if diff.marks_removed.len() == 1 { "mark" } else { "marks" };
            Some(truncate_text(&format!("Remove {noun} {}", summarize_ref_list(&refs, 3)), MAX_SUBJECT_LEN))
        }
        "notesAdded" => {
            if diff.notes_added.len() == 1 {
                let n = &diff.notes_added[0];
                let snippet = note_excerpt(&n.text, 44);
                let prefix = format!("Note {}", format_readable_ref(&n.ref_str));
                return Some(if snippet.is_empty() {
                    prefix
                } else {
                    truncate_text(&format!("{prefix}: {snippet}"), MAX_SUBJECT_LEN)
                });
            }
            let refs: Vec<String> = diff.notes_added.iter().map(|n| n.ref_str.clone()).collect();
            Some(truncate_text(
                &format!(
                    "Add {} ({})",
                    plural(diff.notes_added.len(), "note"),
                    summarize_ref_list(&refs, 3)
                ),
                MAX_SUBJECT_LEN,
            ))
        }
        "notesUpdated" => {
            if diff.notes_updated.len() == 1 {
                let n = &diff.notes_updated[0].1;
                let snippet = note_excerpt(&n.text, 40);
                let prefix = format!("Edit note {}", format_readable_ref(&n.ref_str));
                return Some(if snippet.is_empty() {
                    prefix
                } else {
                    truncate_text(&format!("{prefix}: {snippet}"), MAX_SUBJECT_LEN)
                });
            }
            let refs: Vec<String> = diff.notes_updated.iter().map(|(_, n)| n.ref_str.clone()).collect();
            Some(truncate_text(
                &format!(
                    "Edit {} ({})",
                    plural(diff.notes_updated.len(), "note"),
                    summarize_ref_list(&refs, 3)
                ),
                MAX_SUBJECT_LEN,
            ))
        }
        "notesRemoved" => {
            let refs: Vec<String> = diff.notes_removed.iter().map(|n| n.ref_str.clone()).collect();
            let noun = if diff.notes_removed.len() == 1 { "note" } else { "notes" };
            Some(truncate_text(&format!("Remove {noun} {}", summarize_ref_list(&refs, 3)), MAX_SUBJECT_LEN))
        }
        "xrefsAdded" => {
            if diff.xrefs_added.len() == 1 {
                let x = &diff.xrefs_added[0];
                let arrow = if x.bidirectional { "<->" } else { "->" };
                return Some(truncate_text(
                    &format!("Link {} {arrow} {}", format_readable_ref(&x.from), format_readable_ref(&x.to)),
                    MAX_SUBJECT_LEN,
                ));
            }
            Some(truncate_text(&format!("Add {}", plural(diff.xrefs_added.len(), "xref")), MAX_SUBJECT_LEN))
        }
        "xrefsRemoved" => {
            if diff.xrefs_removed.len() == 1 {
                let x = &diff.xrefs_removed[0];
                let arrow = if x.bidirectional { "<->" } else { "->" };
                return Some(truncate_text(
                    &format!("Unlink {} {arrow} {}", format_readable_ref(&x.from), format_readable_ref(&x.to)),
                    MAX_SUBJECT_LEN,
                ));
            }
            Some(truncate_text(&format!("Remove {}", plural(diff.xrefs_removed.len(), "xref")), MAX_SUBJECT_LEN))
        }
        "chainsAdded" => Some(if diff.chains_added.len() == 1 {
            truncate_text(&format!("Add chain \"{}\"", diff.chains_added[0].name), MAX_SUBJECT_LEN)
        } else {
            format!("Add {}", plural(diff.chains_added.len(), "chain"))
        }),
        "chainsUpdated" => Some(if diff.chains_updated.len() == 1 {
            truncate_text(&format!("Update chain \"{}\"", diff.chains_updated[0].1.name), MAX_SUBJECT_LEN)
        } else {
            format!("Update {}", plural(diff.chains_updated.len(), "chain"))
        }),
        "chainsRemoved" => Some(if diff.chains_removed.len() == 1 {
            truncate_text(&format!("Remove chain \"{}\"", diff.chains_removed[0].name), MAX_SUBJECT_LEN)
        } else {
            format!("Remove {}", plural(diff.chains_removed.len(), "chain"))
        }),
        "rulesAdded" => Some(if diff.rules_added.len() == 1 {
            truncate_text(&format!("Add rule \"{}\"", diff.rules_added[0].name), MAX_SUBJECT_LEN)
        } else {
            format!("Add {}", plural(diff.rules_added.len(), "rule"))
        }),
        "rulesUpdated" => Some(if diff.rules_updated.len() == 1 {
            truncate_text(&format!("Update rule \"{}\"", diff.rules_updated[0].1.name), MAX_SUBJECT_LEN)
        } else {
            format!("Update {}", plural(diff.rules_updated.len(), "rule"))
        }),
        "rulesRemoved" => Some(if diff.rules_removed.len() == 1 {
            truncate_text(&format!("Remove rule \"{}\"", diff.rules_removed[0].name), MAX_SUBJECT_LEN)
        } else {
            format!("Remove {}", plural(diff.rules_removed.len(), "rule"))
        }),
        "header" => {
            if diff.header_changes.len() == 1 && diff.header_changes[0].field == "title" {
                let h = &diff.header_changes[0];
                let msg = if h.after.is_empty() {
                    "Clear library title".to_string()
                } else if h.before.is_empty() {
                    format!("Set title to \"{}\"", h.after)
                } else {
                    format!("Rename library to \"{}\"", h.after)
                };
                return Some(truncate_text(&msg, MAX_SUBJECT_LEN));
            }
            let fields: Vec<&str> = diff.header_changes.iter().map(|h| h.field).collect();
            Some(format!("Update {}", fields.join(", ")))
        }
        _ => None,
    }
}

fn build_mixed_subject(diff: &LeafCommitDiff) -> String {
    let mut clauses = Vec::new();
    if !diff.marks_added.is_empty() { clauses.push(format!("+{}", plural(diff.marks_added.len(), "mark"))); }
    if !diff.marks_updated.is_empty() { clauses.push(format!("~{}", plural(diff.marks_updated.len(), "mark"))); }
    if !diff.marks_removed.is_empty() { clauses.push(format!("-{}", plural(diff.marks_removed.len(), "mark"))); }
    if !diff.notes_added.is_empty() { clauses.push(format!("+{}", plural(diff.notes_added.len(), "note"))); }
    if !diff.notes_updated.is_empty() { clauses.push(format!("~{}", plural(diff.notes_updated.len(), "note"))); }
    if !diff.notes_removed.is_empty() { clauses.push(format!("-{}", plural(diff.notes_removed.len(), "note"))); }
    if !diff.reads_added.is_empty() { clauses.push(format!("+{}", plural(diff.reads_added.len(), "read"))); }
    if !diff.reads_removed.is_empty() { clauses.push(format!("-{}", plural(diff.reads_removed.len(), "read"))); }
    if !diff.xrefs_added.is_empty() { clauses.push(format!("+{}", plural(diff.xrefs_added.len(), "xref"))); }
    if !diff.xrefs_removed.is_empty() { clauses.push(format!("-{}", plural(diff.xrefs_removed.len(), "xref"))); }
    if !diff.chains_added.is_empty() { clauses.push(format!("+{}", plural(diff.chains_added.len(), "chain"))); }
    if !diff.chains_updated.is_empty() { clauses.push(format!("~{}", plural(diff.chains_updated.len(), "chain"))); }
    if !diff.chains_removed.is_empty() { clauses.push(format!("-{}", plural(diff.chains_removed.len(), "chain"))); }
    if !diff.rules_added.is_empty() { clauses.push(format!("+{}", plural(diff.rules_added.len(), "rule"))); }
    if !diff.rules_updated.is_empty() { clauses.push(format!("~{}", plural(diff.rules_updated.len(), "rule"))); }
    if !diff.rules_removed.is_empty() { clauses.push(format!("-{}", plural(diff.rules_removed.len(), "rule"))); }
    if !diff.header_changes.is_empty() { clauses.push("metadata".to_string()); }

    let mut touched_refs = Vec::new();
    for m in &diff.marks_added { touched_refs.push(m.ref_str.clone()); }
    for (_, m) in &diff.marks_updated { touched_refs.push(m.ref_str.clone()); }
    for n in &diff.notes_added { touched_refs.push(n.ref_str.clone()); }
    for (_, n) in &diff.notes_updated { touched_refs.push(n.ref_str.clone()); }
    for r in &diff.reads_added { touched_refs.push(r.ref_str.clone()); }
    for x in &diff.xrefs_added { touched_refs.push(x.from.clone()); }
    for m in &diff.marks_removed { touched_refs.push(m.ref_str.clone()); }
    for n in &diff.notes_removed { touched_refs.push(n.ref_str.clone()); }
    for r in &diff.reads_removed { touched_refs.push(r.ref_str.clone()); }

    let base = format!("Study: {}", clauses.join(", "));
    let collapsed = collapse_readable_refs(&touched_refs);
    if !collapsed.is_empty() && collapsed.len() <= 2 {
        let with_refs = format!("{base} ({})", collapsed.join(", "));
        if with_refs.chars().count() <= MAX_SUBJECT_LEN {
            return with_refs;
        }
    }
    truncate_text(&base, MAX_SUBJECT_LEN)
}

/// Generates a semantic Git/snapshot commit message (`subject` + optional structured `body`)
/// describing the real study changes between `prev_source` and `next_source`.
pub fn describe_leaf_commit(
    prev_source: Option<&str>,
    next_source: &str,
    path: &str,
) -> LeafCommitDescription {
    let target_path = if path.trim().is_empty() { "study.leaf" } else { path.trim() };
    let diff = diff_leaf_for_commit(prev_source, next_source);

    if diff.is_initial {
        let mut parts = Vec::new();
        if !diff.marks_added.is_empty() { parts.push(plural(diff.marks_added.len(), "mark")); }
        if !diff.notes_added.is_empty() { parts.push(plural(diff.notes_added.len(), "note")); }
        if !diff.reads_added.is_empty() { parts.push(plural(diff.reads_added.len(), "read")); }
        if !diff.xrefs_added.is_empty() { parts.push(plural(diff.xrefs_added.len(), "xref")); }
        if !diff.chains_added.is_empty() { parts.push(plural(diff.chains_added.len(), "chain")); }
        if !diff.rules_added.is_empty() { parts.push(plural(diff.rules_added.len(), "rule")); }
        let detail = if parts.is_empty() { String::new() } else { format!(" ({})", parts.join(", ")) };
        let subject = truncate_text(&format!("Initial {target_path} backup{detail}"), MAX_SUBJECT_LEN);
        let body = if diff.total_changes > 0 && diff.total_changes <= 12 {
            build_body_lines(&diff)
        } else {
            Vec::new()
        };
        let message = if body.is_empty() {
            subject.clone()
        } else {
            format!("{subject}\n\n{}", body.join("\n"))
        };
        let total = diff.total_changes;
        return LeafCommitDescription {
            subject,
            body,
            message,
            has_changes: true,
            is_initial: true,
            total_changes: total,
            diff,
        };
    }

    if diff.total_changes == 0 {
        let subject = format!("Update {target_path}");
        return LeafCommitDescription {
            subject: subject.clone(),
            body: Vec::new(),
            message: subject,
            has_changes: false,
            is_initial: false,
            total_changes: 0,
            diff,
        };
    }

    let subject = build_focused_subject(&diff).unwrap_or_else(|| build_mixed_subject(&diff));
    let body = build_body_lines(&diff);
    let message = if body.is_empty() {
        subject.clone()
    } else {
        format!("{subject}\n\n{}", body.join("\n"))
    };
    let total = diff.total_changes;
    LeafCommitDescription {
        subject,
        body,
        message,
        has_changes: true,
        is_initial: false,
        total_changes: total,
        diff,
    }
}

/// Returns `true` when `raw` is empty, a generic fallback, or a legacy misleading auto-label
/// (such as `"Order script: Date added"` or `"Format .leaf"`) that should be replaced with the
/// true semantic commit summary computed from the actual `.leaf` diff.
pub fn is_auto_or_generic_commit_message(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("order script:")
        || lower.starts_with("ordered:")
        || lower.starts_with("format ")
        || lower.starts_with("formatted ")
    {
        return true;
    }
    matches!(
        lower.as_str(),
        "manual snapshot"
            | "study snapshot"
            | "working snapshot"
            | "update study.leaf"
            | "update study.leaf and overlay layers"
            | "sync & merge study.leaf"
    )
}

/// Resolves the authoritative commit message for a `.leaf` transition.
/// Preserves real human-authored messages verbatim; replaces empty, generic, or legacy
/// misleading labels (`"Order script: ..."`, `"Manual snapshot"`, `"Update study.leaf"`, etc.)
/// with the true semantic description computed by `describe_leaf_commit`.
pub fn resolve_commit_message(
    prev_source: Option<&str>,
    next_source: &str,
    explicit_message: Option<&str>,
    path: &str,
    include_body: bool,
) -> String {
    let explicit = explicit_message.unwrap_or("").trim();
    if !explicit.is_empty() && !is_auto_or_generic_commit_message(explicit) {
        return explicit.to_string();
    }
    let desc = describe_leaf_commit(prev_source, next_source, path);
    if desc.has_changes || desc.is_initial {
        if include_body { desc.message } else { desc.subject }
    } else if !explicit.is_empty() {
        explicit.to_string()
    } else {
        desc.subject
    }
}

pub fn describe_leaf_commit_to_json(desc: &LeafCommitDescription) -> String {
    let mut out = String::with_capacity(512);
    out.push_str("{\"subject\":");
    push_json_escaped(&mut out, &desc.subject);
    out.push_str(",\"body\":");
    push_json_str_array(&mut out, &desc.body);
    out.push_str(",\"message\":");
    push_json_escaped(&mut out, &desc.message);
    out.push_str(",\"hasChanges\":");
    out.push_str(if desc.has_changes { "true" } else { "false" });
    out.push_str(",\"isInitial\":");
    out.push_str(if desc.is_initial { "true" } else { "false" });
    out.push_str(",\"totalChanges\":");
    push_json_usize(&mut out, desc.total_changes);
    out.push_str(",\"headerChanges\":[");
    for (i, h) in desc.diff.header_changes.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"field\":");
        push_json_escaped(&mut out, h.field);
        out.push_str(",\"before\":");
        push_json_escaped(&mut out, &h.before);
        out.push_str(",\"after\":");
        push_json_escaped(&mut out, &h.after);
        out.push('}');
    }
    out.push_str("],\"counts\":{\"header\":");
    push_json_usize(&mut out, desc.diff.header_changes.len());
    out.push_str(",\"readsAdded\":");
    push_json_usize(&mut out, desc.diff.reads_added.len());
    out.push_str(",\"readsRemoved\":");
    push_json_usize(&mut out, desc.diff.reads_removed.len());
    out.push_str(",\"marksAdded\":");
    push_json_usize(&mut out, desc.diff.marks_added.len());
    out.push_str(",\"marksUpdated\":");
    push_json_usize(&mut out, desc.diff.marks_updated.len());
    out.push_str(",\"marksRemoved\":");
    push_json_usize(&mut out, desc.diff.marks_removed.len());
    out.push_str(",\"notesAdded\":");
    push_json_usize(&mut out, desc.diff.notes_added.len());
    out.push_str(",\"notesUpdated\":");
    push_json_usize(&mut out, desc.diff.notes_updated.len());
    out.push_str(",\"notesRemoved\":");
    push_json_usize(&mut out, desc.diff.notes_removed.len());
    out.push_str(",\"xrefsAdded\":");
    push_json_usize(&mut out, desc.diff.xrefs_added.len());
    out.push_str(",\"xrefsRemoved\":");
    push_json_usize(&mut out, desc.diff.xrefs_removed.len());
    out.push_str(",\"chainsAdded\":");
    push_json_usize(&mut out, desc.diff.chains_added.len());
    out.push_str(",\"chainsUpdated\":");
    push_json_usize(&mut out, desc.diff.chains_updated.len());
    out.push_str(",\"chainsRemoved\":");
    push_json_usize(&mut out, desc.diff.chains_removed.len());
    out.push_str(",\"rulesAdded\":");
    push_json_usize(&mut out, desc.diff.rules_added.len());
    out.push_str(",\"rulesUpdated\":");
    push_json_usize(&mut out, desc.diff.rules_updated.len());
    out.push_str(",\"rulesRemoved\":");
    push_json_usize(&mut out, desc.diff.rules_removed.len());
    out.push_str("}}");
    out
}
