use super::*;

#[test]
fn script_mode_covers_full_leaf_grammar_and_prose_silence() {
    // Blank line is silent on auto-trigger, populated on Ctrl+Space (manual)
    let blank_auto = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: String::new(),
        cursor_utf16: 0,
        manual: false,
        current_chapter: Some("ROM.8".into()),
        ..Default::default()
    });
    assert!(blank_auto.items.is_empty());

    let blank_manual = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: String::new(),
        cursor_utf16: 0,
        manual: true,
        current_chapter: Some("ROM.8".into()),
        ..Default::default()
    });
    assert!(blank_manual.items.iter().any(|i| i.label.starts_with("@ROM.8")));
    assert!(blank_manual.items.iter().any(|i| i.label.starts_with("rule")));
    assert!(blank_manual.items.iter().any(|i| i.label.starts_with("title")));

    // Multi-line `note:` prose stays quiet on commas & the word `in`, triggers on `[[`
    let prose = "@DEU.26.7-9\n  note: #route-bible [date 2026-09-01]\n    - God understands our sufferings, in ";
    let prose_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: prose.into(),
        cursor_utf16: prose.encode_utf16().count(),
        manual: false,
        ..Default::default()
    });
    assert!(prose_res.items.is_empty(), "prose should never auto-trigger");

    let prose_wl = "@DEU.26.7-9\n  note:\n    - See [[ROM";
    let wl_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: prose_wl.into(),
        cursor_utf16: prose_wl.encode_utf16().count(),
        manual: false,
        ..Default::default()
    });
    assert_eq!(wl_res.context, "wikilink");
    assert!(wl_res.items.iter().any(|i| i.label.starts_with("ROM")));

    // `mark ` -> styles with style_name + chain=true
    let s_mark = "@ROM.8.1\n  mark ";
    let mark_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: s_mark.into(),
        cursor_utf16: s_mark.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(mark_res.context, "mark_style");
    assert_eq!(mark_res.items[0].label, "gold");
    assert_eq!(mark_res.items[0].style_name.as_deref(), Some("gold"));
    assert!(mark_res.items[0].chain);

    // Progressive grab-bcv `@Rom 8:1` normalizes to ROM.8.1\n   and chains into statement IntelliSense
    let s_prog = "by human:dylan\n@Rom 8:1";
    let prog_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: s_prog.into(),
        cursor_utf16: s_prog.encode_utf16().count(),
        ..Default::default()
    });
    assert!(prog_res.items.iter().any(|i| i.label == "ROM.8.1" && i.insert_text == "ROM.8.1\n  " && i.chain));
}

#[test]
fn inline_slash_mode_covers_commands_chaining_and_prose_silence() {
    // `/` slash palette lists full commands with real today date
    let slash = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "/".into(),
        cursor_utf16: 1,
        verse_ref: Some("ROM.8.1".into()),
        today_iso: "2026-12-18".into(),
        ..Default::default()
    });
    assert_eq!(slash.context, "slash");
    assert!(slash.items.iter().any(|i| i.label == "/mark" && i.insert_text == "mark " && i.chain));
    assert!(slash.items.iter().any(|i| i.label == "/xref" && i.insert_text == "-> " && i.chain));
    assert!(slash.items.iter().any(|i| i.label == "/link" && i.insert_text == "[[]] " && i.chain));
    assert!(slash.items.iter().any(|i| i.label == "/read" && i.insert_text == "read 2026-12-18 "));

    // Chaining: after accepting `/mark` -> `mark ` -> highlight styles with zero offset drift!
    let mark_chain = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "mark ".into(),
        cursor_utf16: 5,
        verse_ref: Some("ROM.8.1".into()),
        ..Default::default()
    });
    assert_eq!(mark_chain.context, "mark_style");
    assert_eq!(mark_chain.items[0].replace_start, 5);
    assert_eq!(mark_chain.items[0].replace_end, 5);
    assert_eq!(mark_chain.items[0].insert_text, "gold ");

    // Plain prose in inline notes composer stays silent
    let plain = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "God understands our sufferings, in different ways".into(),
        cursor_utf16: 49,
        verse_ref: Some("DEU.26.7".into()),
        ..Default::default()
    });
    assert!(plain.items.is_empty());

    // `[[` inside inline note triggers wikilink completion
    let inline_wl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "See [[PSA.51".into(),
        cursor_utf16: 12,
        verse_ref: Some("ROM.8.1".into()),
        ..Default::default()
    });
    assert_eq!(inline_wl.context, "wikilink");
    assert!(inline_wl.items.iter().any(|i| i.label.starts_with("PSA.51")));
}

#[test]
fn query_mode_covers_has_arrows_and_active_actor() {
    let has_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "verses where has ".into(),
        cursor_utf16: 17,
        ..Default::default()
    });
    assert_eq!(has_res.items[0].label, "note");
    assert!(has_res.items.iter().any(|i| i.label == "no"));
    assert!(!has_res.items.iter().any(|i| i.label == "="));

    let has_no_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "chapters where has no ".into(),
        cursor_utf16: 22,
        ..Default::default()
    });
    assert_eq!(has_no_res.items[0].label, "read");

    let arrow_op = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "xrefs where ROM.8 ".into(),
        cursor_utf16: 18,
        ..Default::default()
    });
    assert!(arrow_op.items.iter().any(|i| i.label == "->"));
    assert!(arrow_op.items.iter().any(|i| i.label == "<->"));
    assert!(arrow_op.items.iter().any(|i| i.label == "--"));

    let actor_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "notes where by = ".into(),
        cursor_utf16: 17,
        active_actor: "human:sarah".into(),
        ..Default::default()
    });
    assert_eq!(actor_res.items[0].label, "human:sarah");

    // `marks where ` must never suggest invalid `quote`, and must include `via =` & `contains ""`
    let marks_fields = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "marks where ".into(),
        cursor_utf16: 12,
        ..Default::default()
    });
    assert!(!marks_fields.items.iter().any(|i| i.label.starts_with("quote")), "marks must not suggest invalid field 'quote'");
    assert!(marks_fields.items.iter().any(|i| i.label == "via ="));
    assert!(marks_fields.items.iter().any(|i| i.label == "contains \"\""));

    // `via = ` completes mediation actors
    let via_vals = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "notes where via = ".into(),
        cursor_utf16: 18,
        ..Default::default()
    });
    assert!(via_vals.items.iter().any(|i| i.label == "tool:convert"));

    // Targetless shorthand completion (`ref in `, `NT -> `, `has no `, `by = `) works with exact offsets
    let tl_ref = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "ref in ".into(),
        cursor_utf16: 7,
        ..Default::default()
    });
    assert!(tl_ref.items.iter().any(|i| i.label == "OT" && i.replace_start == 7 && i.replace_end == 7));

    let tl_arrow = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "NT -> ".into(),
        cursor_utf16: 6,
        ..Default::default()
    });
    assert!(tl_arrow.items.iter().any(|i| i.label == "OT" && i.replace_start == 6));

    let tl_has_no = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Query,
        text: "has no ".into(),
        cursor_utf16: 7,
        ..Default::default()
    });
    assert_eq!(tl_has_no.items[0].label, "read");
    assert_eq!(tl_has_no.items[0].replace_start, 7);

    // Plain English phrases must NOT trigger targetless QL completion
    for plain in ["by faith", "word of God", "book of life", "plan of salvation"] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Query,
            text: plain.into(),
            cursor_utf16: plain.encode_utf16().count(),
            ..Default::default()
        });
        assert!(res.items.is_empty(), "plain search '{plain}' must stay silent, got {:?}", res.items);
    }
}

#[test]
fn grab_bcv_recommends_and_swaps_inline_across_script_and_notes() {
    // 1. Bare `Haggai 1` at column 0 in Raw `.leaf` -> `@HAG.1` inline swap + `@HAG.1.` verse picker
    let hag = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "Haggai 1".into(),
        cursor_utf16: 8,
        ..Default::default()
    });
    assert_eq!(hag.context, "grab_bcv_anchor");
    assert_eq!(hag.items[0].label, "@HAG.1");
    assert_eq!(hag.items[0].insert_text, "@HAG.1\n  ");
    assert_eq!(hag.items[0].replace_start, 0);
    assert_eq!(hag.items[0].replace_end, 8);
    assert!(hag.items[0].chain);
    assert!(hag.items.iter().any(|i| i.label == "@HAG.1." && i.insert_text == "@HAG.1." && i.chain));

    // 2. Bare `Rom 8:1-4` at column 0 -> `@ROM.8.1-4`
    let rom_range = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "by human:dylan\nRom 8:1-4".into(),
        cursor_utf16: 24,
        ..Default::default()
    });
    assert_eq!(rom_range.context, "grab_bcv_anchor");
    assert_eq!(rom_range.items[0].label, "@ROM.8.1-4");
    assert_eq!(rom_range.items[0].insert_text, "@ROM.8.1-4\n  ");
    assert_eq!(rom_range.items[0].replace_start, 15);
    assert_eq!(rom_range.items[0].replace_end, 24);

    // 3. Bare book name `Haggai` at col 0 -> `@HAG.` + `@HAG.1`, while `ru` stays `rule ""` (NOT Ruth!)
    let bare_bk = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "Haggai".into(),
        cursor_utf16: 6,
        ..Default::default()
    });
    assert_eq!(bare_bk.context, "grab_bcv_anchor");
    assert_eq!(bare_bk.items[0].label, "@HAG.");
    assert_eq!(bare_bk.items[0].insert_text, "@HAG.");

    let ru = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "ru".into(),
        cursor_utf16: 2,
        ..Default::default()
    });
    assert_eq!(ru.context, "top_level");
    assert_eq!(ru.items[0].label, "rule \"\"");
    assert!(!ru.items.iter().any(|i| i.label.contains("RUT")));

    // 4. `@Haggai 1` (with `@`) also surfaces chapter-level `HAG.1` -> newline + 2-space indent + chain
    let at_hag = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "@Haggai 1".into(),
        cursor_utf16: 9,
        ..Default::default()
    });
    assert_eq!(at_hag.context, "anchor");
    assert_eq!(at_hag.items[0].label, "HAG.1");
    assert_eq!(at_hag.items[0].insert_text, "HAG.1\n  ");
    assert!(at_hag.items[0].chain);

    // 5. Indented `xref Haggai 1` without arrow -> `-> HAG.1 ` and `<-> HAG.1 `
    let xref_bare = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "@ROM.8.1\n  xref Haggai 1".into(),
        cursor_utf16: 24,
        ..Default::default()
    });
    assert_eq!(xref_bare.context, "grab_bcv_xref");
    assert_eq!(xref_bare.items[0].label, "-> HAG.1");
    assert_eq!(xref_bare.items[0].insert_text, "-> HAG.1 ");
    assert_eq!(xref_bare.items[0].replace_start, 16);
    assert_eq!(xref_bare.items[1].label, "<-> HAG.1");

    // 6. Prose inline note `"Echoes Mat 6:33"` and multi-line `note:` `- See Haggai 1:4` -> `[[REF]] `
    let note_q = "@HAG.1\n  note \"Echoes Mat 6:33";
    let note_q_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: note_q.into(),
        cursor_utf16: note_q.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(note_q_res.context, "grab_bcv_link");
    assert_eq!(note_q_res.items[0].label, "[[MAT.6.33]]");
    assert_eq!(note_q_res.items[0].insert_text, "[[MAT.6.33]] ");
    assert_eq!(note_q_res.items[0].replace_start, note_q.find("Mat").unwrap());

    let note_ml = "@HAG.1\n  note:\n    - See 1 Cor 13:4-7";
    let note_ml_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: note_ml.into(),
        cursor_utf16: note_ml.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(note_ml_res.context, "grab_bcv_link");
    assert_eq!(note_ml_res.items[0].label, "[[1CO.13.4-7]]");
    assert_eq!(note_ml_res.items[0].replace_start, note_ml.find("1 Cor").unwrap());

    // 7. Prose stopword guard: `This is 1`, `I am 2`, `Good job 2` must NOT false-trigger!
    for safe_prose in [
        "@HAG.1\n  note:\n    - This is 1",
        "@HAG.1\n  note:\n    - I am 2",
        "@HAG.1\n  note:\n    - Good job 2",
        "@HAG.1\n  note \"mark 1",
    ] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: safe_prose.into(),
            cursor_utf16: safe_prose.encode_utf16().count(),
            ..Default::default()
        });
        assert!(res.items.is_empty(), "expected prose silence for `{}`", safe_prose);
    }

    // Capitalized `Is 53` or verse-separated `is 53:5` DO trigger
    let isa_cap = "@HAG.1\n  note:\n    - See Is 53";
    let isa_cap_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: isa_cap.into(),
        cursor_utf16: isa_cap.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(isa_cap_res.items[0].label, "[[ISA.53]]");

    let isa_v = "@HAG.1\n  note:\n    - see is 53:5";
    let isa_v_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: isa_v.into(),
        cursor_utf16: isa_v.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(isa_v_res.items[0].label, "[[ISA.53.5]]");

    // 8. Notes `/` inline composer: bare `Haggai 1` offers `-> HAG.1` & `[[HAG.1]]`; prose `Echoes Mat 6:33` swaps to `[[MAT.6.33]]`
    let inl_bare = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "Haggai 1".into(),
        cursor_utf16: 8,
        verse_ref: Some("ROM.8.1".into()),
        ..Default::default()
    });
    assert_eq!(inl_bare.context, "grab_bcv_inline");
    assert_eq!(inl_bare.items[0].label, "-> HAG.1");
    assert_eq!(inl_bare.items[0].replace_start, 0);
    assert_eq!(inl_bare.items[1].label, "[[HAG.1]]");

    let inl_prose = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "Echoes Mat 6:33".into(),
        cursor_utf16: 15,
        verse_ref: Some("HAG.1.1".into()),
        ..Default::default()
    });
    assert_eq!(inl_prose.context, "grab_bcv_link");
    assert_eq!(inl_prose.items[0].label, "[[MAT.6.33]]");
    assert_eq!(inl_prose.items[0].replace_start, 7);
}

#[test]
fn prose_to_leaf_intellisense_gets_syntax_out_of_the_way() {
    // 1. `ref + free text = note` at col 0 (preserving trailing #tags and auto-linking trailing refs)
    let ref_note = "Haggai 1 God calls them to rebuild #obedience";
    let rn = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: ref_note.into(),
        cursor_utf16: ref_note.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(rn.context, "grab_bcv_note");
    assert_eq!(rn.items[0].insert_text, "@HAG.1\n  note: #obedience [date 2026-12-18]\n    God calls them to rebuild");
    assert_eq!(rn.items[1].insert_text, "@HAG.1\n  note: #obedience [date 2026-12-18]\n    - God calls them to rebuild");

    // 2. `ref` under `@`: external -> xref, same -> highlight, narrower sub-ref -> `@sub\n  mark gold`
    let ext = "@HAG.1\n  Mat 6:33";
    let ext_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: ext.into(),
        cursor_utf16: ext.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(ext_res.context, "grab_bcv_xref");
    assert_eq!(ext_res.items[0].insert_text, "xref -> MAT.6.33 ");
    assert_eq!(ext_res.items[0].replace_start, 9);

    let same = "@ROM.8.1\n  Rom 8:1";
    let same_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: same.into(),
        cursor_utf16: same.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(same_res.context, "grab_bcv_under_anchor");
    assert_eq!(same_res.items[0].insert_text, "mark gold ");
    assert_eq!(same_res.items[0].style_name.as_deref(), Some("gold"));
    assert!(same_res.items[0].chain);

    let sub = "@HAG.1\n  Haggai 1:4";
    let sub_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: sub.into(),
        cursor_utf16: sub.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(sub_res.context, "grab_bcv_under_anchor");
    assert_eq!(sub_res.items[0].insert_text, "@HAG.1.4\n  mark gold ");
    assert_eq!(sub_res.items[0].replace_start, 7);

    // 3. External ref + relation word under `@` -> `xref -> REF [rel ...]`
    let rel = "@HAG.1\n  Isa 53:5 fulfills";
    let rel_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: rel.into(),
        cursor_utf16: rel.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(rel_res.items[0].insert_text, "xref -> ISA.53.5 [rel fulfills] ");

    // 4. Bare style under `@` and `<ref> <style>` at col 0 -> `mark <style> `
    let bare_style = "@HAG.1\n  gold";
    let bs_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: bare_style.into(),
        cursor_utf16: bare_style.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(bs_res.items[0].insert_text, "mark gold ");
    assert!(bs_res.items[0].chain);

    let ref_style = "Rom 8:1 blue";
    let rs_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: ref_style.into(),
        cursor_utf16: ref_style.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(rs_res.items[0].insert_text, "@ROM.8.1\n  mark blue ");
    assert_eq!(rs_res.items[0].style_name.as_deref(), Some("blue"));

    // 5. `read <ref>`, `<ref> read`, and `<ref> -> <ref2>` at col 0
    let read_ref = "read Haggai 1";
    let rr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: read_ref.into(),
        cursor_utf16: read_ref.encode_utf16().count(),
        today_iso: "2026-12-18".into(),
        ..Default::default()
    });
    assert_eq!(rr_res.items[0].insert_text, "@HAG.1\n  read 2026-12-18 ");

    let ref_arrow = "Rom 8:1 -> Gal 5:16";
    let ra_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: ref_arrow.into(),
        cursor_utf16: ref_arrow.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(ra_res.items[0].insert_text, "@ROM.8.1\n  xref -> GAL.5.16 ");

    // 6. Bare `- bullet` and plain free text under `@` -> `note:` / `note "..."`
    let bullet = "@HAG.1\n  - Consider your ways";
    let bul_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: bullet.into(),
        cursor_utf16: bullet.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(bul_res.items[0].insert_text, "note: [date 2026-12-18]\n    - Consider your ways");

    let prose_under = "@HAG.1\n  Echoes Mat 6:33";
    let pu_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: prose_under.into(),
        cursor_utf16: prose_under.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(pu_res.items[0].insert_text, "note: [date 2026-12-18]\n    Echoes [[MAT.6.33]]");
    assert!(pu_res.items.iter().any(|i| i.insert_text == "xref -> MAT.6.33 "));

    // 7. Inline Notes composer: bare `gold` -> `mark gold `; same ref `Rom 8:1` -> `mark gold `
    let inl_gold = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "gold".into(),
        cursor_utf16: 4,
        verse_ref: Some("ROM.8.1".into()),
        ..Default::default()
    });
    assert_eq!(inl_gold.items[0].insert_text, "mark gold ");

    let inl_same = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "Rom 8:1".into(),
        cursor_utf16: 7,
        verse_ref: Some("ROM.8.1".into()),
        ..Default::default()
    });
    assert_eq!(inl_same.items[0].insert_text, "mark gold ");
}

#[test]
fn note_refs_expand_to_inline_scripture_quotes() {
    let mut provider = IntelliSenseProvider {
        active_translation: "BSB".into(),
        ..Default::default()
    };
    provider.verse_texts.insert(
        "MAT.6.33".into(),
        "But seek first the kingdom of God and His righteousness, and all these things will be added unto you.".into(),
    );
    provider.verse_texts.insert(
        "ROM.8.1".into(),
        "Therefore, there is now no condemnation for those who are in Christ Jesus.".into(),
    );
    provider.verse_texts.insert(
        "ROM.8.2".into(),
        "For in Christ Jesus the law of the Spirit of life set you free.".into(),
    );

    // 1. Notes `/` inline prose: `Echoes Mat 6:33` -> `[[MAT.6.33]]` + `Quote Matthew 6:33`
    let inl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "Echoes Mat 6:33".into(),
        cursor_utf16: 15,
        verse_ref: Some("HAG.1.1".into()),
        provider: provider.clone(),
        ..Default::default()
    });
    assert_eq!(inl.items[0].label, "[[MAT.6.33]]");
    assert_eq!(inl.items[1].label, "Quote Matthew 6:33");
    assert_eq!(inl.items[1].kind, "quote");
    assert_eq!(inl.items[1].replace_start, 7);
    assert!(inl.items[1].insert_text.starts_with("“But seek first the kingdom of God"));
    assert!(inl.items[1].insert_text.ends_with("([[MAT.6.33]]) "));

    // 2. Multi-verse range in Raw `note:` body: `- Compare Rom 8:1-2` -> expands BOTH verses!
    let ml = "@HAG.1\n  note:\n    - Compare Rom 8:1-2";
    let ml_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: ml.into(),
        cursor_utf16: ml.encode_utf16().count(),
        provider: provider.clone(),
        ..Default::default()
    });
    let q = ml_res.items.iter().find(|i| i.kind == "quote").expect("expected Quote item");
    assert_eq!(q.label, "Quote Romans 8:1–2");
    assert!(q.insert_text.contains("no condemnation") && q.insert_text.contains("law of the Spirit"));
    assert!(q.insert_text.ends_with("([[ROM.8.1-2]]) "));

    // 3. Explicit `[[Mat 6:33` wikilink in Notes `/` also offers Quote replacing `[[`!
    let wl = "See [[Mat 6:33";
    let wl_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: wl.into(),
        cursor_utf16: wl.encode_utf16().count(),
        verse_ref: Some("HAG.1.1".into()),
        provider: provider.clone(),
        ..Default::default()
    });
    let wl_q = wl_res.items.iter().find(|i| i.kind == "quote").expect("expected wikilink Quote item");
    assert_eq!(wl_q.replace_start, 4); // replaces starting at `[[`
    assert!(wl_q.insert_text.starts_with("“But seek first"));

    // 4. Raw `note "..."` sanitizes any ASCII `"` inside quoted verse text
    let mut p_ascii = provider.clone();
    p_ascii.verse_texts.insert("HAG.1.4".into(), "He said, \"Is it a time for you?\"".into());
    let dq = "@HAG.1\n  note \"See Haggai 1:4";
    let dq_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: dq.into(),
        cursor_utf16: dq.encode_utf16().count(),
        provider: p_ascii,
        ..Default::default()
    });
    let dq_q = dq_res.items.iter().find(|i| i.kind == "quote").expect("expected quote inside note \"...\"");
    assert!(!dq_q.insert_text.contains('"'), "must never emit raw ASCII quote inside note \"...\"");
}

#[test]
fn accepting_intellisense_auto_indents_block_statements_when_needed() {
    fn apply(text: &str, item: &IntelliSenseItem) -> (String, usize) {
        let (s_byte, _) = utf16_to_byte(text, item.replace_start);
        let (e_byte, _) = utf16_to_byte(text, item.replace_end);
        let mut out = String::new();
        out.push_str(&text[..s_byte]);
        out.push_str(&item.insert_text);
        out.push_str(&text[e_byte..]);
        (out, item.caret_offset)
    }

    // 1. Column-0 prefixes inside `@REF` auto-indent with two spaces
    for (line, expected, expect_prefix_label) in [
        ("ma", "@ROM.8.1\n  mark ", "mark"),
        ("mark", "@ROM.8.1\n  mark ", "mark"),
        ("no", "@ROM.8.1\n  note: [date 2026-12-18]\n    ", "note:"),
        ("note", "@ROM.8.1\n  note: [date 2026-12-18]\n    ", "note:"),
        ("xr", "@ROM.8.1\n  xref -> ", "xref ->"),
        ("xref", "@ROM.8.1\n  xref -> ", "xref ->"),
        ("re", "@ROM.8.1\n  read 2026-12-18 ", "read"),
        ("read", "@ROM.8.1\n  read 2026-12-18 ", "read"),
        ("gold", "@ROM.8.1\n  mark gold ", "mark gold"),
        ("- Consider your ways", "@ROM.8.1\n  note: [date 2026-12-18]\n    - Consider your ways", "note: (outline)"),
    ] {
        let src = format!("@ROM.8.1\n{}", line);
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: src.clone(),
            cursor_utf16: src.encode_utf16().count(),
            today_iso: "2026-12-18".into(),
            ..Default::default()
        });
        let item = res
            .items
            .iter()
            .find(|i| i.label == expect_prefix_label)
            .unwrap_or_else(|| panic!("expected `{}` for `{}` (got {:?})", expect_prefix_label, line, res.items));
        let (after, caret) = apply(&src, item);
        assert_eq!(after, expected, "auto-indent mismatch for `{}`", line);
        assert_eq!(caret, after.encode_utf16().count(), "caret mismatch for `{}`", line);
    }

    // 2. Column-0 mid-statement completions inside `@REF` auto-indent the whole line
    let mark_style_src = "@ROM.8.1\nmark g";
    let ms_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: mark_style_src.into(),
        cursor_utf16: mark_style_src.encode_utf16().count(),
        ..Default::default()
    });
    let (ms_after, ms_caret) = apply(mark_style_src, &ms_res.items[0]);
    assert_eq!(ms_after, "@ROM.8.1\n  mark gold ");
    assert_eq!(ms_caret, ms_after.encode_utf16().count());

    let xref_src = "@ROM.8.1\nxref -> ROM.5.1";
    let xr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: xref_src.into(),
        cursor_utf16: xref_src.encode_utf16().count(),
        ..Default::default()
    });
    let rom_item = xr_res.items.iter().find(|i| i.label == "ROM.5.1").expect("ROM.5.1");
    let (xr_after, xr_caret) = apply(xref_src, rom_item);
    assert_eq!(xr_after, "@ROM.8.1\n  xref -> ROM.5.1");
    assert_eq!(xr_caret, xr_after.encode_utf16().count());

    // Caret-back items (e.g. `"phrase"` inside `mark gold `) keep caret inside quotes after +2 shift
    let quote_src = "@ROM.8.1\nmark gold ";
    let q_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: quote_src.into(),
        cursor_utf16: quote_src.encode_utf16().count(),
        manual: true,
        ..Default::default()
    });
    let q_item = q_res.items.iter().find(|i| i.label == "\"phrase\"").expect("phrase item");
    let (q_after, q_caret) = apply(quote_src, q_item);
    assert_eq!(q_after, "@ROM.8.1\n  mark gold \"\" ");
    assert_eq!(&q_after[..q_caret], "@ROM.8.1\n  mark gold \"");

    // 3. Column-0 inside `rule` and `chain` blocks auto-indents body lines, while inline `rule` stays col 0
    let rule_wh = "rule \"Spirit\"\nwh";
    let rwh_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: rule_wh.into(),
        cursor_utf16: rule_wh.encode_utf16().count(),
        ..Default::default()
    });
    let (rwh_after, _) = apply(rule_wh, &rwh_res.items[0]);
    assert_eq!(rwh_after, "rule \"Spirit\"\n  where ");

    let rule_where_ref = "rule \"Spirit\"\nwhere ref in ROM.8";
    let rwr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: rule_where_ref.into(),
        cursor_utf16: rule_where_ref.encode_utf16().count(),
        ..Default::default()
    });
    let (rwr_after, _) = apply(rule_where_ref, &rwr_res.items[0]);
    assert!(rwr_after.starts_with("rule \"Spirit\"\n  where ref in ROM.8"));

    let inline_rule = "rule \"Spirit\" where ref in ROM.8";
    let ir_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: inline_rule.into(),
        cursor_utf16: inline_rule.encode_utf16().count(),
        ..Default::default()
    });
    let (ir_after, _) = apply(inline_rule, &ir_res.items[0]);
    assert!(ir_after.starts_with("rule \"Spirit\" where ref in ROM.8"), "inline rule must stay at col 0");

    let chain_hop = "chain \"Seed\"\nGEN.3.15 -> ISA.53.5";
    let ch_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: chain_hop.into(),
        cursor_utf16: chain_hop.encode_utf16().count(),
        ..Default::default()
    });
    let isa_item = ch_res.items.iter().find(|i| i.label == "ISA.53.5").expect("ISA.53.5");
    let (ch_after, _) = apply(chain_hop, isa_item);
    assert_eq!(ch_after, "chain \"Seed\"\n  GEN.3.15 -> ISA.53.5");

    // 4. Open `note:` body continuation at col 0 auto-indents to 4 spaces
    let note_cont = "@ROM.8.1\n  note:\n- See [[ROM.5.1";
    let nc_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: note_cont.into(),
        cursor_utf16: note_cont.encode_utf16().count(),
        ..Default::default()
    });
    let nc_item = nc_res.items.iter().find(|i| i.label == "ROM.5.1").expect("ROM.5.1");
    let (nc_after, nc_caret) = apply(note_cont, nc_item);
    assert_eq!(nc_after, "@ROM.8.1\n  note:\n    - See [[ROM.5.1]] ");
    assert_eq!(nc_caret, nc_after.encode_utf16().count());

    // 5. Already-indented lines never double-indent, and col-0 top-level `rule` / `read Haggai 1` stay at col 0
    let indented_mark = "@ROM.8.1\n  mark g";
    let im_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: indented_mark.into(),
        cursor_utf16: indented_mark.encode_utf16().count(),
        ..Default::default()
    });
    let (im_after, _) = apply(indented_mark, &im_res.items[0]);
    assert_eq!(im_after, "@ROM.8.1\n  mark gold ");

    let col0_rule = "@ROM.8.1\nru";
    let cr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: col0_rule.into(),
        cursor_utf16: col0_rule.encode_utf16().count(),
        ..Default::default()
    });
    let (cr_after, _) = apply(col0_rule, &cr_res.items[0]);
    assert_eq!(cr_after, "@ROM.8.1\nrule \"\"");

    let col0_read_ref = "@ROM.8.1\nread Haggai 1";
    let rr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: col0_read_ref.into(),
        cursor_utf16: col0_read_ref.encode_utf16().count(),
        today_iso: "2026-12-18".into(),
        ..Default::default()
    });
    let (rr_after, _) = apply(col0_read_ref, &rr_res.items[0]);
    assert_eq!(rr_after, "@ROM.8.1\n@HAG.1\n  read 2026-12-18 ");

    let multi_read_ref = "read 1sam 18-21";
    let mr_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: multi_read_ref.into(),
        cursor_utf16: multi_read_ref.encode_utf16().count(),
        today_iso: "2026-12-18".into(),
        ..Default::default()
    });
    let (mr_after, _) = apply(multi_read_ref, &mr_res.items[0]);
    assert_eq!(
        mr_after,
        "@1SA.18\n  read 2026-12-18\n\n@1SA.19\n  read 2026-12-18\n\n@1SA.20\n  read 2026-12-18\n\n@1SA.21\n  read 2026-12-18 "
    );
}

#[test]
fn auto_intellisense_suppressed_before_existing_token() {
    let mut provider = IntelliSenseProvider::default();
    provider.xrefs.push(ProviderXref {
        ref_str: "1PE.5.10".into(),
        votes: 590,
        source: "tsk".into(),
        verse_hits: 1,
    });
    provider.xrefs.push(ProviderXref {
        ref_str: "GEN.50.20".into(),
        votes: 395,
        source: "tsk".into(),
        verse_hits: 1,
    });

    // Cursor immediately before existing xref target (`xref <-> |GEN.50.20 [date 2026-12-18]`)
    let line = "@ROM.8.28\n  xref <-> GEN.50.20 [date 2026-12-18]";
    let cursor = "@ROM.8.28\n  xref <-> ".encode_utf16().count();
    let auto_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: line.into(),
        cursor_utf16: cursor,
        manual: false,
        provider: provider.clone(),
        ..Default::default()
    });
    assert!(auto_res.items.is_empty(), "expected no auto suggestions before existing token");

    // Explicit Ctrl+Space (`manual: true`) still works in that position
    let manual_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: line.into(),
        cursor_utf16: cursor,
        manual: true,
        provider: provider.clone(),
        ..Default::default()
    });
    assert!(!manual_res.items.is_empty(), "expected manual Ctrl+Space suggestions");

    // Empty slot before trailing metadata (`xref <-> | [date 2026-12-18]`) still auto-suggests
    let empty_slot = "@ROM.8.28\n  xref <->  [date 2026-12-18]";
    let slot_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: empty_slot.into(),
        cursor_utf16: cursor,
        manual: false,
        provider: provider.clone(),
        ..Default::default()
    });
    assert!(!slot_res.items.is_empty(), "expected auto suggestions in empty slot before space");

    // Auto-closed delimiters (`[[ROM.8|]]`, `[date |]`) still auto-suggest
    let wl = "@ROM.8.28\n  note: see [[ROM.8]]";
    let wl_cursor = "@ROM.8.28\n  note: see [[ROM.8".encode_utf16().count();
    let wl_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: wl.into(),
        cursor_utf16: wl_cursor,
        manual: false,
        provider,
        ..Default::default()
    });
    assert!(!wl_res.items.is_empty(), "expected auto suggestions before closing ]]");
}

#[test]
fn recommends_convert_draft_block_at_top_level_in_ref_blocks_and_after_note_body() {
    let apply = |src: &str, item: &IntelliSenseItem| -> (String, usize) {
        let u16s: Vec<u16> = src.encode_utf16().collect();
        let mut out = String::from_utf16(&u16s[..item.replace_start]).unwrap();
        out.push_str(&item.insert_text);
        out.push_str(&String::from_utf16(&u16s[item.replace_end..]).unwrap());
        (out, item.caret_offset)
    };

    // 1. Indented blank line inside `@REF` block recommends indented `  :::` owned by `@HAG.1.14`
    let in_ref = "@HAG.1.14\n  mark gold\n  ";
    let res_ref = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: in_ref.into(),
        cursor_utf16: in_ref.encode_utf16().count(),
        manual: false,
        current_chapter: Some("HAG.1".into()),
        ..Default::default()
    });
    let conv_ref = res_ref
        .items
        .iter()
        .find(|i| i.label == "::: convert")
        .expect("expected ::: convert inside @REF block");
    let (after_ref, caret_ref) = apply(in_ref, conv_ref);
    assert_eq!(after_ref, "@HAG.1.14\n  mark gold\n  :::\n  \n  :::");
    assert_eq!(caret_ref, "@HAG.1.14\n  mark gold\n  :::\n  ".encode_utf16().count());
    assert!(!conv_ref.chain);

    // 2. Blank line inside `note:` body (iOS keyboard bar passes manual=true on blank lines)
    // inserts indented `  :::` owned by `@HAG.1.14` after closing the note body with a blank line
    let in_note = "@HAG.1.14\n  note: [date 2026-12-18]\n    - Does He do so for us?\n    ";
    let res_note = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: in_note.into(),
        cursor_utf16: in_note.encode_utf16().count(),
        manual: true,
        current_chapter: Some("HAG.1".into()),
        ..Default::default()
    });
    let conv_note = res_note
        .items
        .iter()
        .find(|i| i.label == "::: convert")
        .expect("expected ::: convert on blank line after note: body");
    let (after_note, caret_note) = apply(in_note, conv_note);
    assert_eq!(after_note, "@HAG.1.14\n  note: [date 2026-12-18]\n    - Does He do so for us?\n\n  :::\n  \n  :::");
    assert_eq!(caret_note, "@HAG.1.14\n  note: [date 2026-12-18]\n    - Does He do so for us?\n\n  :::\n  ".encode_utf16().count());

    // 3. Column-0 blank line (manual) and `:` / `::` / `conv` / `draft` prefixes
    for (probe, manual) in [
        ("by human:dylan\n\n", true),
        ("by human:dylan\n\n:", false),
        ("by human:dylan\n\n::", false),
        ("by human:dylan\n\nconv", false),
        ("by human:dylan\n\ndraft", false),
    ] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: probe.into(),
            cursor_utf16: probe.encode_utf16().count(),
            manual,
            current_chapter: Some("HAG.1".into()),
            ..Default::default()
        });
        let item = res
            .items
            .iter()
            .find(|i| i.label == "::: convert")
            .unwrap_or_else(|| panic!("expected ::: convert for probe {probe:?}, got {:?}", res.items));
        let (after, caret) = apply(probe, item);
        assert_eq!(after, "by human:dylan\n\n:::\n\n:::", "probe {probe:?}");
        assert_eq!(caret, "by human:dylan\n\n:::\n".encode_utf16().count(), "probe {probe:?}");
    }

    // 4. Inside an open `:::` block, stays 100% silent even with manual=true
    let inside_draft = "by human:dylan\n\n:::\n";
    let res_inside = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: inside_draft.into(),
        cursor_utf16: inside_draft.encode_utf16().count(),
        manual: true,
        current_chapter: Some("HAG.1".into()),
        ..Default::default()
    });
    assert!(res_inside.items.is_empty(), "must remain silent inside ::: draft block");
}

#[test]
fn empty_ref_and_rule_blocks_auto_recommend_indented_statements_on_blank_line() {
    let apply = |src: &str, item: &IntelliSenseItem| -> (String, usize) {
        let u16s: Vec<u16> = src.encode_utf16().collect();
        let mut out = String::from_utf16(&u16s[..item.replace_start]).unwrap();
        out.push_str(&item.insert_text);
        out.push_str(&String::from_utf16(&u16s[item.replace_end..]).unwrap());
        (out, item.caret_offset)
    };

    // 1. Empty `@HAG.1.1\n|` at column 0 auto-recommends statement keywords with 2-space auto-indent
    let empty_ref = "@HAG.1.1\n";
    let res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: empty_ref.into(),
        cursor_utf16: empty_ref.encode_utf16().count(),
        manual: false,
        current_chapter: Some("HAG.1".into()),
        today_iso: "2026-12-21".into(),
        ..Default::default()
    });
    assert_eq!(res.context, "statement");
    assert_eq!(res.label, "Inside @HAG.1.1");
    let mark_item = res.items.iter().find(|i| i.label == "mark").expect("expected mark");
    let (after_mark, caret_mark) = apply(empty_ref, mark_item);
    assert_eq!(after_mark, "@HAG.1.1\n  mark ");
    assert_eq!(caret_mark, after_mark.encode_utf16().count());
    assert!(mark_item.chain);
    let note_item = res.items.iter().find(|i| i.label == "note:").expect("expected note:");
    let (after_note, _) = apply(empty_ref, note_item);
    assert_eq!(after_note, "@HAG.1.1\n  note: [date 2026-12-21]\n    ");
    assert!(res.items.iter().any(|i| i.label == "xref ->" && i.insert_text == "  xref -> "));
    assert!(res.items.iter().any(|i| i.label == "read" && i.insert_text == "  read 2026-12-21 "));
    assert!(res.items.iter().any(|i| i.label == "::: convert" && i.insert_text == "  :::\n  \n  :::"));

    // 2. Empty `rule "Grace"\n|` at column 0 auto-recommends indented rule body clauses
    let empty_rule = "rule \"Grace\"\n";
    let rule_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: empty_rule.into(),
        cursor_utf16: empty_rule.encode_utf16().count(),
        manual: false,
        ..Default::default()
    });
    assert_eq!(rule_res.context, "rule_body");
    let (after_where, _) = apply(empty_rule, &rule_res.items[0]);
    assert_eq!(after_where, "rule \"Grace\"\n  where ");

    // 3. Separated blank line (`@HAG.1.1\n\n|`) and col-0 after a statement (`@HAG.1.1\n  mark gold\n|`) stay quiet on auto-trigger
    for quiet in ["@HAG.1.1\n\n", "@HAG.1.1\n  mark gold\n"] {
        let q_res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: quiet.into(),
            cursor_utf16: quiet.encode_utf16().count(),
            manual: false,
            ..Default::default()
        });
        assert!(q_res.items.is_empty(), "expected auto-trigger silence for {quiet:?}, got {:?}", q_res.items);
    }
}

#[test]
fn anchor_completion_ranks_exact_ref_first_and_chains_newline_indent_into_statements() {
    let apply = |src: &str, item: &IntelliSenseItem| -> (String, usize) {
        let u16s: Vec<u16> = src.encode_utf16().collect();
        let mut out = String::from_utf16(&u16s[..item.replace_start]).unwrap();
        out.push_str(&item.insert_text);
        out.push_str(&String::from_utf16(&u16s[item.replace_end..]).unwrap());
        (out, item.caret_offset)
    };

    let mut provider = IntelliSenseProvider::default();
    provider.sections.push(ProviderSection {
        ref_str: "ROM.8.1-17".into(),
        title: "Life in the Spirit".into(),
    });
    provider.sections.push(ProviderSection {
        ref_str: "ROM.8.1-27".into(),
        title: "Spirit and Glory".into(),
    });

    // 1. Exact verse `@ROM.8.1` ranks `ROM.8.1` ahead of pericope `ROM.8.1-17`, inserts `\n  `, and chains into statements
    for (input, expected_label) in [
        ("@ROM.8.1", "ROM.8.1"),
        ("@ROM.8.1-2", "ROM.8.1-2"),
        ("@ROM.8", "ROM.8"),
        ("@ROM", "ROM"),
    ] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: input.into(),
            cursor_utf16: input.encode_utf16().count(),
            manual: false,
            provider: provider.clone(),
            today_iso: "2026-12-21".into(),
            ..Default::default()
        });
        assert_eq!(res.context, "anchor", "input={input}");
        assert_eq!(res.items[0].label, expected_label, "exact typed ref must rank first for {input}");
        assert_eq!(res.items[0].insert_text, format!("{expected_label}\n  "), "input={input}");
        assert!(res.items[0].chain, "accepting @REF anchor must chain into statement IntelliSense for {input}");

        let (next_src, next_caret) = apply(input, &res.items[0]);
        assert_eq!(next_src, format!("@{expected_label}\n  "));
        let chained = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: next_src,
            cursor_utf16: next_caret,
            manual: false,
            today_iso: "2026-12-21".into(),
            ..Default::default()
        });
        assert_eq!(chained.context, "statement", "chained completions under @{expected_label}");
        assert!(chained.items.iter().any(|i| i.label == "mark"));
        assert!(chained.items.iter().any(|i| i.label == "note:"));
    }

    // 2. Partial book prefix `@` (no chapter) keeps `GEN.` inline with chain=true (no newline yet)
    let bare_at = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: "@".into(),
        cursor_utf16: 1,
        manual: false,
        ..Default::default()
    });
    assert_eq!(bare_at.context, "anchor");
    assert_eq!(bare_at.items[0].insert_text, "GEN.");
    assert!(bare_at.items[0].chain);

    // 3. Mid-line `@ROM.8.1` with trailing non-whitespace stays inline without splitting the line
    let mid = "@ROM.8.1 trailing";
    let mid_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: mid.into(),
        cursor_utf16: 8,
        manual: false,
        ..Default::default()
    });
    assert_eq!(mid_res.items[0].insert_text, "ROM.8.1");
    assert!(!mid_res.items[0].chain);
}

#[test]
fn passage_slots_fall_back_to_scripture_search_and_format_hits() {
    let apply = |src: &str, item: &IntelliSenseItem| -> (String, usize) {
        let u16s: Vec<u16> = src.encode_utf16().collect();
        let mut out = String::from_utf16(&u16s[..item.replace_start]).unwrap();
        out.push_str(&item.insert_text);
        out.push_str(&String::from_utf16(&u16s[item.replace_end..]).unwrap());
        (out, item.caret_offset)
    };

    let sample_hits = vec![ProviderSearchHit {
        ref_str: "PSA.23.4".into(),
        text: "Even though I walk through the valley of the shadow of death, I will fear no evil."
            .into(),
    }];

    // 1. Inside multi-line `note:` body: `[[valley of the shadow` asks for search and formats hits
    let note_src = "@ROM.8.1\n  note:\n    He walks with us [[valley of the shadow";
    let ask_wl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: note_src.into(),
        cursor_utf16: note_src.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(ask_wl.context, "wikilink");
    assert_eq!(ask_wl.search_query.as_deref(), Some("valley of the shadow"));
    assert!(ask_wl.items.is_empty());

    let filled_wl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: note_src.into(),
        cursor_utf16: note_src.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(filled_wl.items.len(), 1);
    assert_eq!(filled_wl.items[0].label, "PSA.23.4");
    assert_eq!(
        filled_wl.items[0].detail,
        "Even though I walk through the valley of the shadow of death, I will fear no evil."
    );
    let (after_wl, caret_wl) = apply(note_src, &filled_wl.items[0]);
    assert_eq!(after_wl, "@ROM.8.1\n  note:\n    He walks with us [[PSA.23.4]] ");
    assert_eq!(caret_wl, after_wl.encode_utf16().count());

    // 1b. Auto-closed `]]` right after cursor is cleanly consumed without doubling `]]]]`
    let closed_src = "@ROM.8.1\n  note:\n    See [[valley of the shadow]]";
    let closed_cursor = "@ROM.8.1\n  note:\n    See [[valley of the shadow"
        .encode_utf16()
        .count();
    let closed_wl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: closed_src.into(),
        cursor_utf16: closed_cursor,
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    let (after_closed, _) = apply(closed_src, &closed_wl.items[0]);
    assert_eq!(after_closed, "@ROM.8.1\n  note:\n    See [[PSA.23.4]] ");

    // 2. Book+chapter hinted prose (`[[romans 8 no condemnation`) triggers search,
    //    while valid ref prefixes (`[[Rom 8`) and invalid numeric refs (`[[ROM.999`) do NOT.
    let hinted_src = "@GAL.5.16\n  note:\n    [[romans 8 no condemnation";
    let hinted = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: hinted_src.into(),
        cursor_utf16: hinted_src.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(hinted.search_query.as_deref(), Some("romans 8 no condemnation"));

    let valid_ref_src = "@GAL.5.16\n  note:\n    [[Rom 8";
    let valid_ref = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: valid_ref_src.into(),
        cursor_utf16: valid_ref_src.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(valid_ref.search_query, None);
    assert!(!valid_ref.items.is_empty());

    let oob_ref_src = "@GAL.5.16\n  note:\n    [[ROM.999";
    let oob_ref = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: oob_ref_src.into(),
        cursor_utf16: oob_ref_src.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(oob_ref.search_query, None);

    // 3. `xref ->` supports multi-word (> 3 tokens) paraphrase search AND comma-separated targets,
    //    while finished `xref -> ROM.8.1 ` does NOT trigger search.
    let xref_src = "@ROM.8.1\n  xref -> even though I walk through the valley";
    let xref_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: xref_src.into(),
        cursor_utf16: xref_src.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(xref_res.context, "xref_target");
    assert_eq!(
        xref_res.search_query.as_deref(),
        Some("even though I walk through the valley")
    );
    let (after_xref, _) = apply(xref_src, &xref_res.items[0]);
    assert_eq!(after_xref, "@ROM.8.1\n  xref -> PSA.23.4");

    let xref_comma = "@ROM.8.1\n  xref -> ROM.5.1, valley of the shadow";
    let xref_comma_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: xref_comma.into(),
        cursor_utf16: xref_comma.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    let (after_comma, _) = apply(xref_comma, &xref_comma_res.items[0]);
    assert_eq!(after_comma, "@ROM.8.1\n  xref -> ROM.5.1, PSA.23.4");

    let xref_done = "@ROM.8.1\n  xref -> ROM.5.1 ";
    let xref_done_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: xref_done.into(),
        cursor_utf16: xref_done.encode_utf16().count(),
        ..Default::default()
    });
    assert_eq!(xref_done_res.search_query, None);

    // 4. `@anchor` and `chain` hops also fall back to Scripture search
    let at_src = "@valley of the shadow";
    let at_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: at_src.into(),
        cursor_utf16: at_src.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(at_res.context, "anchor");
    assert_eq!(at_res.search_query.as_deref(), Some("valley of the shadow"));
    let (after_at, _) = apply(at_src, &at_res.items[0]);
    assert_eq!(after_at, "@PSA.23.4\n  ");

    let chain_src = "chain \"Shepherd\"\n  JHN.10.11 -> valley of the shadow";
    let chain_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: chain_src.into(),
        cursor_utf16: chain_src.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(chain_res.context, "chain_hop");
    let (after_chain, _) = apply(chain_src, &chain_res.items[0]);
    assert_eq!(after_chain, "chain \"Shepherd\"\n  JHN.10.11 -> PSA.23.4");

    // 5. Inline composer (`mode: Inline`) gets `[[...` and `-> ...` search fallback too
    let inline_wl = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "See [[valley of the shadow".into(),
        cursor_utf16: 26,
        verse_ref: Some("ROM.8.1".into()),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(inline_wl.context, "wikilink");
    assert_eq!(inline_wl.search_query.as_deref(), Some("valley of the shadow"));
    assert_eq!(inline_wl.items[0].label, "PSA.23.4");

    let inline_arrow = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: "-> valley of the shadow".into(),
        cursor_utf16: 23,
        verse_ref: Some("ROM.8.1".into()),
        provider: IntelliSenseProvider {
            search_hits: sample_hits,
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(inline_arrow.context, "xref_target");
    assert_eq!(inline_arrow.search_query.as_deref(), Some("valley of the shadow"));
    assert_eq!(inline_arrow.items[0].label, "PSA.23.4");

    // 6. JSON codec round-trips `searchQuery` and `provider.searchHits`, and
    //    `complete_leaf_with_search_json` skips cold packless builds when `has_pack()` is false.
    let json_req = r#"{"mode":"script","text":"@ROM.8.1\n  note:\n    [[valley of the shadow","cursor":43}"#;
    let json_out = complete_leaf_json(json_req);
    assert!(json_out.contains("\"searchQuery\":\"valley of the shadow\""), "got {json_out}");

    let corpus = crate::query::CorpusIndex::from_tsv("PSA.23.4\tBSB\tEven though I walk through the valley of the shadow of death.");
    let mut cache = crate::bridge::SearchEngineCache::new();
    assert!(!cache.has_pack());
    let no_pack_out = complete_leaf_with_search_json(json_req, Some(&corpus), Some(&mut cache));
    assert!(no_pack_out.contains("\"items\":[]"), "must not trigger cold packless search: {no_pack_out}");

    let json_with_hits = r#"{"mode":"script","text":"@ROM.8.1\n  note:\n    [[valley of the shadow","cursor":43,"provider":{"searchHits":[{"ref":"PSA.23.4","text":"Even though I walk through the valley"}]}}"#;
    let filled_json = complete_leaf_json(json_with_hits);
    assert!(filled_json.contains("\"label\":\"PSA.23.4\""), "got {filled_json}");
    assert!(filled_json.contains("\"insertText\":\"PSA.23.4]] \""), "got {filled_json}");
}

#[test]
fn unquoted_wikilink_triggers_scripture_search_at_col0_under_ref_and_in_drafts() {
    let apply = |src: &str, item: &IntelliSenseItem| -> (String, usize) {
        let u16s: Vec<u16> = src.encode_utf16().collect();
        let mut out = String::from_utf16(&u16s[..item.replace_start]).unwrap();
        out.push_str(&item.insert_text);
        out.push_str(&String::from_utf16(&u16s[item.replace_end..]).unwrap());
        (out, item.caret_offset)
    };
    let sample_hits = vec![ProviderSearchHit {
        ref_str: "JAS.1.3".into(),
        text: "because you know that the testing of your faith develops perseverance.".into(),
    }];

    // 1. Column-0 `[[testing ` right after a closed `:::` draft block must trigger
    //    inline Scripture search rather than being hijacked as `[...]` metadata.
    let after_draft = "::: 1 sam 18-21\nSaul envied David.\n:::\n\n[[testing ";
    let res_col0 = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: after_draft.into(),
        cursor_utf16: after_draft.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(res_col0.context, "wikilink");
    assert_eq!(res_col0.label, "Search passage [[…]]");
    assert_eq!(res_col0.search_query.as_deref(), Some("testing"));
    assert_eq!(res_col0.items.len(), 1);
    let (applied_col0, _) = apply(after_draft, &res_col0.items[0]);
    assert_eq!(applied_col0, "::: 1 sam 18-21\nSaul envied David.\n:::\n\n[[JAS.1.3]] ");

    // 2. Inside an open `:::` draft block, explicit `[[` triggers wikilink search without
    //    auto-indenting draft lines (even if the line starts with a `.leaf` keyword like `note`),
    //    while single `[` and normal prose stay 100% silent.
    let in_draft_wl = "::: 1 sam 18-21\nnote on [[testing";
    let res_draft = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: in_draft_wl.into(),
        cursor_utf16: in_draft_wl.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(res_draft.context, "wikilink");
    assert_eq!(res_draft.search_query.as_deref(), Some("testing"));
    let (applied_draft, _) = apply(in_draft_wl, &res_draft.items[0]);
    assert_eq!(applied_draft, "::: 1 sam 18-21\nnote on [[JAS.1.3]] ");

    let in_draft_single_bracket = "::: 1 sam 18-21\nSee [link](https://example.com) and [date ";
    let res_draft_silent = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: in_draft_single_bracket.into(),
        cursor_utf16: in_draft_single_bracket.encode_utf16().count(),
        manual: true,
        ..Default::default()
    });
    assert!(res_draft_silent.items.is_empty(), "single [ inside ::: must remain silent");
    assert_eq!(res_draft_silent.search_query, None);

    // 3. Unquoted `[[` directly under `@REF` or after closed `[metadata]` triggers wikilink search,
    //    while `[date ` after a closed `[[REF]]` still triggers metadata completion.
    let under_ref = "@ROM.8.1\n  [[testing";
    let res_under = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: under_ref.into(),
        cursor_utf16: under_ref.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits.clone(),
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(res_under.context, "wikilink");
    assert_eq!(res_under.search_query.as_deref(), Some("testing"));
    let (applied_under, _) = apply(under_ref, &res_under.items[0]);
    assert_eq!(applied_under, "@ROM.8.1\n  [[JAS.1.3]] ");

    let after_meta = "@ROM.8.1\n  mark gold [date 2026-12-26] [[testing";
    let res_after_meta = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: after_meta.into(),
        cursor_utf16: after_meta.encode_utf16().count(),
        provider: IntelliSenseProvider {
            search_hits: sample_hits,
            ..Default::default()
        },
        ..Default::default()
    });
    assert_eq!(res_after_meta.context, "wikilink");
    assert_eq!(res_after_meta.search_query.as_deref(), Some("testing"));

    let meta_after_wl = "@ROM.8.1\n  note: see [[ROM.8.28]] [date ";
    let res_meta = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: meta_after_wl.into(),
        cursor_utf16: meta_after_wl.encode_utf16().count(),
        today_iso: "2026-12-26".into(),
        ..Default::default()
    });
    assert_eq!(res_meta.context, "metadata");
    assert_eq!(res_meta.label, "Metadata [date]");
    assert!(res_meta.items.iter().any(|i| i.label == "2026-12-26"));
}

#[test]
fn xref_intellisense_never_dumps_genesis_and_reranks_by_context() {
    // 1. Empty provider xrefs + loaded_chapters = GEN.1..GEN.8 must NOT dump GEN.1.1..GEN.8.1
    let mut empty_provider = IntelliSenseProvider::default();
    empty_provider.loaded_chapters = (1..=8).map(|c| format!("GEN.{c}")).collect();
    let src_empty = "@1SA.18\n  read 2026-12-23 [plan \"Highview\"]\n\n@MAT.6.25-34\n  mark gold\n  xref -> ";
    let auto_empty = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: src_empty.into(),
        cursor_utf16: src_empty.encode_utf16().count(),
        manual: false,
        provider: empty_provider.clone(),
        ..Default::default()
    });
    assert!(
        auto_empty.items.is_empty(),
        "empty xref -> with no contextual xrefs must stay quiet instead of dumping Genesis, got: {:?}",
        auto_empty.items
    );

    let manual_empty = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: src_empty.into(),
        cursor_utf16: src_empty.encode_utf16().count(),
        manual: true,
        provider: empty_provider,
        ..Default::default()
    });
    assert!(
        !manual_empty.items.iter().any(|i| i.label == "GEN.1.1"),
        "manual Ctrl+Space fallback must offer book prefixes, not GEN.1.1..GEN.8.1"
    );

    // 2. Self-scope exclusion, duplicate/overlap exclusion (`COL.3.12` after `COL.3.12-13`),
    //    subsumption merge (`LUK.12.22-31` absorbs `LUK.12.31`), chapter diversity,
    //    lexical note/verse overlap, backlink & shared-tag boosts, and `read`-only exclusion.
    let mut p = IntelliSenseProvider::default();
    p.loaded_chapters = (1..=8).map(|c| format!("GEN.{c}")).collect();
    p.verse_text = Some("Therefore I tell you, do not worry about your life, what you will eat or drink".into());
    p.verse_texts.insert("MAT.6.25".into(), "Therefore I tell you, do not worry about your life".into());
    p.verse_texts.insert("LUK.12.22".into(), "Therefore I tell you, do not worry about your life, what you will eat".into());
    p.verse_texts.insert("LUK.12.31".into(), "Instead, seek His kingdom, and these things will be added to you".into());
    p.verse_texts.insert("PHP.4.6".into(), "Be anxious for nothing, but in everything, by prayer and petition".into());
    p.verse_texts.insert("1PE.5.7".into(), "Cast all your anxiety on Him, because He cares for you".into());
    p.verse_texts.insert("PSA.55.22".into(), "Cast your burden upon the LORD and He will sustain you".into());
    p.verse_texts.insert("PSA.34.9".into(), "Fear the LORD, you His saints, for those who fear Him lack nothing".into());
    p.verse_texts.insert("PSA.34.10".into(), "The young lions go lacking and hungry, but those who seek the LORD lack no good thing".into());
    p.verse_texts.insert("COL.3.12".into(), "Therefore, as the elect of God, clothe yourselves with compassion and humility".into());
    p.verse_texts.insert("JAS.5.11".into(), "See how blessed we consider those who have persevered".into());

    p.xrefs = vec![
        // Self-scope (must be excluded under @MAT.6.25-34)
        ProviderXref { ref_str: "MAT.6.31".into(), votes: 400, source: "TSK".into(), verse_hits: 1 },
        // Redundant subset of LUK.12.22-31 (should merge into LUK.12.22-31 keeping max votes!)
        ProviderXref { ref_str: "LUK.12.31".into(), votes: 531, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "LUK.12.22-31".into(), votes: 58, source: "TSK".into(), verse_hits: 2 },
        // Two candidates in PSA.34 (diversity reranker should spread distinct chapters ahead of 2nd PSA.34)
        ProviderXref { ref_str: "PSA.34.9".into(), votes: 372, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "PSA.34.10".into(), votes: 360, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "PHP.4.6".into(), votes: 123, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "PSA.55.22".into(), votes: 69, source: "TSK".into(), verse_hits: 1 },
    ];

    let doc_with_context = concat!(
        "by human:dylan\n\n",
        "@1SA.18\n  read 2026-12-23 [plan \"Highview\"]\n\n",
        "@1PE.5.7\n  mark gold #anxiety\n  xref -> MAT.6.25-34\n\n",
        "@MAT.6.25-34\n  mark gold #anxiety\n  note:\n    Casting anxiety and petition in prayer\n  xref -> "
    );
    let res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: doc_with_context.into(),
        cursor_utf16: doc_with_context.encode_utf16().count(),
        manual: false,
        provider: p.clone(),
        ..Default::default()
    });
    let labels: Vec<&str> = res.items.iter().map(|i| i.label.as_str()).collect();
    assert!(!labels.contains(&"MAT.6.31"), "self-scope verse MAT.6.31 must be excluded: {labels:?}");
    assert!(!labels.contains(&"1SA.18"), "read-only log block 1SA.18 must never pollute xrefs: {labels:?}");
    assert!(!labels.contains(&"GEN.1.1"), "must never fall back to GEN.1.1: {labels:?}");
    assert!(
        labels.contains(&"LUK.12.22-31") && !labels.contains(&"LUK.12.31"),
        "LUK.12.22-31 should absorb redundant LUK.12.31: {labels:?}"
    );
    assert!(
        labels[..2].contains(&"1PE.5.7"),
        "unreciprocated backlink + shared #anxiety block 1PE.5.7 must rank in top 2: {labels:?}"
    );
    assert!(
        labels[..3].contains(&"PHP.4.6"),
        "lexical match (anxious + prayer + petition) must lift PHP.4.6 into top 3: {labels:?}"
    );
    // Chapter diversity: PSA.34.10 (second hit from PSA.34) must rank after distinct chapters
    let idx_34_9 = labels.iter().position(|&l| l == "PSA.34.9").unwrap();
    let idx_34_10 = labels.iter().position(|&l| l == "PSA.34.10").unwrap();
    let idx_55_22 = labels.iter().position(|&l| l == "PSA.55.22").unwrap();
    assert!(
        idx_55_22 < idx_34_10 && idx_34_9 < idx_34_10,
        "chapter diversity must rank PSA.55.22 ahead of duplicate chapter PSA.34.10: {labels:?}"
    );

    // 3. Comma continuation excludes already-linked targets AND sub-verse overlaps (`COL.3.12` inside `COL.3.12-13`)
    let mut p_dup = IntelliSenseProvider::default();
    p_dup.xrefs = vec![
        ProviderXref { ref_str: "COL.3.12-13".into(), votes: 100, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "COL.3.12".into(), votes: 95, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "JAS.5.11-14".into(), votes: 90, source: "TSK".into(), verse_hits: 1 },
        ProviderXref { ref_str: "PRO.10.12".into(), votes: 85, source: "TSK".into(), verse_hits: 1 },
    ];
    let dup_line = "@1PE.4.7-9\n  xref -> COL.3.12-13, JAS.5.11-14, ";
    let dup_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: dup_line.into(),
        cursor_utf16: dup_line.encode_utf16().count(),
        manual: false,
        provider: p_dup,
        ..Default::default()
    });
    let dup_labels: Vec<&str> = dup_res.items.iter().map(|i| i.label.as_str()).collect();
    assert_eq!(dup_labels, vec!["PRO.10.12"], "already-linked targets & sub-verse overlaps must be excluded");

    // 4. Phrase search after `xref -> anxious` delegates to urim-search (`search_query`),
    //    excludes self-scope `MAT.6.25`, and lifts TSK parallel `PHP.4.6` ahead of generic search hits.
    let kw_src = format!("{doc_with_context}anxious");
    p.search_hits = vec![
        ProviderSearchHit {
            ref_str: "MAT.6.25".into(),
            text: "Therefore I tell you, do not worry about your life".into(),
        },
        ProviderSearchHit {
            ref_str: "PRO.12.25".into(),
            text: "Anxiety weighs down the heart of a man".into(),
        },
        ProviderSearchHit {
            ref_str: "PHP.4.6".into(),
            text: "Be anxious for nothing, but in everything, by prayer and petition".into(),
        },
    ];
    let kw_res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: kw_src.clone(),
        cursor_utf16: kw_src.encode_utf16().count(),
        manual: false,
        provider: p,
        ..Default::default()
    });
    assert_eq!(kw_res.search_query.as_deref(), Some("anxious"));
    let kw_labels: Vec<&str> = kw_res.items.iter().map(|i| i.label.as_str()).collect();
    assert!(!kw_labels.contains(&"MAT.6.25"), "self-scope search hit must be excluded: {kw_labels:?}");
    assert_eq!(kw_labels.first().copied(), Some("PHP.4.6"), "TSK parallel search hit PHP.4.6 must lift to #1: {kw_labels:?}");
}

#[test]
fn intellisense_allows_read_tags_and_blocks_xref_tags() {
    let provider = IntelliSenseProvider {
        tags: vec![
            ProviderTag { tag: "#mens-bstudy".into(), count: 5 },
            ProviderTag { tag: "#grace".into(), count: 3 },
        ],
        ..Default::default()
    };

    // 1. Script mode: `xref` must NOT suggest `#tags`
    let bad_line = "@HAG.2\n  xref -> MAT.6.33 #m";
    let res = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Script,
        text: bad_line.into(),
        cursor_utf16: bad_line.encode_utf16().count(),
        provider: provider.clone(),
        ..Default::default()
    });
    assert_ne!(
        res.context, "tag",
        "Script IntelliSense must not suggest #tags on `{bad_line}` (got {:?})",
        res.items
    );

    // 2. Script mode: `mark`, `note:`, `read`, `tag`, and `where` suggest `#tags`
    for ok_line in [
        "@HAG.2\n  mark gold #m",
        "@HAG.2\n  mark #m",
        "@HAG.2\n  note: #m",
        "@HAG.2\n  read 2027-01-01 #m",
        "rule \"Study\"\n  where tag = #m",
        "rule \"Study\"\n  where ref in HAG\n  tag #m",
    ] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: ok_line.into(),
            cursor_utf16: ok_line.encode_utf16().count(),
            provider: provider.clone(),
            ..Default::default()
        });
        assert_eq!(res.context, "tag", "Expected tag suggestions on `{ok_line}`");
        assert!(res.items.iter().any(|i| i.label == "#mens-bstudy"));
    }

    // 3. Inline mode: `read 2027-01-01 #m` and prose note BOTH suggest `#tags`, while `xref` blocks them
    for ok_inline in ["read 2027-01-01 #m", "Great study #m"] {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Inline,
            text: ok_inline.into(),
            cursor_utf16: ok_inline.encode_utf16().count(),
            current_chapter: Some("HAG.2".into()),
            provider: provider.clone(),
            ..Default::default()
        });
        assert_eq!(res.context, "tag", "Expected inline tag suggestions on `{ok_inline}`");
        assert!(res.items.iter().any(|i| i.label == "#mens-bstudy"));
    }

    let bad_inline = "xref -> MAT.6.33 #m";
    let res_bad_inline = complete_leaf(&IntelliSenseRequest {
        mode: IntelliSenseMode::Inline,
        text: bad_inline.into(),
        cursor_utf16: bad_inline.encode_utf16().count(),
        current_chapter: Some("HAG.2".into()),
        provider,
        ..Default::default()
    });
    assert_ne!(res_bad_inline.context, "tag", "Inline mode must not suggest #tags on `xref`");
}

#[test]
fn intellisense_grammar_parity_accepted_tags_never_cause_parser_errors() {
    let provider = IntelliSenseProvider {
        tags: vec![
            ProviderTag { tag: "#mens-bstudy".into(), count: 5 },
            ProviderTag { tag: "#grace".into(), count: 3 },
        ],
        ..Default::default()
    };
    let contexts: &[(&str, &str)] = &[
        ("mark", "by human:dylan\n\n@HAG.2.9\n  mark gold #m"),
        ("mark_styleless", "by human:dylan\n\n@HAG.2.9\n  mark #m"),
        ("note", "by human:dylan\n\n@HAG.2.9\n  note: #m"),
        ("read", "by human:dylan\n\n@HAG.2\n  read 2027-01-01 #m"),
        ("xref_out", "by human:dylan\n\n@HAG.2.9\n  xref -> MAT.6.34 #m"),
        ("xref_bidir", "by human:dylan\n\n@HAG.2.9\n  xref <-> MAT.6.34 #m"),
        ("chain", "by human:dylan\n\nchain \"Temple\" #m"),
        ("rule_tag", "by human:dylan\n\nrule \"Grace\"\n  where ref in HAG.2\n  tag #m"),
        ("rule_where", "by human:dylan\n\nrule \"Grace\"\n  where tag = #m"),
    ];
    for &(label, text) in contexts {
        let res = complete_leaf(&IntelliSenseRequest {
            mode: IntelliSenseMode::Script,
            text: text.into(),
            cursor_utf16: text.encode_utf16().count(),
            provider: provider.clone(),
            ..Default::default()
        });
        for item in &res.items {
            let (s_byte, _) = utf16_to_byte(text, item.replace_start);
            let (e_byte, _) = utf16_to_byte(text, item.replace_end);
            let mut accepted = format!("{}{}{}", &text[..s_byte], item.insert_text, &text[e_byte..]);
            if label == "note" {
                accepted.push_str("\n    Body line.\n");
            } else if label == "rule_where" {
                accepted.push_str("\n  mark gold\n");
            }
            let parsed = crate::parser::parse_document(&accepted);
            let errors: Vec<_> = parsed.diagnostics.iter().filter(|d| d.severity == "error").collect();
            assert!(
                errors.is_empty(),
                "Accepted IntelliSense item {:?} on {label} must never cause parser error:\n{accepted}\nerrors: {errors:?}",
                item.label
            );
        }
    }
}
