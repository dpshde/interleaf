//! Streaming whole-work `.leaf` Atlas builder and deterministic constellation layout.
//!
//! Extracts book-level, chapter-level, and top-hotspot passage graphs across an entire `.leaf`
//! file (including 40+ MB commentaries with 100,000+ notes) in a single linear pass, computes
//! reproducible canonical-seeded Obsidian-style 2D coordinates with zero external dependencies,
//! and emits compact JSON suitable for both browser WASM and pre-built R2 graph packs.

use crate::json::{push_json_escaped, push_json_usize};
use crate::parser::{decode_actor_wire_full, parse_actor, parse_actor_wire_prefix};
use crate::refs::{
    compare_canonical_ref, extract_inline_refs, human_ref_label, lookup_book, parse_ref,
};
use std::collections::HashMap;
use std::f64::consts::PI;

pub const DEFAULT_ATLAS_MAX_PASSAGES: usize = 900;
const MAX_CHAPTER_EDGES: usize = 12_000;
const MAX_PASSAGE_EDGES: usize = 6_000;
const MAX_CHAINS_LISTED: usize = 64;

const KIND_XREF: u8 = 1;
const KIND_CHAIN: u8 = 2;
const KIND_INLINE: u8 = 4;

#[derive(Default, Clone)]
struct NodeAcc {
    notes: u32,
    marks: u32,
    xrefs: u32,
    chains: u32,
    in_deg: u32,
    out_deg: u32,
    prov: u8, // 0=none, 1=source, 2=ai, 3=verified, 4=human (higher precedence wins)
}

#[derive(Default, Clone, Copy)]
struct EdgeAcc {
    weight: u32,
    kind_mask: u8,
}

struct LayoutNode {
    order: usize,
    chapter: u16,
    testament: &'static str,
    score: u32,
    x: f64,
    y: f64,
    home_x: f64,
    home_y: f64,
    radius: f64,
    degree: u32,
}

fn prov_rank(by: &str, verified: bool) -> u8 {
    let trimmed = by.trim();
    if trimmed.is_empty() {
        return 0;
    }
    let Some((kind, _)) = parse_actor(trimmed) else {
        return 1;
    };
    match kind {
        crate::parser::ActorKind::Human | crate::parser::ActorKind::Group => 4,
        crate::parser::ActorKind::Ai | crate::parser::ActorKind::Tool => {
            if verified {
                3
            } else {
                2
            }
        }
        crate::parser::ActorKind::Source | crate::parser::ActorKind::Rule => 1,
    }
}

fn prov_code(rank: u8) -> &'static str {
    match rank {
        4 => "h",
        3 => "v",
        2 => "a",
        _ => "s",
    }
}

fn split_bracket_csv(inner: &str) -> Vec<&str> {
    let bytes = inner.as_bytes();
    let mut parts = Vec::new();
    let mut in_quote = false;
    let mut escaped = false;
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if in_quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_quote = false;
            }
            continue;
        }
        if b == b'"' {
            in_quote = true;
        } else if b == b',' {
            let seg = inner[start..i].trim();
            if !seg.is_empty() {
                parts.push(seg);
            }
            start = i + 1;
        }
    }
    let tail = inner[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

fn parse_bracket_prov(line: &str, default_prov: u8) -> u8 {
    let clean = crate::parser::strip_comment(line);
    let Some(open) = clean.rfind('[') else {
        return default_prov;
    };
    let Some(close_rel) = clean[open..].rfind(']') else {
        return default_prov;
    };
    let inner = &clean[open + 1..open + close_rel];
    let mut by_actor: Option<String> = None;
    let mut via_actor: Option<String> = None;
    let mut verifier_is_human = false;
    for part in split_bracket_csv(inner) {
        let low = part.to_ascii_lowercase();
        if low.starts_with("by ") || low.starts_with("by\t") {
            let decoded = decode_actor_wire_full(&part[2..]);
            if !decoded.is_empty() {
                by_actor = Some(decoded.into_owned());
            }
        } else if low.starts_with("via ") || low.starts_with("via\t") {
            let decoded = decode_actor_wire_full(&part[3..]);
            if !decoded.is_empty() {
                via_actor = Some(decoded.into_owned());
            }
        } else if low.starts_with("verified ") || low.starts_with("verified\t") {
            if let Some((who, _)) = parse_actor_wire_prefix(&part[8..]) {
                if matches!(parse_actor(&who), Some((crate::parser::ActorKind::Human, _))) {
                    verifier_is_human = true;
                }
            }
        }
    }
    let via_needs_verify = via_actor.as_deref().is_some_and(|v| {
        matches!(
            parse_actor(v),
            Some((
                crate::parser::ActorKind::Ai | crate::parser::ActorKind::Tool,
                _
            )) | None
        )
    });
    if let Some(ref actor) = by_actor {
        let r = prov_rank(actor, verifier_is_human);
        if via_needs_verify {
            return if verifier_is_human { 3 } else { 2 };
        }
        if r > 0 {
            return r;
        }
    }
    if via_needs_verify {
        return if verifier_is_human { 3 } else { 2 };
    }
    if verifier_is_human && default_prov == 2 {
        return 3;
    }
    default_prov
}

fn strip_trailing_bracket(s: &str) -> &str {
    let trimmed = s.trim_end();
    if let Some(open) = trimmed.rfind('[') {
        if trimmed.ends_with(']') {
            return trimmed[..open].trim_end();
        }
    }
    trimmed
}

fn unquote_first(s: &str) -> Option<String> {
    let start = s.find('"')?;
    let mut out = String::new();
    let mut chars = s[start + 1..].chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(esc) = chars.next() {
                out.push(esc);
            }
            continue;
        }
        if c == '"' {
            return Some(out);
        }
        out.push(c);
    }
    None
}

fn extract_at_refs(line: &str, out: &mut Vec<String>) {
    if !line.as_bytes().contains(&b'@') {
        return;
    }
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'@' {
            let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            if prev_ok && i + 3 < bytes.len() {
                let start = i + 1;
                let mut end = start;
                while end < bytes.len() {
                    let c = bytes[end];
                    if c.is_ascii_alphanumeric() || c == b'.' || c == b'-' || c == b':' {
                        end += 1;
                    } else {
                        break;
                    }
                }
                let raw = line[start..end].trim_end_matches(['.', '-', ':']);
                if raw.contains('.') {
                    if let Some(parsed) = parse_ref(raw) {
                        out.push(parsed.canonical);
                    }
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
}

fn hotspot_score(a: &NodeAcc) -> u32 {
    let links = a.in_deg.saturating_add(a.out_deg);
    links
        .saturating_mul(3)
        .saturating_add(a.notes.saturating_mul(2))
        .saturating_add(a.marks)
        .saturating_add(a.chains.saturating_mul(2))
        .max(1)
}

fn chapter_key(book: &str, ch: Option<u16>) -> String {
    match ch {
        Some(c) => format!("{book}.{c}"),
        None => book.to_string(),
    }
}

fn parse_chapter_num(ch_id: &str) -> u16 {
    ch_id
        .split_once('.')
        .and_then(|(_, n)| n.parse::<u16>().ok())
        .unwrap_or(0)
}

fn book_of_id(id: &str) -> &str {
    id.split_once('.').map(|(b, _)| b).unwrap_or(id)
}

/// Deterministic canonical-seeded force-directed constellation layout in `[-920, 920]`.
///
/// Seeds OT along the left hemisphere and NT along the right hemisphere in canonical book
/// order, then runs a uniform spatial-grid-accelerated force simulation so heavily connected
/// hubs pull cleanly into organic galaxies while edge-less nodes stay neatly grouped by book.
fn compute_constellation_layout(nodes: &mut [LayoutNode], edges: &[(usize, usize, u32, u8)]) {
    let n = nodes.len();
    if n == 0 {
        return;
    }
    if n == 1 {
        nodes[0].x = 0.0;
        nodes[0].y = 0.0;
        return;
    }

    // Group node indices by book order to seed crisp per-book micro-spirals
    let mut by_book: HashMap<usize, Vec<usize>> = HashMap::new();
    for (idx, node) in nodes.iter().enumerate() {
        by_book.entry(node.order).or_default().push(idx);
    }

    let max_score = nodes.iter().map(|nd| nd.score).max().unwrap_or(1).max(1) as f64;
    let golden_angle = 2.399_963_229_728_653_f64;

    for (order, indices) in &mut by_book {
        crate::sort::sort_by_key(&mut indices[..], |&i| nodes[i].chapter);
        let first = &nodes[indices[0]];
        let (bx, by) = match first.testament {
            "OT" => {
                // Left crescent: Genesis at upper-left, Malachi at lower-left
                let t = (*order as f64 / 38.0).clamp(0.0, 1.0);
                let angle = PI * 0.62 + t * PI * 0.76;
                (angle.cos() * 620.0 - 90.0, angle.sin() * 540.0)
            }
            "NT" => {
                // Right crescent: Matthew at upper-right, Revelation at lower-right
                let t = ((*order as f64 - 39.0) / 26.0).clamp(0.0, 1.0);
                let angle = -PI * 0.38 + t * PI * 0.76;
                (angle.cos() * 620.0 + 90.0, angle.sin() * 540.0)
            }
            _ => {
                // Deuterocanonical bridge along lower center
                let t = ((*order as f64 - 66.0) / 18.0).clamp(0.0, 1.0);
                let angle = PI * 0.25 + t * PI * 0.50;
                (angle.cos() * 440.0, angle.sin() * 440.0 + 240.0)
            }
        };

        let count = indices.len();
        let spread = if count <= 1 {
            0.0
        } else {
            (18.0 * (count as f64).sqrt()).min(140.0)
        };

        for (local_i, &node_idx) in indices.iter().enumerate() {
            let r = if count <= 1 {
                0.0
            } else {
                spread * ((local_i as f64 + 0.5) / count as f64).sqrt()
            };
            let theta = (local_i as f64) * golden_angle + (*order as f64) * 0.37;
            let sx = bx + r * theta.cos();
            let sy = by + r * theta.sin();
            let nd = &mut nodes[node_idx];
            nd.x = sx;
            nd.y = sy;
            nd.home_x = sx;
            nd.home_y = sy;
            let norm_sc = (nd.score as f64 / max_score).sqrt();
            nd.radius = if n <= 90 {
                18.0 + norm_sc * 24.0
            } else {
                5.5 + norm_sc * 15.0
            };
        }
    }

    // Track node degree for spring/anchor balance
    for &(u, v, w, _) in edges {
        if u < n && v < n && u != v {
            nodes[u].degree = nodes[u].degree.saturating_add(w.max(1));
            nodes[v].degree = nodes[v].degree.saturating_add(w.max(1));
        }
    }

    let has_edges = !edges.is_empty();
    let iterations: usize = if n <= 120 {
        95
    } else if n <= 650 {
        75
    } else {
        56
    };

    let mut fx = vec![0.0_f64; n];
    let mut fy = vec![0.0_f64; n];
    let repulsion_k = if n <= 90 {
        11_000.0
    } else if n <= 500 {
        4_200.0
    } else {
        2_100.0
    };
    let ideal_edge_len = if n <= 90 {
        115.0
    } else if n <= 500 {
        64.0
    } else {
        42.0
    };
    let spring_k = if n <= 90 { 0.032 } else { 0.022 };

    // Use direct O(N^2) repulsion for small graphs (<= 240 nodes) and uniform grid acceleration
    // for larger graphs so 1,200 chapters complete in ~15 ms in WASM with deterministic math.
    const GRID_DIM: usize = 16;
    let mut cell_buckets: Vec<Vec<usize>> = if n > 240 {
        vec![Vec::new(); GRID_DIM * GRID_DIM]
    } else {
        Vec::new()
    };
    let mut cell_cx = [0.0_f64; GRID_DIM * GRID_DIM];
    let mut cell_cy = [0.0_f64; GRID_DIM * GRID_DIM];
    let mut cell_mass = [0.0_f64; GRID_DIM * GRID_DIM];
    let mut occupied_cells: Vec<usize> = Vec::with_capacity(GRID_DIM * GRID_DIM);

    for iter in 0..iterations {
        fx.fill(0.0);
        fy.fill(0.0);

        let progress = iter as f64 / iterations as f64;
        let temp = (1.0 - progress * 0.88).max(0.10);

        if n <= 240 {
            for i in 0..n {
                let (xi, yi, ri) = (nodes[i].x, nodes[i].y, nodes[i].radius);
                for j in (i + 1)..n {
                    let dx = xi - nodes[j].x;
                    let dy = yi - nodes[j].y;
                    let dist2 = dx * dx + dy * dy + 1.0;
                    let dist = dist2.sqrt();
                    let min_sep = (ri + nodes[j].radius) * 1.45;
                    let mut force = repulsion_k / dist2;
                    if dist < min_sep {
                        force += (min_sep - dist) * 0.45;
                    }
                    let ux = dx / dist;
                    let uy = dy / dist;
                    fx[i] += ux * force;
                    fy[i] += uy * force;
                    fx[j] -= ux * force;
                    fy[j] -= uy * force;
                }
            }
        } else {
            let mut min_x = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for nd in nodes.iter() {
                if nd.x < min_x {
                    min_x = nd.x;
                }
                if nd.x > max_x {
                    max_x = nd.x;
                }
                if nd.y < min_y {
                    min_y = nd.y;
                }
                if nd.y > max_y {
                    max_y = nd.y;
                }
            }
            let span_x = (max_x - min_x).max(1.0);
            let span_y = (max_y - min_y).max(1.0);

            for b in &mut cell_buckets {
                b.clear();
            }
            cell_cx.fill(0.0);
            cell_cy.fill(0.0);
            cell_mass.fill(0.0);

            for (idx, nd) in nodes.iter().enumerate() {
                let gx = (((nd.x - min_x) / span_x) * (GRID_DIM as f64 - 0.001))
                    .clamp(0.0, (GRID_DIM - 1) as f64) as usize;
                let gy = (((nd.y - min_y) / span_y) * (GRID_DIM as f64 - 0.001))
                    .clamp(0.0, (GRID_DIM - 1) as f64) as usize;
                let cid = gy * GRID_DIM + gx;
                cell_buckets[cid].push(idx);
                let m = 1.0 + nd.radius * 0.06;
                cell_cx[cid] += nd.x * m;
                cell_cy[cid] += nd.y * m;
                cell_mass[cid] += m;
            }

            occupied_cells.clear();
            for cid in 0..(GRID_DIM * GRID_DIM) {
                if cell_mass[cid] > 0.0 {
                    cell_cx[cid] /= cell_mass[cid];
                    cell_cy[cid] /= cell_mass[cid];
                    occupied_cells.push(cid);
                }
            }

            for gy in 0..GRID_DIM {
                for gx in 0..GRID_DIM {
                    let cid = gy * GRID_DIM + gx;
                    if cell_buckets[cid].is_empty() {
                        continue;
                    }
                    // Exact local pairwise repulsion within 3x3 neighbor cells
                    let y0 = gy.saturating_sub(1);
                    let y1 = (gy + 1).min(GRID_DIM - 1);
                    let x0 = gx.saturating_sub(1);
                    let x1 = (gx + 1).min(GRID_DIM - 1);

                    for &i in &cell_buckets[cid] {
                        let (xi, yi, ri) = (nodes[i].x, nodes[i].y, nodes[i].radius);
                        for ny in y0..=y1 {
                            for nx in x0..=x1 {
                                let ncid = ny * GRID_DIM + nx;
                                for &j in &cell_buckets[ncid] {
                                    if j <= i {
                                        continue;
                                    }
                                    let dx = xi - nodes[j].x;
                                    let dy = yi - nodes[j].y;
                                    let dist2 = dx * dx + dy * dy + 1.0;
                                    let dist = dist2.sqrt();
                                    let min_sep = (ri + nodes[j].radius) * 1.35;
                                    let mut force = repulsion_k / dist2;
                                    if dist < min_sep {
                                        force += (min_sep - dist) * 0.42;
                                    }
                                    let ux = dx / dist;
                                    let uy = dy / dist;
                                    fx[i] += ux * force;
                                    fy[i] += uy * force;
                                    fx[j] -= ux * force;
                                    fy[j] -= uy * force;
                                }
                            }
                        }

                        // Far-field repulsion against distant occupied cell centroids
                        for &ocid in &occupied_cells {
                            let ogx = ocid % GRID_DIM;
                            let ogy = ocid / GRID_DIM;
                            if ogx.abs_diff(gx) <= 1 && ogy.abs_diff(gy) <= 1 {
                                continue;
                            }
                            let dx = xi - cell_cx[ocid];
                            let dy = yi - cell_cy[ocid];
                            let dist2 = dx * dx + dy * dy + 25.0;
                            let dist = dist2.sqrt();
                            let force = (repulsion_k * 0.65 * cell_mass[ocid]) / dist2;
                            fx[i] += (dx / dist) * force;
                            fy[i] += (dy / dist) * force;
                        }
                    }
                }
            }
        }

        // Attractive spring forces along weighted cross-reference edges
        for &(u, v, w, _) in edges {
            if u >= n || v >= n || u == v {
                continue;
            }
            let dx = nodes[v].x - nodes[u].x;
            let dy = nodes[v].y - nodes[u].y;
            let dist = (dx * dx + dy * dy).sqrt().max(0.5);
            let weight_factor = 1.0 + (w as f64).ln().max(0.0) * 0.65;
            let delta = dist - ideal_edge_len;
            let pull = (delta * spring_k * weight_factor).clamp(-18.0, 26.0);
            let ux = dx / dist;
            let uy = dy / dist;
            // Heavier hubs resist displacement slightly so clusters form around major hotspots
            let hu = 1.0 / (1.0 + (nodes[u].degree as f64 + 1.0).ln() * 0.25);
            let hv = 1.0 / (1.0 + (nodes[v].degree as f64 + 1.0).ln() * 0.25);
            fx[u] += ux * pull * hu;
            fy[u] += uy * pull * hu;
            fx[v] -= ux * pull * hv;
            fy[v] -= uy * pull * hv;
        }

        // Gentle canonical home cohesion + global centering so layouts stay balanced & legible
        let max_disp = 72.0 * temp;
        for i in 0..n {
            let nd = &mut nodes[i];
            let home_k = if !has_edges || nd.degree == 0 {
                0.085
            } else {
                0.014
            };
            fx[i] += (nd.home_x - nd.x) * home_k - nd.x * 0.004;
            fy[i] += (nd.home_y - nd.y) * home_k - nd.y * 0.004;

            let mag = (fx[i] * fx[i] + fy[i] * fy[i]).sqrt();
            if mag > 0.0001 {
                let step = mag.min(max_disp);
                nd.x += (fx[i] / mag) * step;
                nd.y += (fy[i] / mag) * step;
            }
        }
    }

    // Center & normalize coordinates cleanly into [-920, 920]
    let mut cx = 0.0;
    let mut cy = 0.0;
    for nd in nodes.iter() {
        cx += nd.x;
        cy += nd.y;
    }
    cx /= n as f64;
    cy /= n as f64;

    let mut max_abs = 1.0_f64;
    for nd in nodes.iter_mut() {
        nd.x -= cx;
        nd.y -= cy;
        if nd.x.abs() > max_abs {
            max_abs = nd.x.abs();
        }
        if nd.y.abs() > max_abs {
            max_abs = nd.y.abs();
        }
    }
    let scale = 920.0 / max_abs;
    for nd in nodes.iter_mut() {
        nd.x = (nd.x * scale).round();
        nd.y = (nd.y * scale).round();
    }
}

fn select_bounded_edges(
    edges_map: &HashMap<(usize, usize), EdgeAcc>,
    node_scores: &[u32],
    max_edges: usize,
) -> Vec<(usize, usize, u32, u8)> {
    let mut all: Vec<(usize, usize, u32, u8)> = edges_map
        .iter()
        .map(|(&(u, v), acc)| (u, v, acc.weight, acc.kind_mask))
        .collect();
    if all.len() <= max_edges {
        crate::sort::sort_by(&mut all[..], |a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)).then_with(|| a.1.cmp(&b.1)));
        return all;
    }

    // Sort strongest & most hotspot-relevant edges first, while guaranteeing every connected node
    // keeps at least its strongest 2 edges so no active hub looks artificially disconnected.
    crate::sort::sort_by(&mut all[..], |a, b| {
        let sa = (a.2 as u64) * 1000
            + (node_scores.get(a.0).copied().unwrap_or(0) as u64)
            + (node_scores.get(a.1).copied().unwrap_or(0) as u64);
        let sb = (b.2 as u64) * 1000
            + (node_scores.get(b.0).copied().unwrap_or(0) as u64)
            + (node_scores.get(b.1).copied().unwrap_or(0) as u64);
        sb.cmp(&sa)
            .then_with(|| a.0.cmp(&b.0))
            .then_with(|| a.1.cmp(&b.1))
    });

    let mut per_node = vec![0u8; node_scores.len()];
    let mut kept = Vec::with_capacity(max_edges);
    let mut overflow = Vec::new();

    for e in all {
        if per_node[e.0] < 2 || per_node[e.1] < 2 {
            per_node[e.0] = per_node[e.0].saturating_add(1);
            per_node[e.1] = per_node[e.1].saturating_add(1);
            kept.push(e);
            if kept.len() >= max_edges {
                break;
            }
        } else {
            overflow.push(e);
        }
    }
    for e in overflow {
        if kept.len() >= max_edges {
            break;
        }
        kept.push(e);
    }
    kept
}

fn push_i32(out: &mut String, val: i32) {
    use std::fmt::Write;
    let _ = write!(out, "{val}");
}

fn push_edges_json(out: &mut String, edges: &[(usize, usize, u32, u8)]) {
    out.push('[');
    for (idx, &(u, v, w, mask)) in edges.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push('[');
        push_json_usize(out, u);
        out.push(',');
        push_json_usize(out, v);
        out.push(',');
        push_json_usize(out, w as usize);
        out.push(',');
        push_json_usize(out, mask as usize);
        out.push(']');
    }
    out.push(']');
}

#[derive(Default)]
struct AtlasAcc {
    books: HashMap<String, NodeAcc>,
    chapters: HashMap<String, NodeAcc>,
    passages: HashMap<String, NodeAcc>,
    book_edges: HashMap<(String, String), EdgeAcc>,
    chapter_edges: HashMap<(String, String), EdgeAcc>,
    passage_edges: HashMap<(String, String), EdgeAcc>,
}

impl AtlasAcc {
    fn record_edge(
        &mut self,
        from_canon: &str,
        from_book: &str,
        from_ch: &str,
        to_raw: &str,
        kind_bit: u8,
        bidirectional: bool,
        prov: u8,
    ) {
        let Some(to_parsed) = parse_ref(to_raw) else {
            return;
        };
        if to_parsed.canonical == from_canon {
            return;
        }
        let to_canon = to_parsed.canonical;
        let to_book = to_parsed.book;
        let to_ch = chapter_key(&to_book, to_parsed.chapter);

        {
            let fb = self.books.entry(from_book.to_string()).or_default();
            fb.out_deg = fb.out_deg.saturating_add(1);
            fb.prov = fb.prov.max(prov);
            let tb = self.books.entry(to_book.clone()).or_default();
            tb.in_deg = tb.in_deg.saturating_add(1);
            tb.prov = tb.prov.max(prov);
        }
        {
            let fc = self.chapters.entry(from_ch.to_string()).or_default();
            fc.out_deg = fc.out_deg.saturating_add(1);
            fc.prov = fc.prov.max(prov);
            let tc = self.chapters.entry(to_ch.clone()).or_default();
            tc.in_deg = tc.in_deg.saturating_add(1);
            tc.prov = tc.prov.max(prov);
        }
        {
            let fp = self.passages.entry(from_canon.to_string()).or_default();
            fp.out_deg = fp.out_deg.saturating_add(1);
            fp.prov = fp.prov.max(prov);
            let tp = self.passages.entry(to_canon.clone()).or_default();
            tp.in_deg = tp.in_deg.saturating_add(1);
            tp.prov = tp.prov.max(prov);
        }

        if from_book != to_book {
            let e = self
                .book_edges
                .entry((from_book.to_string(), to_book.clone()))
                .or_default();
            e.weight = e.weight.saturating_add(1);
            e.kind_mask |= kind_bit;
            if bidirectional {
                let rev = self
                    .book_edges
                    .entry((to_book.clone(), from_book.to_string()))
                    .or_default();
                rev.weight = rev.weight.saturating_add(1);
                rev.kind_mask |= kind_bit;
            }
        }
        if from_ch != to_ch {
            let e = self
                .chapter_edges
                .entry((from_ch.to_string(), to_ch.clone()))
                .or_default();
            e.weight = e.weight.saturating_add(1);
            e.kind_mask |= kind_bit;
            if bidirectional {
                let rev = self
                    .chapter_edges
                    .entry((to_ch.clone(), from_ch.to_string()))
                    .or_default();
                rev.weight = rev.weight.saturating_add(1);
                rev.kind_mask |= kind_bit;
            }
        }
        {
            let e = self
                .passage_edges
                .entry((from_canon.to_string(), to_canon.clone()))
                .or_default();
            e.weight = e.weight.saturating_add(1);
            e.kind_mask |= kind_bit;
            if bidirectional {
                let rev = self
                    .passage_edges
                    .entry((to_canon, from_canon.to_string()))
                    .or_default();
                rev.weight = rev.weight.saturating_add(1);
                rev.kind_mask |= kind_bit;
            }
        }
    }
}

/// Builds a compact, deterministic, whole-work Atlas JSON string from any `.leaf` source.
///
/// Works identically for 1 KB personal studies, 1 MB creeds, and 45+ MB multi-book commentaries
/// without allocating a full AST.
pub fn build_leaf_atlas_json(source: &str, max_passages: usize) -> String {
    let passage_cap = if max_passages == 0 {
        DEFAULT_ATLAS_MAX_PASSAGES
    } else {
        max_passages.clamp(60, 2_500)
    };

    let mut title: Option<String> = None;
    let mut header_by: Option<String> = None;
    let mut default_prov: u8 = 1;

    let mut total_blocks: usize = 0;
    let mut total_notes: usize = 0;
    let mut total_marks: usize = 0;
    let mut total_xrefs: usize = 0;
    let mut total_chains: usize = 0;
    let mut total_chain_links: usize = 0;
    let mut total_inline_links: usize = 0;

    let mut acc = AtlasAcc::default();
    let mut chain_counts: HashMap<String, u32> = HashMap::new();

    let mut cur_ref: Option<(String, String, String)> = None; // (canonical, book, chapter_key)
    let mut in_note = false;
    let mut note_indent: usize = 0;
    let mut note_prov: u8 = 1;
    let mut in_chain = false;
    let mut cur_chain_prov: u8 = 1;
    let mut cur_chain_name: Option<String> = None;
    let mut in_header = true;
    let mut at_refs_buf: Vec<String> = Vec::new();

    for raw_line in source.lines() {
        let line = raw_line.trim_end_matches('\r');
        let indent = line.bytes().take_while(|&b| b == b' ' || b == b'\t').count();
        let trimmed = &line[indent..];

        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('#') && !in_note {
            continue;
        }

        // Top-level blocks (indent == 0)
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix('@') {
                in_header = false;
                in_note = false;
                in_chain = false;
                cur_chain_name = None;
                let ref_raw = strip_trailing_bracket(crate::parser::strip_comment(rest)).trim();
                if let Some(parsed) = parse_ref(ref_raw) {
                    total_blocks += 1;
                    let bk = parsed.book;
                    let ch = chapter_key(&bk, parsed.chapter);
                    let canon = parsed.canonical;
                    acc.books.entry(bk.clone()).or_default();
                    acc.chapters.entry(ch.clone()).or_default();
                    acc.passages.entry(canon.clone()).or_default();
                    cur_ref = Some((canon, bk, ch));
                } else {
                    cur_ref = None;
                }
                continue;
            }
            if trimmed.starts_with("chain ") {
                in_header = false;
                in_note = false;
                cur_ref = None;
                in_chain = true;
                total_chains += 1;
                cur_chain_prov = parse_bracket_prov(trimmed, default_prov);
                cur_chain_name = unquote_first(trimmed);
                continue;
            }
            if trimmed.starts_with("rule ") {
                in_header = false;
                in_note = false;
                in_chain = false;
                cur_ref = None;
                continue;
            }
            if in_header {
                if let Some(rest) = trimmed.strip_prefix("title ") {
                    if title.is_none() {
                        title = unquote_first(rest).or_else(|| Some(rest.trim().to_string()));
                    }
                    continue;
                }
                if let Some(rest) = trimmed.strip_prefix("by ") {
                    let actor = decode_actor_wire_full(rest);
                    if !actor.is_empty() {
                        let r = prov_rank(&actor, false);
                        if r > 0 {
                            default_prov = r;
                        }
                        header_by = Some(actor.into_owned());
                    }
                    continue;
                }
            }
            in_note = false;
            in_chain = false;
            continue;
        }

        // Indented chain stops (`GEN.3.15 -> ISA.53.5 -> ROM.8.3`)
        if in_chain {
            if trimmed.contains("->") {
                let body = strip_trailing_bracket(trimmed);
                let mut parsed_stops = Vec::new();
                for part in body.split("->") {
                    if let Some(p) = parse_ref(part.trim()) {
                        parsed_stops.push(p);
                    }
                }
                if let Some(ref cname) = cur_chain_name {
                    let c = chain_counts.entry(cname.clone()).or_insert(0);
                    *c = (*c).saturating_add(parsed_stops.len() as u32);
                }
                for stop in &parsed_stops {
                    let ch = chapter_key(&stop.book, stop.chapter);
                    let fb = acc.books.entry(stop.book.clone()).or_default();
                    fb.chains = fb.chains.saturating_add(1);
                    fb.prov = fb.prov.max(cur_chain_prov);
                    let fc = acc.chapters.entry(ch).or_default();
                    fc.chains = fc.chains.saturating_add(1);
                    fc.prov = fc.prov.max(cur_chain_prov);
                    let fp = acc.passages.entry(stop.canonical.clone()).or_default();
                    fp.chains = fp.chains.saturating_add(1);
                    fp.prov = fp.prov.max(cur_chain_prov);
                }
                for win in parsed_stops.windows(2) {
                    let a = &win[0];
                    let b = &win[1];
                    let ach = chapter_key(&a.book, a.chapter);
                    total_chain_links += 1;
                    acc.record_edge(
                        &a.canonical,
                        &a.book,
                        &ach,
                        &b.canonical,
                        KIND_CHAIN,
                        false,
                        cur_chain_prov,
                    );
                }
            }
            continue;
        }

        // Indented statements inside `@REF`
        let Some((ref canon, ref bk, ref ch)) = cur_ref else {
            continue;
        };

        if in_note && indent > note_indent {
            // Note continuation line: extract [[REF]] and @REF inline links with the note's own provenance
            for target in extract_inline_refs(trimmed) {
                total_inline_links += 1;
                acc.record_edge(canon, bk, ch, &target, KIND_INLINE, false, note_prov);
            }
            at_refs_buf.clear();
            extract_at_refs(trimmed, &mut at_refs_buf);
            for target in &at_refs_buf {
                total_inline_links += 1;
                acc.record_edge(canon, bk, ch, target, KIND_INLINE, false, note_prov);
            }
            continue;
        }
        in_note = false;

        if trimmed.starts_with("note:") || trimmed.starts_with("note ") {
            total_notes += 1;
            let prov = parse_bracket_prov(trimmed, default_prov);
            {
                let fb = acc.books.entry(bk.clone()).or_default();
                fb.notes = fb.notes.saturating_add(1);
                fb.prov = fb.prov.max(prov);
                let fc = acc.chapters.entry(ch.clone()).or_default();
                fc.notes = fc.notes.saturating_add(1);
                fc.prov = fc.prov.max(prov);
                let fp = acc.passages.entry(canon.clone()).or_default();
                fp.notes = fp.notes.saturating_add(1);
                fp.prov = fp.prov.max(prov);
            }
            if trimmed.starts_with("note:") {
                in_note = true;
                note_indent = indent;
                note_prov = prov;
            }
            for target in extract_inline_refs(trimmed) {
                total_inline_links += 1;
                acc.record_edge(canon, bk, ch, &target, KIND_INLINE, false, prov);
            }
            at_refs_buf.clear();
            extract_at_refs(trimmed, &mut at_refs_buf);
            for target in &at_refs_buf {
                total_inline_links += 1;
                acc.record_edge(canon, bk, ch, target, KIND_INLINE, false, prov);
            }
            continue;
        }

        if trimmed.starts_with("mark ") {
            total_marks += 1;
            let prov = parse_bracket_prov(trimmed, default_prov);
            let fb = acc.books.entry(bk.clone()).or_default();
            fb.marks = fb.marks.saturating_add(1);
            fb.prov = fb.prov.max(prov);
            let fc = acc.chapters.entry(ch.clone()).or_default();
            fc.marks = fc.marks.saturating_add(1);
            fc.prov = fc.prov.max(prov);
            let fp = acc.passages.entry(canon.clone()).or_default();
            fp.marks = fp.marks.saturating_add(1);
            fp.prov = fp.prov.max(prov);
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("xref ") {
            let prov = parse_bracket_prov(trimmed, default_prov);
            let rest_t = rest.trim_start();
            let (bidir, after_arrow) = if let Some(a) = rest_t.strip_prefix("<->") {
                (true, a)
            } else if let Some(a) = rest_t.strip_prefix("->") {
                (false, a)
            } else {
                continue;
            };
            let targets_str = strip_trailing_bracket(after_arrow);
            for raw_target in targets_str.split(',') {
                let target = raw_target.trim();
                if target.is_empty() {
                    continue;
                }
                total_xrefs += 1;
                {
                    let fb = acc.books.entry(bk.clone()).or_default();
                    fb.xrefs = fb.xrefs.saturating_add(1);
                    let fc = acc.chapters.entry(ch.clone()).or_default();
                    fc.xrefs = fc.xrefs.saturating_add(1);
                    let fp = acc.passages.entry(canon.clone()).or_default();
                    fp.xrefs = fp.xrefs.saturating_add(1);
                }
                acc.record_edge(canon, bk, ch, target, KIND_XREF, bidir, prov);
            }
            continue;
        }
    }

    let AtlasAcc {
        books: books_acc,
        chapters: chapters_acc,
        passages: passages_acc,
        book_edges: book_edges_raw,
        chapter_edges: chapter_edges_raw,
        passage_edges: passage_edges_raw,
    } = acc;

    // Determine #1 hotspot chapter per book & #1 hotspot passage per chapter
    let mut top_ch_by_book: HashMap<String, (String, u32)> = HashMap::new();
    for (ch_id, acc) in &chapters_acc {
        let bk = book_of_id(ch_id).to_string();
        let sc = hotspot_score(acc);
        match top_ch_by_book.get(&bk) {
            Some((cur_id, cur_sc)) if *cur_sc > sc || (*cur_sc == sc && compare_canonical_ref(cur_id, ch_id).is_le()) => {}
            _ => {
                top_ch_by_book.insert(bk, (ch_id.clone(), sc));
            }
        }
    }

    let mut top_ref_by_ch: HashMap<String, (String, u32)> = HashMap::new();
    for (p_id, acc) in &passages_acc {
        let Some(parsed) = parse_ref(p_id) else {
            continue;
        };
        let ch_id = chapter_key(&parsed.book, parsed.chapter);
        let sc = hotspot_score(acc);
        match top_ref_by_ch.get(&ch_id) {
            Some((cur_id, cur_sc)) if *cur_sc > sc || (*cur_sc == sc && compare_canonical_ref(cur_id, p_id).is_le()) => {}
            _ => {
                top_ref_by_ch.insert(ch_id, (p_id.clone(), sc));
            }
        }
    }

    // 1. Build sorted Book layer + constellation layout
    let mut book_ids: Vec<String> = books_acc.keys().cloned().collect();
    crate::sort::sort_by(&mut book_ids[..], |a, b| compare_canonical_ref(a, b));
    let book_idx_map: HashMap<&str, usize> = book_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut book_edges_idx: HashMap<(usize, usize), EdgeAcc> = HashMap::new();
    for ((u_s, v_s), acc) in &book_edges_raw {
        if let (Some(&u), Some(&v)) = (book_idx_map.get(u_s.as_str()), book_idx_map.get(v_s.as_str())) {
            if u != v {
                let entry = book_edges_idx.entry((u, v)).or_default();
                entry.weight = entry.weight.saturating_add(acc.weight);
                entry.kind_mask |= acc.kind_mask;
            }
        }
    }
    let book_scores: Vec<u32> = book_ids
        .iter()
        .map(|id| hotspot_score(&books_acc[id]))
        .collect();
    let book_edges = select_bounded_edges(&book_edges_idx, &book_scores, 4_000);
    let mut book_layout: Vec<LayoutNode> = book_ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let meta = lookup_book(id);
            LayoutNode {
                order: meta.map(|m| m.order).unwrap_or(99),
                chapter: 0,
                testament: meta.map(|m| m.testament).unwrap_or("OT"),
                score: book_scores[i],
                x: 0.0,
                y: 0.0,
                home_x: 0.0,
                home_y: 0.0,
                radius: 16.0,
                degree: 0,
            }
        })
        .collect();
    compute_constellation_layout(&mut book_layout, &book_edges);

    // 2. Build sorted Chapter layer + constellation layout
    let mut chapter_ids: Vec<String> = chapters_acc.keys().cloned().collect();
    crate::sort::sort_by(&mut chapter_ids[..], |a, b| compare_canonical_ref(a, b));
    let ch_idx_map: HashMap<&str, usize> = chapter_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut ch_edges_idx: HashMap<(usize, usize), EdgeAcc> = HashMap::new();
    for ((u_s, v_s), acc) in &chapter_edges_raw {
        if let (Some(&u), Some(&v)) = (ch_idx_map.get(u_s.as_str()), ch_idx_map.get(v_s.as_str())) {
            if u != v {
                let entry = ch_edges_idx.entry((u, v)).or_default();
                entry.weight = entry.weight.saturating_add(acc.weight);
                entry.kind_mask |= acc.kind_mask;
            }
        }
    }
    let ch_scores: Vec<u32> = chapter_ids
        .iter()
        .map(|id| hotspot_score(&chapters_acc[id]))
        .collect();
    let ch_edges = select_bounded_edges(&ch_edges_idx, &ch_scores, MAX_CHAPTER_EDGES);
    let mut ch_layout: Vec<LayoutNode> = chapter_ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let meta = lookup_book(book_of_id(id));
            LayoutNode {
                order: meta.map(|m| m.order).unwrap_or(99),
                chapter: parse_chapter_num(id),
                testament: meta.map(|m| m.testament).unwrap_or("OT"),
                score: ch_scores[i],
                x: 0.0,
                y: 0.0,
                home_x: 0.0,
                home_y: 0.0,
                radius: 8.0,
                degree: 0,
            }
        })
        .collect();
    compute_constellation_layout(&mut ch_layout, &ch_edges);

    // 3. Build Top Hotspot Passage layer (ALL passages when <= passage_cap, else top ranked hubs)
    let total_unique_passages = passages_acc.len();
    let mut passage_ids: Vec<String> = passages_acc.keys().cloned().collect();
    if passage_ids.len() > passage_cap {
        crate::sort::sort_by(&mut passage_ids[..], |a, b| {
            let sa = hotspot_score(&passages_acc[a]);
            let sb = hotspot_score(&passages_acc[b]);
            sb.cmp(&sa).then_with(|| compare_canonical_ref(a, b))
        });
        passage_ids.truncate(passage_cap);
    }
    crate::sort::sort_by(&mut passage_ids[..], |a, b| compare_canonical_ref(a, b));
    let p_idx_map: HashMap<&str, usize> = passage_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut p_edges_idx: HashMap<(usize, usize), EdgeAcc> = HashMap::new();
    for ((u_s, v_s), acc) in &passage_edges_raw {
        if let (Some(&u), Some(&v)) = (p_idx_map.get(u_s.as_str()), p_idx_map.get(v_s.as_str())) {
            if u != v {
                let entry = p_edges_idx.entry((u, v)).or_default();
                entry.weight = entry.weight.saturating_add(acc.weight);
                entry.kind_mask |= acc.kind_mask;
            }
        }
    }
    let p_scores: Vec<u32> = passage_ids
        .iter()
        .map(|id| hotspot_score(&passages_acc[id]))
        .collect();
    let p_edges = select_bounded_edges(&p_edges_idx, &p_scores, MAX_PASSAGE_EDGES);
    let mut p_layout: Vec<LayoutNode> = passage_ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            let bk = book_of_id(id);
            let meta = lookup_book(bk);
            LayoutNode {
                order: meta.map(|m| m.order).unwrap_or(99),
                chapter: parse_chapter_num(id),
                testament: meta.map(|m| m.testament).unwrap_or("OT"),
                score: p_scores[i],
                x: 0.0,
                y: 0.0,
                home_x: 0.0,
                home_y: 0.0,
                radius: 7.0,
                degree: 0,
            }
        })
        .collect();
    compute_constellation_layout(&mut p_layout, &p_edges);

    // Top chains summary
    let mut chains_sorted: Vec<(String, u32)> = chain_counts.into_iter().collect();
    crate::sort::sort_by(&mut chains_sorted[..], |a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    chains_sorted.truncate(MAX_CHAINS_LISTED);

    let total_links = total_xrefs + total_inline_links + total_chain_links;

    // 4. Serialize compact deterministic JSON
    let est_cap = (book_ids.len() + chapter_ids.len() + passage_ids.len()) * 110
        + (book_edges.len() + ch_edges.len() + p_edges.len()) * 18
        + 1024;
    let mut out = String::with_capacity(est_cap);
    out.push_str("{\"v\":1,\"title\":");
    match title {
        Some(ref t) => push_json_escaped(&mut out, t),
        None => out.push_str("null"),
    }
    out.push_str(",\"by\":");
    match header_by {
        Some(ref b) => push_json_escaped(&mut out, b),
        None => out.push_str("null"),
    }
    out.push_str(",\"stats\":{\"blocks\":");
    push_json_usize(&mut out, total_blocks);
    out.push_str(",\"notes\":");
    push_json_usize(&mut out, total_notes);
    out.push_str(",\"marks\":");
    push_json_usize(&mut out, total_marks);
    out.push_str(",\"xrefs\":");
    push_json_usize(&mut out, total_xrefs);
    out.push_str(",\"chains\":");
    push_json_usize(&mut out, total_chains);
    out.push_str(",\"inlineLinks\":");
    push_json_usize(&mut out, total_inline_links);
    out.push_str(",\"totalLinks\":");
    push_json_usize(&mut out, total_links);
    out.push_str(",\"books\":");
    push_json_usize(&mut out, book_ids.len());
    out.push_str(",\"chapters\":");
    push_json_usize(&mut out, chapter_ids.len());
    out.push_str(",\"passages\":");
    push_json_usize(&mut out, total_unique_passages);
    out.push_str("},\"chains\":[");
    for (i, (cname, cnt)) in chains_sorted.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"name\":");
        push_json_escaped(&mut out, cname);
        out.push_str(",\"count\":");
        push_json_usize(&mut out, *cnt as usize);
        out.push('}');
    }

    // Books layer
    out.push_str("],\"books\":{\"nodes\":[");
    for (i, id) in book_ids.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let acc = &books_acc[id];
        let meta = lookup_book(id);
        let nd = &book_layout[i];
        out.push_str("{\"id\":");
        push_json_escaped(&mut out, id);
        out.push_str(",\"l\":");
        push_json_escaped(&mut out, meta.map(|m| m.name).unwrap_or(id));
        out.push_str(",\"s\":");
        push_json_escaped(&mut out, meta.map(|m| m.short).unwrap_or(id));
        out.push_str(",\"t\":");
        push_json_escaped(&mut out, meta.map(|m| m.testament).unwrap_or("OT"));
        out.push_str(",\"o\":");
        push_json_usize(&mut out, nd.order);
        out.push_str(",\"n\":");
        push_json_usize(&mut out, acc.notes as usize);
        out.push_str(",\"m\":");
        push_json_usize(&mut out, acc.marks as usize);
        out.push_str(",\"in\":");
        push_json_usize(&mut out, acc.in_deg as usize);
        out.push_str(",\"out\":");
        push_json_usize(&mut out, acc.out_deg as usize);
        out.push_str(",\"sc\":");
        push_json_usize(&mut out, book_scores[i] as usize);
        out.push_str(",\"p\":");
        push_json_escaped(&mut out, prov_code(acc.prov));
        out.push_str(",\"x\":");
        push_i32(&mut out, nd.x as i32);
        out.push_str(",\"y\":");
        push_i32(&mut out, nd.y as i32);
        if let Some((top_ch, _)) = top_ch_by_book.get(id) {
            out.push_str(",\"top\":");
            push_json_escaped(&mut out, top_ch);
        }
        out.push('}');
    }
    out.push_str("],\"edges\":");
    push_edges_json(&mut out, &book_edges);

    // Chapters layer
    out.push_str("},\"chapters\":{\"nodes\":[");
    for (i, id) in chapter_ids.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let acc = &chapters_acc[id];
        let bk = book_of_id(id);
        let meta = lookup_book(bk);
        let nd = &ch_layout[i];
        let lbl = human_ref_label(id);
        out.push_str("{\"id\":");
        push_json_escaped(&mut out, id);
        out.push_str(",\"l\":");
        push_json_escaped(&mut out, &lbl);
        out.push_str(",\"b\":");
        push_json_escaped(&mut out, bk);
        out.push_str(",\"ch\":");
        push_json_usize(&mut out, nd.chapter as usize);
        out.push_str(",\"t\":");
        push_json_escaped(&mut out, meta.map(|m| m.testament).unwrap_or("OT"));
        out.push_str(",\"o\":");
        push_json_usize(&mut out, nd.order);
        out.push_str(",\"n\":");
        push_json_usize(&mut out, acc.notes as usize);
        out.push_str(",\"m\":");
        push_json_usize(&mut out, acc.marks as usize);
        out.push_str(",\"in\":");
        push_json_usize(&mut out, acc.in_deg as usize);
        out.push_str(",\"out\":");
        push_json_usize(&mut out, acc.out_deg as usize);
        out.push_str(",\"sc\":");
        push_json_usize(&mut out, ch_scores[i] as usize);
        out.push_str(",\"p\":");
        push_json_escaped(&mut out, prov_code(acc.prov));
        out.push_str(",\"x\":");
        push_i32(&mut out, nd.x as i32);
        out.push_str(",\"y\":");
        push_i32(&mut out, nd.y as i32);
        if let Some((top_ref, _)) = top_ref_by_ch.get(id) {
            out.push_str(",\"top\":");
            push_json_escaped(&mut out, top_ref);
        }
        out.push('}');
    }
    out.push_str("],\"edges\":");
    push_edges_json(&mut out, &ch_edges);

    // Passages layer
    out.push_str("},\"passages\":{\"total\":");
    push_json_usize(&mut out, total_unique_passages);
    out.push_str(",\"nodes\":[");
    for (i, id) in passage_ids.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        let acc = &passages_acc[id];
        let bk = book_of_id(id);
        let meta = lookup_book(bk);
        let nd = &p_layout[i];
        let ch_id = chapter_key(bk, if nd.chapter > 0 { Some(nd.chapter) } else { None });
        let lbl = human_ref_label(id);
        out.push_str("{\"id\":");
        push_json_escaped(&mut out, id);
        out.push_str(",\"l\":");
        push_json_escaped(&mut out, &lbl);
        out.push_str(",\"b\":");
        push_json_escaped(&mut out, bk);
        out.push_str(",\"ch\":");
        push_json_escaped(&mut out, &ch_id);
        out.push_str(",\"t\":");
        push_json_escaped(&mut out, meta.map(|m| m.testament).unwrap_or("OT"));
        out.push_str(",\"o\":");
        push_json_usize(&mut out, nd.order);
        out.push_str(",\"n\":");
        push_json_usize(&mut out, acc.notes as usize);
        out.push_str(",\"m\":");
        push_json_usize(&mut out, acc.marks as usize);
        out.push_str(",\"in\":");
        push_json_usize(&mut out, acc.in_deg as usize);
        out.push_str(",\"out\":");
        push_json_usize(&mut out, acc.out_deg as usize);
        out.push_str(",\"sc\":");
        push_json_usize(&mut out, p_scores[i] as usize);
        out.push_str(",\"p\":");
        push_json_escaped(&mut out, prov_code(acc.prov));
        out.push_str(",\"x\":");
        push_i32(&mut out, nd.x as i32);
        out.push_str(",\"y\":");
        push_i32(&mut out, nd.y as i32);
        out.push('}');
    }
    out.push_str("],\"edges\":");
    push_edges_json(&mut out, &p_edges);
    out.push_str("}}");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse_json;

    #[test]
    fn builds_deterministic_multi_scale_atlas_for_mixed_leaf() {
        let leaf = r#"title "Romans 8 — Cross-Testament Study"
v11n eng
by human:dylan

@ROM.8.1-2
  mark blue "no condemnation"
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note:
    - Echoes [[GEN.3.15]] and @PSA.22.1.

@ISA.53.5
  note:
    - Suffering Servant fulfilled in [[ROM.8.3]].

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> GAL.4.4 -> ROM.8.3 -> REV.12.9
"#;
        let j1 = build_leaf_atlas_json(leaf, 900);
        let j2 = build_leaf_atlas_json(leaf, 900);
        assert_eq!(j1, j2, "Atlas coordinates and JSON must be 100% deterministic");

        let parsed = parse_json(&j1).expect("Atlas output must be valid JSON");
        assert_eq!(parsed.get("v").and_then(crate::json::JsonVal::as_i64), Some(1));
        assert_eq!(
            parsed.get("title").and_then(crate::json::JsonVal::as_str),
            Some("Romans 8 — Cross-Testament Study")
        );
        let stats = parsed.get("stats").unwrap();
        assert_eq!(stats.get("books").and_then(crate::json::JsonVal::as_i64), Some(7));
        assert_eq!(stats.get("chains").and_then(crate::json::JsonVal::as_i64), Some(1));
        assert_eq!(stats.get("inlineLinks").and_then(crate::json::JsonVal::as_i64), Some(3));
        assert_eq!(stats.get("xrefs").and_then(crate::json::JsonVal::as_i64), Some(3));

        let book_nodes = parsed
            .get("books")
            .and_then(|b| b.get("nodes"))
            .and_then(crate::json::JsonVal::as_arr)
            .unwrap();
        assert_eq!(book_nodes.len(), 7);
        let chapter_edges = parsed
            .get("chapters")
            .and_then(|c| c.get("edges"))
            .and_then(crate::json::JsonVal::as_arr)
            .unwrap();
        assert!(chapter_edges.len() >= 8);
    }

    #[test]
    fn handles_empty_and_large_grid_constellation_without_nan() {
        let empty = build_leaf_atlas_json("", 900);
        let v = parse_json(&empty).unwrap();
        assert_eq!(
            v.get("stats").and_then(|s| s.get("books")).and_then(crate::json::JsonVal::as_i64),
            Some(0)
        );

        // Generate > 260 distinct chapters to exercise spatial grid acceleration
        let mut big = String::from("by source:test\n");
        for ch in 1..=150 {
            big.push_str(&format!("@PSA.{ch}.1\n  note:\n    - See [[ROM.8.1]] and [[ISA.53.5]].\n"));
        }
        for ch in 1..=50 {
            big.push_str(&format!("@GEN.{ch}.1\n  note:\n    - Links to [[PSA.{ch}.1]].\n"));
        }
        for ch in 1..=66 {
            big.push_str(&format!("@ISA.{ch}.1\n  note:\n    - Links to [[JHN.1.1]].\n"));
        }
        let json = build_leaf_atlas_json(&big, 120);
        assert!(!json.contains("NaN") && !json.contains("inf"));
        let parsed = parse_json(&json).unwrap();
        let ch_count = parsed
            .get("chapters")
            .and_then(|c| c.get("nodes"))
            .and_then(crate::json::JsonVal::as_arr)
            .unwrap()
            .len();
        assert!(ch_count >= 266);
        let p_nodes = parsed
            .get("passages")
            .and_then(|p| p.get("nodes"))
            .and_then(crate::json::JsonVal::as_arr)
            .unwrap();
        assert_eq!(p_nodes.len(), 120);
    }
}
