//! Strict `where`-expression AST, validator, and bounded NFA regex matcher.
//!
//! Kept in the Part I core module graph so `parse_document` enforces identical `E016`
//! `rule` diagnostics whether `interleaf-core` is built with `default-features = false`
//! or with `query` / `full` enabled (strictly additive Cargo features).

use crate::refs::{is_valid_section_name, lookup_book, parse_ref};

const REF_FIELDS: &[&str] = &["ref", "from", "to", "links"];
const RANGE_FIELDS: &[&str] = &["date", "ref", "from", "to"];
pub(crate) const KNOWN_SCALAR_FIELDS: &[&str] = &[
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
pub(crate) const HAS_VALUES: &[&str] = &[
    "any",
    "artifact",
    "mark",
    "highlight",
    "note",
    "draft",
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
pub(crate) const STYLE_VALUES: &[&str] = &["gold", "blue", "green", "pink", "purple", "orange", "underline", "none"];
pub(crate) const REL_VALUES: &[&str] = &["quotes", "alludes", "fulfills", "parallel", "contrasts", "see", "none"];
pub(crate) const KIND_VALUES: &[&str] = &["mark", "note", "xref", "read", "chain", "draft"];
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

pub(crate) fn is_text_field(field: &str) -> bool {
    is_tr_qualified_field(field, "text")
}

pub(crate) fn is_word_field(field: &str) -> bool {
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

pub(crate) fn rhs_scalar_values(rhs: &RhsValue) -> Vec<&str> {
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
            "Unknown query field '{field}'. Valid fields: ref, from, to, links, scope, book, testament, section, by, actor, via, verified, trusted, style, tag, rel, plan, tr, date, kind, file, has, bidirectional, text, text[<TR>], word, word[<TR>], strongs, entity."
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

