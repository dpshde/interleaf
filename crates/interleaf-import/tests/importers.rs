use interleaf_core::{combine_documents_to_source, parse_document, CombineOptions, LeafSourceFile};
use interleaf_import::{
    export_to_markdown, export_to_obsidian_vault, import_to_leaf, ExportMarkdownOptions,
    ImportOptions,
};

#[test]
fn importers_markdown_csv_youversion_logos_tsk_route_bible() {
    let md = "---\ntags: [romans, paul]\ndate: 2026-12-10\n---\n## Romans 8:1-2 (ESV)\n> \"no condemnation\"\n- Answers [[ROM.5.16]] #grace\n";
    let md_res = import_to_leaf(
        md,
        &ImportOptions {
            filename: Some("romans-notes.md".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(md_res.format, "markdown");
    assert_eq!(md_res.imported_marks, 1);
    assert_eq!(md_res.imported_notes, 1);
    assert!(parse_document(&md_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    let csv = "Reference,Color,Highlight,Note,Tags,Translation,Date\n\"Romans 8:1\",Yellow,\"no condemnation\",\"Acquittal\",\"justification, gospel\",BSB,2026-12-15\n\"Isa 52:13-53:12\",Blue,\"\",\"Fourth Servant Song\",servant,ESV,12/14/2026\n";
    let csv_res = import_to_leaf(
        csv,
        &ImportOptions {
            filename: Some("readwise.csv".into()),
            extra_tags: vec!["#readwise".into()],
            ..Default::default()
        },
    );
    assert_eq!(csv_res.format, "csv");
    assert_eq!(csv_res.imported_marks, 2);
    assert_eq!(csv_res.imported_notes, 2);
    assert!(csv_res.source.contains("@ISA.52.13-53.12") && csv_res.source.contains("#readwise"));
    assert!(parse_document(&csv_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    let yv = r#"{"highlights":[{"references":["ROM.8.1","ROM.8.2"],"color":"ffd54f","version_abbreviation":"ESV","created_dt":"2025-09-02T14:22:01Z","quote":"There is therefore now no condemnation"}],"notes":[{"human_reference":"Ps 23:1-3","content":"Shepherd psalm.","created_dt":"2026-01-10T08:00:00Z"}]}"#;
    let yv_res = import_to_leaf(
        yv,
        &ImportOptions {
            filename: Some("youversion-export.json".into()),
            extra_tags: vec!["#youversion".into()],
            ..Default::default()
        },
    );
    assert_eq!(yv_res.format, "youversion");
    assert_eq!(yv_res.imported_marks, 1);
    assert_eq!(yv_res.imported_notes, 1);
    assert!(yv_res.source.contains("@ROM.8.1-2") && yv_res.source.contains("@PSA.23.1-3"));
    assert!(parse_document(&yv_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    let logos = "Bible: Romans 8:15-17\nHighlight: Blue\nNotebook: Adoption\nCreated: Dec 15, 2026\nNote: Spirit of adoption cries Abba, Father.\n";
    let logos_res = import_to_leaf(
        logos,
        &ImportOptions {
            filename: Some("logos.txt".into()),
            ..Default::default()
        },
    );
    assert_eq!(logos_res.format, "logos");
    assert_eq!(logos_res.imported_notes, 1);
    assert!(logos_res.source.contains("@ROM.8.15-17") && logos_res.source.contains("#adoption"));

    let tsk = "From Verse\tTo Verse\tVotes\nGen.1.1\tJhn.1.1-Jhn.1.3\t180\nRom.8.1\tIsa.52.13-Isa.53.12\t42\nRom.8.1\tGen.1.2\t3\n";
    let tsk_res = import_to_leaf(
        tsk,
        &ImportOptions {
            filename: Some("cross_references.txt".into()),
            min_votes: 20,
            ..Default::default()
        },
    );
    assert_eq!(tsk_res.format, "tsk");
    assert_eq!(tsk_res.imported_xrefs, 2);
    assert_eq!(tsk_res.skipped, 1);
    assert!(tsk_res.source.contains("by source:tsk") && tsk_res.source.contains("JHN.1.1-3") && tsk_res.source.contains("ISA.52.13-53.12"));
    assert!(parse_document(&tsk_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    let rb_jsonl = [
        r#"{"selah-vault":2,"library":"u_test","name":"Dylan's route.bible Library","exportedAt":1765000099000}"#,
        r#"{"id":"ev_hl_3","ts":1765000012000,"app":"route.bible","kind":"highlight.set","ref":"JHN.3.18","tags":["book:JHN"],"data":{"color":"yellow"}}"#,
        r#"{"id":"ev_hl_1","ts":1765000010000,"app":"route.bible","kind":"highlight.set","ref":"JHN.3.16","tags":["book:JHN"],"data":{"color":"yellow"}}"#,
        r#"{"id":"ev_hl_2","ts":1765000011000,"app":"route.bible","kind":"highlight.set","ref":"JHN.3.17","tags":["book:JHN"],"data":{"color":"yellow"}}"#,
        r#"{"id":"ev_hl_4","ts":1765000015000,"app":"route.bible","kind":"highlight.set","ref":"PSA.23.1","data":{"color":"yellow"}}"#,
        r#"{"id":"ev_hl_5","ts":1765000016000,"app":"route.bible","kind":"highlight.set","ref":"PSA.23.2","data":{"color":"yellow"}}"#,
        r#"{"id":"ev_hl_6","ts":1765000018000,"app":"route.bible","kind":"highlight.removed","ref":"PSA.23.2","data":{}}"#,
        r##"{"id":"ev_col_1","ts":1765000019000,"app":"route.bible","kind":"color.set","ref":null,"data":{"id":"c-gold","name":"Gold","hex":"#d4af37"}}"##,
        r#"{"id":"ev_hl_7","ts":1765000020000,"app":"route.bible","kind":"highlight.set","ref":"JUD.1.24","data":{"color":"c-gold"}}"#,
        r#"{"id":"ev_ps_1","ts":1765000021000,"app":"route.bible","kind":"passage.saved","ref":"ROM.8.28","data":{}}"#,
        r#"{"id":"ev_n_1","ts":1765000030000,"app":"route.bible","kind":"note.block.set","ref":"JHN.3.16","data":{"id":"b_root","outlineId":"JHN.3.16","parentId":null,"rank":"V","text":"God so loved the world"}}"#,
        r#"{"id":"ev_n_2","ts":1765000031000,"app":"route.bible","kind":"note.block.set","ref":"JHN.3.16","data":{"id":"b_c2","outlineId":"JHN.3.16","parentId":"b_root","rank":"k","text":"Gave his one and only Son","apps":{"bullet":false}}}"#,
        r#"{"id":"ev_n_3","ts":1765000032000,"app":"route.bible","kind":"note.block.set","ref":"JHN.3.16","data":{"id":"b_c1","outlineId":"JHN.3.16","parentId":"b_root","rank":"F","text":"Covenant love, not sentiment #grace"}}"#,
        r#"{"id":"ev_n_4","ts":1765000033000,"app":"route.bible","kind":"note.block.set","ref":"JHN.3.16","data":{"id":"b_tmp","outlineId":"JHN.3.16","parentId":null,"rank":"z","text":"Temporary draft"}}"#,
        r#"{"id":"ev_n_5","ts":1765000034000,"app":"route.bible","kind":"note.block.deleted","ref":"JHN.3.16","data":{"id":"b_tmp"}}"#,
        r#"{"id":"ev_sp_1","ts":1765000001000,"app":"route.bible","kind":"schedule.plan.set","ref":null,"data":{"id":"church-2026","name":"Church 2026","readings":[{"day":1,"reading":"Genesis 1-3"},{"day":2,"reading":"Genesis 4-7"}]}}"#,
        r#"{"id":"ev_sp_2","ts":1765000002000,"app":"route.bible","kind":"schedule.prefs.set","ref":null,"data":{"activePlanId":"church-2026","startDate":"2026-01-01"}}"#,
        r#"{"id":"ev_sp_3","ts":1765000003000,"app":"route.bible","kind":"schedule.day.set","ref":null,"data":{"planId":"church-2026","date":"2026-01-01","done":true}}"#,
        r#"{"id":"ev_sp_4","ts":1765000004000,"app":"route.bible","kind":"schedule.day.set","ref":null,"data":{"planId":"church-2026","date":"2026-01-02","done":true}}"#,
        r#"{"id":"ev_sp_5","ts":1765000005000,"app":"route.bible","kind":"schedule.day.set","ref":null,"data":{"planId":"church-2026","date":"2026-01-01","done":false}}"#,
    ].join("\n");
    let rb_res = import_to_leaf(
        &rb_jsonl,
        &ImportOptions {
            filename: Some("route-bible-vault-2026-12-15.jsonl".into()),
            ..Default::default()
        },
    );
    assert_eq!(rb_res.format, "route-bible");
    assert!(rb_res.source.contains("@JHN.3.16-18"));
    assert!(rb_res.source.contains("@PSA.23.1") && !rb_res.source.contains("@PSA.23.2"));
    assert!(rb_res.source.contains("@JUD.1.24") && rb_res.source.contains("mark gold"));
    assert!(rb_res.source.contains("@ROM.8.28") && rb_res.source.contains("#saved"));
    assert!(rb_res.source.contains("Covenant love, not sentiment") && !rb_res.source.contains("Temporary draft"));
    assert!(rb_res.source.find("Covenant love").unwrap() < rb_res.source.find("Gave his one").unwrap());
    assert!(rb_res.source.contains("@GEN.4-7") && rb_res.source.contains("read 2026-01-02 [plan \"Church 2026\"]"));
    assert!(!rb_res.source.contains("@GEN.1-3"));
    assert!(parse_document(&rb_res.source).diagnostics.iter().all(|d| d.severity != "error"));
}

#[test]
fn export_markdown_and_obsidian_round_trip() {
    let sample = r#"title "Romans 8 — Life in the Spirit"
v11n org
by human:dylan
date 2026-12-16

@DEU.21.21
  note: #route-bible
    "Purge the evil from among you"

@DEU.22.21
  note: #route-bible
    - "Purge the evil from among you"
    -- Like Deuteronomy 21:21 and 1 Corinthians 5:13
    - Purging evil from around you is a recurring theme. What does this mean today?

@ROM.8
  read 2026-12-15 [plan "Church 2026", tr BSB]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  mark underline #saved [by human:coauthor]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16]
  xref -> GAL.5.16 [rel parallel, by ai:claude-sonnet-4]
  note "Forensic acquittal in Christ." #justification
  note "Second independent reflection on life in the Spirit." #spirit [by human:coauthor]

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> ROM.8.3

rule "Grace highlights"
  where text ~ "grace"
  mark gold
  tag #grace
"#;

    // 1. Clean single-file Markdown export with Book hierarchy, linked ToC, and editorial formatting
    let md = export_to_markdown(sample, &ExportMarkdownOptions::markdown_default());
    assert!(md.contains("title: \"Romans 8 — Life in the Spirit\""), "md:\n{md}");
    assert!(md.contains("by: human:dylan"));
    assert!(md.contains("v11n: org"));
    assert!(!md.contains("interleaf-generated: true"), "standalone export omits internal plumbing");
    assert!(!md.contains("\ntags: ["), "standalone export avoids frontmatter tag-union pollution");
    assert!(md.contains("<details>\n<summary><em>Contents · 2 books · 4 passages · 1 chain · 1 rule</em></summary>"), "emits collapsible muted ToC:\n{md}");
    assert!(md.contains("> - [Deuteronomy](#deuteronomy) *(2)*"), "book ToC link in muted blockquote:\n{md}");
    assert!(md.contains(">   - [Deuteronomy 21:21](#deuteronomy-2121)"), "small-doc nested passage link");
    assert!(md.contains("> - [Romans](#romans) *(2)*"));
    assert!(md.contains("> - [Chains](#chains) *(1)*"));
    assert!(md.contains("> - [Rules](#rules) *(1)*"));
    assert!(md.contains("\n</details>\n"));
    assert!(md.contains("## Deuteronomy\n\n### Deuteronomy 21:21"));
    assert!(md.contains("  - Like Deuteronomy 21:21 and 1 Corinthians 5:13"), "legacy -- bullets render as true nested Markdown bullets");
    assert!(md.contains("\n\n`#route-bible`\n"), "tags sit on clean footer line, never glued to bullets");
    assert!(md.contains("> \"no condemnation\"\n> — *Highlight: blue · BSB · `#justification`*"));
    assert!(md.contains("- **Highlight:** underline *(`#saved` · human:coauthor)*"));
    assert!(md.contains("  - → Romans 5:1, John 3:18 *(parallel · source:tsk)*"));
    assert!(md.contains("  - ↔ Isaiah 53:5 *(fulfills · ai:gemini-4-neon · verified human:dylan 2026-12-16)*"));
    assert!(md.contains("  - → Galatians 5:16 *(parallel · ai:claude-sonnet-4 · proposed)*"));
    assert!(md.contains("- **Read:** 2026-12-15 *(plan \"Church 2026\" · BSB)*"));
    assert!(md.contains("## Chains\n\n### Seed of the Woman\n\nGenesis 3:15 → Isaiah 53:5 → Romans 8:3 *(fulfills)*"));
    assert!(md.contains("## Rules\n\n- **Grace highlights**: `where text ~ \"grace\"` → mark `gold` → tag `#grace`"));

    // 2. Lossless semantic round-trip import back into .leaf (with NO opts.by/opts.title overrides!)
    let reimported = import_to_leaf(
        &md,
        &ImportOptions {
            format: Some("markdown".into()),
            ..Default::default()
        },
    );
    let parsed = parse_document(&reimported.source);
    assert!(
        parsed.diagnostics.iter().all(|d| d.severity != "error"),
        "diags: {:?}\nsource:\n{}",
        parsed.diagnostics,
        reimported.source
    );
    assert_eq!(parsed.header.title.as_deref(), Some("Romans 8 — Life in the Spirit"));
    assert_eq!(parsed.header.by.as_deref(), Some("human:dylan"));
    assert_eq!(parsed.header.v11n, "org");
    assert_eq!(parsed.header.date.as_deref(), Some("2026-12-16"));
    assert_eq!(reimported.imported_marks, 2, "marks preserved (quoted note NOT misclassified as mark)\n{}", reimported.source);
    assert_eq!(reimported.imported_notes, 4, "all 4 notes preserved including 2 separate notes on ROM.8.1-2\n{}", reimported.source);
    assert_eq!(reimported.imported_reads, 1);
    assert_eq!(parsed.chains.len(), 1, "chain round-tripped\n{}", reimported.source);
    assert_eq!(parsed.chains[0].name, "Seed of the Woman");
    assert_eq!(parsed.chains[0].rel, "fulfills");
    assert_eq!(parsed.chains[0].refs, vec!["GEN.3.15", "ISA.53.5", "ROM.8.3"]);
    assert_eq!(parsed.rules.len(), 1, "rule round-tripped\n{}", reimported.source);
    assert_eq!(parsed.rules[0].name, "Grace highlights");
    assert_eq!(parsed.rules[0].where_expr, "text ~ \"grace\"");
    assert_eq!(parsed.rules[0].style.as_deref(), Some("gold"));
    assert_eq!(parsed.rules[0].apply_tags, vec!["#grace"]);
    // 4 explicit xrefs (ROM.5.1, JHN.3.18, ISA.53.5, GAL.5.16) + 2 chain hops = 6 total xrefs
    assert_eq!(reimported.imported_xrefs, 6, "xrefs + chain hops preserved\n{}", reimported.source);
    assert!(reimported.source.contains("xref <-> ISA.53.5"), "bidirectional xref preserved\n{}", reimported.source);
    assert!(
        reimported.source.contains("verified human:dylan 2026-12-16"),
        "AI verification metadata preserved\n{}",
        reimported.source
    );
    assert!(
        reimported.source.contains("      - Like Deuteronomy 21:21 and 1 Corinthians 5:13"),
        "nested bullet indentation preserved in .leaf\n{}",
        reimported.source
    );
    assert!(
        reimported.source.contains("note \"Second independent reflection on life in the Spirit.\" #spirit [by human:coauthor]"),
        "per-note author preserved\n{}",
        reimported.source
    );

    // 3. Idempotent export -> import -> export cycle (`.md -> .leaf -> .md` is byte-identical)
    let md2 = export_to_markdown(&reimported.source, &ExportMarkdownOptions::markdown_default());
    assert!(
        md2.contains("- **Highlight:** underline *(`#saved` · human:coauthor)*"),
        "whole-verse highlight tags & author preserved:\n{md2}"
    );
    let reimported2 = import_to_leaf(
        &md2,
        &ImportOptions {
            format: Some("markdown".into()),
            ..Default::default()
        },
    );
    let md3 = export_to_markdown(&reimported2.source, &ExportMarkdownOptions::markdown_default());
    assert_eq!(md2, md3, "Markdown export is byte-identical across repeated round-trips");
    assert_eq!(reimported.source, reimported2.source, ".leaf output is byte-identical across repeated round-trips");

    // 4. Large-library ToC stays compact (book-level only when > 20 passages)
    let mut big_leaf = String::from("title \"Big Study\"\nv11n eng\nby human:dylan\n");
    for v in 1..=25 {
        big_leaf.push_str(&format!("\n@PSA.119.{v}\n  note \"Verse {v} reflection.\"\n"));
    }
    let big_md = export_to_markdown(&big_leaf, &ExportMarkdownOptions::markdown_default());
    assert!(big_md.contains("> - [Psalms](#psalms) *(25)*"));
    assert!(!big_md.contains(">   - [Psalms 119:1]"), "large library ToC stays concise at book level");

    // 5. Obsidian vault multi-file export + user note addition merge
    let vault = export_to_obsidian_vault(sample, &ExportMarkdownOptions::obsidian_default());
    assert_eq!(vault.book_count, 2);
    assert_eq!(vault.chain_count, 1);
    assert!(vault.files.iter().any(|f| f.path == "Index.md" && f.content.contains("[[Books/Romans|Romans]]")));
    assert!(vault.files.iter().any(|f| f.path == "Books/Romans.md" && f.content.contains("[[ROM.5.1]]")));
    assert!(vault.files.iter().any(|f| f.path == "Chains/Seed of the Woman.md" && f.content.contains("[[GEN.3.15|")));

    // Simulate user adding a new note in Obsidian and syncing back into study.leaf
    let user_note = "## Romans 8:28\nAll things work together for good. #providence\n";
    let imported_user = import_to_leaf(
        user_note,
        &ImportOptions {
            format: Some("obsidian".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    let synced = combine_documents_to_source(
        &[
            LeafSourceFile { name: "study.leaf".into(), source: sample.into() },
            LeafSourceFile { name: "obs.md".into(), source: imported_user.source },
        ],
        &CombineOptions { dedupe: true, ..Default::default() },
    );
    assert!(synced.source.contains("@ROM.8.28") && synced.source.contains("All things work together for good."));
    assert!(synced.source.contains("ai:gemini-4-neon"));

    // 6. Obsidian wikilinks single-file export uses folded Obsidian callout ToC & round-trips cleanly
    let obs_md = export_to_markdown(sample, &ExportMarkdownOptions::obsidian_default());
    assert!(obs_md.contains("> [!summary]- Contents · 2 books · 4 passages · 1 chain · 1 rule"), "Obsidian mode uses folded callout ToC:\n{obs_md}");
    assert!(obs_md.contains("\n\n#route-bible\n"), "Obsidian mode uses clickable #tags");
    assert!(obs_md.contains("[[ISA.53.5]]"), "Obsidian mode uses [[wikilinks]]");
    let obs_re = import_to_leaf(
        &obs_md,
        &ImportOptions {
            format: Some("obsidian".into()),
            ..Default::default()
        },
    );
    let obs_parsed = parse_document(&obs_re.source);
    assert!(obs_parsed.diagnostics.iter().all(|d| d.severity != "error"));
    assert_eq!(obs_re.imported_marks, 2);
    assert_eq!(obs_re.imported_notes, 4);
    assert_eq!(obs_re.imported_xrefs, 6);
    assert_eq!(obs_re.imported_reads, 1);
    assert_eq!(obs_parsed.chains.len(), 1);
    assert_eq!(obs_parsed.rules.len(), 1);

    // 7. Legacy Markdown export format remains backward-compatible on import
    let legacy_md = "---\ntitle: \"Legacy\"\nby: human:dylan\n---\n\n# Legacy\n\n## Romans 8:1\n\nHighlight: blue (BSB) #grace\n> \"no condemnation\"\n\nAcquittal in Christ. *(human:other)*\n\nXref: Romans 5:1 *(parallel · source:tsk)*\n\nRead: 2026-12-15 *(plan \"Year\")*\n";
    let leg_re = import_to_leaf(
        legacy_md,
        &ImportOptions {
            format: Some("markdown".into()),
            ..Default::default()
        },
    );
    assert_eq!(leg_re.imported_marks, 1);
    assert_eq!(leg_re.imported_notes, 1);
    assert_eq!(leg_re.imported_xrefs, 1);
    assert_eq!(leg_re.imported_reads, 1);
    assert!(leg_re.source.contains("[by human:other]"));
}
