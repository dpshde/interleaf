//! Single-source Scripture Label Facts + SVG Engraver (`interleaf.scripture-label.v1`).
//!
//! Reuses `interleaf-core`'s existing `.leaf` parser, canonical formatter, 85-book Paratext
//! `eng.vrs` table, BCV reference parser, JSON escaper, and size-minimal `crate::sort`
//! — zero duplicated parser, canon tables, or secondary WASM runtime across Web, iOS, and CLI.

use crate::json::{push_json_escaped, push_json_str_array};
use crate::parser::{format_document, parse_document, ActorKind, Artifact, ParsedDocument};
use crate::refs::{lookup_book, parse_ref, BOOKS};
use crate::sort::sort_by;
use std::collections::HashMap;

const PROTESTANT_BOOKS: usize = 66;
const ECUMENICAL_BOOKS: usize = 85;
const TOTAL_ECUMENICAL_CHAPTERS: usize = 1406;
const MAX_HOTSPOTS: usize = 5;
const MAX_TOP_TAGS: usize = 8;

const CANVAS_W: u64 = 500;
const SHEET_MARGIN: u64 = 20;
const CARD_X: u64 = 20;
const CARD_Y: u64 = 20;
const CARD_W: u64 = 460;
const CONTENT_X: u64 = 36;
const CONTENT_RIGHT_X: u64 = 464;
const CONTENT_W: u64 = 428;
const DIET_BAR_X: u64 = 174;
const DIET_BAR_W: u64 = 128;
const DIET_FRAC_X: u64 = 394;
const DIET_PCT_X: u64 = 464;
const COV_BAR_W: u64 = 368;

const FONT_DISPLAY: &str = "'Puritan', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const FONT_BODY: &str =
    "'Source Sans 3', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const FONT_MONO: &str = "'Helix Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, monospace";

struct SectionDef {
    name: &'static str,
    testament: &'static str,
    start_book: usize,
    end_book_excl: usize,
}

const CANON_SECTIONS: [SectionDef; 11] = [
    SectionDef { name: "Law", testament: "OT", start_book: 0, end_book_excl: 5 },
    SectionDef { name: "History", testament: "OT", start_book: 5, end_book_excl: 17 },
    SectionDef { name: "Poetry & Wisdom", testament: "OT", start_book: 17, end_book_excl: 22 },
    SectionDef { name: "Major Prophets", testament: "OT", start_book: 22, end_book_excl: 27 },
    SectionDef { name: "Minor Prophets", testament: "OT", start_book: 27, end_book_excl: 39 },
    SectionDef { name: "Gospels", testament: "NT", start_book: 39, end_book_excl: 43 },
    SectionDef { name: "Acts", testament: "NT", start_book: 43, end_book_excl: 44 },
    SectionDef { name: "Pauline Epistles", testament: "NT", start_book: 44, end_book_excl: 57 },
    SectionDef { name: "General Epistles", testament: "NT", start_book: 57, end_book_excl: 65 },
    SectionDef { name: "Revelation", testament: "NT", start_book: 65, end_book_excl: 66 },
    SectionDef { name: "Deuterocanon", testament: "DC", start_book: 66, end_book_excl: 85 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptureLabelTheme {
    Paper,
    Ink,
    Vermilion,
}

impl ScriptureLabelTheme {
    pub fn from_id(id: u32) -> Option<Self> {
        match id {
            0 => Some(Self::Paper),
            1 => Some(Self::Ink),
            2 => Some(Self::Vermilion),
            _ => None,
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "paper" => Some(Self::Paper),
            "ink" => Some(Self::Ink),
            "vermilion" => Some(Self::Vermilion),
            _ => None,
        }
    }
}

#[derive(Clone, Copy)]
struct Palette {
    bg: &'static str,
    inset_bg: &'static str,
    ink: &'static str,
    ink_soft: &'static str,
    ink_faint: &'static str,
    accent_ink: &'static str,
    rule_heavy: &'static str,
    rule_mid: &'static str,
    rule_hair: &'static str,
    bar_track: &'static str,
    bar_fill: &'static str,
    bar_read: &'static str,
    ok: &'static str,
    ok_soft: &'static str,
    ai: &'static str,
    ai_soft: &'static str,
}

fn theme_palette(theme: ScriptureLabelTheme) -> Palette {
    match theme {
        ScriptureLabelTheme::Paper => Palette {
            bg: "#FAF8F1",
            inset_bg: "#F0EADE",
            ink: "#1A1A1A",
            ink_soft: "#5C5851",
            ink_faint: "#847E74",
            accent_ink: "#9D2B1B",
            rule_heavy: "#1A1A1A",
            rule_mid: "#5C5851",
            rule_hair: "#DBD6CA",
            bar_track: "#E8E3D5",
            bar_fill: "#C33D29",
            bar_read: "#1A1A1A",
            ok: "#1D6840",
            ok_soft: "#E5EDE2",
            ai: "#683EA1",
            ai_soft: "#ECE5EE",
        },
        ScriptureLabelTheme::Ink => Palette {
            bg: "#1B1A18",
            inset_bg: "#23211E",
            ink: "#F2EDE2",
            ink_soft: "#A8A094",
            ink_faint: "#787167",
            accent_ink: "#F07867",
            rule_heavy: "#F2EDE2",
            rule_mid: "#A8A094",
            rule_hair: "#373530",
            bar_track: "#2C2925",
            bar_fill: "#F07867",
            bar_read: "#F2EDE2",
            ok: "#6CD09A",
            ok_soft: "#23332A",
            ai: "#C2A0F2",
            ai_soft: "#322C38",
        },
        ScriptureLabelTheme::Vermilion => Palette {
            bg: "#C33D29",
            inset_bg: "#9D2B1B",
            ink: "#F8F6E7",
            ink_soft: "#FAF0E8",
            ink_faint: "#F6DFD4",
            accent_ink: "#F8F6E7",
            rule_heavy: "#F8F6E7",
            rule_mid: "#FAF0E8",
            rule_hair: "#D16854",
            bar_track: "#A93120",
            bar_fill: "#F8F6E7",
            bar_read: "#FAF0E8",
            ok: "#F8F6E7",
            ok_soft: "#9D2B1B",
            ai: "#F8F6E7",
            ai_soft: "#9D2B1B",
        },
    }
}

struct SectionStat {
    name: &'static str,
    testament: &'static str,
    studied: u64,
    read: u64,
    total: u64,
    studied_pct_x10: u64,
    read_pct_x10: u64,
}

#[derive(Clone, Copy)]
struct TestamentStat {
    studied: u64,
    read: u64,
    total: u64,
    studied_pct_x10: u64,
    read_pct_x10: u64,
}

struct BookHotspot {
    code: &'static str,
    name: &'static str,
    ord: usize,
    artifacts: u64,
    studied_chapters: u64,
    read_chapters: u64,
    total_chapters: u64,
}

struct TagCount {
    tag: String,
    count: u64,
}

#[derive(Clone, Copy)]
struct ProvenanceStats {
    human: u64,
    source: u64,
    group: u64,
    ai: u64,
    tool: u64,
    ai_tool: u64,
    rule: u64,
    verified: u64,
    proposed: u64,
    human_pct_x10: u64,
    source_pct_x10: u64,
    group_pct_x10: u64,
    ai_tool_pct_x10: u64,
    rule_pct_x10: u64,
    verified_pct_x10: u64,
}

struct ScriptureFacts {
    title: String,
    scope: Option<String>,
    by: Option<String>,
    by_display: Option<String>,
    v11n: String,
    earliest_date: Option<String>,
    latest_date: Option<String>,
    has_dc: bool,
    canon_scope: &'static str,
    total_books: u64,
    total_chapters: u64,
    chapters_studied: u64,
    chapters_studied_pct_x10: u64,
    chapters_read: u64,
    chapters_read_pct_x10: u64,
    unread_chapters: u64,
    unstudied_chapters: u64,
    books_touched: u64,
    untouched_books: u64,
    total_artifacts: u64,
    marks: u64,
    notes: u64,
    xrefs: u64,
    direct_xrefs: u64,
    chain_hops: u64,
    reads: u64,
    chains: u64,
    rules: u64,
    ot: TestamentStat,
    nt: TestamentStat,
    dc: TestamentStat,
    sections: Vec<SectionStat>,
    hotspots: Vec<BookHotspot>,
    untouched_sections: Vec<String>,
    provenance: ProvenanceStats,
    top_tags: Vec<TagCount>,
}

// ---------- Formatting Helpers (Zero `core::fmt` bloat) ----------

fn push_u64(out: &mut String, mut v: u64) {
    if v == 0 {
        out.push('0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut i = 20;
    while v > 0 {
        i -= 1;
        buf[i] = b'0' + (v % 10) as u8;
        v /= 10;
    }
    for &b in &buf[i..] {
        out.push(b as char);
    }
}

fn push_u64_commas(out: &mut String, v: u64) {
    if v < 1000 {
        push_u64(out, v);
        return;
    }
    let mut raw = String::with_capacity(20);
    push_u64(&mut raw, v);
    let rb = raw.as_bytes();
    let n = rb.len();
    for (i, &b) in rb.iter().enumerate() {
        if i > 0 && (n - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
}

fn format_u64_commas(v: u64) -> String {
    let mut s = String::with_capacity(12);
    push_u64_commas(&mut s, v);
    s
}

fn pct_x10(num: u64, den: u64) -> u64 {
    if den == 0 {
        0
    } else {
        (num * 1000 + (den / 2)) / den
    }
}

fn push_pct_x10(out: &mut String, v: u64) {
    push_u64(out, v / 10);
    out.push('.');
    push_u64(out, v % 10);
}

fn format_pct_x10(v: u64) -> String {
    let mut s = String::with_capacity(8);
    push_pct_x10(&mut s, v);
    s
}

fn display_actor(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("human:") {
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    raw.to_string()
}

fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    for (i, &c) in b.iter().enumerate() {
        if i != 4 && i != 7 && !c.is_ascii_digit() {
            return false;
        }
    }
    let m = (b[5] - b'0') * 10 + (b[6] - b'0');
    let d = (b[8] - b'0') * 10 + (b[9] - b'0');
    (1..=12).contains(&m) && (1..=31).contains(&d)
}

fn update_date_range(cand: &str, earliest: &mut Option<String>, latest: &mut Option<String>) {
    if !is_iso_date(cand) {
        return;
    }
    if earliest.as_deref().is_none_or(|cur| cand < cur) {
        *earliest = Some(cand.to_string());
    }
    if latest.as_deref().is_none_or(|cur| cand > cur) {
        *latest = Some(cand.to_string());
    }
}

fn update_date_range_opt(
    cand: Option<&str>,
    earliest: &mut Option<String>,
    latest: &mut Option<String>,
) {
    if let Some(d) = cand {
        update_date_range(d, earliest, latest);
    }
}

fn resolve_title(title_override: Option<&str>, header_title: Option<&str>) -> String {
    if let Some(ov) = title_override {
        let tr = ov.trim();
        if !tr.is_empty() {
            return tr.to_string();
        }
    }
    if let Some(ht) = header_title {
        let tr = ht.trim();
        if !tr.is_empty() {
            return tr.to_string();
        }
    }
    "Scripture Study".to_string()
}

fn book_chapter_offsets() -> [usize; 86] {
    let mut off = [0usize; 86];
    let mut acc = 0usize;
    for i in 0..85 {
        off[i] = acc;
        acc += BOOKS[i].chapters as usize;
    }
    off[85] = acc;
    off
}

fn mark_chapter_span(
    offsets: &[usize; 86],
    ord: usize,
    ch_start: u16,
    ch_end: u16,
    bits: &mut [bool; TOTAL_ECUMENICAL_CHAPTERS],
) {
    if ord >= 85 || ch_start == 0 {
        return;
    }
    let base = offsets[ord];
    let max_ch = BOOKS[ord].chapters;
    let hi = ch_end.max(ch_start).min(max_ch);
    let mut c = ch_start;
    while c <= hi {
        let idx = base + (c as usize - 1);
        if idx < TOTAL_ECUMENICAL_CHAPTERS {
            bits[idx] = true;
        }
        c += 1;
    }
}

fn collect_artifact_tags(
    tags: &[String],
    computed_tags: &[String],
    counts: &mut HashMap<String, u64>,
    order: &mut Vec<String>,
) {
    let mut seen: Vec<&str> = Vec::with_capacity(tags.len() + computed_tags.len());
    for t in tags.iter().chain(computed_tags.iter()) {
        if !t.is_empty() && !seen.contains(&t.as_str()) {
            seen.push(t.as_str());
        }
    }
    for t in seen {
        if let Some(prev) = counts.get_mut(t) {
            *prev += 1;
        } else {
            counts.insert(t.to_string(), 1);
            order.push(t.to_string());
        }
    }
}

fn compute_facts(
    doc: &ParsedDocument,
    title_override: Option<&str>,
    scope_label: Option<&str>,
) -> ScriptureFacts {
    let offsets = book_chapter_offsets();
    let title = resolve_title(title_override, doc.header.title.as_deref());
    let scope = scope_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let by_raw = doc.header.by.clone();
    let by_disp = doc.header.by.as_deref().map(display_actor);
    let v11n = if doc.header.v11n.is_empty() {
        "eng".to_string()
    } else {
        doc.header.v11n.clone()
    };

    let mut earliest_date: Option<String> = None;
    let mut latest_date: Option<String> = None;
    let mut studied_ch = [false; TOTAL_ECUMENICAL_CHAPTERS];
    let mut read_ch = [false; TOTAL_ECUMENICAL_CHAPTERS];
    let mut book_artifacts = [0u64; 85];
    let mut has_dc = false;

    let (mut marks, mut notes, mut xrefs, mut direct_xrefs, mut chain_hops, mut reads) =
        (0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
    let (
        mut p_human,
        mut p_source,
        mut p_group,
        mut p_ai,
        mut p_tool,
        mut p_rule,
        mut p_verified,
        mut p_proposed,
    ) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u64);

    let mut tag_counts: HashMap<String, u64> = HashMap::new();
    let mut tag_order: Vec<String> = Vec::new();

    for a in &doc.artifacts {
        let (anchor_ref, is_read, blame) = match a {
            Artifact::Mark { ref_str, tags, computed_tags, blame, .. } => {
                marks += 1;
                collect_artifact_tags(tags, computed_tags, &mut tag_counts, &mut tag_order);
                (ref_str.as_str(), false, blame)
            }
            Artifact::Note { ref_str, tags, computed_tags, blame, .. } => {
                notes += 1;
                collect_artifact_tags(tags, computed_tags, &mut tag_counts, &mut tag_order);
                (ref_str.as_str(), false, blame)
            }
            Artifact::Xref { from, from_chain, blame, .. } => {
                xrefs += 1;
                if *from_chain {
                    chain_hops += 1;
                } else {
                    direct_xrefs += 1;
                }
                (from.as_str(), false, blame)
            }
            Artifact::Read { ref_str, date, blame, .. } => {
                reads += 1;
                update_date_range(date, &mut earliest_date, &mut latest_date);
                (ref_str.as_str(), true, blame)
            }
        };

        update_date_range_opt(blame.date.as_deref(), &mut earliest_date, &mut latest_date);
        update_date_range_opt(
            blame.verified_date.as_deref(),
            &mut earliest_date,
            &mut latest_date,
        );

        match blame.actor_kind {
            ActorKind::Human => p_human += 1,
            ActorKind::Source => p_source += 1,
            ActorKind::Group => p_group += 1,
            ActorKind::Ai => p_ai += 1,
            ActorKind::Tool => p_tool += 1,
            ActorKind::Rule => p_rule += 1,
        }
        if blame.status == "proposed" {
            p_proposed += 1;
        } else {
            p_verified += 1;
        }

        if let Some(p) = parse_ref(anchor_ref) {
            if let Some(bm) = lookup_book(&p.book) {
                let ord = bm.order;
                if ord >= PROTESTANT_BOOKS {
                    has_dc = true;
                }
                book_artifacts[ord] += 1;
                let ch = p.chapter.unwrap_or(0);
                let end_ch = p.end_chapter.unwrap_or(ch);
                if is_read {
                    if ch > 0 {
                        mark_chapter_span(&offsets, ord, ch, end_ch, &mut read_ch);
                        mark_chapter_span(&offsets, ord, ch, end_ch, &mut studied_ch);
                    } else {
                        mark_chapter_span(&offsets, ord, 1, bm.chapters, &mut read_ch);
                        mark_chapter_span(&offsets, ord, 1, bm.chapters, &mut studied_ch);
                    }
                } else if ch > 0 {
                    mark_chapter_span(&offsets, ord, ch, end_ch, &mut studied_ch);
                }
            }
        }
    }

    for ch_def in &doc.chains {
        update_date_range_opt(
            ch_def.blame.date.as_deref(),
            &mut earliest_date,
            &mut latest_date,
        );
        update_date_range_opt(
            ch_def.blame.verified_date.as_deref(),
            &mut earliest_date,
            &mut latest_date,
        );
        for r in &ch_def.refs {
            if let Some(p) = parse_ref(r) {
                if let Some(bm) = lookup_book(&p.book) {
                    let ord = bm.order;
                    if ord >= PROTESTANT_BOOKS {
                        has_dc = true;
                    }
                    if let Some(ch) = p.chapter {
                        mark_chapter_span(
                            &offsets,
                            ord,
                            ch,
                            p.end_chapter.unwrap_or(ch),
                            &mut studied_ch,
                        );
                    }
                }
            }
        }
    }

    if earliest_date.is_none() {
        update_date_range_opt(
            doc.header.date.as_deref(),
            &mut earliest_date,
            &mut latest_date,
        );
    }

    let active_books = if has_dc { ECUMENICAL_BOOKS } else { PROTESTANT_BOOKS };
    let active_sections = if has_dc { 11 } else { 10 };
    let total_chapters = offsets[active_books] as u64;
    let canon_scope = if has_dc { "ecumenical" } else { "protestant" };

    let mut book_studied_ch = [0u64; 85];
    let mut book_read_ch = [0u64; 85];
    let (mut total_studied, mut total_read, mut books_touched) = (0u64, 0u64, 0u64);

    for bi in 0..active_books {
        let mut bs = 0u64;
        let mut br = 0u64;
        for idx in offsets[bi]..offsets[bi + 1] {
            if studied_ch[idx] {
                bs += 1;
            }
            if read_ch[idx] {
                br += 1;
            }
        }
        book_studied_ch[bi] = bs;
        book_read_ch[bi] = br;
        total_studied += bs;
        total_read += br;
        if book_artifacts[bi] > 0 || bs > 0 {
            books_touched += 1;
        }
    }

    let mut sections = Vec::with_capacity(active_sections);
    let mut untouched_sections = Vec::new();
    let (mut ot_s, mut ot_r, mut ot_t) = (0u64, 0u64, 0u64);
    let (mut nt_s, mut nt_r, mut nt_t) = (0u64, 0u64, 0u64);
    let (mut dc_s, mut dc_r, mut dc_t) = (0u64, 0u64, 0u64);

    for def in &CANON_SECTIONS[..active_sections] {
        let s_total = (offsets[def.end_book_excl] - offsets[def.start_book]) as u64;
        let mut s_studied = 0u64;
        let mut s_read = 0u64;
        for k in def.start_book..def.end_book_excl {
            s_studied += book_studied_ch[k];
            s_read += book_read_ch[k];
        }
        if s_studied == 0 {
            untouched_sections.push(def.name.to_string());
        }
        match def.testament {
            "OT" => { ot_s += s_studied; ot_r += s_read; ot_t += s_total; }
            "NT" => { nt_s += s_studied; nt_r += s_read; nt_t += s_total; }
            _ => { dc_s += s_studied; dc_r += s_read; dc_t += s_total; }
        }
        sections.push(SectionStat {
            name: def.name,
            testament: def.testament,
            studied: s_studied,
            read: s_read,
            total: s_total,
            studied_pct_x10: pct_x10(s_studied, s_total),
            read_pct_x10: pct_x10(s_read, s_total),
        });
    }

    let mut hotspots: Vec<BookHotspot> = (0..active_books)
        .filter(|&i| book_artifacts[i] > 0)
        .map(|i| BookHotspot {
            code: BOOKS[i].code,
            name: BOOKS[i].name,
            ord: i,
            artifacts: book_artifacts[i],
            studied_chapters: book_studied_ch[i],
            read_chapters: book_read_ch[i],
            total_chapters: BOOKS[i].chapters as u64,
        })
        .collect();
    sort_by(&mut hotspots[..], |a, b| {
        b.artifacts
            .cmp(&a.artifacts)
            .then_with(|| b.studied_chapters.cmp(&a.studied_chapters))
            .then_with(|| a.ord.cmp(&b.ord))
    });
    hotspots.truncate(MAX_HOTSPOTS);

    let mut top_tags: Vec<TagCount> = tag_order
        .into_iter()
        .filter_map(|tag| {
            let cnt = *tag_counts.get(&tag)?;
            (cnt > 0).then_some(TagCount { tag, count: cnt })
        })
        .collect();
    sort_by(&mut top_tags[..], |a, b| {
        b.count.cmp(&a.count).then_with(|| a.tag.as_bytes().cmp(b.tag.as_bytes()))
    });
    top_tags.truncate(MAX_TOP_TAGS);

    let total_artifacts = doc.artifacts.len() as u64;
    let p_ai_tool = p_ai + p_tool;

    ScriptureFacts {
        title,
        scope,
        by: by_raw,
        by_display: by_disp,
        v11n,
        earliest_date,
        latest_date,
        has_dc,
        canon_scope,
        total_books: active_books as u64,
        total_chapters,
        chapters_studied: total_studied,
        chapters_studied_pct_x10: pct_x10(total_studied, total_chapters),
        chapters_read: total_read,
        chapters_read_pct_x10: pct_x10(total_read, total_chapters),
        unread_chapters: total_chapters - total_read,
        unstudied_chapters: total_chapters - total_studied,
        books_touched,
        untouched_books: active_books as u64 - books_touched,
        total_artifacts,
        marks,
        notes,
        xrefs,
        direct_xrefs,
        chain_hops,
        reads,
        chains: doc.chains.len() as u64,
        rules: doc.rules.len() as u64,
        ot: TestamentStat {
            studied: ot_s,
            read: ot_r,
            total: ot_t,
            studied_pct_x10: pct_x10(ot_s, ot_t),
            read_pct_x10: pct_x10(ot_r, ot_t),
        },
        nt: TestamentStat {
            studied: nt_s,
            read: nt_r,
            total: nt_t,
            studied_pct_x10: pct_x10(nt_s, nt_t),
            read_pct_x10: pct_x10(nt_r, nt_t),
        },
        dc: TestamentStat {
            studied: dc_s,
            read: dc_r,
            total: dc_t,
            studied_pct_x10: pct_x10(dc_s, dc_t),
            read_pct_x10: pct_x10(dc_r, dc_t),
        },
        sections,
        hotspots,
        untouched_sections,
        provenance: ProvenanceStats {
            human: p_human,
            source: p_source,
            group: p_group,
            ai: p_ai,
            tool: p_tool,
            ai_tool: p_ai_tool,
            rule: p_rule,
            verified: p_verified,
            proposed: p_proposed,
            human_pct_x10: pct_x10(p_human, total_artifacts),
            source_pct_x10: pct_x10(p_source, total_artifacts),
            group_pct_x10: pct_x10(p_group, total_artifacts),
            ai_tool_pct_x10: pct_x10(p_ai_tool, total_artifacts),
            rule_pct_x10: pct_x10(p_rule, total_artifacts),
            verified_pct_x10: pct_x10(p_verified, total_artifacts),
        },
        top_tags,
    }
}

// ---------- JSON Serializer (`interleaf.scripture-label.v1`) ----------

fn push_json_opt_str(out: &mut String, v: Option<&str>) {
    match v {
        Some(s) => push_json_escaped(out, s),
        None => out.push_str("null"),
    }
}

fn push_testament_json(out: &mut String, t: TestamentStat) {
    out.push_str("{\"studied\":");
    push_u64(out, t.studied);
    out.push_str(",\"read\":");
    push_u64(out, t.read);
    out.push_str(",\"total\":");
    push_u64(out, t.total);
    out.push_str(",\"studied_pct\":");
    push_pct_x10(out, t.studied_pct_x10);
    out.push_str(",\"read_pct\":");
    push_pct_x10(out, t.read_pct_x10);
    out.push('}');
}

fn facts_to_json(facts: &ScriptureFacts) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("{\"schema\":\"interleaf.scripture-label.v1\",\"title\":");
    push_json_escaped(&mut out, &facts.title);
    out.push_str(",\"scope\":");
    push_json_opt_str(&mut out, facts.scope.as_deref());
    out.push_str(",\"by\":");
    push_json_opt_str(&mut out, facts.by.as_deref());
    out.push_str(",\"by_display\":");
    push_json_opt_str(&mut out, facts.by_display.as_deref());
    out.push_str(",\"v11n\":");
    push_json_escaped(&mut out, &facts.v11n);

    out.push_str(",\"date_range\":{\"earliest\":");
    push_json_opt_str(&mut out, facts.earliest_date.as_deref());
    out.push_str(",\"latest\":");
    push_json_opt_str(&mut out, facts.latest_date.as_deref());
    out.push('}');

    out.push_str(",\"canon\":{\"scope\":");
    push_json_escaped(&mut out, facts.canon_scope);
    out.push_str(",\"includes_deuterocanon\":");
    out.push_str(if facts.has_dc { "true" } else { "false" });
    out.push_str(",\"total_books\":");
    push_u64(&mut out, facts.total_books);
    out.push_str(",\"total_chapters\":");
    push_u64(&mut out, facts.total_chapters);
    out.push_str(",\"ot_chapters\":");
    push_u64(&mut out, facts.ot.total);
    out.push_str(",\"nt_chapters\":");
    push_u64(&mut out, facts.nt.total);
    out.push_str(",\"dc_chapters\":");
    push_u64(&mut out, facts.dc.total);
    out.push('}');

    out.push_str(",\"coverage\":{\"chapters_studied\":");
    push_u64(&mut out, facts.chapters_studied);
    out.push_str(",\"chapters_studied_pct\":");
    push_pct_x10(&mut out, facts.chapters_studied_pct_x10);
    out.push_str(",\"chapters_read\":");
    push_u64(&mut out, facts.chapters_read);
    out.push_str(",\"chapters_read_pct\":");
    push_pct_x10(&mut out, facts.chapters_read_pct_x10);
    out.push_str(",\"unread_chapters\":");
    push_u64(&mut out, facts.unread_chapters);
    out.push_str(",\"unstudied_chapters\":");
    push_u64(&mut out, facts.unstudied_chapters);
    out.push_str(",\"books_touched\":");
    push_u64(&mut out, facts.books_touched);
    out.push_str(",\"untouched_books\":");
    push_u64(&mut out, facts.untouched_books);
    out.push('}');

    out.push_str(",\"artifacts\":{\"total\":");
    push_u64(&mut out, facts.total_artifacts);
    out.push_str(",\"marks\":");
    push_u64(&mut out, facts.marks);
    out.push_str(",\"notes\":");
    push_u64(&mut out, facts.notes);
    out.push_str(",\"xrefs\":");
    push_u64(&mut out, facts.xrefs);
    out.push_str(",\"direct_xrefs\":");
    push_u64(&mut out, facts.direct_xrefs);
    out.push_str(",\"chain_hops\":");
    push_u64(&mut out, facts.chain_hops);
    out.push_str(",\"reads\":");
    push_u64(&mut out, facts.reads);
    out.push_str(",\"chains\":");
    push_u64(&mut out, facts.chains);
    out.push_str(",\"rules\":");
    push_u64(&mut out, facts.rules);
    out.push('}');

    out.push_str(",\"testaments\":{\"ot\":");
    push_testament_json(&mut out, facts.ot);
    out.push_str(",\"nt\":");
    push_testament_json(&mut out, facts.nt);
    if facts.has_dc {
        out.push_str(",\"dc\":");
        push_testament_json(&mut out, facts.dc);
    }
    out.push('}');

    out.push_str(",\"sections\":[");
    for (i, s) in facts.sections.iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push_str("{\"name\":");
        push_json_escaped(&mut out, s.name);
        out.push_str(",\"testament\":");
        push_json_escaped(&mut out, s.testament);
        out.push_str(",\"studied\":");
        push_u64(&mut out, s.studied);
        out.push_str(",\"read\":");
        push_u64(&mut out, s.read);
        out.push_str(",\"total\":");
        push_u64(&mut out, s.total);
        out.push_str(",\"studied_pct\":");
        push_pct_x10(&mut out, s.studied_pct_x10);
        out.push_str(",\"read_pct\":");
        push_pct_x10(&mut out, s.read_pct_x10);
        out.push('}');
    }

    out.push_str("],\"hotspots\":[");
    for (i, h) in facts.hotspots.iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push_str("{\"code\":");
        push_json_escaped(&mut out, h.code);
        out.push_str(",\"name\":");
        push_json_escaped(&mut out, h.name);
        out.push_str(",\"artifacts\":");
        push_u64(&mut out, h.artifacts);
        out.push_str(",\"studied_chapters\":");
        push_u64(&mut out, h.studied_chapters);
        out.push_str(",\"read_chapters\":");
        push_u64(&mut out, h.read_chapters);
        out.push_str(",\"total_chapters\":");
        push_u64(&mut out, h.total_chapters);
        out.push('}');
    }

    out.push_str("],\"blind_spots\":{\"untouched_books\":");
    push_u64(&mut out, facts.untouched_books);
    out.push_str(",\"untouched_sections\":");
    push_json_str_array(&mut out, &facts.untouched_sections);
    out.push('}');

    let p = facts.provenance;
    out.push_str(",\"provenance\":{\"human\":");
    push_u64(&mut out, p.human);
    out.push_str(",\"human_pct\":");
    push_pct_x10(&mut out, p.human_pct_x10);
    out.push_str(",\"source\":");
    push_u64(&mut out, p.source);
    out.push_str(",\"source_pct\":");
    push_pct_x10(&mut out, p.source_pct_x10);
    out.push_str(",\"group\":");
    push_u64(&mut out, p.group);
    out.push_str(",\"group_pct\":");
    push_pct_x10(&mut out, p.group_pct_x10);
    out.push_str(",\"ai\":");
    push_u64(&mut out, p.ai);
    out.push_str(",\"tool\":");
    push_u64(&mut out, p.tool);
    out.push_str(",\"ai_tool\":");
    push_u64(&mut out, p.ai_tool);
    out.push_str(",\"ai_tool_pct\":");
    push_pct_x10(&mut out, p.ai_tool_pct_x10);
    out.push_str(",\"rule\":");
    push_u64(&mut out, p.rule);
    out.push_str(",\"rule_pct\":");
    push_pct_x10(&mut out, p.rule_pct_x10);
    out.push_str(",\"verified\":");
    push_u64(&mut out, p.verified);
    out.push_str(",\"proposed\":");
    push_u64(&mut out, p.proposed);
    out.push_str(",\"verified_pct\":");
    push_pct_x10(&mut out, p.verified_pct_x10);
    out.push('}');

    out.push_str(",\"top_tags\":[");
    for (i, tc) in facts.top_tags.iter().enumerate() {
        if i > 0 { out.push(','); }
        out.push_str("{\"tag\":");
        push_json_escaped(&mut out, &tc.tag);
        out.push_str(",\"count\":");
        push_u64(&mut out, tc.count);
        out.push('}');
    }
    out.push_str("]}");
    out
}

// ---------- UTF-8 Text Wrapping & Layout Planner ----------

fn utf8_char_count(s: &str) -> usize {
    s.chars().count()
}

fn byte_index_after_chars(s: &str, max_chars: usize) -> usize {
    s.char_indices().nth(max_chars).map_or(s.len(), |(idx, _)| idx)
}

fn truncate_utf8(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if utf8_char_count(s) <= max_chars {
        return s.to_string();
    }
    let keep = max_chars.saturating_sub(1);
    let cut = byte_index_after_chars(s, keep);
    let head = s[..cut].trim_end_matches(' ');
    let mut out = String::with_capacity(head.len() + 3);
    out.push_str(head);
    out.push('…');
    out
}

fn wrap_text_utf8(s: &str, max_chars: usize, max_lines: usize) -> Vec<String> {
    let mut lines = Vec::with_capacity(max_lines);
    let trimmed = s.trim();
    if trimmed.is_empty() || max_chars == 0 || max_lines == 0 {
        return lines;
    }
    if utf8_char_count(trimmed) <= max_chars {
        lines.push(trimmed.to_string());
        return lines;
    }
    let mut words: Vec<String> = trimmed
        .split(|c: char| matches!(c, ' ' | '\t' | '\n' | '\x0C' | '\r'))
        .filter(|w| !w.is_empty())
        .map(String::from)
        .collect();

    let mut cur = String::new();
    let mut cur_chars = 0usize;
    let mut wi = 0usize;
    while wi < words.len() {
        let word = words[wi].clone();
        let wlen = utf8_char_count(&word);
        let is_last_line = lines.len() + 1 >= max_lines;

        if cur_chars == 0 {
            if wlen <= max_chars {
                cur.push_str(&word);
                cur_chars = wlen;
            } else if is_last_line {
                lines.push(truncate_utf8(&word, max_chars));
                return lines;
            } else {
                let cut = byte_index_after_chars(&word, max_chars);
                lines.push(word[..cut].to_string());
                let tail = word[cut..].to_string();
                if !tail.is_empty() {
                    words[wi] = tail;
                    continue;
                }
            }
        } else if cur_chars + 1 + wlen <= max_chars {
            cur.push(' ');
            cur.push_str(&word);
            cur_chars += 1 + wlen;
        } else if is_last_line {
            let mut rest = cur;
            rest.push(' ');
            rest.push_str(&word);
            lines.push(truncate_utf8(&rest, max_chars));
            return lines;
        } else {
            lines.push(std::mem::take(&mut cur));
            cur_chars = 0;
            continue;
        }
        wi += 1;
    }
    if cur_chars > 0 {
        lines.push(cur);
    }
    lines
}

fn remaining_items_fit(
    items: &[String],
    from: usize,
    cur_chars: usize,
    items_on_line: usize,
    sep_len: usize,
    max_chars: usize,
) -> bool {
    let mut total = cur_chars;
    let mut on_line = items_on_line;
    for item in &items[from..] {
        let ilen = utf8_char_count(item);
        let add = if on_line == 0 { ilen } else { sep_len + ilen };
        if total + add > max_chars {
            return false;
        }
        total += add;
        on_line += 1;
    }
    true
}

fn pack_joined_items(
    prefix: &str,
    items: &[String],
    sep: &str,
    max_chars: usize,
    max_lines: usize,
) -> Vec<String> {
    let mut lines = Vec::with_capacity(max_lines);
    if items.is_empty() || max_lines == 0 {
        return lines;
    }
    let sep_len = utf8_char_count(sep);
    let mut cur = String::from(prefix);
    let mut cur_chars = utf8_char_count(prefix);
    let mut items_on_line = 0usize;
    let mut i = 0usize;
    while i < items.len() {
        let is_last_line = lines.len() + 1 >= max_lines;
        let item = &items[i];
        let avail_single = if cur_chars < max_chars {
            max_chars - cur_chars
        } else {
            max_chars
        };
        let safe_item = if items_on_line == 0 && utf8_char_count(item) > avail_single {
            truncate_utf8(item, avail_single)
        } else {
            item.clone()
        };
        let ilen = utf8_char_count(&safe_item);
        let add_len = if items_on_line == 0 { ilen } else { sep_len + ilen };

        if is_last_line {
            let rem_after = items.len() - (i + 1);
            if rem_after == 0 {
                if cur_chars + add_len <= max_chars {
                    if items_on_line > 0 { cur.push_str(sep); }
                    cur.push_str(&safe_item);
                    cur_chars += add_len;
                    items_on_line += 1;
                    i += 1;
                    continue;
                }
            } else {
                if remaining_items_fit(items, i, cur_chars, items_on_line, sep_len, max_chars) {
                    if items_on_line > 0 { cur.push_str(sep); }
                    cur.push_str(&safe_item);
                    cur_chars += add_len;
                    items_on_line += 1;
                    i += 1;
                    continue;
                }
                let mut suffix_after = String::from(" (+");
                push_u64(&mut suffix_after, rem_after as u64);
                suffix_after.push_str(" more)");
                let sa_len = utf8_char_count(&suffix_after);
                if cur_chars + add_len + sa_len <= max_chars {
                    if items_on_line > 0 { cur.push_str(sep); }
                    cur.push_str(&safe_item);
                    cur_chars += add_len;
                    items_on_line += 1;
                    i += 1;
                    continue;
                }
                if items_on_line == 0 {
                    let budget = max_chars.saturating_sub(cur_chars + sa_len).max(4);
                    cur.push_str(&truncate_utf8(item, budget));
                    cur.push_str(&suffix_after);
                    lines.push(cur);
                    return lines;
                }
            }
            let rem = items.len() - i;
            cur.push_str(" (+");
            push_u64(&mut cur, rem as u64);
            cur.push_str(" more)");
            lines.push(cur);
            return lines;
        }

        if cur_chars + add_len <= max_chars {
            if items_on_line > 0 { cur.push_str(sep); }
            cur.push_str(&safe_item);
            cur_chars += add_len;
            items_on_line += 1;
            i += 1;
        } else {
            lines.push(std::mem::take(&mut cur));
            cur_chars = 0;
            items_on_line = 0;
        }
    }
    if cur_chars > 0 {
        lines.push(cur);
    }
    lines
}

fn bar_width_px(num: u64, den: u64, max_px: u64) -> u64 {
    if num == 0 || den == 0 || max_px == 0 {
        return 0;
    }
    let raw = (num * max_px + (den / 2)) / den;
    raw.clamp(3, max_px)
}

struct DietRowLayout {
    y: u64,
    rule_above_y: u64,
    is_testament_break: bool,
    name: &'static str,
    fraction_text: String,
    pct_text: String,
    studied_bar_w: u64,
    read_bar_w: u64,
    is_active: bool,
}

struct HotspotRowLayout {
    y: u64,
    rule_above_y: u64,
    name: String,
    code: &'static str,
    items_text: String,
    chapters_text: String,
}

struct LayoutPlan {
    width: u64,
    height: u64,
    card_h: u64,
    header_y: u64,
    canon_badge_text: String,
    title_rule_y: u64,
    title_lines: Vec<String>,
    title_y0: u64,
    meta_line: Option<String>,
    meta_y: u64,
    scope_text: Option<String>,
    scope_y: u64,
    heavy_rule_1_y: u64,
    cov_kicker_y: u64,
    studied_row_y: u64,
    studied_count_text: String,
    studied_denom_text: String,
    cov_bar_y: u64,
    cov_studied_w: u64,
    cov_read_w: u64,
    cov_pct_text: String,
    read_rule_y: u64,
    read_row_y: u64,
    read_stat_text: String,
    unread_gap_text: String,
    med_rule_1_y: u64,
    art_hdr_y: u64,
    art_rule_y: u64,
    total_ann_y: u64,
    total_ann_text: String,
    breakdown_rule_y: u64,
    breakdown_y: u64,
    chains_rules_line: Option<String>,
    chains_rules_y: u64,
    med_rule_2_y: u64,
    diet_hdr_y: u64,
    diet_sub_text: String,
    diet_rule_y: u64,
    diet_rows: Vec<DietRowLayout>,
    med_rule_3_y: u64,
    hot_hdr_y: u64,
    hot_rule_y: u64,
    hotspot_rows: Vec<HotspotRowLayout>,
    empty_hotspots_y: u64,
    blind_rule_y: u64,
    blind_summary_y: u64,
    blind_summary_text: String,
    blind_section_lines: Vec<String>,
    blind_sections_y0: u64,
    heavy_rule_2_y: u64,
    prov_hdr_y: u64,
    prov_verified_text: String,
    prov_badge_w: u64,
    prov_rule_y: u64,
    prov_row1_y: u64,
    prov_row2_y: u64,
    prov_row3_y: Option<u64>,
    proposed_banner_y: Option<u64>,
    proposed_banner_text: String,
    tags_rule_y: Option<u64>,
    tags_y0: u64,
    tags_lines: Vec<String>,
    footer_rule_y: u64,
    footer_y: u64,
    footer_left_text: &'static str,
    footer_right_text: String,
}

fn build_meta_line(facts: &ScriptureFacts) -> Option<String> {
    let has_by = facts.by_display.is_some();
    let has_dates = facts.earliest_date.is_some();
    if !has_by && !has_dates {
        return None;
    }
    let mut out = String::with_capacity(64);
    if let Some(who) = &facts.by_display {
        out.push_str("by ");
        out.push_str(&truncate_utf8(who, 28));
    }
    if let Some(d0) = &facts.earliest_date {
        if has_by {
            out.push_str("  ·  ");
        }
        out.push_str(d0);
        if let Some(d1) = &facts.latest_date {
            if d1 != d0 {
                out.push_str(" → ");
                out.push_str(d1);
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

fn build_layout(facts: &ScriptureFacts, embedded: bool) -> LayoutPlan {
    let mut y = CARD_Y + 38;
    let header_y = y;
    let scope_tag = if facts.has_dc { "ECUMENICAL" } else { "PROTESTANT" };
    let ch_fmt = format_u64_commas(facts.total_chapters);
    let mut canon_badge_text = String::from(scope_tag);
    canon_badge_text.push_str(" · ");
    push_u64(&mut canon_badge_text, facts.total_books);
    canon_badge_text.push_str(" BKS · ");
    canon_badge_text.push_str(&ch_fmt);
    canon_badge_text.push_str(" CH");

    y += 12;
    let title_rule_y = y;
    y += 20;
    let title_y0 = y;
    let title_lines = wrap_text_utf8(&facts.title, 48, 2);
    if title_lines.len() > 1 {
        y += 19;
    }

    let meta_line = build_meta_line(facts);
    let meta_y = y + 17;
    if meta_line.is_some() {
        y = meta_y;
    }

    let scope_text = facts.scope.as_deref().map(|sc| truncate_utf8(sc, 54));
    let scope_y = y + 16;
    if scope_text.is_some() {
        y = scope_y;
    }

    y += 12;
    let heavy_rule_1_y = y;
    y += 10;

    y += 18;
    let cov_kicker_y = y;
    y += 26;
    let studied_row_y = y;
    let studied_count_text = format_u64_commas(facts.chapters_studied);
    let mut studied_denom_text = String::from("/ ");
    studied_denom_text.push_str(&ch_fmt);

    y += 12;
    let cov_bar_y = y;
    let mut cov_studied_w = bar_width_px(facts.chapters_studied, facts.total_chapters, COV_BAR_W);
    let cov_read_w =
        bar_width_px(facts.chapters_read, facts.total_chapters, COV_BAR_W).min(cov_studied_w);
    if facts.chapters_studied > facts.chapters_read && cov_read_w > 0 && cov_studied_w <= cov_read_w
    {
        cov_studied_w = (cov_read_w + 4).min(COV_BAR_W);
    }
    let mut cov_pct_text = format_pct_x10(facts.chapters_studied_pct_x10);
    cov_pct_text.push('%');

    y += 15;
    let read_rule_y = y;
    y += 19;
    let read_row_y = y;
    let mut read_stat_text = format_u64_commas(facts.chapters_read);
    read_stat_text.push_str(" / ");
    read_stat_text.push_str(&ch_fmt);
    read_stat_text.push_str(" (");
    push_pct_x10(&mut read_stat_text, facts.chapters_read_pct_x10);
    read_stat_text.push_str("%)");
    let mut unread_gap_text = format_u64_commas(facts.unread_chapters);
    unread_gap_text.push_str(" unread");

    y += 12;
    let med_rule_1_y = y;
    y += 5;

    y += 18;
    let art_hdr_y = y;
    y += 8;
    let art_rule_y = y;
    y += 20;
    let total_ann_y = y;
    let total_ann_text = format_u64_commas(facts.total_artifacts);

    y += 10;
    let breakdown_rule_y = y;
    y += 19;
    let breakdown_y = y;

    let chains_rules_line = if facts.chains > 0 || facts.rules > 0 || facts.chain_hops > 0 {
        let mut cr = String::new();
        let mut need_sep = false;
        if facts.chains > 0 {
            cr.push_str("Chains: ");
            push_u64_commas(&mut cr, facts.chains);
            if facts.chain_hops > 0 {
                cr.push_str(" (");
                push_u64_commas(&mut cr, facts.chain_hops);
                cr.push_str(" hops)");
            }
            need_sep = true;
        }
        if facts.chain_hops > 0 && facts.direct_xrefs > 0 {
            if need_sep { cr.push_str("  ·  "); }
            cr.push_str("Direct xrefs: ");
            push_u64_commas(&mut cr, facts.direct_xrefs);
            need_sep = true;
        }
        if facts.rules > 0 {
            if need_sep { cr.push_str("  ·  "); }
            cr.push_str("Rules: ");
            push_u64_commas(&mut cr, facts.rules);
        }
        (!cr.is_empty()).then_some(cr)
    } else {
        None
    };
    let chains_rules_y = y + 17;
    if chains_rules_line.is_some() {
        y = chains_rules_y;
    }

    y += 12;
    let med_rule_2_y = y;
    y += 5;

    y += 18;
    let diet_hdr_y = y;
    let mut diet_sub_text = String::from("OT ");
    push_u64(&mut diet_sub_text, facts.ot.studied);
    diet_sub_text.push('/');
    push_u64(&mut diet_sub_text, facts.ot.total);
    diet_sub_text.push_str(" · NT ");
    push_u64(&mut diet_sub_text, facts.nt.studied);
    diet_sub_text.push('/');
    push_u64(&mut diet_sub_text, facts.nt.total);
    if facts.has_dc {
        diet_sub_text.push_str(" · DC ");
        push_u64(&mut diet_sub_text, facts.dc.studied);
        diet_sub_text.push('/');
        push_u64(&mut diet_sub_text, facts.dc.total);
    }
    y += 8;
    let diet_rule_y = y;

    let mut diet_rows = Vec::with_capacity(facts.sections.len());
    let mut prev_testament = "";
    for (si, sec) in facts.sections.iter().enumerate() {
        let is_break = si > 0 && sec.testament != prev_testament;
        let rule_y = y;
        let row_h = if is_break { 22 } else { 20 };
        let row_y = y + if is_break { 16 } else { 15 };
        let mut sw = bar_width_px(sec.studied, sec.total, DIET_BAR_W);
        let rw = bar_width_px(sec.read, sec.total, DIET_BAR_W).min(sw);
        if sec.studied > sec.read && rw > 0 && sw <= rw {
            sw = (rw + 4).min(DIET_BAR_W);
        }
        let mut fraction_text = String::new();
        push_u64(&mut fraction_text, sec.studied);
        fraction_text.push_str(" / ");
        push_u64(&mut fraction_text, sec.total);
        let mut pct_text = format_pct_x10(sec.studied_pct_x10);
        pct_text.push('%');
        diet_rows.push(DietRowLayout {
            y: row_y,
            rule_above_y: rule_y,
            is_testament_break: is_break,
            name: sec.name,
            fraction_text,
            pct_text,
            studied_bar_w: sw,
            read_bar_w: rw,
            is_active: sec.studied > 0,
        });
        prev_testament = sec.testament;
        y += row_h;
    }

    y += 8;
    let med_rule_3_y = y;
    y += 5;

    y += 18;
    let hot_hdr_y = y;
    y += 8;
    let hot_rule_y = y;

    let mut hotspot_rows = Vec::with_capacity(facts.hotspots.len());
    let mut empty_hotspots_y = 0;
    if facts.hotspots.is_empty() {
        empty_hotspots_y = y + 17;
        y += 24;
    } else {
        for h in &facts.hotspots {
            let r_above = y;
            let ry = y + 16;
            let mut items_text = format_u64_commas(h.artifacts);
            items_text.push_str(if h.artifacts == 1 { " item" } else { " items" });
            let mut chapters_text = String::new();
            push_u64(&mut chapters_text, h.studied_chapters);
            chapters_text.push('/');
            push_u64(&mut chapters_text, h.total_chapters);
            chapters_text.push_str(" ch");
            hotspot_rows.push(HotspotRowLayout {
                y: ry,
                rule_above_y: r_above,
                name: truncate_utf8(h.name, 22),
                code: h.code,
                items_text,
                chapters_text,
            });
            y += 22;
        }
    }

    y += 2;
    let blind_rule_y = y;
    y += 18;
    let blind_summary_y = y;
    let unvis_count = facts.untouched_sections.len();
    let mut blind_summary_text = String::new();
    push_u64(&mut blind_summary_text, facts.untouched_books);
    blind_summary_text.push_str(" / ");
    push_u64(&mut blind_summary_text, facts.total_books);
    blind_summary_text.push_str(" books untouched  ·  ");
    if unvis_count == 0 {
        blind_summary_text.push_str("All ");
        push_u64(&mut blind_summary_text, facts.sections.len() as u64);
        blind_summary_text.push_str(" sections visited");
    } else if unvis_count == 1 {
        blind_summary_text.push_str("1 section unvisited");
    } else {
        push_u64(&mut blind_summary_text, unvis_count as u64);
        blind_summary_text.push_str(" sections unvisited");
    }

    let blind_sections_y0 = y + 15;
    let blind_section_lines = if unvis_count > 0 {
        pack_joined_items("Unvisited: ", &facts.untouched_sections, " · ", 62, 2)
    } else {
        Vec::new()
    };
    if !blind_section_lines.is_empty() {
        y = blind_sections_y0 + (blind_section_lines.len() as u64 - 1) * 14;
    }

    y += 12;
    let heavy_rule_2_y = y;
    y += 8;

    y += 20;
    let prov_hdr_y = y;
    let prov_verified_text = if facts.total_artifacts == 0 {
        "NO ARTIFACTS".to_string()
    } else {
        let mut s = format_pct_x10(facts.provenance.verified_pct_x10);
        s.push_str("% VERIFIED");
        s
    };
    let prov_badge_w = (utf8_char_count(&prov_verified_text) as u64) * 6 + 18;

    y += 9;
    let prov_rule_y = y;
    y += 19;
    let prov_row1_y = y;
    y += 19;
    let prov_row2_y = y;
    let prov_row3_y = if facts.provenance.rule > 0 {
        y += 19;
        Some(y)
    } else {
        None
    };

    let proposed_banner_y = if facts.provenance.proposed > 0 {
        y += 11;
        let by = y;
        y += 26;
        Some(by)
    } else {
        None
    };
    let proposed_banner_text = if facts.provenance.proposed == 1 {
        "1 unverified AI proposal awaiting human review".to_string()
    } else {
        let mut s = format_u64_commas(facts.provenance.proposed);
        s.push_str(" unverified AI proposals awaiting human review");
        s
    };

    let mut tags_rule_y = None;
    let mut tags_y0 = 0;
    let mut tags_lines = Vec::new();
    if !facts.top_tags.is_empty() {
        y += 11;
        tags_rule_y = Some(y);
        y += 18;
        tags_y0 = y;
        let tag_items: Vec<String> = facts
            .top_tags
            .iter()
            .map(|tc| {
                let mut s = truncate_utf8(&tc.tag, 24);
                s.push_str(" (");
                push_u64_commas(&mut s, tc.count);
                s.push(')');
                s
            })
            .collect();
        tags_lines = pack_joined_items("", &tag_items, " · ", 58, 2);
        if tags_lines.len() > 1 {
            y += (tags_lines.len() as u64 - 1) * 15;
        }
    }

    y += 13;
    let footer_rule_y = y;
    y += 18;
    let footer_y = y;
    let card_bottom = footer_y + 14;
    let card_h = card_bottom - CARD_Y;
    let height = card_bottom + SHEET_MARGIN;

    let footer_left_text = if embedded {
        "INTERLEAF · .LEAF · EMBEDDED"
    } else {
        "INTERLEAF · .LEAF"
    };
    let mut footer_right_text = facts.v11n.to_ascii_uppercase();
    footer_right_text.push_str(" V11N");

    LayoutPlan {
        width: CANVAS_W,
        height,
        card_h,
        header_y,
        canon_badge_text,
        title_rule_y,
        title_lines,
        title_y0,
        meta_line,
        meta_y,
        scope_text,
        scope_y,
        heavy_rule_1_y,
        cov_kicker_y,
        studied_row_y,
        studied_count_text,
        studied_denom_text,
        cov_bar_y,
        cov_studied_w,
        cov_read_w,
        cov_pct_text,
        read_rule_y,
        read_row_y,
        read_stat_text,
        unread_gap_text,
        med_rule_1_y,
        art_hdr_y,
        art_rule_y,
        total_ann_y,
        total_ann_text,
        breakdown_rule_y,
        breakdown_y,
        chains_rules_line,
        chains_rules_y,
        med_rule_2_y,
        diet_hdr_y,
        diet_sub_text,
        diet_rule_y,
        diet_rows,
        med_rule_3_y,
        hot_hdr_y,
        hot_rule_y,
        hotspot_rows,
        empty_hotspots_y,
        blind_rule_y,
        blind_summary_y,
        blind_summary_text,
        blind_section_lines,
        blind_sections_y0,
        heavy_rule_2_y,
        prov_hdr_y,
        prov_verified_text,
        prov_badge_w,
        prov_rule_y,
        prov_row1_y,
        prov_row2_y,
        prov_row3_y,
        proposed_banner_y,
        proposed_banner_text,
        tags_rule_y,
        tags_y0,
        tags_lines,
        footer_rule_y,
        footer_y,
        footer_left_text,
        footer_right_text,
    }
}

// ---------- SVG Renderer ----------

fn push_xml_escaped(out: &mut String, s: &str) {
    let b = s.as_bytes();
    let mut start = 0usize;
    for (i, &c) in b.iter().enumerate() {
        let is_esc = matches!(c, b'&' | b'<' | b'>' | b'"' | b'\'')
            || (c < 32 && !matches!(c, b'\t' | b'\n' | b'\r'));
        if is_esc {
            if i > start {
                out.push_str(&s[start..i]);
            }
            match c {
                b'&' => out.push_str("&amp;"),
                b'<' => out.push_str("&lt;"),
                b'>' => out.push_str("&gt;"),
                b'"' => out.push_str("&quot;"),
                b'\'' => out.push_str("&#39;"),
                _ => {}
            }
            start = i + 1;
        }
    }
    if start < b.len() {
        out.push_str(&s[start..]);
    }
}

fn push_xml_cdata(out: &mut String, raw: &str) {
    out.push_str("<![CDATA[");
    let b = raw.as_bytes();
    let mut i = 0usize;
    let mut seg = 0usize;
    while i < b.len() {
        if i + 2 < b.len() && b[i] == b']' && b[i + 1] == b']' && b[i + 2] == b'>' {
            if i > seg { out.push_str(&raw[seg..i]); }
            out.push_str("]]]]><![CDATA[>");
            i += 3;
            seg = i;
            continue;
        }
        let c = b[i];
        if c < 32 && !matches!(c, b'\t' | b'\n' | b'\r') {
            if i > seg { out.push_str(&raw[seg..i]); }
            i += 1;
            seg = i;
            continue;
        }
        i += 1;
    }
    if seg < b.len() {
        out.push_str(&raw[seg..]);
    }
    out.push_str("]]>");
}

fn push_rule(out: &mut String, y: u64, h: u64, color: &str) {
    out.push_str("  <rect x=\"");
    push_u64(out, CONTENT_X);
    out.push_str("\" y=\"");
    push_u64(out, y);
    out.push_str("\" width=\"");
    push_u64(out, CONTENT_W);
    out.push_str("\" height=\"");
    push_u64(out, h);
    out.push_str("\" fill=\"");
    out.push_str(color);
    out.push_str("\"/>\n");
}

#[allow(clippy::too_many_arguments)]
fn push_text(
    out: &mut String,
    x: u64,
    y: u64,
    font: &str,
    size: &str,
    weight: &str,
    fill: &str,
    anchor: &str,
    extra: &str,
    text: &str,
) {
    out.push_str("  <text x=\"");
    push_u64(out, x);
    out.push_str("\" y=\"");
    push_u64(out, y);
    out.push_str("\" font-family=\"");
    out.push_str(font);
    out.push_str("\" font-size=\"");
    out.push_str(size);
    out.push_str("\" font-weight=\"");
    out.push_str(weight);
    out.push_str("\" fill=\"");
    out.push_str(fill);
    out.push('"');
    if !anchor.is_empty() {
        out.push_str(" text-anchor=\"");
        out.push_str(anchor);
        out.push('"');
    }
    if !extra.is_empty() {
        out.push(' ');
        out.push_str(extra);
    }
    out.push('>');
    push_xml_escaped(out, text);
    out.push_str("</text>\n");
}

#[allow(clippy::too_many_arguments)]
fn push_progress_bar(
    out: &mut String,
    x: u64,
    y: u64,
    w: u64,
    h: u64,
    studied_w: u64,
    read_w: u64,
    pal: Palette,
    is_vermilion: bool,
) {
    out.push_str("  <rect x=\"");
    push_u64(out, x);
    out.push_str("\" y=\"");
    push_u64(out, y);
    out.push_str("\" width=\"");
    push_u64(out, w);
    out.push_str("\" height=\"");
    push_u64(out, h);
    out.push_str("\" rx=\"1\" fill=\"");
    out.push_str(pal.bar_track);
    out.push_str("\"/>\n");

    if studied_w > 0 {
        out.push_str("  <rect x=\"");
        push_u64(out, x);
        out.push_str("\" y=\"");
        push_u64(out, y);
        out.push_str("\" width=\"");
        push_u64(out, studied_w);
        out.push_str("\" height=\"");
        push_u64(out, h);
        out.push_str("\" rx=\"1\" fill=\"");
        out.push_str(if is_vermilion { pal.bar_read } else { pal.bar_fill });
        if is_vermilion {
            out.push_str("\" fill-opacity=\"0.52");
        }
        out.push_str("\"/>\n");
    }

    if read_w > 0 {
        out.push_str("  <rect x=\"");
        push_u64(out, x);
        out.push_str("\" y=\"");
        push_u64(out, y);
        out.push_str("\" width=\"");
        push_u64(out, read_w);
        out.push_str("\" height=\"");
        push_u64(out, h);
        out.push_str("\" rx=\"1\" fill=\"");
        out.push_str(if is_vermilion { pal.bar_fill } else { pal.bar_read });
        out.push_str("\"/>\n");
    }
}

#[allow(clippy::too_many_arguments)]
fn push_prov_cell(
    out: &mut String,
    lx: u64,
    rx: u64,
    y: u64,
    label: &str,
    count: u64,
    pct_val: u64,
    pal: Palette,
) {
    let active = count > 0;
    let fill = if active { pal.ink } else { pal.ink_faint };
    let wt = if active { "600" } else { "400" };
    push_text(out, lx, y, FONT_BODY, "11.5", wt, fill, "", "", label);
    let mut val = format_u64_commas(count);
    val.push_str(" (");
    push_pct_x10(&mut val, pct_val);
    val.push_str("%)");
    push_text(out, rx, y, FONT_MONO, "11", wt, fill, "end", "class=\"tnum\"", &val);
}

fn render_svg(
    facts: &ScriptureFacts,
    plan: &LayoutPlan,
    theme: ScriptureLabelTheme,
    embed_leaf: Option<&str>,
) -> String {
    let pal = theme_palette(theme);
    let is_vermilion = theme == ScriptureLabelTheme::Vermilion;
    let extra = embed_leaf.map_or(0, |s| s.len() + 256);
    let mut out = String::with_capacity(14_336 + extra);

    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 ");
    push_u64(&mut out, plan.width);
    out.push(' ');
    push_u64(&mut out, plan.height);
    out.push_str("\" width=\"");
    push_u64(&mut out, plan.width);
    out.push_str("\" height=\"");
    push_u64(&mut out, plan.height);
    out.push_str("\" role=\"img\" aria-label=\"Scripture Label: ");
    push_xml_escaped(&mut out, &facts.title);
    out.push_str("\" text-rendering=\"geometricPrecision\">\n  <title>Scripture Label — ");
    push_xml_escaped(&mut out, &facts.title);
    out.push_str("</title>\n  <desc>");
    let mut desc = String::new();
    push_u64(&mut desc, facts.chapters_studied);
    desc.push_str(" of ");
    push_u64(&mut desc, facts.total_chapters);
    desc.push_str(" chapters studied, ");
    push_u64(&mut desc, facts.chapters_read);
    desc.push_str(" read, ");
    push_u64(&mut desc, facts.total_artifacts);
    desc.push_str(" artifacts (");
    push_pct_x10(&mut desc, facts.provenance.verified_pct_x10);
    desc.push_str("% verified).");
    push_xml_escaped(&mut out, &desc);
    out.push_str("</desc>\n");

    if let Some(raw_leaf) = embed_leaf {
        out.push_str("  <metadata id=\"interleaf-leaf\" type=\"text/x-interleaf\">");
        push_xml_cdata(&mut out, raw_leaf);
        out.push_str("</metadata>\n");
    }

    out.push_str("  <style>.tnum{font-variant-numeric:tabular-nums}</style>\n  <rect x=\"0\" y=\"0\" width=\"");
    push_u64(&mut out, plan.width);
    out.push_str("\" height=\"");
    push_u64(&mut out, plan.height);
    out.push_str("\" fill=\"");
    out.push_str(pal.bg);
    out.push_str("\"/>\n  <rect x=\"");
    push_u64(&mut out, CARD_X);
    out.push_str("\" y=\"");
    push_u64(&mut out, CARD_Y);
    out.push_str("\" width=\"");
    push_u64(&mut out, CARD_W);
    out.push_str("\" height=\"");
    push_u64(&mut out, plan.card_h);
    out.push_str("\" fill=\"");
    out.push_str(pal.bg);
    out.push_str("\" stroke=\"");
    out.push_str(pal.rule_heavy);
    out.push_str("\" stroke-width=\"2\"/>\n");

    push_text(&mut out, CONTENT_X, plan.header_y, FONT_DISPLAY, "28", "800", pal.ink, "", "letter-spacing=\"-0.02em\"", "Scripture Label");
    push_text(&mut out, CONTENT_RIGHT_X, plan.header_y - 3, FONT_MONO, "9", "600", pal.ink_soft, "end", "class=\"tnum\" letter-spacing=\"0.04em\"", &plan.canon_badge_text);
    push_rule(&mut out, plan.title_rule_y, 1, pal.rule_hair);

    for (i, line) in plan.title_lines.iter().enumerate() {
        push_text(&mut out, CONTENT_X, plan.title_y0 + (i as u64) * 19, FONT_BODY, "14", "700", pal.ink, "", "", line);
    }
    if let Some(ml) = &plan.meta_line {
        push_text(&mut out, CONTENT_X, plan.meta_y, FONT_MONO, "10.5", "400", pal.ink_soft, "", "class=\"tnum\"", ml);
    }
    if let Some(sc) = &plan.scope_text {
        out.push_str("  <text x=\"");
        push_u64(&mut out, CONTENT_X);
        out.push_str("\" y=\"");
        push_u64(&mut out, plan.scope_y);
        out.push_str("\" class=\"tnum\"><tspan font-family=\"");
        out.push_str(FONT_MONO);
        out.push_str("\" font-size=\"10\" font-weight=\"700\" fill=\"");
        out.push_str(pal.accent_ink);
        out.push_str("\" letter-spacing=\"0.04em\">QL</tspan><tspan dx=\"6\" font-family=\"");
        out.push_str(FONT_MONO);
        out.push_str("\" font-size=\"10\" font-weight=\"500\" fill=\"");
        out.push_str(pal.ink_soft);
        out.push_str("\">· ");
        push_xml_escaped(&mut out, sc);
        out.push_str("</tspan></text>\n");
    }

    push_rule(&mut out, plan.heavy_rule_1_y, 10, pal.rule_heavy);

    push_text(&mut out, CONTENT_X, plan.cov_kicker_y, FONT_MONO, "9.5", "700", pal.ink_soft, "", "letter-spacing=\"0.06em\"", "CANON COVERAGE");
    let read_swatch = if is_vermilion { pal.bar_fill } else { pal.bar_read };
    let studied_swatch = if is_vermilion { pal.bar_read } else { pal.bar_fill };
    out.push_str("  <rect x=\"352\" y=\"");
    push_u64(&mut out, plan.cov_kicker_y - 7);
    out.push_str("\" width=\"7\" height=\"7\" rx=\"1\" fill=\"");
    out.push_str(read_swatch);
    out.push_str("\"/>\n");
    push_text(&mut out, 363, plan.cov_kicker_y, FONT_MONO, "9", "400", pal.ink_soft, "", "", "Read");
    out.push_str("  <rect x=\"406\" y=\"");
    push_u64(&mut out, plan.cov_kicker_y - 7);
    out.push_str("\" width=\"7\" height=\"7\" rx=\"1\" fill=\"");
    out.push_str(studied_swatch);
    if is_vermilion { out.push_str("\" fill-opacity=\"0.52"); }
    out.push_str("\"/>\n");
    push_text(&mut out, 417, plan.cov_kicker_y, FONT_MONO, "9", "400", pal.ink_soft, "", "", "Studied");

    push_text(&mut out, CONTENT_X, plan.studied_row_y, FONT_DISPLAY, "17", "700", pal.ink, "", "", "Chapters Studied");
    out.push_str("  <text x=\"");
    push_u64(&mut out, CONTENT_RIGHT_X);
    out.push_str("\" y=\"");
    push_u64(&mut out, plan.studied_row_y);
    out.push_str("\" text-anchor=\"end\" class=\"tnum\"><tspan font-family=\"");
    out.push_str(FONT_DISPLAY);
    out.push_str("\" font-size=\"25\" font-weight=\"800\" fill=\"");
    out.push_str(pal.ink);
    out.push_str("\">");
    push_xml_escaped(&mut out, &plan.studied_count_text);
    out.push_str("</tspan><tspan dx=\"5\" font-family=\"");
    out.push_str(FONT_MONO);
    out.push_str("\" font-size=\"12\" font-weight=\"500\" fill=\"");
    out.push_str(pal.ink_soft);
    out.push_str("\">");
    push_xml_escaped(&mut out, &plan.studied_denom_text);
    out.push_str("</tspan></text>\n");

    push_progress_bar(&mut out, CONTENT_X, plan.cov_bar_y, COV_BAR_W, 5, plan.cov_studied_w, plan.cov_read_w, pal, is_vermilion);
    push_text(&mut out, CONTENT_RIGHT_X, plan.cov_bar_y + 6, FONT_MONO, "11", "700", if facts.chapters_studied > 0 { pal.accent_ink } else { pal.ink_faint }, "end", "class=\"tnum\"", &plan.cov_pct_text);
    push_rule(&mut out, plan.read_rule_y, 1, pal.rule_hair);

    push_text(&mut out, CONTENT_X, plan.read_row_y, FONT_BODY, "12", "700", pal.ink, "", "", "Chapters Read");
    push_text(&mut out, 142, plan.read_row_y, FONT_MONO, "11", "600", if facts.chapters_read > 0 { pal.ink } else { pal.ink_faint }, "", "class=\"tnum\"", &plan.read_stat_text);
    push_text(&mut out, CONTENT_RIGHT_X, plan.read_row_y, FONT_MONO, "10.5", "400", pal.ink_soft, "end", "class=\"tnum\"", &plan.unread_gap_text);
    push_rule(&mut out, plan.med_rule_1_y, 5, pal.rule_heavy);

    push_text(&mut out, CONTENT_X, plan.art_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "", "letter-spacing=\"0.06em\"", "STUDY ARTIFACTS");
    push_text(&mut out, CONTENT_RIGHT_X, plan.art_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "end", "", "COUNT");
    push_rule(&mut out, plan.art_rule_y, 1, pal.rule_mid);
    push_text(&mut out, CONTENT_X, plan.total_ann_y, FONT_BODY, "13", "700", pal.ink, "", "", "Total Annotations");
    push_text(&mut out, CONTENT_RIGHT_X, plan.total_ann_y, FONT_MONO, "13", "700", pal.ink, "end", "class=\"tnum\"", &plan.total_ann_text);
    push_rule(&mut out, plan.breakdown_rule_y, 1, pal.rule_hair);

    for &(lx, rx, lbl, val) in &[
        (CONTENT_X, 128u64, "Marks", facts.marks),
        (148, 238, "Notes", facts.notes),
        (258, 348, "Xrefs", facts.xrefs),
        (368, CONTENT_RIGHT_X, "Reads", facts.reads),
    ] {
        push_text(&mut out, lx, plan.breakdown_y, FONT_BODY, "11", "400", pal.ink_soft, "", "", lbl);
        let vs = format_u64_commas(val);
        push_text(&mut out, rx, plan.breakdown_y, FONT_MONO, "11", "600", if val > 0 { pal.ink } else { pal.ink_faint }, "end", "class=\"tnum\"", &vs);
    }

    if let Some(crl) = &plan.chains_rules_line {
        push_text(&mut out, CONTENT_X, plan.chains_rules_y, FONT_MONO, "10", "400", pal.ink_soft, "", "class=\"tnum\"", crl);
    }
    push_rule(&mut out, plan.med_rule_2_y, 5, pal.rule_heavy);

    push_text(&mut out, CONTENT_X, plan.diet_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "", "letter-spacing=\"0.06em\"", "CANONICAL DIET");
    push_text(&mut out, DIET_FRAC_X, plan.diet_hdr_y, FONT_MONO, "9.5", "500", pal.ink_soft, "end", "class=\"tnum\"", &plan.diet_sub_text);
    push_text(&mut out, DIET_PCT_X, plan.diet_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "end", "", "% STUDIED");
    push_rule(&mut out, plan.diet_rule_y, 1, pal.rule_mid);

    for (di, row) in plan.diet_rows.iter().enumerate() {
        if di > 0 {
            if row.is_testament_break {
                push_rule(&mut out, row.rule_above_y, 2, pal.rule_mid);
            } else {
                push_rule(&mut out, row.rule_above_y, 1, pal.rule_hair);
            }
        }
        push_text(&mut out, CONTENT_X, row.y, FONT_BODY, "11.5", if row.is_active { "600" } else { "400" }, if row.is_active { pal.ink } else { pal.ink_faint }, "", "", row.name);
        push_progress_bar(&mut out, DIET_BAR_X, row.y - 6, DIET_BAR_W, 4, row.studied_bar_w, row.read_bar_w, pal, is_vermilion);
        push_text(&mut out, DIET_FRAC_X, row.y, FONT_MONO, "10.5", "400", if row.is_active { pal.ink_soft } else { pal.ink_faint }, "end", "class=\"tnum\"", &row.fraction_text);
        push_text(&mut out, DIET_PCT_X, row.y, FONT_MONO, "10.5", if row.is_active { "700" } else { "400" }, if row.is_active { pal.accent_ink } else { pal.ink_faint }, "end", "class=\"tnum\"", &row.pct_text);
    }

    push_rule(&mut out, plan.med_rule_3_y, 5, pal.rule_heavy);

    push_text(&mut out, CONTENT_X, plan.hot_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "", "letter-spacing=\"0.06em\"", "HOTSPOTS & BLIND SPOTS");
    push_text(&mut out, CONTENT_RIGHT_X, plan.hot_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "end", "", "ITEMS · CH");
    push_rule(&mut out, plan.hot_rule_y, 1, pal.rule_mid);

    if plan.hotspot_rows.is_empty() {
        push_text(&mut out, CONTENT_X, plan.empty_hotspots_y, FONT_BODY, "11.5", "400", pal.ink_faint, "", "", "No annotated books yet");
    } else {
        for (hi, hr) in plan.hotspot_rows.iter().enumerate() {
            if hi > 0 {
                push_rule(&mut out, hr.rule_above_y, 1, pal.rule_hair);
            }
            out.push_str("  <text x=\"");
            push_u64(&mut out, CONTENT_X);
            out.push_str("\" y=\"");
            push_u64(&mut out, hr.y);
            out.push_str("\"><tspan font-family=\"");
            out.push_str(FONT_BODY);
            out.push_str("\" font-size=\"11.5\" font-weight=\"600\" fill=\"");
            out.push_str(pal.ink);
            out.push_str("\">");
            push_xml_escaped(&mut out, &hr.name);
            out.push_str("</tspan><tspan dx=\"7\" font-family=\"");
            out.push_str(FONT_MONO);
            out.push_str("\" font-size=\"10\" font-weight=\"500\" fill=\"");
            out.push_str(pal.ink_soft);
            out.push_str("\">");
            push_xml_escaped(&mut out, hr.code);
            out.push_str("</tspan></text>\n");
            push_text(&mut out, 376, hr.y, FONT_MONO, "10.5", "600", pal.ink, "end", "class=\"tnum\"", &hr.items_text);
            push_text(&mut out, CONTENT_RIGHT_X, hr.y, FONT_MONO, "10.5", "400", pal.ink_soft, "end", "class=\"tnum\"", &hr.chapters_text);
        }
    }

    push_rule(&mut out, plan.blind_rule_y, 1, pal.rule_hair);
    push_text(&mut out, CONTENT_X, plan.blind_summary_y, FONT_BODY, "11", "600", pal.ink_soft, "", "class=\"tnum\"", &plan.blind_summary_text);
    for (i, bl) in plan.blind_section_lines.iter().enumerate() {
        push_text(&mut out, CONTENT_X, plan.blind_sections_y0 + (i as u64) * 14, FONT_MONO, "9.5", "400", pal.ink_faint, "", "", bl);
    }

    push_rule(&mut out, plan.heavy_rule_2_y, 8, pal.rule_heavy);

    push_text(&mut out, CONTENT_X, plan.prov_hdr_y, FONT_MONO, "9.5", "700", pal.ink_soft, "", "letter-spacing=\"0.06em\"", "INGREDIENTS · PROVENANCE");
    let badge_x = CONTENT_RIGHT_X - plan.prov_badge_w;
    out.push_str("  <rect x=\"");
    push_u64(&mut out, badge_x);
    out.push_str("\" y=\"");
    push_u64(&mut out, plan.prov_hdr_y - 12);
    out.push_str("\" width=\"");
    push_u64(&mut out, plan.prov_badge_w);
    out.push_str("\" height=\"17\" rx=\"3\" fill=\"");
    out.push_str(if facts.total_artifacts == 0 { pal.inset_bg } else { pal.ok_soft });
    out.push_str("\"/>\n");
    push_text(&mut out, badge_x + plan.prov_badge_w / 2, plan.prov_hdr_y, FONT_MONO, "9.5", "700", if facts.total_artifacts == 0 { pal.ink_soft } else { pal.ok }, "middle", "class=\"tnum\" letter-spacing=\"0.03em\"", &plan.prov_verified_text);

    push_rule(&mut out, plan.prov_rule_y, 1, pal.rule_mid);
    let pr = facts.provenance;
    push_prov_cell(&mut out, CONTENT_X, 236, plan.prov_row1_y, "Human", pr.human, pr.human_pct_x10, pal);
    push_prov_cell(&mut out, 260, CONTENT_RIGHT_X, plan.prov_row1_y, "Source", pr.source, pr.source_pct_x10, pal);
    push_prov_cell(&mut out, CONTENT_X, 236, plan.prov_row2_y, "Group", pr.group, pr.group_pct_x10, pal);
    push_prov_cell(&mut out, 260, CONTENT_RIGHT_X, plan.prov_row2_y, "AI / Tool", pr.ai_tool, pr.ai_tool_pct_x10, pal);
    if let Some(r3y) = plan.prov_row3_y {
        push_prov_cell(&mut out, CONTENT_X, 236, r3y, "Rule", pr.rule, pr.rule_pct_x10, pal);
    }

    if let Some(by) = plan.proposed_banner_y {
        out.push_str("  <rect x=\"");
        push_u64(&mut out, CONTENT_X);
        out.push_str("\" y=\"");
        push_u64(&mut out, by);
        out.push_str("\" width=\"");
        push_u64(&mut out, CONTENT_W);
        out.push_str("\" height=\"26\" rx=\"3\" fill=\"");
        out.push_str(pal.ai_soft);
        out.push_str("\"/>\n  <g transform=\"translate(");
        push_u64(&mut out, CONTENT_X + 10);
        out.push(',');
        push_u64(&mut out, by + 7);
        out.push_str(")\"><path d=\"M6 0.8 L11.4 10.6 L0.6 10.6 Z\" fill=\"none\" stroke=\"");
        out.push_str(pal.ai);
        out.push_str("\" stroke-width=\"1.4\" stroke-linejoin=\"round\"/><line x1=\"6\" y1=\"4.2\" x2=\"6\" y2=\"7.3\" stroke=\"");
        out.push_str(pal.ai);
        out.push_str("\" stroke-width=\"1.4\" stroke-linecap=\"round\"/><circle cx=\"6\" cy=\"9.1\" r=\"0.75\" fill=\"");
        out.push_str(pal.ai);
        out.push_str("\"/></g>\n");
        push_text(&mut out, CONTENT_X + 28, by + 16, FONT_BODY, "11", "600", pal.ai, "", "class=\"tnum\"", &plan.proposed_banner_text);
    }

    if let Some(try_y) = plan.tags_rule_y {
        push_rule(&mut out, try_y, 1, pal.rule_hair);
        for (tgi, line) in plan.tags_lines.iter().enumerate() {
            if tgi == 0 {
                out.push_str("  <text x=\"");
                push_u64(&mut out, CONTENT_X);
                out.push_str("\" y=\"");
                push_u64(&mut out, plan.tags_y0);
                out.push_str("\" class=\"tnum\"><tspan font-family=\"");
                out.push_str(FONT_MONO);
                out.push_str("\" font-size=\"9.5\" font-weight=\"700\" fill=\"");
                out.push_str(pal.ink_soft);
                out.push_str("\" letter-spacing=\"0.05em\">TAGS</tspan><tspan dx=\"8\" font-family=\"");
                out.push_str(FONT_MONO);
                out.push_str("\" font-size=\"10\" font-weight=\"500\" fill=\"");
                out.push_str(pal.ink_soft);
                out.push_str("\">");
                push_xml_escaped(&mut out, line);
                out.push_str("</tspan></text>\n");
            } else {
                push_text(&mut out, CONTENT_X, plan.tags_y0 + (tgi as u64) * 15, FONT_MONO, "10", "500", pal.ink_soft, "", "class=\"tnum\"", line);
            }
        }
    }

    push_rule(&mut out, plan.footer_rule_y, 1, pal.rule_mid);
    push_text(&mut out, CONTENT_X, plan.footer_y, FONT_MONO, "9", "500", pal.ink_faint, "", "letter-spacing=\"0.05em\"", plan.footer_left_text);
    push_text(&mut out, CONTENT_RIGHT_X, plan.footer_y, FONT_MONO, "9", "500", pal.ink_faint, "end", "letter-spacing=\"0.05em\"", &plan.footer_right_text);
    out.push_str("</svg>\n");
    out
}

/// Computes Scripture Label JSON (`interleaf.scripture-label.v1`) directly from `.leaf` UTF-8.
pub fn engrave_scripture_label_facts_json(
    source: &str,
    title_override: Option<&str>,
    scope_label: Option<&str>,
) -> String {
    let doc = parse_document(source);
    let facts = compute_facts(&doc, title_override, scope_label);
    facts_to_json(&facts)
}

/// Computes Scripture Label SVG directly from `.leaf` UTF-8, returning `(svg, width, height)`.
pub fn engrave_scripture_label_svg(
    source: &str,
    title_override: Option<&str>,
    scope_label: Option<&str>,
    theme: ScriptureLabelTheme,
    embed: bool,
) -> (String, u64, u64) {
    let doc = parse_document(source);
    let facts = compute_facts(&doc, title_override, scope_label);
    let plan = build_layout(&facts, embed);
    let canon = if embed { Some(format_document(source)) } else { None };
    let svg = render_svg(&facts, &plan, theme, canon.as_deref());
    (svg, plan.width, plan.height)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_facts_json_and_svg_with_privacy_and_cdata_safety() {
        let src = "title \"Grace & Truth\"\nv11n eng\nby human:dylan\ndate 2026-12-15\n\n@ROM.8.1\n  mark gold #grace\n  note: #private\n    SECRET_9912 ]]> end.\n";
        let json = engrave_scripture_label_facts_json(src, None, Some("#grace"));
        assert!(json.contains("\"schema\":\"interleaf.scripture-label.v1\""));
        assert!(json.contains("\"scope\":\"#grace\""));

        let (svg_off, w, h) =
            engrave_scripture_label_svg(src, None, None, ScriptureLabelTheme::Paper, false);
        assert_eq!(w, 500);
        assert!(h > 400);
        assert!(!svg_off.contains("SECRET_9912"));
        assert!(!svg_off.contains("interleaf-leaf"));

        let (svg_on, _, _) =
            engrave_scripture_label_svg(src, None, Some("#grace"), ScriptureLabelTheme::Ink, true);
        assert!(svg_on.contains("<metadata id=\"interleaf-leaf\""));
        assert!(svg_on.contains("]]]]><![CDATA[>"));
        assert!(svg_on.contains("SECRET_9912"));
    }
}
