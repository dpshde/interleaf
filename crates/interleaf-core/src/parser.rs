use crate::refs::parse_ref;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActorKind {
    Human,
    Source,
    Ai,
    Group,
    Rule,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Blame {
    pub by: String,
    pub actor_kind: ActorKind,
    pub status: &'static str, // "verified" | "proposed"
    pub verified_by: Option<String>,
    pub verified_date: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Artifact {
    Mark {
        line: usize,
        ref_str: String,
        style: String,
        quote: Option<String>,
        tags: Vec<String>,
        blame: Blame,
    },
    Xref {
        line: usize,
        from: String,
        to: String,
        bidirectional: bool,
        rel: String,
        blame: Blame,
    },
    Note {
        line: usize,
        end_line: usize,
        ref_str: String,
        text: String,
        tags: Vec<String>,
        blame: Blame,
    },
    Read {
        line: usize,
        ref_str: String,
        date: String,
        plan: Option<String>,
        blame: Blame,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainDef {
    pub name: String,
    pub line: usize,
    pub refs: Vec<String>,
    pub rel: String,
    pub blame: Blame,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleDef {
    pub name: String,
    pub line: usize,
    pub where_expr: String,
    pub style: String,
    pub blame: Blame,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub line: usize,
    pub severity: &'static str, // "error" | "warning"
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Default)]
pub struct DocHeader {
    pub title: Option<String>,
    pub v11n: String,
    pub translation: String,
    pub by: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub header: DocHeader,
    pub artifacts: Vec<Artifact>,
    pub chains: Vec<ChainDef>,
    pub rules: Vec<RuleDef>,
    pub diagnostics: Vec<Diagnostic>,
}

const STYLES: &[&str] = &["gold", "blue", "green", "pink", "purple", "orange", "underline"];
const RELS: &[&str] = &["quotes", "alludes", "fulfills", "parallel", "contrasts", "see"];

pub fn parse_actor(raw: &str) -> Option<(ActorKind, &str)> {
    let (prefix, id) = raw.trim().split_once(':')?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return None;
    }
    let kind = match prefix {
        "human" => ActorKind::Human,
        "source" => ActorKind::Source,
        "ai" => ActorKind::Ai,
        "group" => ActorKind::Group,
        "rule" => ActorKind::Rule,
        _ => return None,
    };
    Some((kind, id))
}

#[derive(Default)]
struct Meta {
    by: Option<String>,
    deprecated_status: Option<String>,
    verified_by: Option<String>,
    verified_date: Option<String>,
    rel: Option<String>,
    date: Option<String>,
    plan: Option<String>,
    invalid: Vec<String>,
}

fn split_meta_parts(raw: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut in_quote = false;
    let mut prev = ' ';
    let mut start = 0;
    for (i, ch) in raw.char_indices() {
        if ch == '"' && prev != '\\' {
            in_quote = !in_quote;
        } else if ch == ',' && !in_quote {
            let seg = raw[start..i].trim();
            if !seg.is_empty() {
                parts.push(seg);
            }
            start = i + 1;
        }
        prev = ch;
    }
    let tail = raw[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

fn is_iso_date(raw: &str) -> bool {
    let b = raw.trim().as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let Ok(mo) = raw[5..7].parse::<u8>() else { return false };
    let Ok(dy) = raw[8..10].parse::<u8>() else { return false };
    b[0..4].iter().all(u8::is_ascii_digit) && (1..=12).contains(&mo) && (1..=31).contains(&dy)
}

/// Strictly parses trailing `[...]` ONLY when brackets are outside quotes (catches `]` inside `"..."`!)
fn split_trailing_bracket(line: &str) -> (&str, Option<Meta>, Option<&'static str>) {
    let trimmed = line.trim_end();
    if !trimmed.ends_with(']') {
        return (trimmed.trim(), None, None);
    }
    // Scan left-to-right tracking string quotes to find the real matching `[` outside quotes
    let mut in_quote = false;
    let mut escaped = false;
    let mut open_idx = None;
    for (i, ch) in trimmed.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quote {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quote = !in_quote;
            continue;
        }
        if !in_quote && ch == '[' {
            open_idx = Some(i);
        }
    }
    if in_quote {
        return (trimmed.trim(), None, Some("unterminated quote before ']'"));
    }
    let Some(start) = open_idx else {
        return (trimmed.trim(), None, Some("unmatched ']'"));
    };
    let inside = &trimmed[start + 1..trimmed.len() - 1];
    let mut meta = Meta::default();
    for part in split_meta_parts(inside) {
        if let Some(rest) = part.strip_prefix("plan ") {
            if let Some((plan_name, rem)) = parse_quoted_prefix(rest.trim()) {
                if rem.is_empty() {
                    meta.plan = Some(plan_name);
                    continue;
                }
            }
        }
        let toks: Vec<&str> = part.split_whitespace().collect();
        match toks.as_slice() {
            ["by", val] => meta.by = Some((*val).to_string()),
            ["status", val] => meta.deprecated_status = Some((*val).to_string()),
            ["verified", who] => meta.verified_by = Some((*who).to_string()),
            ["verified", who, dt] => {
                meta.verified_by = Some((*who).to_string());
                meta.verified_date = Some((*dt).to_string());
            }
            ["rel", val] => {
                if RELS.contains(val) {
                    meta.rel = Some((*val).to_string());
                } else {
                    meta.invalid.push(format!("unknown rel '{val}'"));
                }
            }
            ["date", dt] => meta.date = Some((*dt).to_string()),
            _ => meta.invalid.push(part.to_string()),
        }
    }
    (trimmed[..start].trim(), Some(meta), None)
}

fn strip_comment(line: &str) -> &str {
    let mut in_quote = false;
    let mut in_regex = false;
    let mut prev = ' ';
    for (i, ch) in line.char_indices() {
        if ch == '"' && !in_regex && prev != '\\' {
            in_quote = !in_quote;
        } else if ch == '/' && !in_quote && prev != '\\' {
            in_regex = !in_regex;
        } else if ch == '#' && !in_quote && !in_regex {
            let next = line[i + 1..].chars().next();
            if (i == 0 || prev.is_whitespace()) && matches!(next, None | Some(' ') | Some('\t') | Some('#')) {
                return &line[..i];
            }
        }
        prev = ch;
    }
    line
}

fn parse_tags_strict(raw: &str, line: usize, diags: &mut Vec<Diagnostic>) -> Vec<String> {
    let mut tags = Vec::new();
    for tok in raw.split_whitespace() {
        let valid_tag = tok.starts_with('#')
            && tok.len() >= 2
            && tok.as_bytes()[1].is_ascii_alphabetic()
            && tok[2..].chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if valid_tag {
            tags.push(tok.to_string());
        } else {
            diags.push(Diagnostic {
                line,
                severity: "error",
                code: "E018",
                message: format!("Unrecognized trailing token '{tok}'. Only #tags or [...] metadata are allowed here."),
            });
        }
    }
    tags
}

fn parse_quoted_prefix(s: &str) -> Option<(String, &str)> {
    if !s.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut escaped = false;
    for (i, ch) in s[1..].char_indices() {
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
            return Some((out, s[i + 2..].trim()));
        }
        out.push(ch);
    }
    None
}

fn resolve_blame(header: &DocHeader, meta: Option<&Meta>, line: usize, diags: &mut Vec<Diagnostic>) -> Blame {
    let raw_by = meta
        .and_then(|m| m.by.as_deref())
        .or(header.by.as_deref())
        .unwrap_or("human:unknown")
        .to_string();

    let actor_kind = match parse_actor(&raw_by) {
        Some((k, _)) => k,
        None => {
            if meta.and_then(|m| m.by.as_ref()).is_some() {
                diags.push(Diagnostic {
                    line,
                    severity: "error",
                    code: "E002",
                    message: format!("Invalid actor '{raw_by}'"),
                });
            }
            ActorKind::Human
        }
    };

    let verified_by = meta.and_then(|m| m.verified_by.clone());
    let verified_date = meta.and_then(|m| m.verified_date.clone());

    if let Some(ref vb) = verified_by {
        if !matches!(parse_actor(vb), Some((ActorKind::Human, _))) {
            diags.push(Diagnostic {
                line,
                severity: "error",
                code: "E005",
                message: format!("Only human:<id> can verify (got '{vb}')"),
            });
        }
    }

    if let Some(st) = meta.and_then(|m| m.deprecated_status.as_deref()) {
        if actor_kind == ActorKind::Ai && st == "verified" && verified_by.is_none() {
            diags.push(Diagnostic {
                line,
                severity: "error",
                code: "E003",
                message: format!("AI actor '{raw_by}' cannot claim 'status verified'"),
            });
        } else {
            diags.push(Diagnostic {
                line,
                severity: "warning",
                code: "W005",
                message: format!("Redundant 'status {st}'"),
            });
        }
    }

    let status = if actor_kind == ActorKind::Ai && verified_by.is_none() {
        "proposed"
    } else {
        "verified"
    };

    Blame {
        by: raw_by,
        actor_kind,
        status,
        verified_by,
        verified_date,
        date: meta.and_then(|m| m.date.clone()).or_else(|| header.date.clone()),
    }
}

/// Recursive-descent validator for `where` expressions (checks exact precedence & syntax)
pub fn validate_where_expr(expr: &str) -> Result<(), String> {
    #[derive(Debug, PartialEq)]
    enum Tok {
        LParen,
        RParen,
        And,
        Or,
        Not,
        Op,
        Val,
    }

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
                toks.push(Tok::LParen);
                i += 1;
            }
            ')' => {
                toks.push(Tok::RParen);
                i += 1;
            }
            '=' | '~' => {
                toks.push(Tok::Op);
                i += 1;
            }
            '!' if i + 1 < chars.len() && chars[i + 1] == '=' => {
                toks.push(Tok::Op);
                i += 2;
            }
            '"' => {
                i += 1;
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\\' {
                        i += 2;
                        continue;
                    }
                    if chars[i] == '"' {
                        closed = true;
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return Err("Unterminated string literal in where expression".into());
                }
                toks.push(Tok::Val);
            }
            '/' => {
                i += 1;
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\\' {
                        i += 2;
                        continue;
                    }
                    if chars[i] == '/' {
                        closed = true;
                        i += 1;
                        while i < chars.len() && matches!(chars[i], 'g' | 'i' | 'm' | 's' | 'u' | 'y') {
                            i += 1;
                        }
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    return Err("Unterminated regex literal in where expression".into());
                }
                toks.push(Tok::Val);
            }
            _ => {
                let start = i;
                while i < chars.len() && !chars[i].is_whitespace() && !matches!(chars[i], '(' | ')' | '=' | '~' | '!') {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                match word.to_ascii_lowercase().as_str() {
                    "and" => toks.push(Tok::And),
                    "or" => toks.push(Tok::Or),
                    "not" => toks.push(Tok::Not),
                    "in" => toks.push(Tok::Op),
                    _ => toks.push(Tok::Val),
                }
            }
        }
    }

    fn parse_or(t: &[Tok], p: &mut usize) -> Result<(), String> {
        parse_and(t, p)?;
        while t.get(*p) == Some(&Tok::Or) {
            *p += 1;
            parse_and(t, p)?;
        }
        Ok(())
    }
    fn parse_and(t: &[Tok], p: &mut usize) -> Result<(), String> {
        parse_unary(t, p)?;
        while t.get(*p) == Some(&Tok::And) {
            *p += 1;
            parse_unary(t, p)?;
        }
        Ok(())
    }
    fn parse_unary(t: &[Tok], p: &mut usize) -> Result<(), String> {
        if t.get(*p) == Some(&Tok::Not) {
            *p += 1;
            return parse_unary(t, p);
        }
        if t.get(*p) == Some(&Tok::LParen) {
            *p += 1;
            parse_or(t, p)?;
            if t.get(*p) != Some(&Tok::RParen) {
                return Err("Missing closing ')'".into());
            }
            *p += 1;
            return Ok(());
        }
        if t.get(*p) != Some(&Tok::Val) {
            return Err("Expected field identifier".into());
        }
        *p += 1;
        if t.get(*p) != Some(&Tok::Op) {
            return Err("Expected operator (=, !=, in, ~)".into());
        }
        *p += 1;
        if t.get(*p) != Some(&Tok::Val) {
            return Err("Expected comparison value".into());
        }
        *p += 1;
        Ok(())
    }

    if toks.is_empty() {
        return Err("Empty where expression".into());
    }
    let mut pos = 0;
    parse_or(&toks, &mut pos)?;
    if pos < toks.len() {
        return Err(format!("Unexpected trailing tokens at position {pos}"));
    }
    Ok(())
}

pub fn parse_document(source: &str) -> ParsedDocument {
    let mut header = DocHeader {
        title: None,
        v11n: "eng".into(),
        translation: "BSB".into(),
        by: None,
        date: None,
    };
    let mut artifacts = Vec::new();
    let mut chains = Vec::new();
    let mut rules = Vec::new();
    let mut diags = Vec::new();

    enum Block {
        Ref(String),
        Chain { name: String, line: usize, rel: String, blame: Blame, refs: Vec<String> },
        Rule { name: String, line: usize, blame: Blame, where_expr: String, style: Option<String> },
    }
    struct OpenNote {
        ref_str: String,
        line: usize,
        end_line: usize,
        indent: usize,
        tags: Vec<String>,
        blame: Blame,
        lines: Vec<String>,
    }

    let mut block: Option<Block> = None;
    let mut open_note: Option<OpenNote> = None;

    let flush_note = |open: &mut Option<OpenNote>, arts: &mut Vec<Artifact>, ds: &mut Vec<Diagnostic>| {
        if let Some(n) = open.take() {
            if n.lines.is_empty() {
                ds.push(Diagnostic { line: n.line, severity: "warning", code: "W006", message: "Empty note: block".into() });
            } else {
                arts.push(Artifact::Note {
                    line: n.line,
                    end_line: n.end_line,
                    ref_str: n.ref_str,
                    text: n.lines.join("\n"),
                    tags: n.tags,
                    blame: n.blame,
                });
            }
        }
    };

    let flush_block = |blk: &mut Option<Block>,
                       open: &mut Option<OpenNote>,
                       arts: &mut Vec<Artifact>,
                       chs: &mut Vec<ChainDef>,
                       rls: &mut Vec<RuleDef>,
                       ds: &mut Vec<Diagnostic>| {
        flush_note(open, arts, ds);
        if let Some(b) = blk.take() {
            match b {
                Block::Ref(_) => {}
                Block::Chain { name, line, rel, blame, refs } => {
                    if refs.len() < 2 {
                        ds.push(Diagnostic { line, severity: "warning", code: "W001", message: "Chain needs >= 2 refs".into() });
                    } else {
                        for pair in refs.windows(2) {
                            arts.push(Artifact::Xref {
                                line,
                                from: pair[0].clone(),
                                to: pair[1].clone(),
                                bidirectional: false,
                                rel: rel.clone(),
                                blame: blame.clone(),
                            });
                        }
                        chs.push(ChainDef { name, line, refs, rel, blame });
                    }
                }
                Block::Rule { name, line, blame, where_expr, style } => {
                    if where_expr.is_empty() || style.is_none() {
                        ds.push(Diagnostic { line, severity: "error", code: "E006", message: "Rule requires where + mark".into() });
                    } else {
                        if let Err(e) = validate_where_expr(&where_expr) {
                            ds.push(Diagnostic { line, severity: "error", code: "E016", message: format!("Invalid where: {e}") });
                        }
                        rls.push(RuleDef { name, line, where_expr, style: style.unwrap(), blame });
                    }
                }
            }
        }
    };

    let all_lines: Vec<&str> = source.lines().collect();
    for (idx, raw_line) in all_lines.iter().enumerate() {
        let line_num = idx + 1;
        let indent = raw_line.len() - raw_line.trim_start().len();

        if let Some(ref mut n) = open_note {
            if raw_line.trim().is_empty() {
                let mut next_indent = 0usize;
                for later in &all_lines[idx + 1..] {
                    if !later.trim().is_empty() {
                        next_indent = later.len() - later.trim_start().len();
                        break;
                    }
                }
                if next_indent > n.indent {
                    n.lines.push(String::new());
                    n.end_line = line_num;
                    continue;
                }
                flush_note(&mut open_note, &mut artifacts, &mut diags);
                continue;
            }
            if indent > n.indent {
                n.lines.push(raw_line.trim().to_string());
                n.end_line = line_num;
                continue;
            }
            flush_note(&mut open_note, &mut artifacts, &mut diags);
        }

        let clean = strip_comment(raw_line).trim_end();
        if clean.trim().is_empty() {
            continue;
        }
        let trimmed = clean.trim();

        if indent == 0 {
            flush_block(&mut block, &mut open_note, &mut artifacts, &mut chains, &mut rules, &mut diags);

            if let Some(rest) = trimmed.strip_prefix("title ") {
                if let Some((t, tail)) = parse_quoted_prefix(rest.trim()) {
                    if tail.is_empty() {
                        header.title = Some(t);
                        continue;
                    }
                }
            } else if let Some(rest) = trimmed.strip_prefix("v11n ") {
                let v = rest.trim();
                if matches!(v, "eng" | "org" | "lxx") {
                    header.v11n = v.into();
                } else {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E007", message: format!("Unknown v11n '{v}'") });
                }
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("translation ") {
                header.translation = rest.trim().to_ascii_uppercase();
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("by ") {
                let actor = rest.trim();
                header.by = Some(actor.into());
                if parse_actor(actor).is_none() {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E002", message: format!("Invalid header actor '{actor}'") });
                }
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("status ") {
                let st = rest.trim();
                let is_ai = header.by.as_deref().and_then(parse_actor).is_some_and(|(k, _)| k == ActorKind::Ai);
                if is_ai && st == "verified" {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E003", message: "AI header cannot set status verified".into() });
                } else {
                    diags.push(Diagnostic { line: line_num, severity: "warning", code: "W005", message: format!("Redundant status '{st}'") });
                }
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("date ") {
                header.date = Some(rest.trim().into());
                continue;
            } else if let Some(raw_ref) = trimmed.strip_prefix('@') {
                match parse_ref(raw_ref) {
                    Some(p) => {
                        if p.canonical != raw_ref.trim() {
                            diags.push(Diagnostic { line: line_num, severity: "warning", code: "W003", message: format!("Non-canonical ref '@{raw_ref}'") });
                        }
                        block = Some(Block::Ref(p.canonical));
                    }
                    None => diags.push(Diagnostic { line: line_num, severity: "error", code: "E004", message: format!("Invalid ref '@{raw_ref}'") }),
                }
                continue;
            } else if let Some(rest) = trimmed.strip_prefix("chain ") {
                let (body, meta, err) = split_trailing_bracket(rest);
                if let Some(e) = err {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E017", message: e.into() });
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let rel = meta.as_ref().and_then(|m| m.rel.clone()).unwrap_or_else(|| "see".into());
                    let blame = resolve_blame(&header, meta.as_ref(), line_num, &mut diags);
                    block = Some(Block::Chain { name, line: line_num, rel, blame, refs: Vec::new() });
                    continue;
                }
            } else if let Some(rest) = trimmed.strip_prefix("rule ") {
                let (body, meta, err) = split_trailing_bracket(rest);
                if let Some(e) = err {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E017", message: e.into() });
                }
                if let Some((name, _)) = parse_quoted_prefix(body) {
                    let blame = resolve_blame(&header, meta.as_ref(), line_num, &mut diags);
                    block = Some(Block::Rule { name, line: line_num, blame, where_expr: String::new(), style: None });
                    continue;
                }
            }

            diags.push(Diagnostic { line: line_num, severity: "error", code: "E009", message: format!("Unexpected top-level '{trimmed}'") });
            continue;
        }

        // Indented body
        match block {
            None => diags.push(Diagnostic { line: line_num, severity: "error", code: "E010", message: "Indented outside block".into() }),
            Some(Block::Chain { ref mut refs, .. }) => {
                for seg in trimmed.split("->") {
                    match parse_ref(seg) {
                        Some(p) => refs.push(p.canonical),
                        None => diags.push(Diagnostic { line: line_num, severity: "error", code: "E004", message: format!("Invalid chain ref '{seg}'") }),
                    }
                }
            }
            Some(Block::Rule { ref mut where_expr, ref mut style, .. }) => {
                if let Some(w) = trimmed.strip_prefix("where ") {
                    *where_expr = w.trim().to_string();
                } else if let Some(m) = trimmed.strip_prefix("mark ") {
                    let st = m.split_whitespace().next().unwrap_or("");
                    if STYLES.contains(&st) {
                        *style = Some(st.to_string());
                    } else {
                        diags.push(Diagnostic { line: line_num, severity: "error", code: "E011", message: format!("Unknown style '{st}'") });
                    }
                } else {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E012", message: "Expected where or mark in rule".into() });
                }
            }
            Some(Block::Ref(ref anchor)) => {
                let (body, meta, err) = split_trailing_bracket(trimmed);
                if let Some(e) = err {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E017", message: e.into() });
                    continue;
                }
                let blame = resolve_blame(&header, meta.as_ref(), line_num, &mut diags);

                if let Some(rest) = body.strip_prefix("mark ") {
                    let rest = rest.trim();
                    let (st, after_style) = match rest.find(char::is_whitespace) {
                        Some(i) => (&rest[..i], rest[i..].trim()),
                        None => (rest, ""),
                    };
                    if !STYLES.contains(&st) {
                        diags.push(Diagnostic { line: line_num, severity: "error", code: "E011", message: format!("Unknown mark style '{st}'") });
                        continue;
                    }
                    let (quote, tag_str) = if after_style.starts_with('"') {
                        match parse_quoted_prefix(after_style) {
                            Some((q, rem)) => (Some(q), rem),
                            None => {
                                diags.push(Diagnostic { line: line_num, severity: "error", code: "E017", message: "Unterminated quote in mark".into() });
                                continue;
                            }
                        }
                    } else {
                        (None, after_style)
                    };
                    let tags = parse_tags_strict(tag_str, line_num, &mut diags);
                    artifacts.push(Artifact::Mark { line: line_num, ref_str: anchor.clone(), style: st.into(), quote, tags, blame });
                } else if let Some(rest) = body.strip_prefix("xref ") {
                    let rest = rest.trim();
                    let (bidir, targets) = if let Some(t) = rest.strip_prefix("<->") {
                        (true, t.trim())
                    } else if let Some(t) = rest.strip_prefix("->") {
                        (false, t.trim())
                    } else {
                        diags.push(Diagnostic { line: line_num, severity: "error", code: "E013", message: "Expected -> or <-> in xref".into() });
                        continue;
                    };
                    let rel = meta.as_ref().and_then(|m| m.rel.clone()).unwrap_or_else(|| "see".into());
                    for t in targets.split(',') {
                        match parse_ref(t) {
                            Some(p) => artifacts.push(Artifact::Xref {
                                line: line_num,
                                from: anchor.clone(),
                                to: p.canonical,
                                bidirectional: bidir,
                                rel: rel.clone(),
                                blame: blame.clone(),
                            }),
                            None => diags.push(Diagnostic { line: line_num, severity: "error", code: "E004", message: format!("Invalid xref target '{t}'") }),
                        }
                    }
                } else if body == "note:" || body.starts_with("note: ") {
                    let tags = parse_tags_strict(&body[5..], line_num, &mut diags);
                    open_note = Some(OpenNote {
                        ref_str: anchor.clone(),
                        line: line_num,
                        end_line: line_num,
                        indent,
                        tags,
                        blame,
                        lines: Vec::new(),
                    });
                } else if let Some(rest) = body.strip_prefix("note ") {
                    match parse_quoted_prefix(rest.trim()) {
                        Some((text, tag_str)) => {
                            let tags = parse_tags_strict(tag_str, line_num, &mut diags);
                            artifacts.push(Artifact::Note {
                                line: line_num,
                                end_line: line_num,
                                ref_str: anchor.clone(),
                                text,
                                tags,
                                blame,
                            });
                        }
                        None => diags.push(Diagnostic { line: line_num, severity: "error", code: "E014", message: "Malformed note string".into() }),
                    }
                } else if let Some(rest) = body.strip_prefix("read ") {
                    let dates: Vec<&str> = rest.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
                    if dates.is_empty() {
                        diags.push(Diagnostic { line: line_num, severity: "error", code: "E019", message: "Expected ISO date after 'read'".into() });
                        continue;
                    }
                    let plan = meta.as_ref().and_then(|m| m.plan.clone());
                    for dt in dates {
                        if !is_iso_date(dt) {
                            diags.push(Diagnostic { line: line_num, severity: "error", code: "E019", message: format!("Invalid read date '{dt}'") });
                        } else {
                            let mut rb = blame.clone();
                            rb.date = Some(dt.to_string());
                            artifacts.push(Artifact::Read {
                                line: line_num,
                                ref_str: anchor.clone(),
                                date: dt.to_string(),
                                plan: plan.clone(),
                                blame: rb,
                            });
                        }
                    }
                } else {
                    diags.push(Diagnostic { line: line_num, severity: "error", code: "E015", message: format!("Unknown statement '{body}'") });
                }
            }
        }
    }

    flush_block(&mut block, &mut open_note, &mut artifacts, &mut chains, &mut rules, &mut diags);

    if header.by.is_none() {
        diags.insert(0, Diagnostic { line: 1, severity: "error", code: "E001", message: "Missing top-level 'by <actor>' header".into() });
    }

    ParsedDocument { header, artifacts, chains, rules, diagnostics: diags }
}

fn format_meta(meta: &Meta) -> String {
    let mut parts = Vec::new();
    if let Some(ref r) = meta.rel {
        parts.push(format!("rel {r}"));
    }
    if let Some(ref p) = meta.plan {
        parts.push(format!("plan \"{p}\""));
    }
    if let Some(ref b) = meta.by {
        parts.push(format!("by {b}"));
    }
    if let Some(ref v) = meta.verified_by {
        match meta.verified_date {
            Some(ref d) => parts.push(format!("verified {v} {d}")),
            None => parts.push(format!("verified {v}")),
        }
    }
    if let Some(ref d) = meta.date {
        parts.push(format!("date {d}"));
    }
    parts.join(", ")
}

/// Canonical, idempotent `.leaf` formatter (`interleaf fmt`).
pub fn format_document(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    let mut out: Vec<String> = Vec::new();
    let mut in_note = false;
    let mut note_indent = 0usize;

    for (i, raw) in lines.iter().enumerate() {
        let indent = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim();

        if in_note {
            if trimmed.is_empty() {
                let mut next_indent = 0usize;
                for later in &lines[i + 1..] {
                    if !later.trim().is_empty() {
                        next_indent = later.len() - later.trim_start().len();
                        break;
                    }
                }
                if next_indent > note_indent {
                    out.push(String::new());
                    continue;
                }
                in_note = false;
                if out.last().is_some_and(|l| !l.is_empty()) {
                    out.push(String::new());
                }
                continue;
            }
            if indent > note_indent {
                out.push(format!("    {trimmed}"));
                continue;
            }
            in_note = false;
        }

        if trimmed.is_empty() {
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            continue;
        }
        if trimmed.starts_with('#') {
            out.push(trimmed.to_string());
            continue;
        }
        if trimmed.starts_with("status ") {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("translation ") {
            out.push(format!("translation {}", rest.trim().to_ascii_uppercase()));
            continue;
        }
        if ["title ", "v11n ", "by ", "date "].iter().any(|k| trimmed.starts_with(k)) {
            let (k, v) = trimmed.split_once(' ').unwrap();
            out.push(format!("{k} {}", v.trim()));
            continue;
        }
        if let Some(raw_ref) = trimmed.strip_prefix('@') {
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            let canon = parse_ref(raw_ref).map(|p| p.canonical).unwrap_or_else(|| raw_ref.trim().to_string());
            out.push(format!("@{canon}"));
            continue;
        }
        if trimmed.starts_with("chain \"") || trimmed.starts_with("rule \"") {
            let (body, meta, _) = split_trailing_bracket(trimmed);
            if out.last().is_some_and(|l| !l.is_empty()) {
                out.push(String::new());
            }
            let fm = meta.as_ref().map(format_meta).unwrap_or_default();
            out.push(if fm.is_empty() { body.to_string() } else { format!("{body} [{fm}]") });
            continue;
        }
        if trimmed.starts_with("note:") {
            let (body, meta, _) = split_trailing_bracket(trimmed);
            let fm = meta.as_ref().map(format_meta).unwrap_or_default();
            out.push(if fm.is_empty() { format!("  {body}") } else { format!("  {body} [{fm}]") });
            in_note = true;
            note_indent = indent;
            continue;
        }
        if trimmed.starts_with("xref ") {
            let (body, meta, _) = split_trailing_bracket(trimmed);
            if let Some(rest) = body.strip_prefix("xref ") {
                let (arrow, targets) = if let Some(t) = rest.trim().strip_prefix("<->") {
                    ("<->", t)
                } else if let Some(t) = rest.trim().strip_prefix("->") {
                    ("->", t)
                } else {
                    ("->", rest)
                };
                let canon_targets: Vec<String> = targets
                    .split(',')
                    .map(|t| parse_ref(t).map(|p| p.canonical).unwrap_or_else(|| t.trim().to_string()))
                    .collect();
                let fm = meta.as_ref().map(format_meta).unwrap_or_default();
                let base = format!("  xref {arrow} {}", canon_targets.join(", "));
                out.push(if fm.is_empty() { base } else { format!("{base} [{fm}]") });
                continue;
            }
        }
        if trimmed.contains("->") && !trimmed.starts_with("note ") && !trimmed.starts_with("where ") {
            let chain_refs: Vec<String> = trimmed
                .split("->")
                .map(|t| parse_ref(t).map(|p| p.canonical).unwrap_or_else(|| t.trim().to_string()))
                .collect();
            out.push(format!("  {}", chain_refs.join(" -> ")));
            continue;
        }
        let (body, meta, _) = split_trailing_bracket(trimmed);
        let fm = meta.as_ref().map(format_meta).unwrap_or_default();
        out.push(if fm.is_empty() { format!("  {body}") } else { format!("  {body} [{fm}]") });
    }

    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    let mut joined = out.join("\n");
    joined.push('\n');
    joined
}
