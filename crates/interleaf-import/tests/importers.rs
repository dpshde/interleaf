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
v11n eng
by human:dylan
date 2026-12-16

@ROM.8
  read 2026-12-15 [plan "Church 2026"]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk]
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]
  note "Forensic acquittal in Christ." #justification

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> ROM.8.3
"#;

    // 1. Clean single-file Markdown export
    let md = export_to_markdown(sample, &ExportMarkdownOptions::markdown_default());
    assert!(md.contains("title: \"Romans 8 — Life in the Spirit\""));
    assert!(md.contains("## Romans 8:1-2") || md.contains("## Romans 8:1–2"));
    assert!(md.contains("Highlight: blue (BSB) #justification"));
    assert!(md.contains("> \"no condemnation\""));
    assert!(md.contains("Forensic acquittal in Christ."));
    assert!(md.contains("ai:gemini-4-neon · proposed"), "AI provenance preserved visibly in Markdown");
    assert!(md.contains("Read: 2026-12-15 *(plan \"Church 2026\")*"));
    assert!(md.contains("## Chains"));

    // 2. Round-trip import back into .leaf produces 0 errors and preserves marks, notes, xrefs, reads
    let reimported = import_to_leaf(
        &md,
        &ImportOptions {
            format: Some("markdown".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    let parsed = parse_document(&reimported.source);
    assert!(parsed.diagnostics.iter().all(|d| d.severity != "error"), "diags: {:?}", parsed.diagnostics);
    assert_eq!(reimported.imported_marks, 1);
    assert_eq!(reimported.imported_notes, 1);
    assert_eq!(reimported.imported_xrefs, 3);
    assert_eq!(reimported.imported_reads, 1);

    // 3. Obsidian vault multi-file export + user note addition merge
    let vault = export_to_obsidian_vault(sample, &ExportMarkdownOptions::obsidian_default());
    assert_eq!(vault.book_count, 1);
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
}
