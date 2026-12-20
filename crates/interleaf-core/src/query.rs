use crate::json::{push_json_escaped, push_json_opt_str, push_json_str_array, push_json_usize};
use crate::parser::{
    parse_actor, push_json_blame_pub, ActorKind, Artifact, Blame, ChainDef, ParsedDocument,
};
use crate::phrase::{fold_lowercase_char, fold_punctuation, is_word_char};
use crate::refs::{
    book_matches_section, book_sections, classify_ref_scope, compare_canonical_ref,
    expand_ref_to_verses, human_ref_label, is_valid_section_name, lookup_book, parse_ref,
    ref_in_scope, ref_overlaps, BOOKS,
};
use crate::v11n_eng::eng_max_verse;
use std::cmp::Ordering;
use std::collections::HashMap;

pub const QUERY_TARGETS: &[&str] = &[
    "verses",
    "chapters",
    "marks",
    "xrefs",
    "notes",
    "reads",
    "artifacts",
    "chains",
];

pub const VALID_GROUP_BY: &[&str] = &[
    "book",
    "chapter",
    "testament",
    "section",
    "by",
    "actor",
    "via",
    "verified",
    "trusted",
    "style",
    "rel",
    "plan",
    "tr",
    "date",
    "tag",
    "kind",
    "file",
];

pub const VALID_ORDER_BY: &[&str] = &["ref", "date", "by", "via", "book", "kind", "line", "title", "file"];

const REF_FIELDS: &[&str] = &["ref", "from", "to", "links"];
const RANGE_FIELDS: &[&str] = &["date", "ref", "from", "to"];
const KNOWN_SCALAR_FIELDS: &[&str] = &[
    "ref",
    "from",
    "to",
    "links",
    "scope",
    "book",
    "testament",
    "section",
    "by",
    "actor",
    "via",
    "verified",
    "trusted",
    "style",
    "tag",
    "rel",
    "plan",
    "tr",
    "date",
    "kind",
    "file",
    "has",
    "bidirectional",
    "text",
    "word",
    "strongs",
    "entity",
];
const HAS_VALUES: &[&str] = &[
    "any",
    "artifact",
    "mark",
    "highlight",
    "note",
    "question",
    "xref",
    "read",
    "ai",
    "unverified",
    "backlink",
    "chain",
    "tag",
    "quote",
    "plan",
    "date",
    "tr",
];
const STYLE_VALUES: &[&str] = &["gold", "blue", "green", "pink", "purple", "orange", "underline"];
const REL_VALUES: &[&str] = &["quotes", "alludes", "fulfills", "parallel", "contrasts", "see", "none"];
const KIND_VALUES: &[&str] = &["mark", "note", "xref", "read", "chain"];
const SCOPE_VALUES: &[&str] = &["book", "chapter", "verse", "range"];
const TESTAMENT_VALUES: &[&str] = &["ot", "nt", "dc"];
const ACTOR_VALUES: &[&str] = &["human", "source", "ai", "tool", "group", "rule"];
const BOOL_VALUES: &[&str] = &["true", "false"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompareOp {
    Eq,
    Ne,
    In,
    NotIn,
    Match,
    NotMatch,
    Lt,
    Le,
    Gt,
    Ge,
}

impl CompareOp {
    fn as_str(&self) -> &'static str {
        match self {
            CompareOp::Eq => "=",
            CompareOp::Ne => "!=",
            CompareOp::In => "in",
            CompareOp::NotIn => "not in",
            CompareOp::Match => "~",
            CompareOp::NotMatch => "!~",
            CompareOp::Lt => "<",
            CompareOp::Le => "<=",
            CompareOp::Gt => ">",
            CompareOp::Ge => ">=",
        }
    }
}

// ---------- Zero-dependency linear-time Thompson NFA regex engine ----------

#[derive(Debug, Clone)]
enum CharMatcher {
    Any,
    Literal(char),
    Digit,
    NonDigit,
    Word,
    NonWord,
    Space,
    NonSpace,
    Class { negated: bool, items: Vec<ClassItem> },
}

#[derive(Debug, Clone)]
enum ClassItem {
    Single(char),
    Range(char, char),
    Digit,
    NonDigit,
    Word,
    NonWord,
    Space,
    NonSpace,
}

fn char_eq_ci(a: char, b: char, ci: bool) -> bool {
    if !ci || a == b {
        return a == b;
    }
    if a.is_ascii() && b.is_ascii() {
        return a.eq_ignore_ascii_case(&b);
    }
    a.to_lowercase().eq(b.to_lowercase())
}

fn char_lower_first(c: char) -> char {
    if c.is_ascii() {
        c.to_ascii_lowercase()
    } else {
        c.to_lowercase().next().unwrap_or(c)
    }
}

impl CharMatcher {
    fn matches(&self, ch: char, ci: bool) -> bool {
        let is_word = ch.is_alphanumeric() || ch == '_';
        match self {
            CharMatcher::Any => ch != '\n',
            CharMatcher::Literal(c) => char_eq_ci(ch, *c, ci),
            CharMatcher::Digit => ch.is_ascii_digit(),
            CharMatcher::NonDigit => !ch.is_ascii_digit(),
            CharMatcher::Word => is_word,
            CharMatcher::NonWord => !is_word,
            CharMatcher::Space => ch.is_whitespace(),
            CharMatcher::NonSpace => !ch.is_whitespace(),
            CharMatcher::Class { negated, items } => {
                let c_cmp = if ci { char_lower_first(ch) } else { ch };
                let hit = items.iter().any(|it| match it {
                    ClassItem::Single(x) => char_eq_ci(ch, *x, ci),
                    ClassItem::Range(a, b) => {
                        let lo = if ci { char_lower_first(*a) } else { *a };
                        let hi = if ci { char_lower_first(*b) } else { *b };
                        c_cmp >= lo && c_cmp <= hi
                    }
                    ClassItem::Digit => ch.is_ascii_digit(),
                    ClassItem::NonDigit => !ch.is_ascii_digit(),
                    ClassItem::Word => is_word,
                    ClassItem::NonWord => !is_word,
                    ClassItem::Space => ch.is_whitespace(),
                    ClassItem::NonSpace => !ch.is_whitespace(),
                });
                if *negated { !hit } else { hit }
            }
        }
    }
}

#[derive(Debug, Clone)]
enum NfaState {
    Match,
    Split(usize, usize),
    Jump(usize),
    Char(CharMatcher, usize),
    StartAnchor(usize),
    EndAnchor(usize),
    WordBoundary(usize),
    NotWordBoundary(usize),
}

#[derive(Debug, Clone)]
pub struct SimpleRegex {
    states: Vec<NfaState>,
    start: usize,
    case_insensitive: bool,
}

#[derive(Debug, Clone)]
enum ReNode {
    Empty,
    Atom(CharMatcher),
    StartAnchor,
    EndAnchor,
    WordBoundary,
    NotWordBoundary,
    Seq(Vec<ReNode>),
    Alt(Vec<ReNode>),
    Star(Box<ReNode>),
    Plus(Box<ReNode>),
    Opt(Box<ReNode>),
}

const MAX_BRACE_QUANTIFIER: usize = 64;
const MAX_REGEX_STATES: usize = 4096;
const MAX_REGEX_DEPTH: usize = 64;

impl SimpleRegex {
    pub fn compile(pattern: &str, flags: &str) -> Result<Self, String> {
        let chars: Vec<char> = pattern.chars().collect();
        let mut pos = 0;
        let mut total_states = 0usize;
        let (node, _) = Self::parse_alt(&chars, &mut pos, 0, &mut total_states)?;
        if pos < chars.len() {
            return Err(format!("Unexpected '{}' in regex", chars[pos]));
        }
        let mut states = Vec::new();
        let (start, end) = Self::emit(&node, &mut states);
        if states.len() > MAX_REGEX_STATES {
            return Err(format!(
                "Regex complexity exceeds limit ({MAX_REGEX_STATES} states)"
            ));
        }
        let match_id = states.len();
        states.push(NfaState::Match);
        Self::patch(&mut states, end, match_id);
        Ok(Self {
            states,
            start,
            case_insensitive: flags.contains('i'),
        })
    }

    fn charge_regex_states(total_states: &mut usize, delta: usize) -> Result<(), String> {
        *total_states = total_states.saturating_add(delta);
        if *total_states > MAX_REGEX_STATES {
            return Err(format!(
                "Regex complexity exceeds limit ({MAX_REGEX_STATES} states)"
            ));
        }
        Ok(())
    }

    fn parse_alt(
        chars: &[char],
        pos: &mut usize,
        depth: usize,
        total_states: &mut usize,
    ) -> Result<(ReNode, usize), String> {
        let (first, first_cost) = Self::parse_seq(chars, pos, depth, total_states)?;
        let mut branches = vec![first];
        let mut cost = first_cost;
        while *pos < chars.len() && chars[*pos] == '|' {
            *pos += 1;
            let (branch, branch_cost) = Self::parse_seq(chars, pos, depth, total_states)?;
            Self::charge_regex_states(total_states, 1)?;
            cost = cost.saturating_add(branch_cost).saturating_add(1);
            branches.push(branch);
        }
        if branches.len() == 1 {
            Ok((branches.remove(0), cost))
        } else {
            Ok((ReNode::Alt(branches), cost))
        }
    }

    fn parse_seq(
        chars: &[char],
        pos: &mut usize,
        depth: usize,
        total_states: &mut usize,
    ) -> Result<(ReNode, usize), String> {
        let mut items = Vec::new();
        let mut seq_cost = 0usize;
        while *pos < chars.len() && !matches!(chars[*pos], ')' | '|') {
            let (mut atom, mut atom_cost) = Self::parse_atom(chars, pos, depth, total_states)?;
            let mut quant_depth = 0usize;
            loop {
                if *pos < chars.len() && matches!(chars[*pos], '*' | '+' | '?') {
                    quant_depth += 1;
                    if depth + quant_depth > MAX_REGEX_DEPTH {
                        return Err(format!(
                            "Regex nesting depth exceeds limit ({MAX_REGEX_DEPTH})"
                        ));
                    }
                    Self::charge_regex_states(total_states, 1)?;
                    atom_cost = atom_cost.saturating_add(1);
                    let q = chars[*pos];
                    *pos += 1;
                    // Optional non-greedy suffix (e.g. `*?`, `+?`, `??`) — NFA checks match existence
                    if *pos < chars.len() && chars[*pos] == '?' {
                        *pos += 1;
                    }
                    atom = match q {
                        '*' => ReNode::Star(Box::new(atom)),
                        '+' => ReNode::Plus(Box::new(atom)),
                        '?' => ReNode::Opt(Box::new(atom)),
                        _ => unreachable!(),
                    };
                } else if *pos < chars.len() && chars[*pos] == '{' {
                    if let Some((min_n, max_opt, next_pos)) = Self::try_parse_brace_quantifier(chars, *pos)? {
                        if min_n > MAX_BRACE_QUANTIFIER
                            || max_opt.is_some_and(|m| m > MAX_BRACE_QUANTIFIER)
                        {
                            return Err(format!(
                                "Regex quantifier exceeds limit (max {MAX_BRACE_QUANTIFIER})"
                            ));
                        }
                        quant_depth += 1;
                        if depth + quant_depth > MAX_REGEX_DEPTH {
                            return Err(format!(
                                "Regex nesting depth exceeds limit ({MAX_REGEX_DEPTH})"
                            ));
                        }
                        let new_cost = match max_opt {
                            Some(0) => 1usize,
                            Some(max_n) => atom_cost
                                .saturating_mul(max_n)
                                .saturating_add(max_n - min_n),
                            None => atom_cost
                                .saturating_mul(min_n + 1)
                                .saturating_add(1),
                        };
                        Self::charge_regex_states(total_states, new_cost.saturating_sub(atom_cost))?;
                        atom_cost = new_cost;
                        *pos = next_pos;
                        if *pos < chars.len() && chars[*pos] == '?' {
                            *pos += 1;
                        }
                        let mut expanded = Vec::new();
                        for _ in 0..min_n {
                            expanded.push(atom.clone());
                        }
                        match max_opt {
                            Some(max_n) => {
                                for _ in min_n..max_n {
                                    expanded.push(ReNode::Opt(Box::new(atom.clone())));
                                }
                            }
                            None => {
                                expanded.push(ReNode::Star(Box::new(atom.clone())));
                            }
                        }
                        atom = if expanded.is_empty() {
                            ReNode::Empty
                        } else if expanded.len() == 1 {
                            expanded.remove(0)
                        } else {
                            ReNode::Seq(expanded)
                        };
                    } else {
                        break;
                    }
                } else {
                    break;
                }
            }
            seq_cost = seq_cost.saturating_add(atom_cost);
            items.push(atom);
        }
        if items.is_empty() {
            Self::charge_regex_states(total_states, 1)?;
            Ok((ReNode::Empty, 1))
        } else if items.len() == 1 {
            Ok((items.remove(0), seq_cost))
        } else {
            Ok((ReNode::Seq(items), seq_cost))
        }
    }

    fn try_parse_brace_quantifier(chars: &[char], start: usize) -> Result<Option<(usize, Option<usize>, usize)>, String> {
        let mut p = start + 1;
        let min_start = p;
        while p < chars.len() && chars[p].is_ascii_digit() {
            p += 1;
        }
        if p == min_start || p >= chars.len() {
            return Ok(None);
        }
        let min_str: String = chars[min_start..p].iter().collect();
        let min_n: usize = min_str.parse().map_err(|_| "Invalid regex quantifier".to_string())?;
        let max_opt = if chars[p] == '}' {
            p += 1;
            Some(min_n)
        } else if chars[p] == ',' {
            p += 1;
            if p < chars.len() && chars[p] == '}' {
                p += 1;
                None
            } else {
                let max_start = p;
                while p < chars.len() && chars[p].is_ascii_digit() {
                    p += 1;
                }
                if p == max_start || p >= chars.len() || chars[p] != '}' {
                    return Ok(None);
                }
                let max_str: String = chars[max_start..p].iter().collect();
                let max_n: usize = max_str.parse().map_err(|_| "Invalid regex quantifier".to_string())?;
                p += 1;
                if max_n < min_n {
                    return Err(format!("Invalid regex quantifier {{{min_n},{max_n}}}"));
                }
                Some(max_n)
            }
        } else {
            return Ok(None);
        };
        if min_n > 64 || max_opt.is_some_and(|m| m > 64) {
            return Err("Regex repetition bound exceeds 64".into());
        }
        Ok(Some((min_n, max_opt, p)))
    }

    fn parse_atom(
        chars: &[char],
        pos: &mut usize,
        depth: usize,
        total_states: &mut usize,
    ) -> Result<(ReNode, usize), String> {
        match chars[*pos] {
            '(' => {
                if depth >= MAX_REGEX_DEPTH {
                    return Err(format!(
                        "Regex nesting depth exceeds limit ({MAX_REGEX_DEPTH})"
                    ));
                }
                *pos += 1;
                if *pos + 1 < chars.len() && chars[*pos] == '?' && chars[*pos + 1] == ':' {
                    *pos += 2;
                }
                let inner = Self::parse_alt(chars, pos, depth + 1, total_states)?;
                if *pos >= chars.len() || chars[*pos] != ')' {
                    return Err("Unclosed '(' in regex".into());
                }
                *pos += 1;
                Ok(inner)
            }
            '[' => {
                *pos += 1;
                let negated = if *pos < chars.len() && chars[*pos] == '^' {
                    *pos += 1;
                    true
                } else {
                    false
                };
                let mut items = Vec::new();
                while *pos < chars.len() && chars[*pos] != ']' {
                    if chars[*pos] == '\\' && *pos + 1 < chars.len() {
                        *pos += 1;
                        let esc = chars[*pos];
                        *pos += 1;
                        match esc {
                            'd' => items.push(ClassItem::Digit),
                            'D' => items.push(ClassItem::NonDigit),
                            'w' => items.push(ClassItem::Word),
                            'W' => items.push(ClassItem::NonWord),
                            's' => items.push(ClassItem::Space),
                            'S' => items.push(ClassItem::NonSpace),
                            c => items.push(ClassItem::Single(c)),
                        }
                    } else {
                        let start_c = chars[*pos];
                        *pos += 1;
                        if *pos + 1 < chars.len() && chars[*pos] == '-' && chars[*pos + 1] != ']' {
                            *pos += 1;
                            let end_c = chars[*pos];
                            *pos += 1;
                            items.push(ClassItem::Range(start_c, end_c));
                        } else {
                            items.push(ClassItem::Single(start_c));
                        }
                    }
                }
                if *pos >= chars.len() || chars[*pos] != ']' {
                    return Err("Unclosed '[' in regex".into());
                }
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                Ok((ReNode::Atom(CharMatcher::Class { negated, items }), 1))
            }
            '\\' => {
                *pos += 1;
                if *pos >= chars.len() {
                    return Err("Trailing '\\' in regex".into());
                }
                let esc = chars[*pos];
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                let node = match esc {
                    'd' => ReNode::Atom(CharMatcher::Digit),
                    'D' => ReNode::Atom(CharMatcher::NonDigit),
                    'w' => ReNode::Atom(CharMatcher::Word),
                    'W' => ReNode::Atom(CharMatcher::NonWord),
                    's' => ReNode::Atom(CharMatcher::Space),
                    'S' => ReNode::Atom(CharMatcher::NonSpace),
                    'b' => ReNode::WordBoundary,
                    'B' => ReNode::NotWordBoundary,
                    'n' => ReNode::Atom(CharMatcher::Literal('\n')),
                    't' => ReNode::Atom(CharMatcher::Literal('\t')),
                    c => ReNode::Atom(CharMatcher::Literal(c)),
                };
                Ok((node, 1))
            }
            '.' => {
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                Ok((ReNode::Atom(CharMatcher::Any), 1))
            }
            '^' => {
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                Ok((ReNode::StartAnchor, 1))
            }
            '$' => {
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                Ok((ReNode::EndAnchor, 1))
            }
            '*' | '+' | '?' => Err(format!("Unexpected quantifier '{}' in regex", chars[*pos])),
            c => {
                *pos += 1;
                Self::charge_regex_states(total_states, 1)?;
                Ok((ReNode::Atom(CharMatcher::Literal(c)), 1))
            }
        }
    }

    fn emit(node: &ReNode, states: &mut Vec<NfaState>) -> (usize, Vec<usize>) {
        const PLACEHOLDER: usize = usize::MAX;
        match node {
            ReNode::Empty => {
                let id = states.len();
                states.push(NfaState::Jump(PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::Atom(m) => {
                let id = states.len();
                states.push(NfaState::Char(m.clone(), PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::StartAnchor => {
                let id = states.len();
                states.push(NfaState::StartAnchor(PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::EndAnchor => {
                let id = states.len();
                states.push(NfaState::EndAnchor(PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::WordBoundary => {
                let id = states.len();
                states.push(NfaState::WordBoundary(PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::NotWordBoundary => {
                let id = states.len();
                states.push(NfaState::NotWordBoundary(PLACEHOLDER));
                (id, vec![id])
            }
            ReNode::Seq(items) => {
                let mut iter = items.iter();
                let (start, mut exits) = Self::emit(iter.next().unwrap(), states);
                for item in iter {
                    let (s2, e2) = Self::emit(item, states);
                    Self::patch(states, exits, s2);
                    exits = e2;
                }
                (start, exits)
            }
            ReNode::Alt(branches) => {
                let mut iter = branches.iter();
                let (mut cur_start, mut exits) = Self::emit(iter.next().unwrap(), states);
                for b in iter {
                    let (b_start, mut b_exits) = Self::emit(b, states);
                    let split = states.len();
                    states.push(NfaState::Split(cur_start, b_start));
                    cur_start = split;
                    exits.append(&mut b_exits);
                }
                (cur_start, exits)
            }
            ReNode::Star(inner) => {
                let (s, e) = Self::emit(inner, states);
                let split = states.len();
                states.push(NfaState::Split(s, PLACEHOLDER));
                Self::patch(states, e, split);
                (split, vec![split])
            }
            ReNode::Plus(inner) => {
                let (s, e) = Self::emit(inner, states);
                let split = states.len();
                states.push(NfaState::Split(s, PLACEHOLDER));
                Self::patch(states, e, split);
                (s, vec![split])
            }
            ReNode::Opt(inner) => {
                let (s, mut e) = Self::emit(inner, states);
                let split = states.len();
                states.push(NfaState::Split(s, PLACEHOLDER));
                e.push(split);
                (split, e)
            }
        }
    }

    fn patch(states: &mut [NfaState], exits: Vec<usize>, target: usize) {
        const PLACEHOLDER: usize = usize::MAX;
        for id in exits {
            match &mut states[id] {
                NfaState::Jump(t)
                | NfaState::Char(_, t)
                | NfaState::StartAnchor(t)
                | NfaState::EndAnchor(t)
                | NfaState::WordBoundary(t)
                | NfaState::NotWordBoundary(t) => {
                    if *t == PLACEHOLDER {
                        *t = target;
                    }
                }
                NfaState::Split(a, b) => {
                    if *a == PLACEHOLDER {
                        *a = target;
                    }
                    if *b == PLACEHOLDER {
                        *b = target;
                    }
                }
                NfaState::Match => {}
            }
        }
    }

    pub fn is_match(&self, haystack: &str) -> bool {
        let chars: Vec<char> = haystack.chars().collect();
        let is_word = |c: char| c.is_alphanumeric() || c == '_';

        for start_idx in 0..=chars.len() {
            let mut active = Vec::new();
            let mut visited = vec![false; self.states.len()];
            self.add_state(self.start, start_idx, &chars, &is_word, &mut active, &mut visited);
            if active.iter().any(|&s| matches!(self.states[s], NfaState::Match)) {
                return true;
            }
            let mut idx = start_idx;
            while idx < chars.len() && !active.is_empty() {
                let ch = chars[idx];
                let mut next = Vec::new();
                let mut next_visited = vec![false; self.states.len()];
                for &s in &active {
                    if let NfaState::Char(ref m, target) = self.states[s] {
                        if m.matches(ch, self.case_insensitive) {
                            self.add_state(target, idx + 1, &chars, &is_word, &mut next, &mut next_visited);
                        }
                    }
                }
                if next.iter().any(|&s| matches!(self.states[s], NfaState::Match)) {
                    return true;
                }
                active = next;
                idx += 1;
            }
        }
        false
    }

    fn add_state(
        &self,
        id: usize,
        pos: usize,
        chars: &[char],
        is_word: &impl Fn(char) -> bool,
        out: &mut Vec<usize>,
        visited: &mut [bool],
    ) {
        let mut stack = vec![id];
        while let Some(cur) = stack.pop() {
            if cur >= self.states.len() || visited[cur] {
                continue;
            }
            visited[cur] = true;
            match self.states[cur] {
                NfaState::Jump(t) => stack.push(t),
                NfaState::Split(a, b) => {
                    stack.push(b);
                    stack.push(a);
                }
                NfaState::StartAnchor(t) => {
                    if pos == 0 {
                        stack.push(t);
                    }
                }
                NfaState::EndAnchor(t) => {
                    if pos == chars.len() {
                        stack.push(t);
                    }
                }
                NfaState::WordBoundary(t) => {
                    let left_w = pos > 0 && is_word(chars[pos - 1]);
                    let right_w = pos < chars.len() && is_word(chars[pos]);
                    if left_w != right_w {
                        stack.push(t);
                    }
                }
                NfaState::NotWordBoundary(t) => {
                    let left_w = pos > 0 && is_word(chars[pos - 1]);
                    let right_w = pos < chars.len() && is_word(chars[pos]);
                    if left_w == right_w {
                        stack.push(t);
                    }
                }
                NfaState::Char(_, _) | NfaState::Match => out.push(cur),
            }
        }
    }
}

// ---------- Where Expression Lexer, Parser & Validator ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArrowKind {
    Dir,        // -> (directed, inclusive of <->)
    Bidir,      // <-> (strictly bidirectional)
    Undirected, // -- (any link in either direction)
}

impl ArrowKind {
    fn as_str(self) -> &'static str {
        match self {
            ArrowKind::Dir => "->",
            ArrowKind::Bidir => "<->",
            ArrowKind::Undirected => "--",
        }
    }
}

#[derive(Debug, Clone)]
enum Token {
    LParen,
    RParen,
    Comma,
    And,
    Or,
    Not,
    Contains,
    Op(CompareOp),
    Arrow(ArrowKind),
    Regex { pattern: String, flags: String },
    Str(String),
    Ident(String),
}

#[derive(Debug, Clone)]
pub enum RhsValue {
    Scalar(String),
    Regex { pattern: String, flags: String, re: SimpleRegex },
    List(Vec<String>),
}

#[derive(Debug, Clone)]
pub enum WhereAst {
    True,
    Or(Box<WhereAst>, Box<WhereAst>),
    And(Box<WhereAst>, Box<WhereAst>),
    Not(Box<WhereAst>),
    Cmp { field: String, op: CompareOp, rhs: RhsValue },
}

fn is_tr_qualified_field(field: &str, base: &str) -> bool {
    let f = field.to_ascii_lowercase();
    if f == base {
        return true;
    }
    let prefix = format!("{base}[");
    if let Some(rest) = f.strip_prefix(&prefix) {
        if let Some(code) = rest.strip_suffix(']') {
            return (2..=12).contains(&code.len())
                && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        }
    }
    false
}

fn is_text_field(field: &str) -> bool {
    is_tr_qualified_field(field, "text")
}

fn is_word_field(field: &str) -> bool {
    is_tr_qualified_field(field, "word")
}

fn is_known_field(field: &str) -> bool {
    let f = field.to_ascii_lowercase();
    KNOWN_SCALAR_FIELDS.contains(&f.as_str()) || is_text_field(field) || is_word_field(field)
}

fn tokenize_expr(expr: &str) -> Result<Vec<Token>, String> {
    let mut toks = Vec::new();
    let chars: Vec<char> = expr.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_whitespace() {
            i += 1;
            continue;
        }
        match chars[i] {
            '(' => {
                toks.push(Token::LParen);
                i += 1;
            }
            ')' => {
                toks.push(Token::RParen);
                i += 1;
            }
            ',' => {
                toks.push(Token::Comma);
                i += 1;
            }
            '!' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                toks.push(Token::Op(CompareOp::Ne));
                i += 2;
            }
            '!' if i + 1 < chars.len() && chars[i + 1] == '~' => {
                toks.push(Token::Op(CompareOp::NotMatch));
                i += 2;
            }
            '<' if i + 2 < chars.len() && chars[i + 1] == '-' && chars[i + 2] == '>' => {
                toks.push(Token::Arrow(ArrowKind::Bidir));
                i += 3;
            }
            '-' if i + 1 < chars.len() && chars[i + 1] == '>' => {
                toks.push(Token::Arrow(ArrowKind::Dir));
                i += 2;
            }
            '-' if i + 1 < chars.len() && chars[i + 1] == '-' => {
                toks.push(Token::Arrow(ArrowKind::Undirected));
                i += 2;
            }
            '<' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                toks.push(Token::Op(CompareOp::Le));
                i += 2;
            }
            '>' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                toks.push(Token::Op(CompareOp::Ge));
                i += 2;
            }
            '=' => {
                toks.push(Token::Op(CompareOp::Eq));
                i += 1;
            }
            '~' => {
                toks.push(Token::Op(CompareOp::Match));
                i += 1;
            }
            '<' => {
                toks.push(Token::Op(CompareOp::Lt));
                i += 1;
            }
            '>' => {
                toks.push(Token::Op(CompareOp::Gt));
                i += 1;
            }
            '"' => {
                i += 1;
                let mut val = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        val.push(chars[i + 1]);
                        i += 2;
                    } else if chars[i] == '"' {
                        closed = true;
                        i += 1;
                        break;
                    } else {
                        val.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err("Unterminated string literal in where expression".into());
                }
                toks.push(Token::Str(val));
            }
            '/' => {
                i += 1;
                let mut pat = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\\' && i + 1 < chars.len() {
                        pat.push('\\');
                        pat.push(chars[i + 1]);
                        i += 2;
                    } else if chars[i] == '/' {
                        closed = true;
                        i += 1;
                        break;
                    } else {
                        pat.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err("Unterminated regex literal in where expression".into());
                }
                let mut flags = String::new();
                while i < chars.len() && matches!(chars[i], 'g' | 'i' | 'm' | 's' | 'u' | 'y') {
                    flags.push(chars[i]);
                    i += 1;
                }
                toks.push(Token::Regex { pattern: pat, flags });
            }
            '!' => {
                return Err("Unexpected '!' in where expression (use '!=', '!~', or 'not')".into());
            }
            _ => {
                let start = i;
                while i < chars.len()
                    && !chars[i].is_whitespace()
                    && !matches!(chars[i], '(' | ')' | ',' | '=' | '~' | '!' | '<' | '>' | '"')
                    && !(chars[i] == '-'
                        && i + 1 < chars.len()
                        && matches!(chars[i + 1], '>' | '-'))
                {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                if i < chars.len() && chars[i] == '"' && word.ends_with(':') {
                    let prefix = &word[..word.len() - 1];
                    if matches!(
                        prefix.to_ascii_lowercase().as_str(),
                        "human" | "source" | "ai" | "group" | "rule" | "tool"
                    ) {
                        i += 1; // skip opening '"'
                        let mut inner = String::new();
                        let mut closed = false;
                        while i < chars.len() {
                            if chars[i] == '\\' && i + 1 < chars.len() {
                                inner.push(chars[i + 1]);
                                i += 2;
                            } else if chars[i] == '"' {
                                closed = true;
                                i += 1;
                                break;
                            } else {
                                inner.push(chars[i]);
                                i += 1;
                            }
                        }
                        if !closed {
                            return Err("Unterminated string literal in where expression".into());
                        }
                        toks.push(Token::Str(format!("{}:{inner}", prefix.to_ascii_lowercase())));
                        continue;
                    }
                }
                match word.to_ascii_lowercase().as_str() {
                    "and" => toks.push(Token::And),
                    "or" => toks.push(Token::Or),
                    "not" => toks.push(Token::Not),
                    "in" => toks.push(Token::Op(CompareOp::In)),
                    "contains" => toks.push(Token::Contains),
                    _ => toks.push(Token::Ident(word)),
                }
            }
        }
    }
    Ok(toks)
}

fn is_valid_iso_date_value(s: &str, allow_wildcard: bool) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    if allow_wildcard && t.eq_ignore_ascii_case("none") {
        return true;
    }
    if allow_wildcard && t.ends_with('*') {
        let prefix = &t[..t.len() - 1];
        if prefix.is_empty() || prefix.len() > 10 {
            return false;
        }
        return prefix.chars().all(|c| c.is_ascii_digit() || c == '-')
            && prefix.chars().next().is_some_and(|c| c.is_ascii_digit());
    }
    let parts: Vec<&str> = t.split('-').collect();
    match parts.as_slice() {
        [y] => y.len() == 4 && y.chars().all(|c| c.is_ascii_digit()),
        [y, m] => {
            y.len() == 4
                && y.chars().all(|c| c.is_ascii_digit())
                && m.len() == 2
                && m.parse::<u8>().is_ok_and(|mo| (1..=12).contains(&mo))
        }
        [y, m, d] => {
            y.len() == 4
                && y.chars().all(|c| c.is_ascii_digit())
                && m.len() == 2
                && m.parse::<u8>().is_ok_and(|mo| (1..=12).contains(&mo))
                && d.len() == 2
                && d.parse::<u8>().is_ok_and(|dy| (1..=31).contains(&dy))
        }
        _ => false,
    }
}

fn is_valid_strongs_atom(s: &str) -> bool {
    let t = s.trim();
    let bytes = t.as_bytes();
    if bytes.len() < 2 {
        return false;
    }
    if !matches!(bytes[0], b'G' | b'g' | b'H' | b'h') {
        return false;
    }
    let rest = &t[1..];
    if let Some(prefix) = rest.strip_suffix('*') {
        prefix.len() <= 5 && prefix.chars().all(|c| c.is_ascii_digit())
    } else {
        (1..=5).contains(&rest.len()) && rest.chars().all(|c| c.is_ascii_digit())
    }
}

fn rhs_scalar_values(rhs: &RhsValue) -> Vec<&str> {
    match rhs {
        RhsValue::List(vs) => vs.iter().map(String::as_str).collect(),
        RhsValue::Scalar(s) => vec![s.as_str()],
        RhsValue::Regex { .. } => Vec::new(),
    }
}

fn validate_comparison(field: &str, op: CompareOp, rhs: &RhsValue) -> Result<(), String> {
    let f = field.to_ascii_lowercase();
    if !is_known_field(field) {
        return Err(format!(
            "Unknown query field '{field}'. Valid fields: ref, from, to, links, scope, book, testament, section, by, actor, verified, trusted, style, tag, rel, plan, tr, date, kind, has, bidirectional, text, text[<TR>], word, word[<TR>], strongs, entity."
        ));
    }
    if let RhsValue::Regex { pattern, flags, .. } = rhs {
        if !matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err(format!(
                "Regex literal '/{pattern}/{flags}' can only be used with '~', '!~', or 'contains' (got '{}')",
                op.as_str()
            ));
        }
    }
    if matches!(op, CompareOp::Lt | CompareOp::Le | CompareOp::Gt | CompareOp::Ge)
        && !RANGE_FIELDS.contains(&f.as_str())
    {
        return Err(format!(
            "Range operator '{}' is only supported on date, ref, from, or to (got '{field}')",
            op.as_str()
        ));
    }
    if matches!(rhs, RhsValue::List(_)) && !matches!(op, CompareOp::In | CompareOp::NotIn) {
        return Err(format!(
            "Value list '(...)' requires 'in' or 'not in' (got '{}')",
            op.as_str()
        ));
    }
    if matches!(op, CompareOp::In | CompareOp::NotIn)
        && !matches!(rhs, RhsValue::List(_))
        && !REF_FIELDS.contains(&f.as_str())
    {
        return Err(format!(
            "Operator '{}' on '{field}' expects a parenthesized list, e.g. {field} {} (a, b)",
            op.as_str(),
            op.as_str()
        ));
    }
    if REF_FIELDS.contains(&f.as_str()) {
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err(format!(
                "Operator '{}' is not supported on '{field}'. Use 'in' for scope matching or 'ref in <scope> contains \"...\"' to search text within a scope.",
                op.as_str()
            ));
        }
        let vals = rhs_scalar_values(rhs);
        for v in vals {
            if matches!(op, CompareOp::In | CompareOp::NotIn) {
                if !is_valid_scope_atom(v) {
                    return Err(format!(
                        "Unknown passage scope '{v}' on '{field}'. Expected OT, NT, DC, a section, or a Bible reference (e.g. ROM.8, ISA.53)."
                    ));
                }
            } else if matches!(op, CompareOp::Eq | CompareOp::Ne) {
                let is_wild = v.ends_with('*') && v.len() >= 2;
                if !is_wild && parse_ref(v).is_none() {
                    return Err(format!(
                        "Invalid Bible reference '{v}' on '{field}'. Expected a canonical reference (e.g. ROM.8.1) or use '{field} in' for scopes."
                    ));
                }
            } else if parse_ref(v).is_none() {
                return Err(format!(
                    "Invalid Bible reference '{v}' in range comparison on '{field}'."
                ));
            }
        }
    }
    if f == "has" {
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err("Operator '~' is not supported on 'has'. Use 'has note' or 'has no read'.".into());
        }
        for v in rhs_scalar_values(rhs) {
            if !HAS_VALUES.contains(&v.to_ascii_lowercase().as_str()) {
                return Err(format!(
                    "Unknown 'has' value '{v}'. Expected: any, mark, note, question, xref, read, ai, unverified, backlink, chain, tag, quote, plan, date, tr."
                ));
            }
        }
    }
    if f == "date" {
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err(format!(
                "Operator '{}' is not supported on 'date'. Use 'date = 2026-*' or range operators ('>=', '<=').",
                op.as_str()
            ));
        }
        let allow_wild = matches!(op, CompareOp::Eq | CompareOp::Ne | CompareOp::In | CompareOp::NotIn);
        for v in rhs_scalar_values(rhs) {
            if !is_valid_iso_date_value(v, allow_wild) {
                return Err(format!(
                    "Invalid date '{v}'. Expected ISO YYYY-MM-DD, a wildcard like 2026-*, or 'none'."
                ));
            }
        }
    }
    if matches!(
        f.as_str(),
        "style" | "rel" | "kind" | "scope" | "testament" | "actor" | "trusted" | "bidirectional"
    ) {
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err(format!(
                "Operator '{}' is not supported on '{field}'. Use '=' or 'in'.",
                op.as_str()
            ));
        }
        let allowed: &[&str] = match f.as_str() {
            "style" => STYLE_VALUES,
            "rel" => REL_VALUES,
            "kind" => KIND_VALUES,
            "scope" => SCOPE_VALUES,
            "testament" => TESTAMENT_VALUES,
            "actor" => ACTOR_VALUES,
            _ => BOOL_VALUES,
        };
        for v in rhs_scalar_values(rhs) {
            if v.ends_with('*') {
                continue;
            }
            if !allowed.contains(&v.to_ascii_lowercase().as_str()) {
                return Err(format!(
                    "Unknown '{field}' value '{v}'. Expected: {}.",
                    allowed.join(", ")
                ));
            }
        }
    }
    if f == "book" {
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            return Err(format!(
                "Operator '{}' is not supported on 'book'. Use '=' or 'in' (e.g. book = ROM).",
                op.as_str()
            ));
        }
        for v in rhs_scalar_values(rhs) {
            if v.ends_with('*') {
                continue;
            }
            if lookup_book(v).is_none() {
                return Err(format!(
                    "Unknown book '{v}'. Expected a USFM book code or book name (e.g. ROM, PSA, Genesis)."
                ));
            }
        }
    }
    if f == "section" && !matches!(op, CompareOp::Match | CompareOp::NotMatch) {
        for v in rhs_scalar_values(rhs) {
            if v.ends_with('*') {
                continue;
            }
            if !is_valid_section_name(v) {
                return Err(format!(
                    "Unknown section '{v}'. Expected: Torah (Pentateuch), History, Wisdom (Poetry), Prophets (Major/Minor Prophets), Gospels, Acts, Epistles (Pauline/General Epistles), Apocalyptic, or Deuterocanon."
                ));
            }
        }
    }
    if f == "strongs" && !matches!(op, CompareOp::Match | CompareOp::NotMatch) {
        for v in rhs_scalar_values(rhs) {
            if !is_valid_strongs_atom(v) {
                return Err(format!(
                    "Invalid Strong's code '{v}'. Expected a Greek or Hebrew code like G4151 or H2617."
                ));
            }
        }
    }
    if f == "tr" && !matches!(op, CompareOp::Match | CompareOp::NotMatch) {
        for v in rhs_scalar_values(rhs) {
            if v.ends_with('*') || v.eq_ignore_ascii_case("none") {
                continue;
            }
            let valid = (2..=12).contains(&v.len())
                && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if !valid {
                return Err(format!(
                    "Invalid translation code '{v}' on 'tr'. Expected a 2–12 character code like BSB, ESV, KJV, or 'none'."
                ));
            }
        }
    }
    Ok(())
}

fn is_valid_scope_atom(s: &str) -> bool {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return false;
    }
    let up = trimmed.to_ascii_uppercase();
    if matches!(up.as_str(), "OT" | "NT" | "DC") {
        return true;
    }
    if is_valid_section_name(trimmed) {
        return true;
    }
    parse_ref(trimmed).is_some()
}

fn validate_arrow_scope(val: &Option<RhsValue>, arrow: ArrowKind) -> Result<(), String> {
    let Some(rhs) = val else { return Ok(()); };
    let vals: Vec<&str> = match rhs {
        RhsValue::Scalar(s) => vec![s.as_str()],
        RhsValue::List(vs) => vs.iter().map(String::as_str).collect(),
        RhsValue::Regex { .. } => {
            return Err(format!("Regex literal is not valid in '{}' passage scope.", arrow.as_str()));
        }
    };
    for v in vals {
        if !is_valid_scope_atom(v) {
            return Err(format!(
                "Unknown passage scope '{v}' in '{}' filter. Expected OT, NT, DC, a section, or a Bible reference (e.g. ROM.8, ISA.53).",
                arrow.as_str()
            ));
        }
    }
    Ok(())
}

fn build_arrow_ast(lhs: Option<RhsValue>, arrow: ArrowKind, rhs: Option<RhsValue>) -> Result<WhereAst, String> {
    validate_arrow_scope(&lhs, arrow)?;
    validate_arrow_scope(&rhs, arrow)?;

    let cmp = |field: &str, op: CompareOp, val: RhsValue| WhereAst::Cmp {
        field: field.to_string(),
        op,
        rhs: val,
    };
    let bidir_true = || cmp("bidirectional", CompareOp::Eq, RhsValue::Scalar("true".into()));
    let kind_xref = || cmp("kind", CompareOp::Eq, RhsValue::Scalar("xref".into()));
    let and = |a: WhereAst, b: WhereAst| WhereAst::And(Box::new(a), Box::new(b));
    let or = |a: WhereAst, b: WhereAst| WhereAst::Or(Box::new(a), Box::new(b));

    Ok(match (arrow, lhs, rhs) {
        // Model B: `->` is directed and inclusive of bidirectional `<->`
        (ArrowKind::Dir, Some(a), Some(b)) => {
            let fwd = and(cmp("from", CompareOp::In, a.clone()), cmp("to", CompareOp::In, b.clone()));
            let rev_bi = and(
                bidir_true(),
                and(cmp("from", CompareOp::In, b), cmp("to", CompareOp::In, a)),
            );
            or(fwd, rev_bi)
        }
        (ArrowKind::Dir, Some(a), None) => and(
            kind_xref(),
            or(
                cmp("from", CompareOp::In, a.clone()),
                and(bidir_true(), cmp("to", CompareOp::In, a)),
            ),
        ),
        (ArrowKind::Dir, None, Some(b)) => or(
            cmp("to", CompareOp::In, b.clone()),
            and(bidir_true(), cmp("from", CompareOp::In, b)),
        ),
        (ArrowKind::Dir, None, None) => kind_xref(),

        // `<->` is strictly bidirectional
        (ArrowKind::Bidir, Some(a), Some(b)) => and(
            bidir_true(),
            or(
                and(cmp("from", CompareOp::In, a.clone()), cmp("to", CompareOp::In, b.clone())),
                and(cmp("from", CompareOp::In, b), cmp("to", CompareOp::In, a)),
            ),
        ),
        (ArrowKind::Bidir, Some(a), None) | (ArrowKind::Bidir, None, Some(a)) => and(
            bidir_true(),
            or(cmp("from", CompareOp::In, a.clone()), cmp("to", CompareOp::In, a)),
        ),
        (ArrowKind::Bidir, None, None) => bidir_true(),

        // `--` is undirected (any link in either direction, `->` or `<->`)
        (ArrowKind::Undirected, Some(a), Some(b)) => or(
            and(cmp("from", CompareOp::In, a.clone()), cmp("to", CompareOp::In, b.clone())),
            and(cmp("from", CompareOp::In, b), cmp("to", CompareOp::In, a)),
        ),
        (ArrowKind::Undirected, Some(a), None) | (ArrowKind::Undirected, None, Some(a)) => and(
            kind_xref(),
            or(cmp("from", CompareOp::In, a.clone()), cmp("to", CompareOp::In, a)),
        ),
        (ArrowKind::Undirected, None, None) => kind_xref(),
    })
}

const MAX_WHERE_DEPTH: usize = 64;
const MAX_WHERE_NODES: usize = 512;

pub fn parse_where_ast(expr: &str) -> Result<WhereAst, String> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Ok(WhereAst::True);
    }
    let toks = tokenize_expr(trimmed)?;
    let mut pos = 0;
    let mut nodes = 0usize;

    fn bump_nodes(nodes: &mut usize) -> Result<(), String> {
        *nodes += 1;
        if *nodes > MAX_WHERE_NODES {
            return Err(format!(
                "Where expression complexity exceeds limit ({MAX_WHERE_NODES} clauses)"
            ));
        }
        Ok(())
    }

    fn parse_or(t: &[Token], p: &mut usize, depth: usize, nodes: &mut usize) -> Result<WhereAst, String> {
        let mut left = parse_and(t, p, depth, nodes)?;
        while matches!(t.get(*p), Some(Token::Or)) {
            *p += 1;
            bump_nodes(nodes)?;
            let right = parse_and(t, p, depth, nodes)?;
            left = WhereAst::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_and(t: &[Token], p: &mut usize, depth: usize, nodes: &mut usize) -> Result<WhereAst, String> {
        let mut left = parse_unary(t, p, depth, nodes)?;
        loop {
            if matches!(t.get(*p), Some(Token::And)) {
                *p += 1;
                bump_nodes(nodes)?;
                let right = parse_unary(t, p, depth, nodes)?;
                left = WhereAst::And(Box::new(left), Box::new(right));
            } else if matches!(t.get(*p), Some(Token::Contains))
                || (matches!(t.get(*p), Some(Token::Not)) && matches!(t.get(*p + 1), Some(Token::Contains)))
            {
                bump_nodes(nodes)?;
                let right = parse_unary(t, p, depth, nodes)?;
                left = WhereAst::And(Box::new(left), Box::new(right));
            } else {
                break;
            }
        }
        Ok(left)
    }

    fn parse_multi_ident_match<F>(t: &[Token], p: &mut usize, max_len: usize, pred: F) -> Option<String>
    where
        F: Fn(&str) -> bool,
    {
        let mut idents: Vec<&str> = Vec::new();
        let mut k = *p;
        while idents.len() < max_len {
            match t.get(k) {
                Some(Token::Ident(s)) if !s.eq_ignore_ascii_case("has") => {
                    idents.push(s.as_str());
                    k += 1;
                }
                _ => break,
            }
        }
        if idents.len() < 2 {
            return None;
        }
        for len in (2..=idents.len()).rev() {
            let joined = idents[..len].join(" ");
            if pred(&joined) {
                *p += len;
                return Some(joined);
            }
        }
        None
    }

    fn parse_list(t: &[Token], p: &mut usize, allow_multi_ident: bool) -> Result<RhsValue, String> {
        *p += 1; // consume '('
        if matches!(t.get(*p), Some(Token::RParen)) {
            return Err("Empty value list '()' is not allowed".into());
        }
        let mut vals = Vec::new();
        while *p < t.len() {
            match t.get(*p) {
                Some(Token::Str(s)) => {
                    vals.push(s.clone());
                    *p += 1;
                }
                Some(Token::Ident(s)) => {
                    let mut parts = vec![s.clone()];
                    *p += 1;
                    if allow_multi_ident {
                        while let Some(Token::Ident(next_s)) = t.get(*p) {
                            parts.push(next_s.clone());
                            *p += 1;
                        }
                    }
                    vals.push(parts.join(" "));
                }
                _ => return Err("Expected value inside '(...)' list".into()),
            }
            match t.get(*p) {
                Some(Token::Comma) => *p += 1,
                Some(Token::RParen) => {
                    *p += 1;
                    return Ok(RhsValue::List(vals));
                }
                _ => return Err("Expected ',' or ')' in value list".into()),
            }
        }
        Err("Expected closing ')' for value list".into())
    }

    fn parse_rhs_for_field(
        t: &[Token],
        p: &mut usize,
        field: &str,
        op: CompareOp,
        context: &str,
    ) -> Result<RhsValue, String> {
        let f = field.to_ascii_lowercase();
        let is_ref = REF_FIELDS.contains(&f.as_str());
        let is_section = f == "section";
        let is_book = f == "book";
        match t.get(*p) {
            Some(Token::LParen) => parse_list(t, p, is_ref || is_section || is_book),
            Some(Token::Regex { pattern, flags }) => {
                *p += 1;
                let re = SimpleRegex::compile(pattern, flags)?;
                Ok(RhsValue::Regex {
                    pattern: pattern.clone(),
                    flags: flags.clone(),
                    re,
                })
            }
            Some(Token::Str(s)) => {
                *p += 1;
                Ok(RhsValue::Scalar(s.clone()))
            }
            Some(Token::Ident(s)) => {
                if is_ref {
                    let require_ref = !matches!(op, CompareOp::In | CompareOp::NotIn);
                    if let Some(joined) = parse_multi_ident_match(t, p, 5, |cand| {
                        if require_ref {
                            parse_ref(cand).is_some()
                        } else {
                            is_valid_scope_atom(cand)
                        }
                    }) {
                        return Ok(RhsValue::Scalar(joined));
                    }
                } else if is_section {
                    if let Some(joined) = parse_multi_ident_match(t, p, 3, is_valid_section_name) {
                        return Ok(RhsValue::Scalar(joined));
                    }
                } else if is_book {
                    if let Some(joined) = parse_multi_ident_match(t, p, 4, |cand| lookup_book(cand).is_some()) {
                        return Ok(RhsValue::Scalar(joined));
                    }
                }
                let val = s.clone();
                *p += 1;
                Ok(RhsValue::Scalar(val))
            }
            _ => Err(format!("Expected comparison value after '{context}'")),
        }
    }

    fn parse_arrow_rhs(t: &[Token], p: &mut usize, arrow: ArrowKind) -> Result<Option<RhsValue>, String> {
        match t.get(*p) {
            Some(Token::LParen) => Ok(Some(parse_list(t, p, true)?)),
            Some(Token::Ident(s)) if s == "*" => {
                *p += 1;
                Ok(None)
            }
            Some(Token::Str(s)) => {
                *p += 1;
                Ok(Some(RhsValue::Scalar(s.clone())))
            }
            Some(Token::Ident(s)) => {
                if let Some(joined) = parse_multi_ident_match(t, p, 5, is_valid_scope_atom) {
                    return Ok(Some(RhsValue::Scalar(joined)));
                }
                let val = s.clone();
                *p += 1;
                Ok(Some(RhsValue::Scalar(val)))
            }
            _ => Err(format!(
                "Expected a passage scope after '{}' (e.g. OT, ISA.53, or *)",
                arrow.as_str()
            )),
        }
    }

    fn is_paren_scope_list_before_arrow(t: &[Token], start: usize) -> bool {
        let mut k = start + 1;
        if matches!(t.get(k), Some(Token::RParen)) {
            return false;
        }
        loop {
            match t.get(k) {
                Some(Token::Str(_)) => k += 1,
                Some(Token::Ident(_)) => {
                    k += 1;
                    while matches!(t.get(k), Some(Token::Ident(_))) {
                        k += 1;
                    }
                }
                _ => return false,
            }
            match t.get(k) {
                Some(Token::Comma) => k += 1,
                Some(Token::RParen) => {
                    k += 1;
                    return matches!(t.get(k), Some(Token::Arrow(_)));
                }
                _ => return false,
            }
        }
    }

    fn parse_unary(t: &[Token], p: &mut usize, depth: usize, nodes: &mut usize) -> Result<WhereAst, String> {
        bump_nodes(nodes)?;
        if matches!(t.get(*p), Some(Token::Not)) {
            if depth >= MAX_WHERE_DEPTH {
                return Err(format!(
                    "Where expression nesting depth exceeds limit ({MAX_WHERE_DEPTH})"
                ));
            }
            *p += 1;
            return Ok(WhereAst::Not(Box::new(parse_unary(t, p, depth + 1, nodes)?)));
        }
        // Prefix `contains "..."` / `contains /.../` predicate (defaults LHS to `text`)
        if matches!(t.get(*p), Some(Token::Contains)) {
            *p += 1;
            let rhs = parse_rhs_for_field(t, p, "text", CompareOp::Match, "contains")?;
            validate_comparison("text", CompareOp::Match, &rhs)?;
            return Ok(WhereAst::Cmp {
                field: "text".into(),
                op: CompareOp::Match,
                rhs,
            });
        }
        // Leading arrow shorthand: `-> ISA.53`, `<-> ROM.8`, `-- ISA.53`
        if let Some(Token::Arrow(arrow)) = t.get(*p) {
            let arrow = *arrow;
            *p += 1;
            let rhs = parse_arrow_rhs(t, p, arrow)?;
            return build_arrow_ast(None, arrow, rhs);
        }
        if matches!(t.get(*p), Some(Token::LParen)) {
            // Support parenthesized scope list on LHS of arrow: `(ROM, GAL) -> OT`
            if is_paren_scope_list_before_arrow(t, *p) {
                let lhs = parse_list(t, p, true)?;
                let arrow = match t.get(*p) {
                    Some(Token::Arrow(a)) => {
                        let a = *a;
                        *p += 1;
                        a
                    }
                    _ => unreachable!(),
                };
                let rhs = parse_arrow_rhs(t, p, arrow)?;
                return build_arrow_ast(Some(lhs), arrow, rhs);
            }
            if depth >= MAX_WHERE_DEPTH {
                return Err(format!(
                    "Where expression nesting depth exceeds limit ({MAX_WHERE_DEPTH})"
                ));
            }
            *p += 1;
            let inner = parse_or(t, p, depth + 1, nodes)?;
            if !matches!(t.get(*p), Some(Token::RParen)) {
                return Err("Missing closing ')'".into());
            }
            *p += 1;
            return Ok(inner);
        }

        // Quoted scope on LHS of arrow: `"Pauline Epistles" -> OT`
        if let Some(Token::Str(s)) = t.get(*p) {
            if let Some(Token::Arrow(arrow)) = t.get(*p + 1) {
                let lhs_val = s.clone();
                let arrow = *arrow;
                *p += 2;
                let rhs = parse_arrow_rhs(t, p, arrow)?;
                return build_arrow_ast(Some(RhsValue::Scalar(lhs_val)), arrow, rhs);
            }
        }

        // Unquoted multi-token scope on LHS of arrow: `rom 8 -> isa 53`, `Pauline Epistles -> OT`
        if matches!(t.get(*p), Some(Token::Ident(_))) {
            let mut k = *p;
            let mut parts: Vec<&str> = Vec::new();
            while parts.len() < 5 {
                match t.get(k) {
                    Some(Token::Ident(s)) => {
                        parts.push(s.as_str());
                        k += 1;
                    }
                    _ => break,
                }
            }
            if parts.len() >= 2 {
                if let Some(Token::Arrow(arrow)) = t.get(k) {
                    let arrow = *arrow;
                    let lhs_val = parts.join(" ");
                    *p = k + 1;
                    let rhs = parse_arrow_rhs(t, p, arrow)?;
                    return build_arrow_ast(Some(RhsValue::Scalar(lhs_val)), arrow, rhs);
                }
            }
        }

        let field = match t.get(*p) {
            Some(Token::Ident(s)) => {
                *p += 1;
                s.clone()
            }
            _ => return Err("Expected field identifier".into()),
        };

        // Infix arrow predicate: `NT -> OT`, `ROM.8 <-> GAL.4`, `ROM.8 -- *`, `* -> ISA.53`
        if let Some(Token::Arrow(arrow)) = t.get(*p) {
            let arrow = *arrow;
            *p += 1;
            let lhs = if field == "*" {
                None
            } else {
                Some(RhsValue::Scalar(field))
            };
            let rhs = parse_arrow_rhs(t, p, arrow)?;
            return build_arrow_ast(lhs, arrow, rhs);
        }

        // Canonical `has` prefix predicate (+ legacy `has =`/`!=`/`in`/`not in` aliases)
        if field.eq_ignore_ascii_case("has") {
            let (op, rhs) = match (t.get(*p), t.get(*p + 1)) {
                (Some(Token::Not), Some(Token::Op(CompareOp::In))) => {
                    *p += 2;
                    let r = parse_rhs_for_field(t, p, "has", CompareOp::NotIn, "has not in")?;
                    (CompareOp::NotIn, r)
                }
                (Some(Token::Not), Some(Token::Contains)) => {
                    *p += 2;
                    let r = parse_rhs_for_field(t, p, "has", CompareOp::NotMatch, "has not contains")?;
                    (CompareOp::NotMatch, r)
                }
                (Some(Token::Contains), _) => {
                    *p += 1;
                    let r = parse_rhs_for_field(t, p, "has", CompareOp::Match, "has contains")?;
                    (CompareOp::Match, r)
                }
                (Some(Token::Op(o)), _) => {
                    let op = *o;
                    *p += 1;
                    let r = parse_rhs_for_field(t, p, "has", op, &format!("has {}", op.as_str()))?;
                    (op, r)
                }
                (Some(Token::Ident(s)), _) if s.eq_ignore_ascii_case("no") => {
                    *p += 1;
                    match t.get(*p) {
                        Some(Token::LParen) => (CompareOp::NotIn, parse_list(t, p, false)?),
                        Some(Token::Str(v)) | Some(Token::Ident(v)) => {
                            let v = v.clone();
                            *p += 1;
                            (CompareOp::Ne, RhsValue::Scalar(v))
                        }
                        _ => return Err("Expected a value after 'has no' (e.g. has no read, has no note)".into()),
                    }
                }
                (Some(Token::LParen), _) => (CompareOp::In, parse_list(t, p, false)?),
                (Some(Token::Str(v)) | Some(Token::Ident(v)), _) => {
                    let v = v.clone();
                    *p += 1;
                    (CompareOp::Eq, RhsValue::Scalar(v))
                }
                _ => return Err("Expected a value after 'has' (e.g. has note, has no read)".into()),
            };
            validate_comparison(&field, op, &rhs)?;
            return Ok(WhereAst::Cmp { field, op, rhs });
        }

        let op = match (t.get(*p), t.get(*p + 1)) {
            (Some(Token::Not), Some(Token::Op(CompareOp::In))) => {
                *p += 2;
                CompareOp::NotIn
            }
            (Some(Token::Not), Some(Token::Contains))
            | (Some(Token::Not), Some(Token::Op(CompareOp::Match))) => {
                *p += 2;
                CompareOp::NotMatch
            }
            (Some(Token::Contains), _) => {
                *p += 1;
                CompareOp::Match
            }
            (Some(Token::Op(o)), _) => {
                *p += 1;
                *o
            }
            _ => return Err(format!("Expected operator (=, !=, in, not in, ~, !~, contains, not contains, <, <=, >, >=) after '{field}'")),
        };

        let rhs = parse_rhs_for_field(t, p, &field, op, &format!("{field} {}", op.as_str()))?;
        validate_comparison(&field, op, &rhs)?;
        Ok(WhereAst::Cmp { field, op, rhs })
    }

    let ast = parse_or(&toks, &mut pos, 0, &mut nodes)?;
    if pos < toks.len() {
        return Err(format!("Unexpected trailing tokens at position {pos}"));
    }
    Ok(ast)
}

pub fn validate_where_expr(expr: &str) -> Result<(), String> {
    if expr.trim().is_empty() {
        return Err("Empty where expression".into());
    }
    parse_where_ast(expr).map(|_| ())
}

// ---------- Top-level Query Parser & Evaluator ----------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryOrderBy {
    pub field: String,
    pub descending: bool,
}

#[derive(Debug, Clone)]
pub struct ParsedTopLevelQuery {
    pub target: String,
    pub where_expr: String,
    pub group_by: Option<String>,
    pub order_by: Option<QueryOrderBy>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct QueryResultItem {
    pub kind: String,
    pub id: String,
    pub ref_str: String,
    pub to_ref: Option<String>,
    pub title: String,
    pub snippet: String,
    pub style: Option<String>,
    pub rel: Option<String>,
    pub blame: Option<Blame>,
    pub date: Option<String>,
    pub group_key: String,
    pub source_line: Option<usize>,
    pub source_file: Option<String>,
    pub strongs: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct QueryResult {
    pub ok: bool,
    pub error: Option<String>,
    pub target: String,
    pub group_by: Option<String>,
    pub order_by: Option<QueryOrderBy>,
    pub limit: Option<usize>,
    pub total_before_limit: usize,
    pub items: Vec<QueryResultItem>,
}

fn match_keyword_ci(rest: &str, kw: &str) -> Option<usize> {
    let rb = rest.as_bytes();
    let kb = kw.as_bytes();
    if rb.len() < kb.len() || !rb[..kb.len()].eq_ignore_ascii_case(kb) {
        return None;
    }
    let after = rest[kb.len()..].chars().next();
    if after.is_none_or(char::is_whitespace) {
        Some(kb.len())
    } else {
        None
    }
}

fn match_two_word_ci(rest: &str, w1: &str, w2: &str) -> Option<usize> {
    let l1 = match_keyword_ci(rest, w1)?;
    let after1 = &rest[l1..];
    let ws = after1.len() - after1.trim_start().len();
    if ws == 0 {
        return None;
    }
    let l2 = match_keyword_ci(&after1[ws..], w2)?;
    Some(l1 + ws + l2)
}

pub fn parse_top_level_query(raw: &str) -> Result<ParsedTopLevelQuery, String> {
    let q = raw.trim();
    if q.is_empty() {
        return Err("Empty query".into());
    }
    let (target_raw, rest) = match q.find(char::is_whitespace) {
        Some(i) => (&q[..i], q[i..].trim()),
        None => (q, ""),
    };
    let target = target_raw.to_ascii_lowercase();
    if !QUERY_TARGETS.contains(&target.as_str()) {
        return Err(format!(
            "Unknown query target '{target_raw}'. Expected: {}.",
            QUERY_TARGETS.join(" | ")
        ));
    }
    if rest.is_empty() {
        return Ok(ParsedTopLevelQuery {
            target,
            where_expr: String::new(),
            group_by: None,
            order_by: None,
            limit: None,
        });
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Clause {
        Where,
        GroupBy,
        OrderBy,
        Limit,
    }
    let mut markers: Vec<(Clause, usize, usize)> = Vec::new();
    let bytes = rest.as_bytes();
    let mut i = 0;
    let mut depth = 0usize;
    let mut in_quote = false;
    let mut in_regex = false;
    let mut escaped = false;
    let mut prev = ' ';

    while i < rest.len() {
        let ch = rest[i..].chars().next().unwrap();
        let clen = ch.len_utf8();
        if in_quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_quote = false;
            }
            prev = ch;
            i += clen;
            continue;
        }
        if in_regex {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '/' {
                in_regex = false;
            }
            prev = ch;
            i += clen;
            continue;
        }
        if ch == '"' {
            in_quote = true;
            prev = ch;
            i += clen;
            continue;
        }
        if ch == '/'
            && (i == 0 || prev.is_whitespace() || matches!(prev, '~' | '(' | '!'))
            && rest[i + clen..].contains('/')
        {
            in_regex = true;
            prev = ch;
            i += clen;
            continue;
        }
        if ch == '(' {
            depth += 1;
            prev = ch;
            i += clen;
            continue;
        }
        if ch == ')' {
            depth = depth.saturating_sub(1);
            prev = ch;
            i += clen;
            continue;
        }
        if depth == 0 && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
            let tail = &rest[i..];
            if let Some(len) = match_keyword_ci(tail, "where") {
                markers.push((Clause::Where, i, i + len));
                i += len;
                prev = 'e';
                continue;
            }
            if let Some(len) = match_two_word_ci(tail, "group", "by") {
                markers.push((Clause::GroupBy, i, i + len));
                i += len;
                prev = 'y';
                continue;
            }
            if let Some(len) = match_two_word_ci(tail, "order", "by") {
                markers.push((Clause::OrderBy, i, i + len));
                i += len;
                prev = 'y';
                continue;
            }
            if let Some(len) = match_keyword_ci(tail, "limit") {
                markers.push((Clause::Limit, i, i + len));
                i += len;
                prev = 't';
                continue;
            }
        }
        prev = ch;
        i += clen;
    }

    if markers.is_empty() || markers[0].1 > 0 {
        let bad = if markers.is_empty() {
            rest
        } else {
            rest[..markers[0].1].trim()
        };
        return Err(format!(
            "Unexpected tokens '{bad}' after '{target}'. Expected where, group by, order by, or limit."
        ));
    }

    let mut where_expr = String::new();
    let mut group_by = None;
    let mut order_by = None;
    let mut limit = None;
    let mut seen = Vec::new();

    for idx in 0..markers.len() {
        let (kind, _, body_start) = markers[idx];
        if seen.contains(&kind) {
            return Err("Duplicate query clause".into());
        }
        seen.push(kind);
        let end = if idx + 1 < markers.len() {
            markers[idx + 1].1
        } else {
            rest.len()
        };
        let body = rest[body_start..end].trim();
        match kind {
            Clause::Where => {
                if body.is_empty() {
                    return Err("Expected filter expression after 'where'.".into());
                }
                where_expr = body.to_string();
            }
            Clause::GroupBy => {
                let f = body.to_ascii_lowercase();
                if f.is_empty() || f.contains(char::is_whitespace) {
                    return Err(format!("Expected a single field after 'group by' (got '{body}')."));
                }
                if !VALID_GROUP_BY.contains(&f.as_str()) {
                    return Err(format!(
                        "Unknown 'group by' field '{body}'. Valid fields: {}.",
                        VALID_GROUP_BY.join(", ")
                    ));
                }
                group_by = Some(f);
            }
            Clause::OrderBy => {
                let parts: Vec<&str> = body.split_whitespace().collect();
                if parts.is_empty() || parts.len() > 2 {
                    return Err(format!("Expected 'order by <field> [asc|desc]' (got '{body}')."));
                }
                let f = parts[0].to_ascii_lowercase();
                if !VALID_ORDER_BY.contains(&f.as_str()) {
                    return Err(format!(
                        "Unknown 'order by' field '{}'. Valid fields: {}.",
                        parts[0],
                        VALID_ORDER_BY.join(", ")
                    ));
                }
                let descending = match parts.get(1).map(|s| s.to_ascii_lowercase()).as_deref() {
                    None | Some("asc") => false,
                    Some("desc") => true,
                    Some(other) => {
                        return Err(format!(
                            "Invalid sort direction '{other}'. Expected 'asc' or 'desc'."
                        ))
                    }
                };
                order_by = Some(QueryOrderBy { field: f, descending });
            }
            Clause::Limit => {
                let n = body
                    .parse::<usize>()
                    .map_err(|_| format!("Expected a positive integer after 'limit' (got '{body}')."))?;
                if n == 0 {
                    return Err("'limit' must be at least 1 (got 0).".into());
                }
                limit = Some(n);
            }
        }
    }

    Ok(ParsedTopLevelQuery {
        target,
        where_expr,
        group_by,
        order_by,
        limit,
    })
}

fn ast_collect_hints(ast: &WhereAst, out: &mut TargetHints) {
    match ast {
        WhereAst::True => {}
        WhereAst::Or(a, b) | WhereAst::And(a, b) => {
            ast_collect_hints(a, out);
            ast_collect_hints(b, out);
        }
        WhereAst::Not(inner) => {
            if let WhereAst::Cmp { field, rhs, .. } = inner.as_ref() {
                if field.eq_ignore_ascii_case("has") {
                    for v in rhs_scalar_values(rhs) {
                        if v.eq_ignore_ascii_case("read") {
                            out.has_no_read = true;
                        } else if v.eq_ignore_ascii_case("question") {
                            out.has_question = true;
                        }
                    }
                }
            }
            ast_collect_hints(inner, out);
        }
        WhereAst::Cmp { field, op, rhs } => {
            let f = field.to_ascii_lowercase();
            if matches!(f.as_str(), "from" | "to" | "rel" | "bidirectional") {
                out.is_xref = true;
            }
            if f == "style" {
                out.is_mark = true;
            }
            if f == "plan" {
                out.is_read = true;
            }
            if f == "strongs"
                || f == "entity"
                || is_text_field(&f)
                || is_word_field(&f)
            {
                out.has_verse_text_field = true;
            }
            if matches!(
                f.as_str(),
                "by" | "actor" | "via" | "verified" | "trusted" | "style" | "tag" | "rel" | "plan" | "tr" | "date" | "kind" | "file" | "bidirectional"
            ) {
                out.has_artifact_only_field = true;
            }
            if f == "has" {
                for v in rhs_scalar_values(rhs) {
                    if v.eq_ignore_ascii_case("question") {
                        out.has_question = true;
                    }
                    if matches!(op, CompareOp::Ne | CompareOp::NotIn)
                        && v.eq_ignore_ascii_case("read")
                    {
                        out.has_no_read = true;
                    }
                }
            }
        }
    }
}

#[derive(Default)]
struct TargetHints {
    is_xref: bool,
    is_mark: bool,
    is_read: bool,
    has_verse_text_field: bool,
    has_artifact_only_field: bool,
    has_no_read: bool,
    has_question: bool,
}

fn split_trailing_clauses(raw: &str) -> (&str, &str) {
    let bytes = raw.as_bytes();
    let mut i = 0;
    let mut depth = 0usize;
    let mut in_quote = false;
    let mut in_regex = false;
    let mut prev = ' ';
    while i < raw.len() {
        let ch = raw[i..].chars().next().unwrap();
        let clen = ch.len_utf8();
        if ch == '"' && !in_regex && prev != '\\' {
            in_quote = !in_quote;
            prev = ch;
            i += clen;
            continue;
        }
        if ch == '/' && !in_quote && prev != '\\' {
            in_regex = !in_regex;
            prev = ch;
            i += clen;
            continue;
        }
        if in_quote || in_regex {
            prev = ch;
            i += clen;
            continue;
        }
        if ch == '(' {
            depth += 1;
            prev = ch;
            i += clen;
            continue;
        }
        if ch == ')' {
            depth = depth.saturating_sub(1);
            prev = ch;
            i += clen;
            continue;
        }
        if depth == 0 && i > 0 && bytes[i - 1].is_ascii_whitespace() {
            let tail = &raw[i..];
            if match_two_word_ci(tail, "group", "by").is_some()
                || match_two_word_ci(tail, "order", "by").is_some()
                || match_keyword_ci(tail, "limit").is_some()
            {
                return (raw[..i].trim(), &raw[i..]);
            }
        }
        prev = ch;
        i += clen;
    }
    (raw.trim(), "")
}

/// Lifts a targetless or `all` query (e.g. `ref in ROM.8 contains "condemnation"`, `NT -> OT`,
/// `by = ai:* and verified = none`, `where tag = #grace`) into a full canonical Part II query.
/// Returns `None` if the input is not a valid query or standalone `where` expression.
pub fn lift_query(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (first_raw, rest) = match trimmed.find(char::is_whitespace) {
        Some(i) => (&trimmed[..i], trimmed[i..].trim()),
        None => (trimmed, ""),
    };
    let first = first_raw.to_ascii_lowercase();
    if QUERY_TARGETS.contains(&first.as_str()) {
        return Some(trimmed.to_string());
    }
    if first == "all" {
        return Some(if rest.is_empty() {
            "artifacts".to_string()
        } else {
            format!("artifacts {rest}")
        });
    }
    let expr_src = if first == "where" { rest } else { trimmed };
    if expr_src.is_empty() {
        return None;
    }
    let (where_part, trailing) = split_trailing_clauses(expr_src);
    if where_part.is_empty() {
        return None;
    }
    let ast = parse_where_ast(where_part).ok()?;
    let mut hints = TargetHints::default();
    ast_collect_hints(&ast, &mut hints);
    let target = if hints.is_xref {
        "xrefs"
    } else if hints.is_mark {
        "marks"
    } else if hints.is_read {
        "reads"
    } else if hints.has_verse_text_field && !hints.has_artifact_only_field {
        "verses"
    } else if hints.has_no_read && !hints.has_artifact_only_field {
        "chapters"
    } else if hints.has_question {
        "notes"
    } else {
        "artifacts"
    };
    if trailing.is_empty() {
        Some(format!("{target} where {where_part}"))
    } else {
        Some(format!("{target} where {where_part} {trailing}"))
    }
}

#[derive(Debug, Clone)]
pub struct CorpusVerse {
    pub ref_str: String,
    pub text: String,
    pub translations: Vec<(String, String)>,
    pub strongs: Vec<String>,
    pub entities: Vec<String>,
}

impl CorpusVerse {
    pub fn simple(ref_str: String, text: String) -> Self {
        Self {
            ref_str,
            text,
            translations: Vec::new(),
            strongs: Vec::new(),
            entities: Vec::new(),
        }
    }

    pub fn text_for(&self, tr: &str) -> &str {
        if tr.is_empty() || tr.eq_ignore_ascii_case("BSB") {
            return &self.text;
        }
        for (code, txt) in &self.translations {
            if code.eq_ignore_ascii_case(tr) {
                if !txt.is_empty() {
                    return txt.as_str();
                }
            }
        }
        &self.text
    }

    pub fn explicit_text_for(&self, tr: &str) -> &str {
        if tr.eq_ignore_ascii_case("BSB") {
            return &self.text;
        }
        for (code, txt) in &self.translations {
            if code.eq_ignore_ascii_case(tr) {
                return txt.as_str();
            }
        }
        ""
    }

    /// Parses either 2-column TSV (`REF\tBSB`) or 5-column rich TSV
    /// (`REF\tBSB\tKJV\tG4151,G2631\tChrist Jesus|Spirit`).
    pub fn parse_tsv(raw: &str) -> Vec<CorpusVerse> {
        let mut verses = Vec::with_capacity(if raw.len() > 1_000_000 { 31_200 } else { 64 });
        for line in raw.lines() {
            if line.is_empty() {
                continue;
            }
            let mut cols = line.split('\t');
            let Some(ref_raw) = cols.next() else {
                continue;
            };
            let ref_str = ref_raw.trim();
            if ref_str.is_empty() {
                continue;
            }
            let bsb = cols.next().unwrap_or("").to_string();
            let kjv = cols.next().unwrap_or("");
            let strongs_raw = cols.next().unwrap_or("");
            let entities_raw = cols.next().unwrap_or("");
            let translations = if kjv.is_empty() {
                Vec::new()
            } else {
                vec![("KJV".to_string(), kjv.to_string())]
            };
            let strongs: Vec<String> = if strongs_raw.is_empty() {
                Vec::new()
            } else {
                let mut list = Vec::with_capacity(
                    strongs_raw.as_bytes().iter().filter(|&&b| b == b',').count() + 1,
                );
                for part in strongs_raw.split(',') {
                    let trimmed = part.trim();
                    if !trimmed.is_empty() {
                        if trimmed.bytes().all(|b| !b.is_ascii_lowercase()) {
                            list.push(trimmed.to_string());
                        } else {
                            list.push(trimmed.to_ascii_uppercase());
                        }
                    }
                }
                list
            };
            let entities: Vec<String> = if entities_raw.is_empty() {
                Vec::new()
            } else {
                let mut list = Vec::with_capacity(
                    entities_raw.as_bytes().iter().filter(|&&b| b == b'|').count() + 1,
                );
                for part in entities_raw.split('|') {
                    let trimmed = part.trim();
                    if !trimmed.is_empty() {
                        list.push(trimmed.to_string());
                    }
                }
                list
            };
            verses.push(CorpusVerse {
                ref_str: ref_str.to_string(),
                text: bsb,
                translations,
                strongs,
                entities,
            });
        }
        verses
    }
}

#[derive(Debug, Clone, Default)]
pub struct CorpusIndex {
    pub verses: Vec<CorpusVerse>,
    pub by_ref: HashMap<String, usize>,
    pub by_strongs: HashMap<String, Vec<usize>>,
    verse_coords: Vec<Option<(u8, u16, u16)>>,
    by_book: Vec<Vec<usize>>,
}

#[inline]
fn fast_verse_coord_cached<'a>(
    ref_str: &'a str,
    last_book: &mut &'a str,
    last_order: &mut Option<u8>,
) -> Option<(u8, u16, u16)> {
    let mut parts = ref_str.split('.');
    if let (Some(code), Some(ch_s), Some(v_s), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    {
        if let (Ok(ch), Ok(v)) = (ch_s.parse::<u16>(), v_s.parse::<u16>()) {
            let order = if code == *last_book {
                *last_order
            } else {
                let ord = lookup_book(code).map(|b| b.order as u8);
                *last_book = code;
                *last_order = ord;
                ord
            };
            if let Some(ord) = order {
                return Some((ord, ch, v));
            }
        }
    }
    let p = parse_ref(ref_str)?;
    let b = lookup_book(&p.book)?;
    Some((b.order as u8, p.chapter.unwrap_or(0), p.verse_start.unwrap_or(0)))
}

impl CorpusIndex {
    pub fn from_verses(verses: Vec<CorpusVerse>) -> Self {
        let mut by_ref = HashMap::with_capacity(verses.len());
        let mut by_strongs: HashMap<String, Vec<usize>> =
            HashMap::with_capacity(if verses.len() > 1000 { 14_000 } else { 64 });
        let mut verse_coords = Vec::with_capacity(verses.len());
        let mut by_book: Vec<Vec<usize>> = (0..BOOKS.len()).map(|_| Vec::new()).collect();
        let mut last_book: &str = "";
        let mut last_order: Option<u8> = None;
        for (i, v) in verses.iter().enumerate() {
            by_ref.insert(v.ref_str.clone(), i);
            let coord = fast_verse_coord_cached(&v.ref_str, &mut last_book, &mut last_order);
            if let Some((order, _, _)) = coord {
                if let Some(slot) = by_book.get_mut(order as usize) {
                    slot.push(i);
                }
            }
            verse_coords.push(coord);
            for s in &v.strongs {
                if s.bytes().all(|b| !b.is_ascii_lowercase()) {
                    if let Some(list) = by_strongs.get_mut(s.as_str()) {
                        list.push(i);
                    } else {
                        by_strongs.insert(s.clone(), vec![i]);
                    }
                } else {
                    by_strongs.entry(s.to_ascii_uppercase()).or_default().push(i);
                }
            }
        }
        Self {
            verses,
            by_ref,
            by_strongs,
            verse_coords,
            by_book,
        }
    }

    pub fn from_tsv(raw: &str) -> Self {
        Self::from_verses(CorpusVerse::parse_tsv(raw))
    }

    pub fn is_empty(&self) -> bool {
        self.verses.is_empty()
    }

    pub fn len(&self) -> usize {
        self.verses.len()
    }

    pub fn get(&self, ref_str: &str) -> Option<&CorpusVerse> {
        self.by_ref.get(ref_str).and_then(|&i| self.verses.get(i))
    }

    pub fn first_verse_for_ref(&self, ref_str: &str) -> Option<&CorpusVerse> {
        if let Some(v) = self.get(ref_str) {
            return Some(v);
        }
        let expanded = expand_ref_to_verses(ref_str);
        expanded.first().and_then(|r| self.get(r))
    }
}

#[derive(Debug, Clone)]
pub struct ComputedRuleMark {
    pub id: String,
    pub line: usize,
    pub end_line: usize,
    pub ref_str: String,
    pub style: String,
    pub quote: Option<String>,
    pub tags: Vec<String>,
    pub blame: Blame,
    pub source_file: Option<String>,
    pub rule_name: String,
    pub matched_strongs: Vec<String>,
}

pub fn computed_rule_marks_to_json(marks: &[ComputedRuleMark]) -> String {
    let mut out = String::with_capacity(marks.len() * 192 + 16);
    out.push('[');
    for (i, m) in marks.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"kind\":\"mark\",\"id\":");
        push_json_escaped(&mut out, &m.id);
        out.push_str(",\"line\":");
        push_json_usize(&mut out, m.line);
        out.push_str(",\"endLine\":");
        push_json_usize(&mut out, m.end_line);
        out.push_str(",\"ref\":");
        push_json_escaped(&mut out, &m.ref_str);
        out.push_str(",\"style\":");
        push_json_escaped(&mut out, &m.style);
        out.push_str(",\"quote\":");
        push_json_opt_str(&mut out, m.quote.as_deref());
        out.push_str(",\"tr\":null,\"tags\":");
        push_json_str_array(&mut out, &m.tags);
        out.push_str(",\"blame\":");
        push_json_blame_pub(&mut out, &m.blame);
        if let Some(ref sf) = m.source_file {
            out.push_str(",\"sourceFile\":");
            push_json_escaped(&mut out, sf);
        }
        out.push_str(",\"ruleName\":");
        push_json_escaped(&mut out, &m.rule_name);
        out.push_str(",\"matchedStrongs\":");
        push_json_str_array(&mut out, &m.matched_strongs);
        out.push('}');
    }
    out.push(']');
    out
}

const HAS_ANY: u16 = 1 << 0;
const HAS_MARK: u16 = 1 << 1;
const HAS_NOTE: u16 = 1 << 2;
const HAS_XREF: u16 = 1 << 3;
const HAS_READ: u16 = 1 << 4;
const HAS_AI: u16 = 1 << 5;
const HAS_UNVERIFIED: u16 = 1 << 6;
const HAS_BACKLINK: u16 = 1 << 7;
const HAS_CHAIN: u16 = 1 << 8;
const HAS_TAG: u16 = 1 << 9;
const HAS_QUOTE: u16 = 1 << 10;
const HAS_PLAN: u16 = 1 << 11;
const HAS_DATE: u16 = 1 << 12;
const HAS_TR: u16 = 1 << 13;
const HAS_QUESTION: u16 = 1 << 14;

fn has_bit_for(want: &str) -> u16 {
    if want.eq_ignore_ascii_case("any") || want.eq_ignore_ascii_case("artifact") {
        HAS_ANY
    } else if want.eq_ignore_ascii_case("mark") || want.eq_ignore_ascii_case("highlight") {
        HAS_MARK
    } else if want.eq_ignore_ascii_case("note") {
        HAS_NOTE
    } else if want.eq_ignore_ascii_case("question") {
        HAS_QUESTION
    } else if want.eq_ignore_ascii_case("xref") {
        HAS_XREF
    } else if want.eq_ignore_ascii_case("read") {
        HAS_READ
    } else if want.eq_ignore_ascii_case("ai") {
        HAS_AI
    } else if want.eq_ignore_ascii_case("unverified") {
        HAS_UNVERIFIED
    } else if want.eq_ignore_ascii_case("backlink") {
        HAS_BACKLINK
    } else if want.eq_ignore_ascii_case("chain") {
        HAS_CHAIN
    } else if want.eq_ignore_ascii_case("tag") {
        HAS_TAG
    } else if want.eq_ignore_ascii_case("quote") {
        HAS_QUOTE
    } else if want.eq_ignore_ascii_case("plan") {
        HAS_PLAN
    } else if want.eq_ignore_ascii_case("date") {
        HAS_DATE
    } else if want.eq_ignore_ascii_case("tr") {
        HAS_TR
    } else {
        0
    }
}

#[inline]
fn chap_key(order: u8, ch: u16) -> u32 {
    ((order as u32) << 16) | (ch as u32)
}

#[inline]
fn verse_key(order: u8, ch: u16, verse: u16) -> u32 {
    ((order as u32) << 20) | ((ch as u32) << 10) | (verse as u32)
}

#[derive(Clone, Default)]
struct ChapCounts {
    reads: usize,
    notes: usize,
    marks: usize,
    xrefs: usize,
    latest_date: String,
}

/// Pre-indexed per-query bitmask & chapter summary tables built in O(N_artifacts),
/// turning `verses where has ...` and `chapters where ...` from O(31k * N) into O(1) lookups.
struct DocRefIndex {
    book_whole: Vec<u16>,
    chap_whole: HashMap<u32, u16>,
    chap_any: HashMap<u32, u16>,
    verse_masks: HashMap<u32, u16>,
    book_counts: Vec<ChapCounts>,
    chap_counts: HashMap<u32, ChapCounts>,
}

impl DocRefIndex {
    fn build(doc: &ParsedDocument, extra_marks: &[ComputedRuleMark], with_chapter_counts: bool) -> Self {
        let mut idx = Self {
            book_whole: vec![0u16; BOOKS.len()],
            chap_whole: HashMap::new(),
            chap_any: HashMap::new(),
            verse_masks: HashMap::new(),
            book_counts: if with_chapter_counts {
                vec![ChapCounts::default(); BOOKS.len()]
            } else {
                Vec::new()
            },
            chap_counts: HashMap::new(),
        };

        for art in &doc.artifacts {
            let b = artifact_blame(art);
            let mut mask = HAS_ANY;
            match art {
                Artifact::Mark { .. } => mask |= HAS_MARK,
                Artifact::Note { .. } => mask |= HAS_NOTE,
                Artifact::Xref { .. } => mask |= HAS_XREF,
                Artifact::Read { .. } => mask |= HAS_READ,
            }
            if blame_involves_ai(b) {
                mask |= HAS_AI;
            }
            if b.status == "proposed" {
                mask |= HAS_UNVERIFIED;
            }
            if artifact_has_metadata(art, "tag") {
                mask |= HAS_TAG;
            }
            if artifact_has_metadata(art, "quote") {
                mask |= HAS_QUOTE;
            }
            if artifact_has_metadata(art, "plan") {
                mask |= HAS_PLAN;
            }
            if artifact_has_metadata(art, "date") {
                mask |= HAS_DATE;
            }
            if artifact_has_metadata(art, "tr") {
                mask |= HAS_TR;
            }
            if artifact_has_metadata(art, "question") {
                mask |= HAS_QUESTION;
            }

            match art {
                Artifact::Xref { from, to, bidirectional, .. } => {
                    idx.add_mask_for_ref(from, mask);
                    idx.add_mask_for_ref(to, HAS_BACKLINK);
                    if *bidirectional {
                        idx.add_mask_for_ref(to, mask);
                        idx.add_mask_for_ref(from, HAS_BACKLINK);
                    }
                    if with_chapter_counts {
                        if *bidirectional {
                            idx.add_chapter_count_refs(&[from.as_str(), to.as_str()], art);
                        } else {
                            idx.add_chapter_count_refs(&[from.as_str()], art);
                        }
                    }
                }
                Artifact::Note { ref_str, inline_refs, .. } => {
                    idx.add_mask_for_ref(ref_str, mask);
                    for ir in inline_refs {
                        idx.add_mask_for_ref(ir, HAS_BACKLINK);
                    }
                    if with_chapter_counts {
                        idx.add_chapter_count_refs(&[ref_str.as_str()], art);
                    }
                }
                Artifact::Mark { ref_str, .. } | Artifact::Read { ref_str, .. } => {
                    idx.add_mask_for_ref(ref_str, mask);
                    if with_chapter_counts {
                        idx.add_chapter_count_refs(&[ref_str.as_str()], art);
                    }
                }
            }
        }

        for cm in extra_marks {
            let mut mask = HAS_ANY | HAS_MARK;
            if blame_involves_ai(&cm.blame) {
                mask |= HAS_AI;
            }
            if cm.blame.status == "proposed" {
                mask |= HAS_UNVERIFIED;
            }
            if !cm.tags.is_empty() {
                mask |= HAS_TAG;
            }
            if cm.quote.as_deref().is_some_and(|q| !q.is_empty()) {
                mask |= HAS_QUOTE;
            }
            if cm.blame.date.as_deref().is_some_and(|d| !d.is_empty()) {
                mask |= HAS_DATE;
            }
            idx.add_mask_for_ref(&cm.ref_str, mask);
            if with_chapter_counts {
                idx.add_chapter_mark_count(&cm.ref_str);
            }
        }

        for c in &doc.chains {
            for r in &c.refs {
                idx.add_mask_for_ref(r, HAS_CHAIN | HAS_BACKLINK);
            }
        }

        idx
    }

    fn add_mask_for_ref(&mut self, ref_str: &str, mask: u16) {
        if mask == 0 {
            return;
        }
        let Some(p) = parse_ref(ref_str) else {
            return;
        };
        let Some(book) = lookup_book(&p.book) else {
            return;
        };
        let order = book.order as u8;
        let Some(start_ch) = p.chapter else {
            self.book_whole[book.order] |= mask;
            return;
        };
        let end_ch = p.end_chapter.unwrap_or(start_ch);
        let Some(vs) = p.verse_start else {
            for ch in start_ch..=end_ch {
                let ck = chap_key(order, ch);
                *self.chap_whole.entry(ck).or_insert(0) |= mask;
                *self.chap_any.entry(ck).or_insert(0) |= mask;
            }
            return;
        };
        let ve = p.verse_end.unwrap_or(vs);
        for ch in start_ch..=end_ch {
            let ck = chap_key(order, ch);
            *self.chap_any.entry(ck).or_insert(0) |= mask;
            if start_ch < ch && ch < end_ch {
                *self.chap_whole.entry(ck).or_insert(0) |= mask;
            } else {
                let v_lo = if ch == start_ch { vs } else { 1 };
                let v_hi = if ch == end_ch {
                    ve
                } else {
                    eng_max_verse(book.code, ch).unwrap_or(176)
                };
                for v in v_lo..=v_hi {
                    *self.verse_masks.entry(verse_key(order, ch, v)).or_insert(0) |= mask;
                }
            }
        }
    }

    fn apply_artifact_count(c: &mut ChapCounts, art: &Artifact) {
        match art {
            Artifact::Read { date, .. } => {
                c.reads += 1;
                if date.as_str() > c.latest_date.as_str() {
                    c.latest_date = date.clone();
                }
            }
            Artifact::Note { .. } => c.notes += 1,
            Artifact::Mark { .. } => c.marks += 1,
            Artifact::Xref { .. } => c.xrefs += 1,
        }
    }

    fn add_chapter_count_refs(&mut self, refs: &[&str], art: &Artifact) {
        let mut seen_books: Vec<usize> = Vec::new();
        let mut seen_chaps: Vec<u32> = Vec::new();
        for r in refs {
            let Some(p) = parse_ref(r) else { continue };
            let Some(book) = lookup_book(&p.book) else { continue };
            let order = book.order as u8;
            let Some(start_ch) = p.chapter else {
                if !seen_books.contains(&book.order) {
                    seen_books.push(book.order);
                }
                continue;
            };
            let end_ch = p.end_chapter.unwrap_or(start_ch);
            for ch in start_ch..=end_ch {
                if seen_books.contains(&book.order) {
                    continue;
                }
                let ck = chap_key(order, ch);
                if !seen_chaps.contains(&ck) {
                    seen_chaps.push(ck);
                }
            }
        }
        for b in &seen_books {
            Self::apply_artifact_count(&mut self.book_counts[*b], art);
        }
        for ck in seen_chaps {
            let order = (ck >> 16) as usize;
            if seen_books.contains(&order) {
                continue;
            }
            Self::apply_artifact_count(self.chap_counts.entry(ck).or_default(), art);
        }
    }

    fn add_chapter_mark_count(&mut self, ref_str: &str) {
        let Some(p) = parse_ref(ref_str) else { return };
        let Some(book) = lookup_book(&p.book) else { return };
        let order = book.order as u8;
        let Some(start_ch) = p.chapter else {
            self.book_counts[book.order].marks += 1;
            return;
        };
        let end_ch = p.end_chapter.unwrap_or(start_ch);
        for ch in start_ch..=end_ch {
            self.chap_counts.entry(chap_key(order, ch)).or_default().marks += 1;
        }
    }

    #[inline]
    fn mask_for_coord(&self, order: u8, ch: u16, verse: u16) -> u16 {
        let bw = self.book_whole.get(order as usize).copied().unwrap_or(0);
        let ck = chap_key(order, ch);
        if verse == 0 {
            bw | self.chap_any.get(&ck).copied().unwrap_or(0)
        } else {
            bw | self.chap_whole.get(&ck).copied().unwrap_or(0)
                | self.verse_masks.get(&verse_key(order, ch, verse)).copied().unwrap_or(0)
        }
    }

    fn chapter_totals(&self, order: u8, ch: u16) -> (usize, usize, usize, usize, Option<String>) {
        let b = &self.book_counts[order as usize];
        let ck = chap_key(order, ch);
        match self.chap_counts.get(&ck) {
            Some(c) => {
                let latest = if b.latest_date.as_str() >= c.latest_date.as_str() {
                    b.latest_date.as_str()
                } else {
                    c.latest_date.as_str()
                };
                (
                    b.reads + c.reads,
                    b.notes + c.notes,
                    b.marks + c.marks,
                    b.xrefs + c.xrefs,
                    if latest.is_empty() { None } else { Some(latest.to_string()) },
                )
            }
            None => (
                b.reads,
                b.notes,
                b.marks,
                b.xrefs,
                if b.latest_date.is_empty() { None } else { Some(b.latest_date.clone()) },
            ),
        }
    }
}

struct EvalCtx<'a> {
    ref_str: &'a str,
    ref_coord: Option<(u8, u16, u16)>,
    from: Option<&'a str>,
    to: Option<&'a str>,
    verse: Option<&'a CorpusVerse>,
    active_tr: &'a str,
    corpus: Option<&'a CorpusIndex>,
    artifact: Option<&'a Artifact>,
    computed_mark: Option<&'a ComputedRuleMark>,
    extra_marks: &'a [ComputedRuleMark],
    chain: Option<&'a ChainDef>,
    doc: &'a ParsedDocument,
    doc_index: Option<&'a DocRefIndex>,
}

fn fold_query_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if let Some(folded) = fold_punctuation(ch) {
            out.push(folded);
        } else {
            for lc in ch.to_lowercase() {
                out.push(fold_lowercase_char(lc));
            }
        }
    }
    out
}

fn extract_words(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut words = Vec::new();
    let mut cur = String::new();
    for (i, &ch) in chars.iter().enumerate() {
        if is_word_char(ch) {
            for lc in ch.to_lowercase() {
                cur.push(fold_lowercase_char(lc));
            }
        } else if (ch == '\'' || fold_punctuation(ch) == Some('\''))
            && !cur.is_empty()
            && i + 1 < chars.len()
            && is_word_char(chars[i + 1])
        {
            cur.push('\'');
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    words
}

fn match_wildcard(actual: &str, expected: &str) -> bool {
    if let Some(prefix) = expected.strip_suffix('*') {
        actual.to_lowercase().starts_with(&prefix.to_lowercase())
    } else if actual.is_ascii() && expected.is_ascii() {
        actual.eq_ignore_ascii_case(expected)
    } else {
        actual.to_lowercase() == expected.to_lowercase()
    }
}

fn match_scalar_op(actual: &str, op: CompareOp, rhs: &RhsValue) -> bool {
    match op {
        CompareOp::Match | CompareOp::NotMatch => {
            let hit = match rhs {
                RhsValue::Regex { re, .. } => re.is_match(actual),
                RhsValue::Scalar(s) => actual.to_lowercase().contains(&s.to_lowercase()),
                RhsValue::List(_) => false,
            };
            if op == CompareOp::NotMatch { !hit } else { hit }
        }
        CompareOp::In | CompareOp::NotIn => {
            let hit = match rhs {
                RhsValue::List(vs) => vs.iter().any(|v| match_wildcard(actual, v)),
                RhsValue::Scalar(s) => match_wildcard(actual, s),
                RhsValue::Regex { .. } => false,
            };
            if op == CompareOp::NotIn { !hit } else { hit }
        }
        CompareOp::Eq | CompareOp::Ne => {
            let eq = match rhs {
                RhsValue::Scalar(s) => match_wildcard(actual, s),
                _ => false,
            };
            if op == CompareOp::Ne { !eq } else { eq }
        }
        _ => false,
    }
}

fn match_nullable_scalar(actual: Option<&str>, op: CompareOp, rhs: &RhsValue) -> bool {
    match actual {
        Some(v) if !v.is_empty() => match_scalar_op(v, op, rhs),
        _ => {
            let asks_none = match rhs {
                RhsValue::Scalar(s) => s.eq_ignore_ascii_case("none"),
                RhsValue::List(vs) => vs.iter().any(|v| v.eq_ignore_ascii_case("none")),
                RhsValue::Regex { .. } => false,
            };
            if asks_none {
                matches!(op, CompareOp::Eq | CompareOp::In)
            } else {
                matches!(op, CompareOp::Ne | CompareOp::NotIn | CompareOp::NotMatch)
            }
        }
    }
}

fn match_set_op<F>(actuals: &[String], op: CompareOp, rhs: &RhsValue, norm: F) -> bool
where
    F: Fn(&str) -> String,
{
    match op {
        CompareOp::Match | CompareOp::NotMatch => {
            let hit = match rhs {
                RhsValue::Regex { re, .. } => actuals.iter().any(|v| re.is_match(v)),
                RhsValue::Scalar(s) => {
                    let needle = s.to_lowercase();
                    actuals.iter().any(|v| v.to_lowercase().contains(&needle))
                }
                RhsValue::List(_) => false,
            };
            if op == CompareOp::NotMatch { !hit } else { hit }
        }
        CompareOp::In | CompareOp::NotIn => {
            let vals: Vec<String> = match rhs {
                RhsValue::List(vs) => vs.iter().map(|s| norm(s)).collect(),
                RhsValue::Scalar(s) => vec![norm(s)],
                RhsValue::Regex { .. } => Vec::new(),
            };
            let hit = actuals.iter().any(|a| vals.iter().any(|v| match_wildcard(a, v)));
            if op == CompareOp::NotIn { !hit } else { hit }
        }
        CompareOp::Eq | CompareOp::Ne => {
            let hit = match rhs {
                RhsValue::Scalar(s) => {
                    let exp = norm(s);
                    actuals.iter().any(|a| match_wildcard(a, &exp))
                }
                _ => false,
            };
            if op == CompareOp::Ne { !hit } else { hit }
        }
        _ => false,
    }
}

fn ref_equals_canonical(actual: &str, expected: &str) -> bool {
    if expected.ends_with('*') {
        let canon = parse_ref(actual).map(|p| p.canonical).unwrap_or_else(|| actual.to_string());
        return match_wildcard(&canon, expected);
    }
    match (parse_ref(actual), parse_ref(expected)) {
        (Some(a), Some(b)) => a.canonical == b.canonical,
        _ => actual.eq_ignore_ascii_case(expected),
    }
}

fn eval_ref_list(refs: &[String], op: CompareOp, rhs: &RhsValue) -> bool {
    if refs.is_empty() {
        return matches!(op, CompareOp::Ne | CompareOp::NotIn);
    }
    match op {
        CompareOp::In | CompareOp::NotIn => {
            let scopes: Vec<&str> = match rhs {
                RhsValue::List(vs) => vs.iter().map(String::as_str).collect(),
                RhsValue::Scalar(s) => vec![s.as_str()],
                RhsValue::Regex { .. } => Vec::new(),
            };
            let hit = refs.iter().any(|r| scopes.iter().any(|s| ref_in_scope(r, s)));
            if op == CompareOp::NotIn { !hit } else { hit }
        }
        CompareOp::Eq | CompareOp::Ne => {
            let hit = match rhs {
                RhsValue::Scalar(s) => refs.iter().any(|r| ref_equals_canonical(r, s)),
                _ => false,
            };
            if op == CompareOp::Ne { !hit } else { hit }
        }
        CompareOp::Lt | CompareOp::Le | CompareOp::Gt | CompareOp::Ge => {
            let RhsValue::Scalar(s) = rhs else { return false };
            if parse_ref(s).is_none() {
                return false;
            }
            refs.iter().any(|r| {
                if parse_ref(r).is_none() {
                    return false;
                }
                match (op, compare_canonical_ref(r, s)) {
                    (CompareOp::Lt, Ordering::Less) => true,
                    (CompareOp::Le, Ordering::Less | Ordering::Equal) => true,
                    (CompareOp::Gt, Ordering::Greater) => true,
                    (CompareOp::Ge, Ordering::Greater | Ordering::Equal) => true,
                    _ => false,
                }
            })
        }
        CompareOp::Match | CompareOp::NotMatch => false,
    }
}

fn compare_date(actual: &str, op: CompareOp, rhs: &RhsValue) -> bool {
    if actual.is_empty() {
        return match_nullable_scalar(None, op, rhs);
    }
    match op {
        CompareOp::Lt | CompareOp::Le | CompareOp::Gt | CompareOp::Ge => {
            let RhsValue::Scalar(s) = rhs else { return false };
            match (op, actual.cmp(s.as_str())) {
                (CompareOp::Lt, Ordering::Less) => true,
                (CompareOp::Le, Ordering::Less | Ordering::Equal) => true,
                (CompareOp::Gt, Ordering::Greater) => true,
                (CompareOp::Ge, Ordering::Greater | Ordering::Equal) => true,
                _ => false,
            }
        }
        _ => match_scalar_op(actual, op, rhs),
    }
}

fn actor_kind_str(kind: &ActorKind) -> &'static str {
    match kind {
        ActorKind::Human => "human",
        ActorKind::Source => "source",
        ActorKind::Ai => "ai",
        ActorKind::Group => "group",
        ActorKind::Rule => "rule",
        ActorKind::Tool => "tool",
    }
}

/// Returns `true` when note prose contains a human-written question (a `?` or full-width `？`
/// ending a sentence or clause), while excluding URL query strings (`https://...?x=1`,
/// `example.com/read?v=1`), editorial uncertainty markers (`(?)`, `[?]`), and bare `?` lines
/// without words.
pub(crate) fn text_has_question(text: &str) -> bool {
    if !text.contains('?') && !text.contains('？') {
        return false;
    }
    for line in text.lines() {
        let mut saw_word = false;
        let mut prev_token = "";
        for token in line.split_whitespace() {
            let has_q = token.contains('?') || token.contains('？');
            if has_q && !token.contains("://") {
                let trimmed = token.trim_matches(|c: char| {
                    matches!(
                        c,
                        '"' | '\'' | '”' | '’' | '“' | '‘' | ')' | ']' | '»' | '」' | '』'
                            | '*' | '_' | '`' | ',' | ';'
                    )
                });
                let is_uncertainty = trimmed.ends_with("(?")
                    || trimmed.ends_with("[?")
                    || token.contains("(?)")
                    || token.contains("[?]")
                    || ((trimmed == "?" || trimmed == "？")
                        && matches!(prev_token, "(" | "["));
                if !is_uncertainty && (trimmed.ends_with('?') || trimmed.ends_with('？')) {
                    let only_q = trimmed
                        .chars()
                        .all(|c| matches!(c, '?' | '？' | '(' | '[' | '¿'));
                    if !only_q || saw_word {
                        return true;
                    }
                }
            }
            if token.chars().any(char::is_alphanumeric) {
                saw_word = true;
            }
            prev_token = token;
        }
    }
    false
}

fn artifact_has_metadata(art: &Artifact, field: &str) -> bool {
    match field {
        "tag" => matches!(art, Artifact::Mark { tags, .. } | Artifact::Note { tags, .. } if !tags.is_empty()),
        "quote" => matches!(art, Artifact::Mark { quote: Some(q), .. } if !q.is_empty()),
        "plan" => matches!(art, Artifact::Read { plan: Some(p), .. } if !p.is_empty()),
        "date" => match art {
            Artifact::Read { date, .. } => !date.is_empty(),
            _ => artifact_blame(art).date.as_deref().is_some_and(|d| !d.is_empty()),
        },
        "tr" => matches!(art, Artifact::Mark { tr: Some(t), .. } | Artifact::Read { tr: Some(t), .. } if !t.is_empty()),
        "question" => matches!(art, Artifact::Note { text, .. } if text_has_question(text)),
        _ => false,
    }
}

fn computed_mark_has_metadata(m: &ComputedRuleMark, field: &str) -> bool {
    match field {
        "tag" => !m.tags.is_empty(),
        "quote" => m.quote.as_deref().is_some_and(|q| !q.is_empty()),
        "date" => m.blame.date.as_deref().is_some_and(|d| !d.is_empty()),
        _ => false,
    }
}

#[inline]
fn blame_involves_ai(b: &Blame) -> bool {
    b.actor_kind == ActorKind::Ai
        || b.via
            .as_deref()
            .and_then(parse_actor)
            .is_some_and(|(k, _)| k == ActorKind::Ai)
}

fn eval_has_value(want: &str, ctx: &EvalCtx<'_>) -> bool {
    if ctx.artifact.is_none() && ctx.computed_mark.is_none() && ctx.chain.is_none() {
        if let (Some(idx), Some((order, ch, verse))) = (ctx.doc_index, ctx.ref_coord) {
            let bit = has_bit_for(want);
            return bit != 0 && (idx.mask_for_coord(order, ch, verse) & bit) != 0;
        }
    }
    let w = want.to_ascii_lowercase();
    if matches!(w.as_str(), "ai" | "unverified") {
        if let Some(a) = ctx.artifact {
            let b = artifact_blame(a);
            return if w == "ai" {
                blame_involves_ai(b)
            } else {
                b.status == "proposed"
            };
        }
        if let Some(cm) = ctx.computed_mark {
            return if w == "ai" {
                blame_involves_ai(&cm.blame)
            } else {
                cm.blame.status == "proposed"
            };
        }
        if let Some(c) = ctx.chain {
            return if w == "ai" {
                blame_involves_ai(&c.blame)
            } else {
                c.blame.status == "proposed"
            };
        }
    }
    if matches!(w.as_str(), "tag" | "quote" | "plan" | "date" | "tr" | "question") {
        if let Some(a) = ctx.artifact {
            return artifact_has_metadata(a, &w);
        }
        if let Some(cm) = ctx.computed_mark {
            return computed_mark_has_metadata(cm, &w);
        }
        if let Some(c) = ctx.chain {
            return w == "date" && c.blame.date.as_deref().is_some_and(|d| !d.is_empty());
        }
        let in_doc = ctx.doc.artifacts.iter().any(|art| {
            let touches = match art {
                Artifact::Xref { from, to, bidirectional, .. } => {
                    ref_overlaps(ctx.ref_str, from) || (*bidirectional && ref_overlaps(ctx.ref_str, to))
                }
                Artifact::Mark { ref_str, .. }
                | Artifact::Note { ref_str, .. }
                | Artifact::Read { ref_str, .. } => ref_overlaps(ctx.ref_str, ref_str),
            };
            touches && artifact_has_metadata(art, &w)
        });
        if in_doc {
            return true;
        }
        return ctx
            .extra_marks
            .iter()
            .any(|cm| ref_overlaps(ctx.ref_str, &cm.ref_str) && computed_mark_has_metadata(cm, &w));
    }
    if w == "chain" {
        return ctx.doc.chains.iter().any(|c| c.refs.iter().any(|r| ref_overlaps(ctx.ref_str, r)));
    }
    if w == "backlink" {
        let from_arts = ctx.doc.artifacts.iter().any(|art| match art {
            Artifact::Xref { from, to, bidirectional, .. } => {
                ref_overlaps(ctx.ref_str, to) || (*bidirectional && ref_overlaps(ctx.ref_str, from))
            }
            Artifact::Note { inline_refs, .. } => {
                inline_refs.iter().any(|r| ref_overlaps(ctx.ref_str, r))
            }
            _ => false,
        });
        if from_arts {
            return true;
        }
        return ctx.doc.chains.iter().any(|c| c.refs.iter().any(|r| ref_overlaps(ctx.ref_str, r)));
    }
    let in_doc = ctx.doc.artifacts.iter().any(|art| {
        let touches = match art {
            Artifact::Xref { from, to, bidirectional, .. } => {
                ref_overlaps(ctx.ref_str, from) || (*bidirectional && ref_overlaps(ctx.ref_str, to))
            }
            Artifact::Mark { ref_str, .. }
            | Artifact::Note { ref_str, .. }
            | Artifact::Read { ref_str, .. } => ref_overlaps(ctx.ref_str, ref_str),
        };
        if !touches {
            return false;
        }
        match w.as_str() {
            "any" | "artifact" => true,
            "mark" | "highlight" => matches!(art, Artifact::Mark { .. }),
            "note" => matches!(art, Artifact::Note { .. }),
            "xref" => matches!(art, Artifact::Xref { .. }),
            "read" => matches!(art, Artifact::Read { .. }),
            "ai" => blame_involves_ai(artifact_blame(art)),
            "unverified" => artifact_blame(art).status == "proposed",
            _ => false,
        }
    });
    if in_doc {
        return true;
    }
    ctx.extra_marks.iter().any(|cm| {
        if !ref_overlaps(ctx.ref_str, &cm.ref_str) {
            return false;
        }
        match w.as_str() {
            "any" | "artifact" | "mark" | "highlight" => true,
            "ai" => blame_involves_ai(&cm.blame),
            "unverified" => cm.blame.status == "proposed",
            _ => false,
        }
    })
}

fn linked_refs_for_ctx(ctx: &EvalCtx<'_>) -> Vec<String> {
    if let Some(c) = ctx.chain {
        return c.refs.clone();
    }
    if let Some(a) = ctx.artifact {
        return match a {
            Artifact::Note { inline_refs, .. } => inline_refs.clone(),
            Artifact::Xref { from, to, bidirectional, .. } => {
                if *bidirectional {
                    vec![to.clone(), from.clone()]
                } else {
                    vec![to.clone()]
                }
            }
            _ => Vec::new(),
        };
    }
    let mut out = Vec::new();
    for art in &ctx.doc.artifacts {
        match art {
            Artifact::Xref { from, to, bidirectional, .. } => {
                if ref_overlaps(ctx.ref_str, from) {
                    out.push(to.clone());
                }
                if *bidirectional && ref_overlaps(ctx.ref_str, to) {
                    out.push(from.clone());
                }
            }
            Artifact::Note { ref_str, inline_refs, .. } => {
                if ref_overlaps(ctx.ref_str, ref_str) {
                    out.extend(inline_refs.iter().cloned());
                }
            }
            _ => {}
        }
    }
    out
}

fn artifact_blame(a: &Artifact) -> &Blame {
    match a {
        Artifact::Mark { blame, .. }
        | Artifact::Xref { blame, .. }
        | Artifact::Note { blame, .. }
        | Artifact::Read { blame, .. } => blame,
    }
}

fn haystack_for_text_field<'a>(field_lower: &str, base: &str, ctx: &EvalCtx<'a>) -> &'a str {
    let tr_spec = field_lower
        .strip_prefix(&format!("{base}["))
        .and_then(|rest| rest.strip_suffix(']'));
    if let Some(tr_code) = tr_spec {
        if let Some(v) = ctx.verse {
            return v.explicit_text_for(tr_code);
        }
        if let Some(corpus) = ctx.corpus {
            if let Some(v) = corpus.get(ctx.ref_str) {
                return v.explicit_text_for(tr_code);
            }
        }
        return "";
    }
    if let Some(c) = ctx.chain {
        return c.name.as_str();
    }
    if let Some(cm) = ctx.computed_mark {
        if let Some(ref q) = cm.quote {
            return q.as_str();
        }
        if let Some(v) = ctx.verse {
            return v.text_for(ctx.active_tr);
        }
        if let Some(corpus) = ctx.corpus {
            if let Some(v) = corpus.get(ctx.ref_str) {
                return v.text_for(ctx.active_tr);
            }
        }
        return "";
    }
    match ctx.artifact {
        Some(Artifact::Note { text, .. }) => text.as_str(),
        Some(Artifact::Mark { quote: Some(q), .. }) => q.as_str(),
        Some(Artifact::Mark { quote: None, .. }) => ctx
            .verse
            .or_else(|| ctx.corpus.and_then(|c| c.get(ctx.ref_str)))
            .map(|v| v.text_for(ctx.active_tr))
            .unwrap_or(""),
        None => ctx
            .verse
            .or_else(|| ctx.corpus.and_then(|c| c.get(ctx.ref_str)))
            .map(|v| v.text_for(ctx.active_tr))
            .unwrap_or(""),
        _ => "",
    }
}

fn coord_in_scope(order: u8, ch: u16, verse: u16, scope: &str) -> bool {
    let Some(book) = BOOKS.get(order as usize) else {
        return false;
    };
    let s = scope.trim();
    if s.eq_ignore_ascii_case("OT") || s.eq_ignore_ascii_case("NT") || s.eq_ignore_ascii_case("DC") {
        return book.testament.eq_ignore_ascii_case(s);
    }
    if book_matches_section(book, s) {
        return true;
    }
    let Some(target) = parse_ref(s) else {
        return false;
    };
    if book.code != target.book {
        return false;
    }
    let Some(t_start_ch) = target.chapter else {
        return true;
    };
    if ch == 0 {
        return false;
    }
    let t_end_ch = target.end_chapter.unwrap_or(t_start_ch);
    if ch < t_start_ch || ch > t_end_ch {
        return false;
    }
    let Some(t_vs) = target.verse_start else {
        return true;
    };
    if verse == 0 {
        return true;
    }
    let p_pos = (ch as u32) * 1000 + (verse as u32);
    let t_start_pos = (t_start_ch as u32) * 1000 + (t_vs as u32);
    let t_end_pos = (t_end_ch as u32) * 1000 + (target.verse_end.unwrap_or(t_vs) as u32);
    p_pos >= t_start_pos && p_pos <= t_end_pos
}

fn eval_cmp(field: &str, op: CompareOp, rhs: &RhsValue, ctx: &EvalCtx<'_>) -> bool {
    if field.eq_ignore_ascii_case("has") {
        return match op {
            CompareOp::In | CompareOp::NotIn => {
                let hit = match rhs {
                    RhsValue::List(vs) => vs.iter().any(|v| eval_has_value(v, ctx)),
                    RhsValue::Scalar(s) => eval_has_value(s, ctx),
                    RhsValue::Regex { .. } => false,
                };
                if op == CompareOp::NotIn { !hit } else { hit }
            }
            CompareOp::Eq | CompareOp::Ne => {
                let hit = match rhs {
                    RhsValue::Scalar(s) => eval_has_value(s, ctx),
                    _ => false,
                };
                if op == CompareOp::Ne { !hit } else { hit }
            }
            _ => false,
        };
    }
    let f = field.to_ascii_lowercase();
    if is_text_field(&f) {
        let haystack = haystack_for_text_field(&f, "text", ctx);
        if matches!(op, CompareOp::Match | CompareOp::NotMatch) {
            if let RhsValue::Scalar(s) = rhs {
                let hit = fold_query_text(haystack).contains(&fold_query_text(s));
                return if op == CompareOp::NotMatch { !hit } else { hit };
            }
        }
        return match_scalar_op(haystack, op, rhs);
    }
    if is_word_field(&f) {
        let haystack = haystack_for_text_field(&f, "word", ctx);
        let words = extract_words(haystack);
        return match_set_op(&words, op, rhs, fold_query_text);
    }

    match f.as_str() {
        "ref" => {
            if ctx.chain.is_none() && matches!(op, CompareOp::In | CompareOp::NotIn) {
                if let Some((order, ch, verse)) = ctx.ref_coord {
                    let hit = match rhs {
                        RhsValue::List(vs) => vs.iter().any(|s| coord_in_scope(order, ch, verse, s)),
                        RhsValue::Scalar(s) => coord_in_scope(order, ch, verse, s),
                        RhsValue::Regex { .. } => false,
                    };
                    return if op == CompareOp::NotIn { !hit } else { hit };
                }
            }
            let refs = if let Some(c) = ctx.chain {
                c.refs.clone()
            } else if !ctx.ref_str.is_empty() {
                vec![ctx.ref_str.to_string()]
            } else {
                Vec::new()
            };
            eval_ref_list(&refs, op, rhs)
        }
        "from" => {
            let refs = if let Some(fr) = ctx.from {
                vec![fr.to_string()]
            } else if !ctx.ref_str.is_empty() {
                vec![ctx.ref_str.to_string()]
            } else {
                Vec::new()
            };
            eval_ref_list(&refs, op, rhs)
        }
        "to" => {
            let refs = ctx.to.map(|t| vec![t.to_string()]).unwrap_or_default();
            eval_ref_list(&refs, op, rhs)
        }
        "links" => eval_ref_list(&linked_refs_for_ctx(ctx), op, rhs),
        "scope" => {
            let scopes: Vec<String> = if let Some(c) = ctx.chain {
                c.refs
                    .iter()
                    .map(|r| classify_ref_scope(r).to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            } else {
                let s = classify_ref_scope(ctx.ref_str);
                if s.is_empty() { Vec::new() } else { vec![s.to_string()] }
            };
            match_set_op(&scopes, op, rhs, |s| s.to_string())
        }
        "book" | "testament" | "section" => {
            let mut actuals = Vec::new();
            if ctx.chain.is_none() {
                if let Some((order, _, _)) = ctx.ref_coord {
                    if let Some(b) = BOOKS.get(order as usize) {
                        match f.as_str() {
                            "book" => actuals.push(b.code.to_string()),
                            "testament" => actuals.push(b.testament.to_string()),
                            _ => {
                                for sec in book_sections(b) {
                                    actuals.push(sec.to_string());
                                }
                            }
                        }
                    }
                }
            }
            if actuals.is_empty() {
                let refs: Vec<&str> = if let Some(c) = ctx.chain {
                    c.refs.iter().map(String::as_str).collect()
                } else {
                    vec![ctx.ref_str]
                };
                for r in refs {
                    if let Some(p) = parse_ref(r) {
                        if let Some(b) = lookup_book(&p.book) {
                            match f.as_str() {
                                "book" => actuals.push(b.code.to_string()),
                                "testament" => actuals.push(b.testament.to_string()),
                                _ => {
                                    for sec in book_sections(b) {
                                        actuals.push(sec.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if actuals.is_empty() {
                return matches!(op, CompareOp::Ne | CompareOp::NotIn | CompareOp::NotMatch);
            }
            if f == "book" {
                match_set_op(&actuals, op, rhs, |s| {
                    if s.ends_with('*') {
                        s.to_string()
                    } else {
                        lookup_book(s).map(|b| b.code.to_string()).unwrap_or_else(|| s.to_string())
                    }
                })
            } else {
                match_set_op(&actuals, op, rhs, |s| s.to_string())
            }
        }
        "has" => match op {
            CompareOp::In | CompareOp::NotIn => {
                let hit = match rhs {
                    RhsValue::List(vs) => vs.iter().any(|v| eval_has_value(v, ctx)),
                    RhsValue::Scalar(s) => eval_has_value(s, ctx),
                    RhsValue::Regex { .. } => false,
                };
                if op == CompareOp::NotIn { !hit } else { hit }
            }
            CompareOp::Eq | CompareOp::Ne => {
                let hit = match rhs {
                    RhsValue::Scalar(s) => eval_has_value(s, ctx),
                    _ => false,
                };
                if op == CompareOp::Ne { !hit } else { hit }
            }
            _ => false,
        },
        "strongs" => {
            if let Some(v) = ctx.verse {
                return match_set_op(&v.strongs, op, rhs, |s| s.to_ascii_uppercase());
            }
            if let Some(corpus) = ctx.corpus {
                if let Some(v) = corpus.get(ctx.ref_str) {
                    return match_set_op(&v.strongs, op, rhs, |s| s.to_ascii_uppercase());
                }
                let mut collected = Vec::new();
                for vr in expand_ref_to_verses(ctx.ref_str) {
                    if let Some(v) = corpus.get(&vr) {
                        collected.extend(v.strongs.iter().cloned());
                    }
                }
                if !collected.is_empty() {
                    return match_set_op(&collected, op, rhs, |s| s.to_ascii_uppercase());
                }
            }
            matches!(op, CompareOp::Ne | CompareOp::NotIn)
        }
        "entity" => {
            if let Some(v) = ctx.verse {
                return match_set_op(&v.entities, op, rhs, |s| s.to_string());
            }
            if let Some(corpus) = ctx.corpus {
                if let Some(v) = corpus.get(ctx.ref_str) {
                    return match_set_op(&v.entities, op, rhs, |s| s.to_string());
                }
                let mut collected = Vec::new();
                for vr in expand_ref_to_verses(ctx.ref_str) {
                    if let Some(v) = corpus.get(&vr) {
                        collected.extend(v.entities.iter().cloned());
                    }
                }
                if !collected.is_empty() {
                    return match_set_op(&collected, op, rhs, |s| s.to_string());
                }
            }
            matches!(op, CompareOp::Ne | CompareOp::NotIn)
        }
        _ => {
            let Some(blame) = ctx
                .artifact
                .map(artifact_blame)
                .or_else(|| ctx.computed_mark.map(|m| &m.blame))
                .or_else(|| ctx.chain.map(|c| &c.blame))
            else {
                return matches!(op, CompareOp::Ne | CompareOp::NotIn);
            };
            match f.as_str() {
                "by" => match_scalar_op(&blame.by, op, rhs),
                "actor" => match_scalar_op(actor_kind_str(&blame.actor_kind), op, rhs),
                "via" => match_nullable_scalar(blame.via.as_deref(), op, rhs),
                "verified" => match_nullable_scalar(blame.verified_by.as_deref(), op, rhs),
                "trusted" => {
                    let actual = if blame.status == "verified" { "true" } else { "false" };
                    match_scalar_op(actual, op, rhs)
                }
                "date" => {
                    let actual = match ctx.artifact {
                        Some(Artifact::Read { date, .. }) => date.as_str(),
                        _ => blame.date.as_deref().unwrap_or(""),
                    };
                    compare_date(actual, op, rhs)
                }
                "kind" => {
                    let actual = if ctx.chain.is_some() {
                        "chain"
                    } else if ctx.computed_mark.is_some() {
                        "mark"
                    } else {
                        match ctx.artifact {
                            Some(Artifact::Mark { .. }) => "mark",
                            Some(Artifact::Xref { .. }) => "xref",
                            Some(Artifact::Note { .. }) => "note",
                            Some(Artifact::Read { .. }) => "read",
                            None => "",
                        }
                    };
                    match_scalar_op(actual, op, rhs)
                }
                "file" => {
                    let actual = ctx
                        .chain
                        .and_then(|c| c.source_file.as_deref())
                        .or_else(|| ctx.computed_mark.and_then(|m| m.source_file.as_deref()))
                        .or_else(|| ctx.artifact.and_then(Artifact::source_file));
                    match_nullable_scalar(actual, op, rhs)
                }
                "rel" => {
                    let actual = if let Some(c) = ctx.chain {
                        Some(c.rel.as_str())
                    } else if let Some(Artifact::Xref { rel, .. }) = ctx.artifact {
                        Some(rel.as_str())
                    } else {
                        None
                    };
                    match_nullable_scalar(actual, op, rhs)
                }
                "style" => {
                    if let Some(cm) = ctx.computed_mark {
                        match_scalar_op(&cm.style, op, rhs)
                    } else if let Some(Artifact::Mark { style, .. }) = ctx.artifact {
                        match_scalar_op(style, op, rhs)
                    } else {
                        matches!(op, CompareOp::Ne | CompareOp::NotIn | CompareOp::NotMatch)
                    }
                }
                "tag" => {
                    let tags: &[String] = if let Some(cm) = ctx.computed_mark {
                        &cm.tags
                    } else {
                        match ctx.artifact {
                            Some(Artifact::Mark { tags, .. }) | Some(Artifact::Note { tags, .. }) => tags,
                            _ => &[],
                        }
                    };
                    match_set_op(tags, op, rhs, |v| {
                        if v.starts_with('#') {
                            v.to_lowercase()
                        } else {
                            format!("#{}", v.to_lowercase())
                        }
                    })
                }
                "plan" => match ctx.artifact {
                    Some(Artifact::Read { plan, .. }) => match_nullable_scalar(plan.as_deref(), op, rhs),
                    _ => match_nullable_scalar(None, op, rhs),
                },
                "tr" => match ctx.artifact {
                    Some(Artifact::Mark { tr, .. }) | Some(Artifact::Read { tr, .. }) => {
                        match_nullable_scalar(tr.as_deref(), op, rhs)
                    }
                    _ => match_nullable_scalar(None, op, rhs),
                },
                "bidirectional" => match ctx.artifact {
                    Some(Artifact::Xref { bidirectional, .. }) => {
                        match_scalar_op(if *bidirectional { "true" } else { "false" }, op, rhs)
                    }
                    _ => matches!(op, CompareOp::Ne | CompareOp::NotIn | CompareOp::NotMatch),
                },
                _ => false,
            }
        }
    }
}

fn eval_ast(ast: &WhereAst, ctx: &EvalCtx<'_>) -> bool {
    match ast {
        WhereAst::True => true,
        WhereAst::Or(l, r) => eval_ast(l, ctx) || eval_ast(r, ctx),
        WhereAst::And(l, r) => eval_ast(l, ctx) && eval_ast(r, ctx),
        WhereAst::Not(inner) => !eval_ast(inner, ctx),
        WhereAst::Cmp { field, op, rhs } => eval_cmp(field, *op, rhs, ctx),
    }
}

fn group_key_for(
    group_by: Option<&str>,
    ref_str: &str,
    blame: Option<&Blame>,
    style: Option<&str>,
    rel: Option<&str>,
    plan: Option<&str>,
    tr: Option<&str>,
    date: Option<&str>,
    first_tag: Option<&str>,
    kind: &str,
    source_file: Option<&str>,
) -> String {
    let Some(gb) = group_by else {
        return "All".to_string();
    };
    let parsed = parse_ref(ref_str);
    let book = parsed.as_ref().and_then(|p| lookup_book(&p.book));
    match gb {
        "book" => book
            .map(|b| b.name.to_string())
            .or_else(|| parsed.map(|p| p.book))
            .unwrap_or_else(|| "Other".into()),
        "chapter" => match parsed {
            Some(p) if p.chapter.is_some() => format!("{}.{}", p.book, p.chapter.unwrap()),
            _ => ref_str.to_string(),
        },
        "testament" => book.map(|b| b.testament.to_string()).unwrap_or_else(|| "Other".into()),
        "section" => book.map(|b| b.section.to_string()).unwrap_or_else(|| "Other".into()),
        "by" => blame.map(|b| b.by.clone()).unwrap_or_else(|| "unknown".into()),
        "actor" => blame
            .map(|b| actor_kind_str(&b.actor_kind).to_string())
            .unwrap_or_else(|| "unknown".into()),
        "via" => blame
            .and_then(|b| b.via.clone())
            .unwrap_or_else(|| "Direct".into()),
        "verified" => blame
            .and_then(|b| b.verified_by.clone())
            .unwrap_or_else(|| "Unverified".into()),
        "trusted" => match blame {
            Some(b) if b.status == "verified" => "Trusted".into(),
            Some(_) => "Proposed".into(),
            None => "Unknown".into(),
        },
        "style" => style.unwrap_or("none").into(),
        "rel" => rel.unwrap_or("none").into(),
        "plan" => plan.unwrap_or("Unplanned").into(),
        "tr" => tr.unwrap_or("Any").into(),
        "date" => date
            .or_else(|| blame.and_then(|b| b.date.as_deref()))
            .unwrap_or("Undated")
            .into(),
        "tag" => first_tag.unwrap_or("Untagged").into(),
        "kind" => kind.into(),
        "file" => source_file.unwrap_or("Primary").into(),
        _ => "All".into(),
    }
}

fn sort_items(items: &mut [QueryResultItem], order_by: &QueryOrderBy) {
    items.sort_by(|a, b| {
        let ord = match order_by.field.as_str() {
            "ref" => compare_canonical_ref(&a.ref_str, &b.ref_str),
            "book" => {
                let oa = parse_ref(&a.ref_str)
                    .and_then(|p| lookup_book(&p.book))
                    .map(|m| m.order)
                    .unwrap_or(999);
                let ob = parse_ref(&b.ref_str)
                    .and_then(|p| lookup_book(&p.book))
                    .map(|m| m.order)
                    .unwrap_or(999);
                oa.cmp(&ob).then_with(|| compare_canonical_ref(&a.ref_str, &b.ref_str))
            }
            "date" => {
                let da = a.date.as_deref().or_else(|| a.blame.as_ref().and_then(|x| x.date.as_deref())).unwrap_or("");
                let db = b.date.as_deref().or_else(|| b.blame.as_ref().and_then(|x| x.date.as_deref())).unwrap_or("");
                return match (da.is_empty(), db.is_empty()) {
                    (true, true) => Ordering::Equal,
                    (true, false) => Ordering::Greater, // undated always last
                    (false, true) => Ordering::Less,
                    (false, false) => {
                        let c = da.cmp(db);
                        if order_by.descending { c.reverse() } else { c }
                    }
                };
            }
            "by" => {
                let ba = a.blame.as_ref().map(|x| x.by.as_str()).unwrap_or("");
                let bb = b.blame.as_ref().map(|x| x.by.as_str()).unwrap_or("");
                ba.cmp(bb)
            }
            "via" => {
                let va = a.blame.as_ref().and_then(|x| x.via.as_deref()).unwrap_or("");
                let vb = b.blame.as_ref().and_then(|x| x.via.as_deref()).unwrap_or("");
                va.cmp(vb)
            }
            "kind" => a.kind.cmp(&b.kind),
            "line" => a.source_line.unwrap_or(usize::MAX).cmp(&b.source_line.unwrap_or(usize::MAX)),
            "title" => a.title.cmp(&b.title),
            "file" => a.source_file.as_deref().unwrap_or("").cmp(b.source_file.as_deref().unwrap_or("")),
            _ => Ordering::Equal,
        };
        if order_by.descending { ord.reverse() } else { ord }
    });
}

fn extract_required_book_order(ast: &WhereAst) -> Option<u8> {
    match ast {
        WhereAst::Cmp { field, op, rhs } => {
            if field.eq_ignore_ascii_case("ref") && matches!(*op, CompareOp::In | CompareOp::Eq) {
                if let RhsValue::Scalar(s) = rhs {
                    if !s.ends_with('*')
                        && !is_valid_section_name(s)
                        && !s.eq_ignore_ascii_case("OT")
                        && !s.eq_ignore_ascii_case("NT")
                        && !s.eq_ignore_ascii_case("DC")
                    {
                        if let Some(p) = parse_ref(s) {
                            if let Some(b) = lookup_book(&p.book) {
                                return Some(b.order as u8);
                            }
                        }
                    }
                }
            } else if field.eq_ignore_ascii_case("book") && matches!(*op, CompareOp::Eq | CompareOp::In) {
                if let RhsValue::Scalar(s) = rhs {
                    if !s.ends_with('*') {
                        if let Some(b) = lookup_book(s) {
                            return Some(b.order as u8);
                        }
                    }
                }
            }
            None
        }
        WhereAst::And(l, r) => {
            extract_required_book_order(l).or_else(|| extract_required_book_order(r))
        }
        _ => None,
    }
}

fn select_verse_candidates<'a>(ast: &WhereAst, corpus: &'a CorpusIndex) -> Option<&'a [usize]> {
    let by_strongs = extract_required_strongs_code(ast)
        .as_deref()
        .map(|code| corpus.by_strongs.get(code).map(Vec::as_slice).unwrap_or(&[]));
    let by_book = extract_required_book_order(ast)
        .map(|order| corpus.by_book.get(order as usize).map(Vec::as_slice).unwrap_or(&[]));
    match (by_strongs, by_book) {
        (Some(a), Some(b)) => Some(if a.len() <= b.len() { a } else { b }),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn extract_required_strongs_code(ast: &WhereAst) -> Option<String> {
    match ast {
        WhereAst::Cmp { field, op, rhs } => {
            if field.eq_ignore_ascii_case("strongs") && *op == CompareOp::Eq {
                if let RhsValue::Scalar(s) = rhs {
                    if !s.ends_with('*') {
                        return Some(s.to_ascii_uppercase());
                    }
                }
            }
            None
        }
        WhereAst::And(l, r) => {
            extract_required_strongs_code(l).or_else(|| extract_required_strongs_code(r))
        }
        _ => None,
    }
}

fn extract_strongs_codes_from_expr(expr: &str) -> Vec<String> {
    let bytes = expr.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i];
        if (ch == b'G' || ch == b'g' || ch == b'H' || ch == b'h')
            && (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_'))
        {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            let digits = j - (i + 1);
            if (1..=5).contains(&digits)
                && (j == bytes.len() || !(bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_'))
            {
                let code = expr[i..j].to_ascii_uppercase();
                if !out.contains(&code) {
                    out.push(code);
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn extract_rule_phrase_quote(ast: &WhereAst) -> Option<String> {
    match ast {
        WhereAst::Cmp { field, op, rhs } => {
            let f = field.to_ascii_lowercase();
            let is_text = is_text_field(&f) && *op == CompareOp::Match;
            let is_word = is_word_field(&f) && *op == CompareOp::Eq;
            if is_text || is_word {
                if let RhsValue::Scalar(s) = rhs {
                    if !s.is_empty() {
                        return Some(s.clone());
                    }
                }
            }
            None
        }
        WhereAst::And(l, r) | WhereAst::Or(l, r) => {
            extract_rule_phrase_quote(l).or_else(|| extract_rule_phrase_quote(r))
        }
        _ => None,
    }
}

fn slugify_rule_name(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        let low = ch.to_ascii_lowercase();
        if low.is_ascii_alphanumeric() {
            out.push(low);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let clean = out.trim_matches('-');
    if clean.is_empty() {
        "unnamed".to_string()
    } else {
        clean.to_string()
    }
}

/// Evaluates all `rule` blocks with `mark <style>` actions against the loaded corpus,
/// returning deterministic computed `MarkArtifact`s stamped `by rule:<slug>`.
pub fn evaluate_rules_with_corpus(
    doc: &ParsedDocument,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
) -> Vec<ComputedRuleMark> {
    let Some(corpus) = corpus else {
        return Vec::new();
    };
    if doc.rules.is_empty() || corpus.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    for rule in &doc.rules {
        let Some(ref style) = rule.style else {
            continue;
        };
        let Ok(ast) = parse_where_ast(&rule.where_expr) else {
            continue;
        };
        let rule_slug = slugify_rule_name(&rule.name);
        let strongs_mentioned = extract_strongs_codes_from_expr(&rule.where_expr);
        let rule_phrase_quote = if strongs_mentioned.is_empty() {
            extract_rule_phrase_quote(&ast)
        } else {
            None
        };
        let computed_via = rule.blame.via.clone().or_else(|| {
            matches!(rule.blame.actor_kind, ActorKind::Ai | ActorKind::Tool)
                .then(|| rule.blame.by.clone())
        });
        let blame = Blame {
            by: format!("rule:{rule_slug}"),
            actor_kind: ActorKind::Rule,
            via: computed_via,
            status: rule.blame.status,
            verified_by: rule.blame.verified_by.clone(),
            verified_date: rule.blame.verified_date.clone(),
            date: rule.blame.date.clone(),
            extra_meta: Vec::new(),
        };
        let id_prefix = match rule.source_file {
            Some(ref sf) => format!("rule:{sf}:{}:", rule.line),
            None => format!("rule:{}:", rule.line),
        };

        let candidate_indices = select_verse_candidates(&ast, corpus);
        let doc_index = DocRefIndex::build(doc, &[], false);

        let mut push_if_match = |i: usize, v: &CorpusVerse| {
            let ctx = EvalCtx {
                ref_str: &v.ref_str,
                ref_coord: corpus.verse_coords.get(i).copied().flatten(),
                from: None,
                to: None,
                verse: Some(v),
                active_tr,
                corpus: Some(corpus),
                artifact: None,
                computed_mark: None,
                extra_marks: &[],
                chain: None,
                doc,
                doc_index: Some(&doc_index),
            };
            if eval_ast(&ast, &ctx) {
                let matched_strongs: Vec<String> = if strongs_mentioned.is_empty() {
                    Vec::new()
                } else {
                    strongs_mentioned
                        .iter()
                        .filter(|c| v.strongs.iter().any(|vs| vs == *c))
                        .cloned()
                        .collect()
                };
                out.push(ComputedRuleMark {
                    id: format!("{id_prefix}{}", v.ref_str),
                    line: rule.line,
                    end_line: rule.end_line,
                    ref_str: v.ref_str.clone(),
                    style: style.clone(),
                    quote: rule_phrase_quote.clone(),
                    tags: rule.tags.clone(),
                    blame: blame.clone(),
                    source_file: rule.source_file.clone(),
                    rule_name: rule.name.clone(),
                    matched_strongs,
                });
            }
        };

        if let Some(indices) = candidate_indices {
            for &idx in indices {
                if let Some(v) = corpus.verses.get(idx) {
                    push_if_match(idx, v);
                }
            }
        } else {
            for (idx, v) in corpus.verses.iter().enumerate() {
                push_if_match(idx, v);
            }
        }
    }
    out
}

/// Deterministically evaluates `rule` blocks with `tag #...` actions against existing
/// `Note` and `Mark` artifacts in rule declaration order (corpus-free).
pub fn apply_tag_rules(doc: &ParsedDocument) -> ParsedDocument {
    apply_tag_rules_with_corpus(doc, "BSB", None)
}

/// Deterministically evaluates `rule` blocks with `tag #...` actions against existing
/// `Note` and `Mark` artifacts, optionally enriched by a loaded `CorpusIndex`
/// (enabling `strongs = ...`, `entity = ...`, and `text[TR]` predicates on notes/marks).
pub fn apply_tag_rules_with_corpus(
    doc: &ParsedDocument,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
) -> ParsedDocument {
    let has_tag_rules = doc
        .rules
        .iter()
        .any(|r| !r.apply_tags.is_empty() && r.blame.status == "verified");
    if !has_tag_rules {
        return doc.clone();
    }

    let mut current = doc.clone();
    for rule in &doc.rules {
        if rule.apply_tags.is_empty() || rule.blame.status != "verified" {
            continue;
        }
        let Ok(ast) = parse_where_ast(&rule.where_expr) else {
            continue;
        };
        let snapshot = current.clone();
        let mut next_artifacts = Vec::with_capacity(snapshot.artifacts.len());
        for a in &snapshot.artifacts {
            let mut updated = a.clone();
            match &mut updated {
                Artifact::Note { ref_str, tags, computed_tags, .. }
                | Artifact::Mark { ref_str, tags, computed_tags, .. } => {
                    let verse = corpus.and_then(|c| c.get(ref_str.as_str()));
                    let ctx = EvalCtx {
                        ref_str: ref_str.as_str(),
                        ref_coord: None,
                        from: None,
                        to: None,
                        verse,
                        active_tr,
                        corpus,
                        artifact: Some(a),
                        computed_mark: None,
                        extra_marks: &[],
                        chain: None,
                        doc: &snapshot,
                        doc_index: None,
                    };
                    if eval_ast(&ast, &ctx) {
                        for t in &rule.apply_tags {
                            if !tags.iter().any(|x| x.eq_ignore_ascii_case(t)) {
                                tags.push(t.clone());
                                computed_tags.push(t.clone());
                            }
                        }
                    }
                }
                _ => {}
            }
            next_artifacts.push(updated);
        }
        current.artifacts = next_artifacts;
    }
    current
}

pub fn evaluate_query(raw_query: &str, doc: &ParsedDocument) -> QueryResult {
    evaluate_query_with_index(raw_query, doc, "BSB", None, false)
}

pub fn evaluate_query_with_corpus(
    raw_query: &str,
    doc: &ParsedDocument,
    corpus: Option<&[CorpusVerse]>,
) -> QueryResult {
    let owned_index = corpus.map(|slice| CorpusIndex::from_verses(slice.to_vec()));
    evaluate_query_with_index(raw_query, doc, "BSB", owned_index.as_ref(), false)
}

pub fn evaluate_query_with_index(
    raw_query: &str,
    doc: &ParsedDocument,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
    include_computed_rules: bool,
) -> QueryResult {
    let active_tr = if active_tr.trim().is_empty() {
        "BSB"
    } else {
        active_tr
    };
    let owned_doc;
    let doc = if doc.rules.iter().any(|r| !r.apply_tags.is_empty()) {
        owned_doc = apply_tag_rules_with_corpus(doc, active_tr, corpus);
        &owned_doc
    } else {
        doc
    };
    let computed_marks = if include_computed_rules {
        evaluate_rules_with_corpus(doc, active_tr, corpus)
    } else {
        Vec::new()
    };

    let effective_query = match parse_top_level_query(raw_query) {
        Ok(p) => Ok(p),
        Err(orig_err) => {
            if let Some(lifted) = lift_query(raw_query) {
                parse_top_level_query(&lifted)
            } else {
                Err(orig_err)
            }
        }
    };
    let parsed = match effective_query {
        Ok(p) => p,
        Err(e) => {
            return QueryResult {
                ok: false,
                error: Some(e),
                target: "unknown".into(),
                group_by: None,
                order_by: None,
                limit: None,
                total_before_limit: 0,
                items: Vec::new(),
            };
        }
    };

    let ast = match parse_where_ast(&parsed.where_expr) {
        Ok(a) => a,
        Err(e) => {
            return QueryResult {
                ok: false,
                error: Some(e),
                target: parsed.target,
                group_by: parsed.group_by,
                order_by: parsed.order_by,
                limit: parsed.limit,
                total_before_limit: 0,
                items: Vec::new(),
            };
        }
    };

    let gb = parsed.group_by.as_deref();
    let mut items = Vec::new();

    if parsed.target == "verses" {
        let Some(corpus_idx) = corpus else {
            return QueryResult {
                ok: false,
                error: Some(
                    "Target 'verses' requires a loaded Bible corpus (use 'chapters', 'artifacts', 'notes', 'marks', 'xrefs', 'reads', or 'chains' in corpus-free CLI mode).".into(),
                ),
                target: parsed.target,
                group_by: parsed.group_by,
                order_by: parsed.order_by,
                limit: parsed.limit,
                total_before_limit: 0,
                items: Vec::new(),
            };
        };

        let candidate_indices = select_verse_candidates(&ast, corpus_idx);
        let doc_index = DocRefIndex::build(doc, &computed_marks, false);

        let mut push_verse = |i: usize, v: &CorpusVerse| {
            let ctx = EvalCtx {
                ref_str: &v.ref_str,
                ref_coord: corpus_idx.verse_coords.get(i).copied().flatten(),
                from: None,
                to: None,
                verse: Some(v),
                active_tr,
                corpus: Some(corpus_idx),
                artifact: None,
                computed_mark: None,
                extra_marks: &computed_marks,
                chain: None,
                doc,
                doc_index: Some(&doc_index),
            };
            if !eval_ast(&ast, &ctx) {
                return;
            }
            let group_key = group_key_for(gb, &v.ref_str, None, None, None, None, None, None, None, "verse", None);
            items.push(QueryResultItem {
                kind: "verse".into(),
                id: format!("v:{}", v.ref_str),
                ref_str: v.ref_str.clone(),
                to_ref: None,
                title: human_ref_label(&v.ref_str),
                snippet: v.text_for(active_tr).to_string(),
                style: None,
                rel: None,
                blame: None,
                date: None,
                group_key,
                source_line: None,
                source_file: None,
                strongs: v.strongs.clone(),
            });
        };

        if let Some(indices) = candidate_indices {
            for &idx in indices {
                if let Some(v) = corpus_idx.verses.get(idx) {
                    push_verse(idx, v);
                }
            }
        } else {
            for (idx, v) in corpus_idx.verses.iter().enumerate() {
                push_verse(idx, v);
            }
        }

        if let Some(ref ob) = parsed.order_by {
            sort_items(&mut items, ob);
        }
        let total_before_limit = items.len();
        if let Some(lim) = parsed.limit {
            items.truncate(lim);
        }
        return QueryResult {
            ok: true,
            error: None,
            target: parsed.target,
            group_by: parsed.group_by,
            order_by: parsed.order_by,
            limit: parsed.limit,
            total_before_limit,
            items,
        };
    }

    fn value_mentions_deuterocanon(val: &str) -> bool {
        let t = val.trim();
        if t.eq_ignore_ascii_case("DC")
            || t.eq_ignore_ascii_case("Deuterocanon")
            || t.eq_ignore_ascii_case("Apocrypha")
        {
            return true;
        }
        if is_valid_section_name(t)
            || t.eq_ignore_ascii_case("OT")
            || t.eq_ignore_ascii_case("NT")
        {
            return false;
        }
        if let Some(p) = parse_ref(t) {
            if let Some(b) = lookup_book(&p.book) {
                return b.testament == "DC";
            }
        }
        false
    }

    fn ast_mentions_deuterocanon(ast: &WhereAst) -> bool {
        match ast {
            WhereAst::True => false,
            WhereAst::Or(a, b) | WhereAst::And(a, b) => {
                ast_mentions_deuterocanon(a) || ast_mentions_deuterocanon(b)
            }
            WhereAst::Not(e) => ast_mentions_deuterocanon(e),
            WhereAst::Cmp { field, rhs, .. } => {
                let f = field.to_ascii_lowercase();
                if !matches!(f.as_str(), "ref" | "book" | "testament" | "section") {
                    return false;
                }
                match rhs {
                    RhsValue::Scalar(v) => value_mentions_deuterocanon(v),
                    RhsValue::List(vs) => vs.iter().any(|v| value_mentions_deuterocanon(v)),
                    RhsValue::Regex { .. } => false,
                }
            }
        }
    }

    if parsed.target == "chapters" {
        let query_mentions_dc = ast_mentions_deuterocanon(&ast);
        let doc_index = DocRefIndex::build(doc, &computed_marks, true);
        let required_book = extract_required_book_order(&ast);
        for book in BOOKS {
            if let Some(req_order) = required_book {
                if book.order as u8 != req_order {
                    continue;
                }
            }
            if book.testament == "DC" && !query_mentions_dc {
                continue;
            }
            let order = book.order as u8;
            for ch in 1..=book.chapters {
                let chap_ref = format!("{}.{}", book.code, ch);
                let ctx = EvalCtx {
                    ref_str: &chap_ref,
                    ref_coord: Some((order, ch, 0)),
                    from: None,
                    to: None,
                    verse: None,
                    active_tr,
                    corpus,
                    artifact: None,
                    computed_mark: None,
                    extra_marks: &computed_marks,
                    chain: None,
                    doc,
                    doc_index: Some(&doc_index),
                };
                if !eval_ast(&ast, &ctx) {
                    continue;
                }
                let (reads, notes, marks, xrefs, date_opt) = doc_index.chapter_totals(order, ch);
                let vv = eng_max_verse(book.code, ch).unwrap_or(0);
                let mut parts = vec![format!("{vv} vv")];
                if reads > 0 {
                    parts.push(format!("{reads} {}", if reads == 1 { "read" } else { "reads" }));
                }
                if notes > 0 {
                    parts.push(format!("{notes} {}", if notes == 1 { "note" } else { "notes" }));
                }
                if marks > 0 {
                    parts.push(format!("{marks} {}", if marks == 1 { "mark" } else { "marks" }));
                }
                if xrefs > 0 {
                    parts.push(format!("{xrefs} {}", if xrefs == 1 { "xref" } else { "xrefs" }));
                }
                if reads == 0 && notes == 0 && marks == 0 && xrefs == 0 {
                    parts.push("unread".into());
                }
                let group_key = group_key_for(gb, &chap_ref, None, None, None, None, None, date_opt.as_deref(), None, "chapter", None);
                items.push(QueryResultItem {
                    kind: "chapter".into(),
                    id: format!("ch:{chap_ref}"),
                    title: format!("{} {}", book.name, ch),
                    ref_str: chap_ref,
                    to_ref: None,
                    snippet: parts.join(" · "),
                    style: None,
                    rel: None,
                    blame: None,
                    date: date_opt,
                    group_key,
                    source_line: None,
                    source_file: None,
                    strongs: Vec::new(),
                });
            }
        }
    } else if parsed.target == "chains" {
        for c in &doc.chains {
            let first = c.refs.first().map(String::as_str).unwrap_or("");
            let ctx = EvalCtx {
                ref_str: first,
                ref_coord: None,
                from: None,
                to: None,
                verse: None,
                active_tr,
                corpus,
                artifact: None,
                computed_mark: None,
                extra_marks: &computed_marks,
                chain: Some(c),
                doc,
                doc_index: None,
            };
            if !eval_ast(&ast, &ctx) {
                continue;
            }
            let group_key = group_key_for(
                gb,
                first,
                Some(&c.blame),
                None,
                Some(&c.rel),
                None,
                None,
                c.blame.date.as_deref(),
                None,
                "chain",
                c.source_file.as_deref(),
            );
            let id = match c.source_file {
                Some(ref sf) => format!("c:{sf}:{}", c.line),
                None => format!("c:{}", c.line),
            };
            items.push(QueryResultItem {
                kind: "chain".into(),
                id,
                ref_str: first.to_string(),
                to_ref: None,
                title: c.name.clone(),
                snippet: c.refs.join(" -> "),
                style: None,
                rel: Some(c.rel.clone()),
                blame: Some(c.blame.clone()),
                date: c.blame.date.clone(),
                group_key,
                source_line: Some(c.line),
                source_file: c.source_file.clone(),
                strongs: Vec::new(),
            });
        }
    } else {
        for (idx, a) in doc.artifacts.iter().enumerate() {
            let keep = match parsed.target.as_str() {
                "marks" => matches!(a, Artifact::Mark { .. }),
                "xrefs" => matches!(a, Artifact::Xref { .. }),
                "notes" => matches!(a, Artifact::Note { .. }),
                "reads" => matches!(a, Artifact::Read { .. }),
                _ => true,
            };
            if !keep {
                continue;
            }
            let (ref_str, from, to) = match a {
                Artifact::Xref { from, to, .. } => (from.as_str(), Some(from.as_str()), Some(to.as_str())),
                Artifact::Mark { ref_str, .. }
                | Artifact::Note { ref_str, .. }
                | Artifact::Read { ref_str, .. } => (ref_str.as_str(), None, None),
            };
            let verse = corpus.and_then(|c| c.get(ref_str));
            let ctx = EvalCtx {
                ref_str,
                ref_coord: None,
                from,
                to,
                verse,
                active_tr,
                corpus,
                artifact: Some(a),
                computed_mark: None,
                extra_marks: &computed_marks,
                chain: None,
                doc,
                doc_index: None,
            };
            if !eval_ast(&ast, &ctx) {
                continue;
            }
            match a {
                Artifact::Mark { line, ref_str, style, quote, tr, tags, blame, source_file, .. } => {
                    let group_key = group_key_for(
                        gb,
                        ref_str,
                        Some(blame),
                        Some(style),
                        None,
                        None,
                        tr.as_deref(),
                        blame.date.as_deref(),
                        tags.first().map(String::as_str),
                        "mark",
                        source_file.as_deref(),
                    );
                    let v_text = corpus
                        .and_then(|c| c.first_verse_for_ref(ref_str))
                        .map(|v| v.text_for(active_tr))
                        .unwrap_or("");
                    let snippet = match quote {
                        Some(q) if !v_text.is_empty() => format!("\"{q}\" — {v_text}"),
                        Some(q) => format!("\"{q}\""),
                        None if !v_text.is_empty() => v_text.to_string(),
                        None => format!("mark {style}"),
                    };
                    items.push(QueryResultItem {
                        kind: "mark".into(),
                        id: format!("m:{line}:{idx}"),
                        ref_str: ref_str.clone(),
                        to_ref: None,
                        title: ref_str.clone(),
                        snippet,
                        style: Some(style.clone()),
                        rel: None,
                        blame: Some(blame.clone()),
                        date: blame.date.clone(),
                        group_key,
                        source_line: Some(*line),
                        source_file: source_file.clone(),
                        strongs: Vec::new(),
                    });
                }
                Artifact::Xref { line, from, to, bidirectional, rel, blame, source_file, .. } => {
                    let group_key = group_key_for(
                        gb,
                        from,
                        Some(blame),
                        None,
                        Some(rel),
                        None,
                        None,
                        blame.date.as_deref(),
                        None,
                        "xref",
                        source_file.as_deref(),
                    );
                    let target_text = corpus
                        .and_then(|c| c.first_verse_for_ref(to))
                        .map(|v| v.text_for(active_tr))
                        .unwrap_or("");
                    let snippet = if !target_text.is_empty() {
                        target_text.to_string()
                    } else {
                        format!("rel {rel}")
                    };
                    items.push(QueryResultItem {
                        kind: "xref".into(),
                        id: format!("x:{line}:{idx}"),
                        ref_str: from.clone(),
                        to_ref: Some(to.clone()),
                        title: format!("{from} {} {to}", if *bidirectional { "<->" } else { "->" }),
                        snippet,
                        style: None,
                        rel: Some(rel.clone()),
                        blame: Some(blame.clone()),
                        date: blame.date.clone(),
                        group_key,
                        source_line: Some(*line),
                        source_file: source_file.clone(),
                        strongs: Vec::new(),
                    });
                }
                Artifact::Note { line, ref_str, text, tags, blame, source_file, .. } => {
                    let group_key = group_key_for(
                        gb,
                        ref_str,
                        Some(blame),
                        None,
                        None,
                        None,
                        None,
                        blame.date.as_deref(),
                        tags.first().map(String::as_str),
                        "note",
                        source_file.as_deref(),
                    );
                    items.push(QueryResultItem {
                        kind: "note".into(),
                        id: format!("n:{line}:{idx}"),
                        ref_str: ref_str.clone(),
                        to_ref: None,
                        title: ref_str.clone(),
                        snippet: text.clone(),
                        style: None,
                        rel: None,
                        blame: Some(blame.clone()),
                        date: blame.date.clone(),
                        group_key,
                        source_line: Some(*line),
                        source_file: source_file.clone(),
                        strongs: Vec::new(),
                    });
                }
                Artifact::Read { line, ref_str, date, plan, tr, blame, source_file } => {
                    let group_key = group_key_for(
                        gb,
                        ref_str,
                        Some(blame),
                        None,
                        None,
                        plan.as_deref(),
                        tr.as_deref(),
                        Some(date),
                        None,
                        "read",
                        source_file.as_deref(),
                    );
                    items.push(QueryResultItem {
                        kind: "read".into(),
                        id: format!("r:{line}:{idx}"),
                        ref_str: ref_str.clone(),
                        to_ref: None,
                        title: ref_str.clone(),
                        snippet: match plan {
                            Some(p) => format!("Read {date} · plan \"{p}\""),
                            None => format!("Read {date}"),
                        },
                        style: None,
                        rel: None,
                        blame: Some(blame.clone()),
                        date: Some(date.clone()),
                        group_key,
                        source_line: Some(*line),
                        source_file: source_file.clone(),
                        strongs: Vec::new(),
                    });
                }
            }
        }

        if matches!(parsed.target.as_str(), "marks" | "artifacts") {
            for cm in &computed_marks {
                let verse = corpus.and_then(|c| c.get(cm.ref_str.as_str()));
                let ctx = EvalCtx {
                    ref_str: &cm.ref_str,
                    ref_coord: None,
                    from: None,
                    to: None,
                    verse,
                    active_tr,
                    corpus,
                    artifact: None,
                    computed_mark: Some(cm),
                    extra_marks: &computed_marks,
                    chain: None,
                    doc,
                    doc_index: None,
                };
                if !eval_ast(&ast, &ctx) {
                    continue;
                }
                let group_key = group_key_for(
                    gb,
                    &cm.ref_str,
                    Some(&cm.blame),
                    Some(&cm.style),
                    None,
                    None,
                    None,
                    cm.blame.date.as_deref(),
                    cm.tags.first().map(String::as_str),
                    "mark",
                    cm.source_file.as_deref(),
                );
                let v_text = verse.map(|v| v.text_for(active_tr)).unwrap_or("");
                let snippet = match cm.quote {
                    Some(ref q) if !v_text.is_empty() => format!("\"{q}\" — {v_text}"),
                    Some(ref q) => format!("\"{q}\""),
                    None if !v_text.is_empty() => v_text.to_string(),
                    None => format!("mark {}", cm.style),
                };
                items.push(QueryResultItem {
                    kind: "mark".into(),
                    id: cm.id.clone(),
                    ref_str: cm.ref_str.clone(),
                    to_ref: None,
                    title: format!("{} ({})", cm.ref_str, cm.rule_name),
                    snippet,
                    style: Some(cm.style.clone()),
                    rel: None,
                    blame: Some(cm.blame.clone()),
                    date: cm.blame.date.clone(),
                    group_key,
                    source_line: Some(cm.line),
                    source_file: cm.source_file.clone(),
                    strongs: cm.matched_strongs.clone(),
                });
            }
        }
    }

    if let Some(ref ob) = parsed.order_by {
        sort_items(&mut items, ob);
    }
    let total_before_limit = items.len();
    if let Some(lim) = parsed.limit {
        items.truncate(lim);
    }

    QueryResult {
        ok: true,
        error: None,
        target: parsed.target,
        group_by: parsed.group_by,
        order_by: parsed.order_by,
        limit: parsed.limit,
        total_before_limit,
        items,
    }
}

/// Splits a `where` expression by top-level `and` clauses outside quotes, regexes, and parens.
pub fn split_top_level_and(expr: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let bytes = expr.as_bytes();
    let mut depth = 0usize;
    let mut in_quote = false;
    let mut in_regex = false;
    let mut start = 0usize;
    let mut i = 0usize;
    let mut prev: u8 = 0;

    while i < bytes.len() {
        let ch = bytes[i];
        if in_quote {
            if ch == b'\\' {
                i += 2;
                continue;
            }
            if ch == b'"' {
                in_quote = false;
            }
            prev = ch;
            i += 1;
            continue;
        }
        if in_regex {
            if ch == b'\\' {
                i += 2;
                continue;
            }
            if ch == b'/' {
                in_regex = false;
            }
            prev = ch;
            i += 1;
            continue;
        }
        if ch == b'"' {
            in_quote = true;
            prev = ch;
            i += 1;
            continue;
        }
        if ch == b'/'
            && matches!(prev, 0 | b' ' | b'\t' | b'~' | b'(' | b'!')
            && bytes[i + 1..].contains(&b'/')
        {
            in_regex = true;
            prev = ch;
            i += 1;
            continue;
        }
        if ch == b'(' {
            depth += 1;
            prev = ch;
            i += 1;
            continue;
        }
        if ch == b')' {
            depth = depth.saturating_sub(1);
            prev = ch;
            i += 1;
            continue;
        }
        if depth == 0 && i > 0 && bytes[i - 1].is_ascii_whitespace() {
            if let Some(consumed) = match_keyword_ci(&expr[i..], "and") {
                let seg = expr[start..i].trim();
                if !seg.is_empty() {
                    parts.push(seg.to_string());
                }
                i += consumed;
                start = i;
                prev = b' ';
                continue;
            }
        }
        prev = ch;
        i += 1;
    }
    let tail = expr[start..].trim();
    if !tail.is_empty() {
        parts.push(tail.to_string());
    }
    parts
}

/// Parses a structured or targetless Part II query into its canonical UI parts
/// (`target`, `whereExpr`, top-level `clauses`, `groupBy`, `orderBy`, `limit`) as JSON.
pub fn parse_query_parts_json(raw_query: &str) -> String {
    let trimmed = raw_query.trim();
    let top = match parse_top_level_query(trimmed) {
        Ok(p) => Ok(p),
        Err(e) => {
            if let Some(lifted) = lift_query(trimmed) {
                parse_top_level_query(&lifted)
            } else {
                Err(e)
            }
        }
    };
    let Ok(parsed) = top else {
        return r#"{"ok":false,"isStructured":false,"target":"verses","whereExpr":"","clauses":[],"groupBy":null,"orderBy":null,"limit":null}"#.to_string();
    };
    let clauses = if parsed.where_expr.is_empty() {
        Vec::new()
    } else {
        split_top_level_and(&parsed.where_expr)
    };
    let mut out = String::with_capacity(256);
    out.push_str("{\"ok\":true,\"isStructured\":true,\"target\":");
    push_json_escaped(&mut out, &parsed.target);
    out.push_str(",\"whereExpr\":");
    push_json_escaped(&mut out, &parsed.where_expr);
    out.push_str(",\"clauses\":");
    push_json_str_array(&mut out, &clauses);
    out.push_str(",\"groupBy\":");
    push_json_opt_str(&mut out, parsed.group_by.as_deref());
    out.push_str(",\"orderBy\":");
    match parsed.order_by {
        Some(ref ob) => {
            out.push_str("{\"field\":");
            push_json_escaped(&mut out, &ob.field);
            out.push_str(",\"direction\":");
            push_json_escaped(&mut out, if ob.descending { "desc" } else { "asc" });
            out.push('}');
        }
        None => out.push_str("null"),
    }
    out.push_str(",\"limit\":");
    match parsed.limit {
        Some(n) => push_json_usize(&mut out, n),
        None => out.push_str("null"),
    }
    out.push('}');
    out
}

// ---------- Zero-dependency JSON formatting ----------

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    push_json_escaped(&mut out, s);
    out
}

fn json_opt_str(v: Option<&str>) -> String {
    match v {
        Some(s) => json_escape(s),
        None => "null".into(),
    }
}

impl QueryResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.items.len() * 256 + 256);
        out.push_str("{\n");
        out.push_str(&format!("  \"ok\": {},\n", self.ok));
        if let Some(ref err) = self.error {
            out.push_str(&format!("  \"error\": {},\n", json_escape(err)));
        }
        out.push_str(&format!("  \"target\": {},\n", json_escape(&self.target)));
        out.push_str(&format!("  \"groupBy\": {},\n", json_opt_str(self.group_by.as_deref())));
        match &self.order_by {
            Some(ob) => out.push_str(&format!(
                "  \"orderBy\": {{ \"field\": {}, \"direction\": {} }},\n",
                json_escape(&ob.field),
                json_escape(if ob.descending { "desc" } else { "asc" })
            )),
            None => out.push_str("  \"orderBy\": null,\n"),
        }
        match self.limit {
            Some(n) => out.push_str(&format!("  \"limit\": {n},\n")),
            None => out.push_str("  \"limit\": null,\n"),
        }
        out.push_str(&format!("  \"total\": {},\n", self.total_before_limit));
        out.push_str(&format!("  \"totalBeforeLimit\": {},\n", self.total_before_limit));
        out.push_str(&format!("  \"count\": {},\n", self.items.len()));
        out.push_str("  \"items\": [");
        if !self.items.is_empty() {
            out.push('\n');
            for (idx, it) in self.items.iter().enumerate() {
                out.push_str("    {\n");
                out.push_str(&format!("      \"id\": {},\n", json_escape(&it.id)));
                out.push_str(&format!("      \"kind\": {},\n", json_escape(&it.kind)));
                out.push_str(&format!("      \"ref\": {},\n", json_escape(&it.ref_str)));
                if let Some(ref to) = it.to_ref {
                    out.push_str(&format!("      \"toRef\": {},\n", json_escape(to)));
                }
                out.push_str(&format!("      \"title\": {},\n", json_escape(&it.title)));
                out.push_str(&format!("      \"snippet\": {},\n", json_escape(&it.snippet)));
                if let Some(ref st) = it.style {
                    out.push_str(&format!("      \"style\": {},\n", json_escape(st)));
                }
                if let Some(ref rel) = it.rel {
                    out.push_str(&format!("      \"rel\": {},\n", json_escape(rel)));
                }
                if let Some(ref dt) = it.date {
                    out.push_str(&format!("      \"date\": {},\n", json_escape(dt)));
                }
                if !it.strongs.is_empty() {
                    out.push_str("      \"strongs\": ");
                    push_json_str_array(&mut out, &it.strongs);
                    out.push_str(",\n");
                }
                if let Some(ref b) = it.blame {
                    out.push_str("      \"blame\": ");
                    push_json_blame_pub(&mut out, b);
                    out.push_str(",\n");
                }
                out.push_str(&format!("      \"groupKey\": {},\n", json_escape(&it.group_key)));
                if let Some(ref f) = it.source_file {
                    out.push_str(&format!("      \"file\": {},\n", json_escape(f)));
                    out.push_str(&format!("      \"sourceFile\": {},\n", json_escape(f)));
                }
                match it.source_line {
                    Some(ln) => {
                        out.push_str(&format!("      \"sourceLine\": {ln},\n"));
                        out.push_str(&format!("      \"line\": {ln}\n"));
                    }
                    None => out.push_str("      \"line\": null\n"),
                }
                out.push_str(if idx + 1 < self.items.len() { "    },\n" } else { "    }\n" });
            }
            out.push_str("  ");
        }
        out.push_str("]\n}");
        out
    }
}
