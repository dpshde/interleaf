use super::refs::*;
use super::suggest::*;
use super::*;

pub(super) fn complete_inline_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
    let input = &req.text;
    let doc_source = req.source.as_deref().unwrap_or("");
    let verse_ref = req
        .verse_ref
        .as_deref()
        .filter(|s| !s.is_empty())
        .or(req.current_chapter.as_deref())
        .unwrap_or("ROM.8.1");
    let today = if req.today_iso.is_empty() {
        "2026-12-18"
    } else {
        req.today_iso.as_str()
    };
    let (cursor_byte, cursor_u16) = utf16_to_byte(input, req.cursor_utf16);
    let before = &input[..cursor_byte];
    let suffix = &input[cursor_byte..];

    // 1. Slash command palette (`/` at start of input, or manual Ctrl+Space on empty input)
    let is_slash = before.starts_with('/') && before[1..].chars().all(|c| c.is_ascii_alphabetic());
    if is_slash || (req.manual && before.trim().is_empty()) {
        let q = if is_slash {
            before[1..].to_ascii_lowercase()
        } else {
            String::new()
        };
        let rep_start = 0;

        let sample_phrase = req.provider.verse_text.as_deref().and_then(|txt| {
            txt.split(|c: char| matches!(c, ',' | ';' | ':' | '.' | '!' | '?' | '—'))
                .map(str::trim)
                .find(|c| {
                    let n = c.chars().count();
                    (6..=36).contains(&n)
                })
        });
        let top_xrefs = top_reranked_xref_refs(Some(verse_ref), doc_source, &req.provider, 2);
        let xref_preview = if !top_xrefs.is_empty() {
            format!("Link cross-ref (e.g. {})", top_xrefs.join(", "))
        } else {
            "Link a cross-reference with passage autocomplete".to_string()
        };
        let tag_preview = if !req.provider.topics.is_empty() {
            let top: Vec<&str> = req.provider.topics.iter().take(3).map(String::as_str).collect();
            format!("Add #tag ({})", top.join(", "))
        } else if !req.provider.tags.is_empty() {
            let top: Vec<&str> = req.provider.tags.iter().take(3).map(|t| t.tag.as_str()).collect();
            format!("Add #tag ({})", top.join(", "))
        } else {
            "Add a #tag to this note".to_string()
        };
        let mut all_chains: Vec<String> = req.provider.chains.clone();
        for c in collect_document_chains(doc_source) {
            if !all_chains.iter().any(|x| x == &c) {
                all_chains.push(c);
            }
        }
        let chain_detail = if let Some(first) = all_chains.first() {
            format!("Append to chain ({})", first)
        } else {
            "Add passage to a cross-reference chain".to_string()
        };

        let items: Vec<IntelliSenseItem> = vec![
            IntelliSenseItem::new(
                "/mark",
                "mark ",
                sample_phrase
                    .map(|p| format!("Highlight passage or phrase (e.g. \"{}\")", p))
                    .unwrap_or_else(|| "Highlight passage or phrase (choose color)".to_string()),
                "style",
                rep_start,
                cursor_u16,
            )
            .with_style("gold")
            .with_chain(true),
            IntelliSenseItem::new("/xref", "-> ", xref_preview, "ref", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new("/tag", "#", tag_preview, "sigil", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new(
                "/link",
                "[[]] ",
                "Insert inline [[REF]] passage link",
                "sigil",
                rep_start,
                cursor_u16,
            )
            .with_caret_back(3)
            .with_chain(true),
            IntelliSenseItem::new("/chain", "chain ", chain_detail, "keyword", rep_start, cursor_u16)
                .with_chain(true),
            IntelliSenseItem::new(
                "/read",
                format!("read {} ", today),
                format!("Log {} as read (add [plan \"…\"])", today),
                "value",
                rep_start,
                cursor_u16,
            )
            .with_chain(false),
            IntelliSenseItem::new(
                "/blame",
                "[by ",
                "Attribute note/mark to another author or source",
                "actor",
                rep_start,
                cursor_u16,
            )
            .with_chain(true),
            IntelliSenseItem::new(
                "/date",
                format!("[date {}]", today),
                format!("Stamp [date {}]", today),
                "meta",
                rep_start,
                cursor_u16,
            )
            .with_chain(false),
        ]
        .into_iter()
        .filter(|item| item.label[1..].starts_with(&q))
        .collect();

        return IntelliSenseResult {
            context: "slash",
            label: "Commands /".to_string(),
            items,
            search_query: None,
        };
    }

    // 2. `#tag` anywhere in taggable inline statements (never on `read`, `xref`, or `chain`)
    let inline_first_tok = before.trim_start().split_whitespace().next().unwrap_or("");
    let inline_blocks_tags = inline_first_tok.eq_ignore_ascii_case("read")
        || inline_first_tok.eq_ignore_ascii_case("xref")
        || inline_first_tok.eq_ignore_ascii_case("chain")
        || inline_first_tok.starts_with("->")
        || inline_first_tok.starts_with("<->");
    let (partial_word, word_start_u16, _) = partial_word_bounds(before, 0, cursor_u16);
    if partial_word.starts_with('#') && !inline_blocks_tags {
        let items = suggest_tags(
            partial_word,
            word_start_u16,
            cursor_u16,
            Some(verse_ref),
            doc_source,
            &req.provider,
            true,
        );
        let exact_only =
            items.len() == 1 && items[0].label.eq_ignore_ascii_case(partial_word);
        if !items.is_empty() && !exact_only {
            return IntelliSenseResult {
                context: "tag",
                label: "Tag #".to_string(),
                items,
                search_query: None,
            };
        }
    }

    // 3. Inline `[[...` passage wikilink anywhere inside a note!
    if let Some(wl_pos) = before.rfind("[[") {
        let after_wl = &before[wl_pos + 2..];
        if !after_wl.contains("]]") {
            let wl_start_u16 = byte_to_utf16(before, wl_pos);
            let rep_start = byte_to_utf16(before, wl_pos + 2);
            let xref_ctx = XrefContext {
                anchor: Some(verse_ref),
                doc_source,
                line_prefix: before,
                skip_line_idx: None,
                manual: req.manual,
            };
            let (mut items, search_query) = suggest_refs_or_search(
                after_wl,
                rep_start,
                cursor_u16,
                RefMode::Wikilink,
                req.current_chapter.as_deref(),
                &req.provider,
                false,
                suffix,
                Some(&xref_ctx),
            );
            maybe_insert_wikilink_quote(
                &mut items,
                after_wl,
                wl_start_u16,
                cursor_u16,
                suffix,
                &req.provider,
                false,
            );
            let label = if search_query.is_some() {
                "Search passage [[…]]"
            } else {
                "Inline link [[…]]"
            };
            return IntelliSenseResult {
                context: "wikilink",
                label: label.to_string(),
                items,
                search_query,
            };
        }
    }

    // 4. `chain ...` autocomplete using existing chains in the document
    let before_low = before.to_ascii_lowercase();
    if let Some(after_chain) = before_low.strip_prefix("chain ") {
        let q = after_chain.trim_start_matches('"').to_string();
        let rep_start = 6;
        let mut all_chains: Vec<String> = req.provider.chains.clone();
        for c in collect_document_chains(doc_source) {
            if !all_chains.iter().any(|x| x == &c) {
                all_chains.push(c);
            }
        }
        let items: Vec<IntelliSenseItem> = all_chains
            .into_iter()
            .filter(|name| q.is_empty() || name.to_ascii_lowercase().contains(&q))
            .take(6)
            .map(|name| {
                IntelliSenseItem::new(
                    format!("\"{}\"", name),
                    format!("\"{}\"", name),
                    format!("append {} to chain", human_ref_label(verse_ref)),
                    "keyword",
                    rep_start,
                    cursor_u16,
                )
                .with_chain(false)
            })
            .collect();
        if !items.is_empty() {
            return IntelliSenseResult {
                context: "chain_name",
                label: "Study chain".to_string(),
                items,
                search_query: None,
            };
        }
    }

    // 5. Explicit `.leaf` syntax triggers inside notes composer -> delegate directly to canonical Script engine!
    let first_word = before.trim_start().split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let has_explicit_trigger = matches!(first_word.as_str(), "mark" | "xref" | "note" | "read")
        || before.contains("->")
        || before.contains("<->")
        || before.contains('[');

    // 5a. Grab-bcv Scripture ref or bare highlight color in inline Notes composer
    if !has_explicit_trigger {
        let before_trim = before.trim();
        let before_low_trim = before_trim.to_ascii_lowercase();
        if !before_trim.contains(' ') {
            if let Some(&(style, hint)) = MARK_STYLES.iter().find(|(s, _)| *s == before_low_trim) {
                let rep_start = byte_to_utf16(before, before.len() - before.trim_start().len());
                return IntelliSenseResult {
                    context: "prose_mark",
                    label: "Highlight (mark)".to_string(),
                    items: vec![IntelliSenseItem::new(
                        format!("mark {}", style),
                        format!("mark {} ", style),
                        format!("Highlight {} ({})", human_ref_label(verse_ref), hint),
                        "style",
                        rep_start,
                        cursor_u16,
                    )
                    .with_style(style)
                    .with_chain(true)],
                    search_query: None,
                };
            }
        }
        if let Some((start_byte, parsed)) = detect_trailing_grab_bcv(before) {
            let leading_ws = before.len() - before.trim_start().len();
            let rep_start = byte_to_utf16(before, start_byte);
            if start_byte == leading_ws {
                // Entire input is a bare Scripture ref (e.g. `Haggai 1`, `Rom 8:28`)
                let human = human_ref_label(&parsed.canonical);
                let quote_opt = build_passage_quote_item(
                    &parsed.canonical,
                    rep_start,
                    cursor_u16,
                    &req.provider,
                    false,
                );
                if parsed.canonical == verse_ref || ref_in_scope(&parsed.canonical, verse_ref) {
                    let mut items = vec![
                        IntelliSenseItem::new(
                            "mark gold",
                            "mark gold ",
                            format!("Highlight {}", human),
                            "style",
                            rep_start,
                            cursor_u16,
                        )
                        .with_style("gold")
                        .with_chain(true),
                        IntelliSenseItem::new(
                            "mark blue",
                            "mark blue ",
                            format!("Highlight {} (blue)", human),
                            "style",
                            rep_start,
                            cursor_u16,
                        )
                        .with_style("blue")
                        .with_chain(true),
                    ];
                    if let Some(q) = quote_opt {
                        items.push(q);
                    }
                    items.push(
                        IntelliSenseItem::new(
                            format!("[[{}]]", parsed.canonical),
                            format!("[[{}]] ", parsed.canonical),
                            format!("Inline link to {}", human),
                            "sigil",
                            rep_start,
                            cursor_u16,
                        )
                        .with_chain(false),
                    );
                    return IntelliSenseResult {
                        context: "grab_bcv_inline",
                        label: format!("Highlight · {}", human),
                        items,
                        search_query: None,
                    };
                }
                let mut items = vec![
                    IntelliSenseItem::new(
                        format!("-> {}", parsed.canonical),
                        format!("-> {} ", parsed.canonical),
                        format!("Cross-reference to {}", human),
                        "ref",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                    IntelliSenseItem::new(
                        format!("[[{}]]", parsed.canonical),
                        format!("[[{}]] ", parsed.canonical),
                        format!("Inline link to {} in note", human),
                        "sigil",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                ];
                if let Some(q) = quote_opt {
                    items.push(q);
                }
                items.push(
                    IntelliSenseItem::new(
                        format!("<-> {}", parsed.canonical),
                        format!("<-> {} ", parsed.canonical),
                        format!("Bidirectional cross-ref to {}", human),
                        "ref",
                        rep_start,
                        cursor_u16,
                    )
                    .with_chain(false),
                );
                return IntelliSenseResult {
                    context: "grab_bcv_inline",
                    label: format!("Passage ref · {}", human),
                    items,
                    search_query: None,
                };
            }
            // Trailing ref inside prose sentence (e.g. `Echoes Mat 6:33`)
            return grab_bcv_wikilink_result(&parsed, rep_start, cursor_u16, &req.provider, false);
        }
    }

    if !has_explicit_trigger && !req.manual {
        return IntelliSenseResult::empty();
    }

    // Synthesize `@<verseRef>\n  <input>` so ALL .leaf grammar rules (`mark`, `xref`, `read`, `[...]`) run ONCE!
    let synthetic = format!("@{}\n  {}", verse_ref, input);
    let offset_u16 = verse_ref.encode_utf16().count() + 4; // `@` + verseRef + `\n  `
    let parsed_chap = parse_ref(verse_ref)
        .and_then(|p| p.chapter.map(|ch| format!("{}.{}", p.book, ch)))
        .or_else(|| req.current_chapter.clone());

    let mut sub_req = req.clone();
    sub_req.mode = IntelliSenseMode::Script;
    sub_req.text = synthetic;
    sub_req.cursor_utf16 = offset_u16 + cursor_u16;
    sub_req.current_chapter = parsed_chap;
    if sub_req.source.is_none() {
        sub_req.source = req.source.clone();
    }

    let mut res = complete_script_mode(&sub_req);
    for item in &mut res.items {
        item.replace_start = item.replace_start.saturating_sub(offset_u16);
        item.replace_end = item.replace_end.saturating_sub(offset_u16);
        item.caret_offset = item.caret_offset.saturating_sub(offset_u16);
    }

    // If user manually invoked Ctrl+Space inside plain note text and script returned empty, offer inline helpers!
    if res.items.is_empty() && req.manual {
        let lead = if before.is_empty() || before.ends_with(' ') { "" } else { " " };
        return IntelliSenseResult {
            context: "note_inline",
            label: "Inline note".to_string(),
            items: vec![
                IntelliSenseItem::new("#", format!("{}#", lead), "Add #tag", "sigil", cursor_u16, cursor_u16)
                    .with_chain(true),
                IntelliSenseItem::new(
                    "[[…]]",
                    format!("{}[[]] ", lead),
                    "Link passage inside note",
                    "sigil",
                    cursor_u16,
                    cursor_u16,
                )
                .with_caret_back(3)
                .with_chain(true),
                IntelliSenseItem::new(
                    "[…]",
                    format!("{}[", lead),
                    "Add metadata ([by], [date], [tr])",
                    "meta",
                    cursor_u16,
                    cursor_u16,
                )
                .with_chain(true),
                IntelliSenseItem::new(
                    "today",
                    format!("{}[date {}]", lead, today),
                    format!("Stamp [date {}]", today),
                    "value",
                    cursor_u16,
                    cursor_u16,
                )
                .with_chain(false),
            ],
            search_query: None,
        };
    }

    res
}
