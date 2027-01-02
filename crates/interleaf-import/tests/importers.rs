use interleaf_core::{
    combine_documents_to_source, format_document, parse_document, Artifact, CombineOptions,
    LeafSourceFile, ParsedDocument,
};
use interleaf_import::{
    detect_import_format, export_to_csv, export_to_html, export_to_json, export_to_markdown,
    export_to_obsidian_vault, import_to_leaf, normalize_date, ExportMarkdownOptions, ImportOptions,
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
    assert!(md.contains("v11n: eng"));
    assert!(!md.contains("interleaf-generated: true"), "standalone export omits internal plumbing");
    assert!(!md.contains("\ntags: ["), "standalone export avoids frontmatter tag-union pollution");
    assert!(md.contains("<details>\n<summary><em>Contents · 2 books · 4 passages · 1 chain · 1 rule</em></summary>"), "emits collapsible muted ToC:\n{md}");
    assert!(md.contains("> - [Deuteronomy](#deuteronomy) *(2)*"), "book ToC link in muted blockquote:\n{md}");
    assert!(md.contains(">   - [Deuteronomy 21:21](#deuteronomy-2121)"), "small-doc nested passage link");
    assert!(md.contains("> - [Romans](#romans) *(2)*"));
    assert!(md.contains("> - [Chains](#chains) *(1)*"));
    assert!(md.contains("> - [Rules](#rules) *(1)*"));
    assert!(md.contains("\n</details>\n"));
    assert!(md.contains("## Deuteronomy\n\n### [Deuteronomy 21:21](https://route.bible/deu.21.21)"), "passage heading links to route.bible:\n{md}");
    assert!(
        md.contains("  - Like [Deuteronomy 21:21](https://route.bible/deu.21.21) and [1 Corinthians 5:13](https://route.bible/1co.5.13)"),
        "legacy -- bullets become nested Markdown bullets with auto-linked Bible refs:\n{md}"
    );
    assert!(md.contains("\n\n`#route-bible`\n"), "tags sit on clean footer line, never glued to bullets");
    assert!(md.contains("> ==no condemnation==\n> — *Highlight: blue · BSB · `#justification`*"), "quoted highlight uses ==MD== with color note:\n{md}");
    assert!(md.contains("- ==Highlight== *(underline · `#saved` · human:coauthor)*"), "whole-verse highlight uses ==Highlight== with color note:\n{md}");
    assert!(md.contains("  - → [Romans 5:1](https://route.bible/rom.5.1), [John 3:18](https://route.bible/jhn.3.18) *(parallel · source:tsk)*"));
    assert!(md.contains("  - ↔ [Isaiah 53:5](https://route.bible/isa.53.5) *(fulfills · ai:gemini-4-neon · verified human:dylan 2026-12-16)*"));
    assert!(md.contains("  - → [Galatians 5:16](https://route.bible/gal.5.16) *(parallel · ai:claude-sonnet-4 · proposed)*"));
    assert!(md.contains("- **Read:** 2026-12-15 *(plan \"Church 2026\" · BSB)*"));
    assert!(md.contains("## Chains\n\n### Seed of the Woman\n\n[Genesis 3:15](https://route.bible/gen.3.15) → [Isaiah 53:5](https://route.bible/isa.53.5) → [Romans 8:3](https://route.bible/rom.8.3) *(fulfills)*"));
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
    assert_eq!(parsed.header.v11n, "eng");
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
        reimported.source.contains("note: #spirit [by human:coauthor]\n    Second independent reflection on life in the Spirit."),
        "per-note author preserved\n{}",
        reimported.source
    );

    // 3. Idempotent export -> import -> export cycle (`.md -> .leaf -> .md` is byte-identical)
    let md2 = export_to_markdown(&reimported.source, &ExportMarkdownOptions::markdown_default());
    assert!(
        md2.contains("- ==Highlight== *(underline · `#saved` · human:coauthor)*"),
        "whole-verse highlight tags & author preserved:\n{md2}"
    );
    assert!(
        !reimported.source.contains("https://route.bible/"),
        "auto-linked route.bible URLs unwrap cleanly back to plain refs in .leaf:\n{}",
        reimported.source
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

#[derive(Debug, PartialEq, Eq)]
struct SemanticSnapshot {
    title: Option<String>,
    v11n: String,
    by: Option<String>,
    date: Option<String>,
    marks: Vec<String>,
    notes: Vec<String>,
    xrefs: Vec<String>,
    reads: Vec<String>,
    chains: Vec<String>,
    rules: Vec<String>,
}

fn semantic_snapshot(doc: &ParsedDocument) -> SemanticSnapshot {
    let mut marks = Vec::new();
    let mut notes = Vec::new();
    let mut xrefs = Vec::new();
    let mut reads = Vec::new();
    for a in &doc.artifacts {
        match a {
            Artifact::Mark {
                ref_str,
                style,
                quote,
                tr,
                tags,
                blame,
                ..
            } => {
                let mut t = tags.clone();
                t.sort();
                marks.push(format!(
                    "{ref_str}|{style}|{:?}|{:?}|{:?}|{}|{:?}|{:?}|{:?}",
                    quote, tr, t, blame.by, blame.verified_by, blame.verified_date, blame.date
                ));
            }
            Artifact::Note {
                ref_str,
                text,
                tags,
                blame,
                ..
            } => {
                let mut t = tags.clone();
                t.sort();
                notes.push(format!(
                    "{ref_str}|{text}|{:?}|{}|{:?}|{:?}|{:?}",
                    t, blame.by, blame.verified_by, blame.verified_date, blame.date
                ));
            }
            Artifact::Xref {
                from,
                to,
                bidirectional,
                rel,
                blame,
                from_chain,
                ..
            } => {
                xrefs.push(format!(
                    "{from}|{to}|{bidirectional}|{rel}|{from_chain}|{}|{:?}|{:?}|{:?}",
                    blame.by, blame.verified_by, blame.verified_date, blame.date
                ));
            }
            Artifact::Read {
                ref_str,
                date,
                plan,
                tr,
                tags,
                blame,
                ..
            } => {
                let mut sorted_tags = tags.clone();
                sorted_tags.sort();
                reads.push(format!("{ref_str}|{date}|{:?}|{:?}|{:?}|{}", plan, tr, sorted_tags, blame.by));
            }
        }
    }
    marks.sort();
    notes.sort();
    xrefs.sort();
    reads.sort();

    let mut chains: Vec<String> = doc
        .chains
        .iter()
        .map(|c| {
            format!(
                "{}|{}|{:?}|{}|{:?}|{:?}|{:?}",
                c.name, c.rel, c.refs, c.blame.by, c.blame.verified_by, c.blame.verified_date, c.blame.date
            )
        })
        .collect();
    chains.sort();

    let mut rules: Vec<String> = doc
        .rules
        .iter()
        .map(|r| {
            let mut mt = r.tags.clone();
            mt.sort();
            let mut at = r.apply_tags.clone();
            at.sort();
            format!(
                "{}|{}|{:?}|{:?}|{:?}|{}|{:?}|{:?}|{:?}",
                r.name,
                r.where_expr,
                r.style,
                mt,
                at,
                r.blame.by,
                r.blame.verified_by,
                r.blame.verified_date,
                r.blame.date
            )
        })
        .collect();
    rules.sort();

    SemanticSnapshot {
        title: doc.header.title.clone(),
        v11n: doc.header.v11n.clone(),
        by: doc.header.by.clone(),
        date: doc.header.date.clone(),
        marks,
        notes,
        xrefs,
        reads,
        chains,
        rules,
    }
}

#[test]
fn strict_100_percent_semantic_round_trip_and_date_normalization() {
    // 1. Explicit calendar date standardization (zero relative-date rewriting)
    assert_eq!(normalize_date(Some("2026-12-15")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("2026-3-5")).as_deref(), Some("2026-03-05"));
    assert_eq!(normalize_date(Some("2026/3/5")).as_deref(), Some("2026-03-05"));
    assert_eq!(normalize_date(Some("12/15/2026")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("12-15-2026")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("Dec 15, 2026")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("Dec. 15th, 2026")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("15 Dec 2026")).as_deref(), Some("2026-12-15"));
    assert_eq!(normalize_date(Some("1st September, 2025")).as_deref(), Some("2025-09-01"));
    assert_eq!(normalize_date(Some("2026-02-30")), None);
    assert_eq!(normalize_date(Some("yesterday")), None);
    assert_eq!(normalize_date(Some("Dec 15")), None);

    // 2. Kitchen-sink .leaf with per-artifact dates, rule mark tags, verified AI, nested bullets, <-> xrefs
    let kitchen_sink = r#"title "Complete Round-Trip Study"
v11n eng
by human:dylan
date 2026-12-16

@DEU.22.21
  note: #route-bible [date 2025-08-19]
    - "Purge the evil from among you"
      - Like Deuteronomy 21:21 and 1 Corinthians 5:13
    - Purging evil from around you is a recurring theme.

@ROM.8
  read 2026-12-15 [plan "Church 2026", tr BSB]
  read 2026-12-16 [tr KJV, by human:coauthor]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB, date 2025-09-02]
  mark underline #saved [by human:coauthor, date 2026-01-10]
  xref -> ROM.5.1, JHN.3.18 [rel parallel, by source:tsk, date 2025-11-01]
  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16, date 2026-12-10]
  note "Forensic acquittal in Christ." #justification [date 2025-09-03]
  note "Second independent reflection." #spirit [by human:coauthor, date 2026-02-14]

chain "Seed of the Woman" [rel fulfills, date 2026-06-01]
  GEN.3.15 -> ISA.53.5 -> ROM.8.3

rule "Promise highlights" [by human:coauthor, date 2026-07-04]
  where text ~ "promise"
  mark gold #promise
  tag #covenant
"#;

    for (label, opts, import_fmt) in [
        ("standard-md", ExportMarkdownOptions::markdown_default(), "markdown"),
        ("obsidian-md", ExportMarkdownOptions::obsidian_default(), "obsidian"),
    ] {
        let before = parse_document(kitchen_sink);
        assert!(before.diagnostics.iter().all(|d| d.severity != "error"));
        let md = export_to_markdown(kitchen_sink, &opts);
        let back = import_to_leaf(
            &md,
            &ImportOptions {
                format: Some(import_fmt.into()),
                ..Default::default()
            },
        );
        let after = parse_document(&back.source);
        assert!(
            after.diagnostics.iter().all(|d| d.severity != "error"),
            "{label} diags: {:?}\nmd:\n{md}\nback:\n{}",
            after.diagnostics,
            back.source
        );
        assert_eq!(
            semantic_snapshot(&before),
            semantic_snapshot(&after),
            "{label} 100% semantic round-trip mismatch!\nmd:\n{md}\nback:\n{}",
            back.source
        );
    }

    // 3. Every repository example .leaf file must round-trip 100% semantically
    let example_files = [
        include_str!("../../../examples/romans-8-study.leaf"),
        include_str!("../../../examples/strongs-chesed.leaf"),
    ];
    for (idx, src) in example_files.iter().enumerate() {
        let before = parse_document(src);
        let md = export_to_markdown(src, &ExportMarkdownOptions::markdown_default());
        let back = import_to_leaf(
            &md,
            &ImportOptions {
                format: Some("markdown".into()),
                ..Default::default()
            },
        );
        let after = parse_document(&back.source);
        assert!(
            after.diagnostics.iter().all(|d| d.severity != "error"),
            "example[{idx}] diags: {:?}\nback:\n{}",
            after.diagnostics,
            back.source
        );
        assert_eq!(
            semantic_snapshot(&before),
            semantic_snapshot(&after),
            "example[{idx}] 100% semantic round-trip mismatch!\nmd:\n{md}\nback:\n{}",
            back.source
        );
    }

    // 4. Explicit human-typed dates in Markdown metadata normalize cleanly to ISO YYYY-MM-DD
    let human_dates_md = "---\ntitle: \"Human Dates\"\nby: human:dylan\ndate: Dec. 15th, 2026\n---\n\n## Romans\n\n### Romans 8:1\n\n> ==no condemnation==\n> — *Highlight: blue · 2 Sep 2025*\n\nNote written yesterday remains untouched.\n\n*(15th January, 2026)*\n\n- **Read:** 12/15/2026\n";
    let imported = import_to_leaf(
        human_dates_md,
        &ImportOptions {
            format: Some("markdown".into()),
            ..Default::default()
        },
    );
    let p = parse_document(&imported.source);
    assert_eq!(p.header.date.as_deref(), Some("2026-12-15"));
    assert!(imported.source.contains("Note written yesterday remains untouched."), "prose relative words never rewritten");
    assert!(imported.source.contains("date 2025-09-02"), "mark explicit date normalized:\n{}", imported.source);
    assert!(imported.source.contains("date 2026-01-15"), "note explicit date normalized:\n{}", imported.source);
    assert!(imported.source.contains("read 2026-12-15"), "read explicit date normalized:\n{}", imported.source);
}

#[test]
fn html_olive_tree_readwise_import_and_html_csv_json_exports() {
    // 1. Logos Print/Export Web Page (.html) & HTML entity decoding
    let logos_html = r#"<!doctype html>
<html>
<head><title>Logos Notes</title><style>.hidden { color: red; }</style></head>
<body>
  <script>alert("ignore me")</script>
  <h1>Romans Study &mdash; Logos</h1>
  <h2><a href="https://ref.ly/Rom8.1-2">Romans 8:1&ndash;2</a></h2>
  <blockquote>&ldquo;no condemnation&rdquo;</blockquote>
  <p>Forensic acquittal &amp; union with Christ.</p>
  <h3><a href="https://ref.ly/Ps23.1"></a></h3>
  <ul><li>The LORD is my shepherd #trust</li></ul>
</body>
</html>"#;
    let html_res = import_to_leaf(
        logos_html,
        &ImportOptions {
            filename: Some("logos-notes.html".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(html_res.format, "html");
    assert_eq!(html_res.imported_marks, 1, "html_res:\n{}", html_res.source);
    assert_eq!(html_res.imported_notes, 2, "html_res:\n{}", html_res.source);
    assert!(html_res.source.contains("@ROM.8.1-2"));
    assert!(html_res.source.contains("no condemnation"));
    assert!(html_res.source.contains("Forensic acquittal & union with Christ."));
    assert!(html_res.source.contains("@PSA.23.1") && html_res.source.contains("#trust"));
    assert!(!html_res.source.contains("alert("));
    assert!(!html_res.source.contains(".hidden"));
    assert!(parse_document(&html_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    // Explicit `--from logos` on HTML input also strips HTML cleanly
    let logos_explicit = import_to_leaf(
        logos_html,
        &ImportOptions {
            format: Some("logos".into()),
            ..Default::default()
        },
    );
    assert_eq!(logos_explicit.imported_marks, 1);
    assert_eq!(logos_explicit.imported_notes, 2);

    // 2. Olive Tree official CSV export (Category -> tag, Annotation Type = Bookmark, Date Created)
    let olive_csv = "Reference,Verse Text,Note Text,Annotation Type,Highlight Color,Tags,Category,Date Created\n\
\"John 3:16\",\"For God so loved the world\",\"Gospel summary\",\"Highlight\",\"Blue\",\"gospel\",\"Sermons\",\"Dec 15, 2026\"\n\
\"Psalm 23:1\",\"\",\"\",\"Bookmark\",\"\",\"\",\"Devotional\",\"2026-12-10\"\n";
    let olive_res = import_to_leaf(
        olive_csv,
        &ImportOptions {
            format: Some("olive-tree".into()),
            filename: Some("olive-tree-notes.csv".into()),
            ..Default::default()
        },
    );
    assert_eq!(olive_res.format, "csv");
    assert_eq!(olive_res.imported_marks, 2, "olive:\n{}", olive_res.source);
    assert_eq!(olive_res.imported_notes, 1, "olive:\n{}", olive_res.source);
    assert!(olive_res.source.contains("@JHN.3.16"));
    assert!(olive_res.source.contains("#sermons") && olive_res.source.contains("#gospel"));
    assert!(olive_res.source.contains("date 2026-12-15"));
    assert!(olive_res.source.contains("@PSA.23.1") && olive_res.source.contains("#bookmark") && olive_res.source.contains("#devotional"));
    assert!(parse_document(&olive_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    // 3. Readwise CSV export (numeric Kindle Location, Bible ref inside Note/Highlight, tr in Book Title)
    let readwise_csv = "Highlight,Book Title,Book Author,Note,Location,Color,Tags,Highlighted Date\n\
\"There is therefore now no condemnation for those who are in Christ Jesus.\",\"The Holy Bible (ESV)\",\"Crossway\",\"Romans 8:1 — core promise\",412,yellow,justification,2026-11-05T10:00:00Z\n";
    let rw_res = import_to_leaf(
        readwise_csv,
        &ImportOptions {
            format: Some("readwise".into()),
            filename: Some("readwise-data.csv".into()),
            ..Default::default()
        },
    );
    assert_eq!(rw_res.format, "csv");
    assert_eq!(rw_res.imported_marks, 1, "readwise:\n{}", rw_res.source);
    assert_eq!(rw_res.imported_notes, 1, "readwise:\n{}", rw_res.source);
    assert!(rw_res.source.contains("@ROM.8.1"));
    assert!(rw_res.source.contains("tr ESV"));
    assert!(rw_res.source.contains("#justification"));
    assert!(parse_document(&rw_res.source).diagnostics.iter().all(|d| d.severity != "error"));

    // 4. Self-contained printable HTML export + XSS safety + re-importability
    let rich_leaf = r#"title "Heirloom <Study> & Notes"
v11n eng
by human:dylan
date 2026-12-17

@ROM.8
  read 2026-12-15 [plan "Church 2026", tr BSB]

@ROM.8.1-2
  mark blue "no condemnation" #justification [tr BSB]
  xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16]
  xref -> GAL.5.16 [rel parallel, by ai:claude-sonnet-4]
  note: #justification
    - Forensic acquittal in Christ, answering [[ROM.5.16]].
    - Safe escaping: <script>alert(1)</script> & quotes.

chain "Seed of the Woman" [rel fulfills]
  GEN.3.15 -> ISA.53.5 -> ROM.8.3

rule "Grace highlights"
  where text ~ "grace"
  mark gold
  tag #grace
"#;
    let html_out = export_to_html(rich_leaf, true);
    assert!(html_out.starts_with("<!doctype html>"));
    assert!(html_out.contains("@media print"));
    assert!(html_out.contains("window.print()"));
    assert!(html_out.contains("Heirloom &lt;Study&gt; &amp; Notes"));
    assert!(!html_out.contains("<script>alert(1)</script>"), "must escape raw HTML inside notes");
    assert!(html_out.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert!(html_out.contains("class=\"prov prov-verified\""));
    assert!(html_out.contains("class=\"prov prov-ai\""));
    assert!(html_out.contains("https://route.bible/rom.5.16"));
    assert!(html_out.contains("Seed of the Woman"));
    assert!(html_out.contains("Grace highlights"));

    // Re-importing Interleaf archival HTML recovers the exact canonical .leaf losslessly
    // (including without a filename hint, proving embedded .leaf never mis-detects as raw leaf)
    let html_back = import_to_leaf(&html_out, &ImportOptions::default());
    assert_eq!(html_back.format, "html");
    assert_eq!(
        html_back.source,
        interleaf_core::format_document(rich_leaf),
        "archival HTML round-trip must be byte-for-byte lossless:\n{}",
        html_back.source
    );
    assert_eq!(html_back.imported_marks, 1);
    assert_eq!(html_back.imported_notes, 1);
    assert_eq!(html_back.imported_xrefs, 4); // 2 direct xrefs + 2 chain hops
    assert_eq!(html_back.imported_reads, 1);
    assert!(parse_document(&html_back.source).diagnostics.iter().all(|d| d.severity != "error"));

    // Intra-study xrefs, [[REF]] links, and chain hops link locally to `#passage` anchors first,
    // and include_rules=false omits rules from both rendered view and embedded lossless archive.
    let linked_leaf = r#"title "Intra-Study Links"
v11n eng
by human:dylan

@ROM.8.1-2
  xref -> ISA.53.5 [rel fulfills]
  note:
    See [[ISA.53.5]] and external [[ROM.5.16]].
    Literal closing tag test: </pre> survives round-trip.

@ISA.53.5
  mark gold "wounded for our transgressions"

chain "Acquittal"
  ISA.53.5 -> ROM.8.1-2 -> JHN.3.18

rule "Gold"
  where text ~ "grace"
  mark gold
"#;
    let linked_html = export_to_html(linked_leaf, false);
    assert!(linked_html.contains("id=\"isaiah-535\"") && linked_html.contains("href=\"#isaiah-535\""), "in-study xref/link must resolve to local anchor");
    assert!(linked_html.contains("id=\"romans-812\"") && linked_html.contains("href=\"#romans-812\""), "in-study chain hop must resolve to local anchor");
    assert!(linked_html.contains("href=\"https://route.bible/rom.5.16\""), "out-of-study ref keeps route.bible link");
    assert!(linked_html.contains("href=\"https://route.bible/jhn.3.18\""), "out-of-study chain hop keeps route.bible link");
    assert!(!linked_html.contains("rule \"Gold\""), "include_rules=false must omit rules from embedded archive too");
    let linked_back = import_to_leaf(&linked_html, &ImportOptions::default());
    assert_eq!(linked_back.format, "html");
    assert!(linked_back.source.contains("Literal closing tag test: </pre> survives round-trip."), "escaped </pre> inside note must survive round-trip");
    assert!(linked_back.source.contains("mark gold \"wounded for our transgressions\""));
    assert!(parse_document(&linked_back.source).diagnostics.iter().all(|d| d.severity != "error"));

    // 5. CSV export + round-trip re-import (preserving marks, notes, bidirectional xrefs, reads & verified blame)
    let csv_out = export_to_csv(rich_leaf);
    assert!(csv_out.starts_with("Reference,Kind,Style,Quote,Note,Xref,Rel,Tags,Translation,Date,Plan,By,Verified,VerifiedDate\n"));
    assert!(csv_out.contains("ROM.8.1-2,mark,blue,no condemnation"));
    assert!(
        csv_out.contains("ROM.8.1-2,xref,,,,<-> ISA.53.5,fulfills,,,2026-12-17,,ai:gemini-4-neon,human:dylan,2026-12-16"),
        "csv_out:\n{csv_out}"
    );
    assert!(csv_out.contains("ROM.8,read,,,,,,,BSB,2026-12-15,Church 2026,human:dylan,,"));

    let csv_back = import_to_leaf(
        &csv_out,
        &ImportOptions {
            format: Some("csv".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    let csv_doc = parse_document(&csv_back.source);
    assert!(csv_doc.diagnostics.iter().all(|d| d.severity != "error"), "csv back:\n{}", csv_back.source);
    assert_eq!(csv_back.imported_marks, 1);
    assert_eq!(csv_back.imported_notes, 1);
    assert_eq!(csv_back.imported_xrefs, 2);
    assert_eq!(csv_back.imported_reads, 1);
    assert!(
        csv_back.source.contains("xref <-> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16"),
        "csv_back:\n{}",
        csv_back.source
    );

    // 6. JSON export + round-trip re-import
    let json_out = export_to_json(rich_leaf);
    assert!(json_out.contains("\"header\"") && json_out.contains("\"artifacts\""));
    let json_back = import_to_leaf(
        &json_out,
        &ImportOptions {
            format: Some("json".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert!(parse_document(&json_back.source).diagnostics.iter().all(|d| d.severity != "error"));
    assert!(json_back.source.contains("verified human:dylan 2026-12-16"), "json_back:\n{}", json_back.source);
}

#[test]
fn importer_youversion_platform_api_v1_payload() {
    let payload = r#"{
  "source": "youversion-platform",
  "notes": [
    {
      "id": "40638",
      "title": "Gospel summary",
      "content": "God's love is active, not abstract.",
      "color": "44aa44",
      "passage": { "bible_id": 111, "passage_id": "JHN.3.16+JHN.3.17", "version_abbreviation": "NIV" },
      "tags": ["grace", "gospel"],
      "status": "private",
      "created_dt": "2026-03-14T15:00:00Z"
    },
    {
      "id": "40639",
      "title": null,
      "content": "Paired verses in Romans 8.",
      "color": null,
      "passage": { "bible_id": 59, "passage_id": "ROM.8.1+ROM.8.28", "version_abbreviation": "ESV" },
      "tags": [],
      "status": "private",
      "created_dt": "2026-04-02T10:00:00Z"
    }
  ],
  "highlights": [
    { "bible_id": 111, "passage_id": "PSA.23.1", "color": "00d6ff", "version_abbreviation": "NIV" },
    { "bible_id": 111, "passage_id": "PSA.23.2", "color": "fffe00", "version_abbreviation": "NIV" },
    { "bible_id": 111, "passage_id": "PSA.23.3", "color": "ff95ef", "version_abbreviation": "NIV" },
    { "bible_id": 111, "passage_id": "PSA.23.4", "color": "e99cf5", "version_abbreviation": "NIV" },
    { "bible_id": 111, "passage_id": "PSA.23.5", "color": "f8b878", "version_abbreviation": "NIV" },
    { "bible_id": 111, "passage_id": "PSA.23.6", "color": "888888", "version_abbreviation": "NIV" }
  ]
}"#;
    let res = import_to_leaf(
        payload,
        &ImportOptions {
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.format, "youversion");
    assert_eq!(res.imported_marks, 7, "source:\n{}", res.source);
    assert_eq!(res.imported_notes, 3, "source:\n{}", res.source);
    assert!(res.source.contains("@JHN.3.16-17"), "contiguous + collapsed:\n{}", res.source);
    assert!(res.source.contains("mark green #gospel #grace [date 2026-03-14, tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("Gospel summary") && res.source.contains("God's love is active"), "source:\n{}", res.source);
    assert!(res.source.contains("@ROM.8.1") && res.source.contains("@ROM.8.28"), "non-contiguous + kept:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.1\n  mark blue [tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.2\n  mark gold [tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.3\n  mark pink [tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.4\n  mark purple [tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.5\n  mark orange [tr NIV]"), "source:\n{}", res.source);
    assert!(res.source.contains("@PSA.23.6\n  mark underline [tr NIV]"), "source:\n{}", res.source);
    assert!(parse_document(&res.source).diagnostics.iter().all(|d| d.severity != "error"));

    // Raw single-endpoint /v1/notes collection envelope (`{ "data": [...] }`)
    let raw_page = r#"{"data":[{"id":"1","content":"Single page note","passage":{"bible_id":111,"passage_id":"MAT.5.3"},"status":"private"}],"next_page_token":null}"#;
    let page_res = import_to_leaf(raw_page, &ImportOptions::default());
    assert_eq!(page_res.format, "youversion");
    assert_eq!(page_res.imported_notes, 1);
    assert!(page_res.source.contains("@MAT.5.3"));
}

fn assert_clean_idempotent_leaf(src: &str, label: &str) {
    let doc = parse_document(src);
    let errs: Vec<_> = doc
        .diagnostics
        .iter()
        .filter(|d| d.severity == "error")
        .collect();
    assert!(
        errs.is_empty(),
        "{label}: expected 0 parse errors, got {errs:?}\n---\n{src}"
    );
    let formatted = format_document(src);
    assert_eq!(
        formatted, src,
        "{label}: expected format_document(src) == src (idempotent)"
    );
}

#[test]
fn importer_helloao_commentaries_all_modes() {
    // 1. Tyndale Open Study Notes (complete.simple.json + book intro + pericope promotion + inline refs)
    let tyndale = r#"{
      "commentary": { "id": "tyndale", "name": "Tyndale Open Study Notes", "availableFormats": ["json"] },
      "books": [
        {
          "id": "ROM",
          "name": "Romans",
          "introduction": "Paul explains the Good News; see Hab 2:4 and Isa 53:5.",
          "chapters": [
            {
              "chapter": {
                "number": 8,
                "content": [
                  { "type": "verse", "number": 1, "text": "8:1–4 So now there is no condemnation: Paul answers Rom 7:23 and points to life in Christ." },
                  { "type": "verse", "number": 99, "text": "Out of bounds verse should be skipped cleanly." }
                ]
              }
            }
          ]
        }
      ]
    }"#;
    assert_eq!(detect_import_format(tyndale, Some("tyndale.json")), "helloao");
    let tyndale_res = import_to_leaf(tyndale, &ImportOptions::default());
    assert_eq!(tyndale_res.format, "helloao");
    assert_eq!(tyndale_res.imported_notes, 2);
    assert_eq!(tyndale_res.skipped, 1);
    assert!(tyndale_res.source.contains("by source:tyndale"));
    assert!(tyndale_res.source.contains("@ROM\n  note: #introduction"));
    assert!(tyndale_res.source.contains("[[HAB.2.4]]"));
    assert!(tyndale_res.source.contains("[[ISA.53.5]]"));
    assert!(tyndale_res.source.contains("@ROM.8.1-4"));
    assert!(tyndale_res.source.contains("[[ROM.7.23]]"));
    assert_clean_idempotent_leaf(&tyndale_res.source, "helloao-tyndale");

    // 2. Geneva Bible Notes (strips {1} verse header, splits (1)/(a) footnotes, links Ro 1:16)
    let geneva = r#"{
      "commentary": { "id": "geneva", "name": "Geneva Bible Translation Notes" },
      "book": { "id": "ROM", "commentaryId": "geneva" },
      "chapter": {
        "number": 8,
        "content": [
          {
            "type": "verse",
            "number": 1,
            "content": [
              "[There is] {1} therefore now no condemnation to them which are in Christ Jesus, who {2} walk not after the {a} flesh.\n(1) A conclusion from Ro 1:16 to this verse. (2) The fruits of sanctification. (a) Guided by the Spirit."
            ]
          },
          {
            "type": "verse",
            "number": 3,
            "content": [
              "{3} Concerning his {d} Son Jesus Christ.\n(3) By declaring the sum of the Gospel. (d) Plain testimony of Christ."
            ]
          }
        ]
      }
    }"#;
    let geneva_res = import_to_leaf(geneva, &ImportOptions::default());
    assert_eq!(geneva_res.format, "helloao");
    assert_eq!(geneva_res.imported_notes, 2);
    assert!(!geneva_res.source.contains("{1}") && !geneva_res.source.contains("{3}"));
    assert!(geneva_res.source.contains("- (1) A conclusion from [[ROM.1.16]]"));
    assert!(geneva_res.source.contains("- (3) By declaring the sum of the Gospel."));
    assert!(geneva_res.source.contains("- (d) Plain testimony of Christ."));
    assert!(geneva_res.source.contains("- (2) The fruits of sanctification."));
    assert!(geneva_res.source.contains("- (a) Guided by the Spirit."));
    assert_clean_idempotent_leaf(&geneva_res.source, "helloao-geneva");

    // 3. John Calvin (pericope header + strips alternating KJV/Latin verses)
    let calvin = r#"{
      "commentary": { "id": "john-calvin", "name": "John Calvin's Commentaries" },
      "book": { "id": "ROM", "commentaryId": "john-calvin" },
      "chapter": {
        "number": 8,
        "content": [
          {
            "type": "verse",
            "number": 1,
            "content": [
              "Romans 8:1-4\n\n1. There is therefore now no condemnation.\n\n1. Nulla igitur condemnatio.\n\n2. For the law of the Spirit of life.\n\n2. Lex enim Spiritus vitae.\n\n1. There is then, etc. After describing the conflict of Rom 7:15, Paul turns to comfort."
            ]
          }
        ]
      }
    }"#;
    let calvin_res = import_to_leaf(calvin, &ImportOptions::default());
    assert_eq!(calvin_res.format, "helloao");
    assert!(calvin_res.source.contains("@ROM.8.1-4"));
    assert!(!calvin_res.source.contains("Nulla igitur condemnatio"));
    assert!(calvin_res.source.contains("After describing the conflict of [[ROM.7.15]]"));
    assert_clean_idempotent_leaf(&calvin_res.source, "helloao-calvin");

    // 4. Aquinas Catena Aurea (promotes MAT.5.1-3 + splits Father provenance)
    let catena = r#"{
      "commentary": { "id": "catena", "name": "Catena Aurea (Thomas Aquinas)" },
      "book": { "id": "MAT", "commentaryId": "catena" },
      "chapter": {
        "number": 5,
        "content": [
          {
            "type": "verse",
            "number": 1,
            "content": [
              "Ver. 1. And seeing the multitudes. 2. And He opened His mouth. 3. Blessed are the poor.\nPseudo-Chrysostom: Every man rejoices in his craft [Matt 4:14].\nAug., de Cons. Evan., ii, 19: He went up to teach the disciples, as in Luke 6:20."
            ]
          }
        ]
      }
    }"#;
    let catena_res = import_to_leaf(catena, &ImportOptions::default());
    assert_eq!(catena_res.format, "helloao");
    assert_eq!(catena_res.imported_notes, 2);
    assert!(catena_res.source.contains("@MAT.5.1-3"));
    assert!(catena_res.source.contains("[by source:pseudo-chrysostom]"));
    assert!(catena_res.source.contains("[[MAT.4.14]]") && !catena_res.source.contains("[[[MAT.4.14]]]"));
    assert!(catena_res.source.contains("[by source:augustine]"));
    assert!(catena_res.source.contains("(de Cons. Evan., ii, 19)"));
    assert!(catena_res.source.contains("[[LUK.6.20]]"));
    assert_clean_idempotent_leaf(&catena_res.source, "helloao-catena");

    // 5. Scripture Passages Quoting Scripture -> typed xrefs
    let qp = r#"{
      "commentary": { "id": "quotingpassages", "name": "Scripture Passages Quoting Scripture" },
      "book": { "id": "GEN", "commentaryId": "quotingpassages", "introduction": "REFERENCES IN Gen" },
      "chapter": {
        "number": 1,
        "content": [
          { "type": "verse", "number": 1, "content": ["Cited in: Heb 11:3;\nFulfilled in: John 1:1;"] },
          { "type": "verse", "number": 2, "content": ["Possibly alludes to: Job 38:4;\nRelated to: Ps 33:6;"] }
        ]
      }
    }"#;
    let qp_res = import_to_leaf(qp, &ImportOptions::default());
    assert_eq!(qp_res.format, "helloao");
    assert_eq!(qp_res.imported_xrefs, 4);
    assert_eq!(qp_res.imported_notes, 0, "boilerplate intro skipped:\n{}", qp_res.source);
    assert!(qp_res.source.contains("@HEB.11.3\n  xref -> GEN.1.1 [rel quotes]"));
    assert!(qp_res.source.contains("@JHN.1.1\n  xref -> GEN.1.1 [rel fulfills]"));
    assert!(qp_res.source.contains("xref -> JOB.38.4 [rel alludes]"));
    assert!(qp_res.source.contains("xref <-> PSA.33.6 [rel parallel]"));
    assert_clean_idempotent_leaf(&qp_res.source, "helloao-quotingpassages");

    // 6. HelloAO TSK -> chapter outline + contextual cross-references
    let tsk = r#"{
      "commentary": { "id": "tsk", "name": "Treasury of Scripture Knowledge" },
      "book": { "id": "ROM", "commentaryId": "tsk" },
      "chapter": {
        "number": 8,
        "content": [
          {
            "type": "verse",
            "number": 1,
            "content": [
              "1 They that are in Christ, are free from condemnation.\nno.\n4:7,8; 5:1; Isa 54:17; Joh 3:18,19; 5:24; Ga 3:13\nwho.\n4,14; Tit 2:11-14"
            ]
          }
        ]
      }
    }"#;
    let tsk_res = import_to_leaf(tsk, &ImportOptions::default());
    assert_eq!(tsk_res.format, "helloao");
    assert_eq!(tsk_res.imported_notes, 1);
    assert!(tsk_res.imported_xrefs >= 9, "tsk:\n{}", tsk_res.source);
    assert!(tsk_res.source.contains("@ROM.8\n  note: #outline"));
    let tsk_doc = parse_document(&tsk_res.source);
    let tsk_targets: Vec<&str> = tsk_doc
        .artifacts
        .iter()
        .filter_map(|a| match a {
            Artifact::Xref { to, .. } => Some(to.as_str()),
            _ => None,
        })
        .collect();
    for expected in [
        "ROM.4.7",
        "ROM.4.8",
        "ROM.5.1",
        "ISA.54.17",
        "JHN.3.18",
        "JHN.3.19",
        "JHN.5.24",
        "GAL.3.13",
        "ROM.8.4",
        "ROM.8.14",
        "TIT.2.11-14",
    ] {
        assert!(
            tsk_targets.contains(&expected),
            "missing TSK target {expected} in {tsk_targets:?}\n{}",
            tsk_res.source
        );
    }
    assert_clean_idempotent_leaf(&tsk_res.source, "helloao-tsk");
}

#[test]
fn importer_creeds_confession_and_catechism_proofs() {
    let wcf = r#"{
      "Metadata": {
        "Title": "Westminster Confession of Faith",
        "Year": "1646",
        "CreedFormat": "Confession",
        "SourceAttribution": "Public Domain"
      },
      "Data": [
        {
          "Chapter": "1",
          "Title": "Of the Holy Scripture",
          "Sections": [
            {
              "Section": "1",
              "Content": "Although the light of nature manifests God's goodness, it is not sufficient unto salvation; therefore it pleased the Lord to reveal himself.",
              "ContentWithProofs": "Although the light of nature manifests God's goodness, it is not sufficient unto salvation;[1] therefore it pleased the Lord to reveal himself.[2]",
              "Proofs": [
                { "Id": 1, "References": ["Ps.19.1-Ps.19.3", "Rom.1.19-Rom.1.20"] },
                { "Id": 2, "References": ["Heb.1.1"] }
              ]
            }
          ]
        }
      ]
    }"#;
    assert_eq!(detect_import_format(wcf, Some("westminster_confession_of_faith.json")), "creeds");
    let wcf_res = import_to_leaf(wcf, &ImportOptions::default());
    assert_eq!(wcf_res.format, "creeds");
    assert_eq!(wcf_res.imported_notes, 3);
    assert!(wcf_res.source.contains("by source:westminster-confession-of-faith"));
    assert!(wcf_res.source.contains("@PSA.19.1-3"));
    assert!(wcf_res.source.contains("@ROM.1.19-20"));
    assert!(wcf_res.source.contains("@HEB.1.1"));
    assert!(wcf_res.source.contains("#wcf"));
    assert!(wcf_res.source.contains("chain \"Westminster Confession of Faith 1.1 [1]\""));
    assert!(wcf_res.source.contains("PSA.19.1-3 -> ROM.1.19-20"));
    assert_clean_idempotent_leaf(&wcf_res.source, "creeds-wcf");

    let heidelberg = r#"{
      "Metadata": {
        "Title": "Heidelberg Catechism",
        "Year": "1563",
        "CreedFormat": "Catechism"
      },
      "Data": [
        {
          "Number": 1,
          "Question": "What is your only comfort in life and death?",
          "Answer": "That I am not my own, but belong to my faithful Saviour Jesus Christ.",
          "AnswerWithProofs": "That I am not my own,[1] but belong to my faithful Saviour Jesus Christ.[2]",
          "Proofs": [
            { "Id": 1, "References": ["1Cor.6.19,1Cor.6.20"] },
            { "Id": 2, "References": ["Rom.14.7-Rom.14.9"] }
          ]
        }
      ]
    }"#;
    let hc_res = import_to_leaf(heidelberg, &ImportOptions::default());
    assert_eq!(hc_res.format, "creeds");
    assert_eq!(hc_res.imported_notes, 3);
    assert!(hc_res.source.contains("@1CO.6.19"));
    assert!(hc_res.source.contains("@1CO.6.20"));
    assert!(hc_res.source.contains("@ROM.14.7-9"));
    assert!(hc_res.source.contains("chain \"Heidelberg Catechism Q1 [1]\""));
    assert!(hc_res.source.contains("1CO.6.19 -> 1CO.6.20"));
    assert_clean_idempotent_leaf(&hc_res.source, "creeds-heidelberg");
}

#[test]
fn importer_unfoldingword_tsv_v2_and_v1() {
    let tsv_v2 = "Reference\tID\tTags\tSupportReference\tQuote\tOccurrence\tNote\n\
front:intro\tgtn1\t\t\t\t0\t# Introduction to Romans\\n\\n1. Outline ([1:1–15](../01/01.md))\n\
1:intro\thn5n\t\t\t\t0\t# Romans 1 Intro\\n\\nSee ([3:16](../../jhn/03/16.md)).\n\
1:1\tx3em\tkeyterm\trc://*/ta/man/translate/figs-123person\tΠαῦλος\t1\tPaul introduces himself in the third person; compare Gal 1:1. (See: [[rc://*/ta/man/translate/figs-you]])\n";

    assert_eq!(detect_import_format(tsv_v2, Some("tn_ROM.tsv")), "unfoldingword");
    let res = import_to_leaf(
        tsv_v2,
        &ImportOptions {
            filename: Some("tn_ROM.tsv".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.format, "unfoldingword");
    assert_eq!(res.imported_notes, 3);
    assert!(res.source.contains("by source:unfoldingword-tn"));
    assert!(res.source.contains("@ROM\n  note: #introduction #translation-note"));
    assert!(res.source.contains("[[ROM.1.1-15]]"));
    assert!(res.source.contains("@ROM.1\n  note: #chapter-intro #translation-note"));
    assert!(res.source.contains("[[JHN.3.16]]"));
    assert!(res.source.contains("@ROM.1.1\n  note: #figs-123person #keyterm #translation-note"));
    assert!(res.source.contains("Quote: Παῦλος"));
    assert!(res.source.contains("[[GAL.1.1]]"));
    assert!(!res.source.contains("[[rc://"));
    assert_clean_idempotent_leaf(&res.source, "unfoldingword-v2");
}

#[test]
fn importer_patristic_json_and_toml() {
    // 1. neuu-org/bible-commentaries-dataset verse JSON bundle
    let patristic_json = r#"{
      "verses": [
        {
          "verse_reference": "ACTS 1:1",
          "book": "acts",
          "chapter": 1,
          "verse": 1,
          "commentaries": [
            {
              "author": "Bede",
              "period": "AD735",
              "content": "Theophilus means lover of God; see Luke 1:3."
            },
            {
              "author": "John Chrysostom",
              "period": "AD407",
              "content": "Luke connects the Acts with the former treatise."
            }
          ]
        },
        {
          "book": "1sm",
          "chapter": 1,
          "verse": 1,
          "commentaries": [
            {
              "author": "Augustine of Hippo",
              "period": "AD430",
              "content": "Hannah's prayer prefigures the Magnificat in Luke 1:46."
            }
          ]
        }
      ]
    }"#;
    assert_eq!(detect_import_format(patristic_json, Some("acts_01_01.json")), "patristic");
    let res = import_to_leaf(patristic_json, &ImportOptions::default());
    assert_eq!(res.format, "patristic");
    assert_eq!(res.imported_notes, 3);
    assert!(res.source.contains("by source:patristic"));
    assert!(res.source.contains("@1SA.1.1"));
    assert!(res.source.contains("[by source:augustine-of-hippo]"));
    assert!(res.source.contains("#c5"));
    assert!(res.source.contains("@ACT.1.1"));
    assert!(res.source.contains("[by source:bede]"));
    assert!(res.source.contains("#c8"));
    assert!(res.source.contains("[by source:john-chrysostom]"));
    assert!(res.source.contains("[[LUK.1.3]]"));
    assert!(res.source.contains("[[LUK.1.46]]"));
    assert_clean_idempotent_leaf(&res.source, "patristic-json");

    // 2. HistoricalChristianFaith raw TOML
    let hcf_toml = r#"[[commentary]]
quote='''
Has God cast away his people? God forbid. See 1 Kings 19:18.
'''
append_to_author_name='Homilies on Romans'
"#;
    assert_eq!(detect_import_format(hcf_toml, Some("John Chrysostom/Romans 11_1.toml")), "patristic");
    let toml_res = import_to_leaf(
        hcf_toml,
        &ImportOptions {
            filename: Some("John Chrysostom/Romans 11_1.toml".into()),
            ..Default::default()
        },
    );
    assert_eq!(toml_res.format, "patristic");
    assert_eq!(toml_res.imported_notes, 1);
    assert!(toml_res.source.contains("@ROM.11.1"));
    assert!(toml_res.source.contains("[by source:john-chrysostom]"));
    assert!(toml_res.source.contains("Homilies on Romans"));
    assert!(toml_res.source.contains("[[1KI.19.18]]"));
    assert_clean_idempotent_leaf(&toml_res.source, "patristic-toml");
}

#[test]
fn commentary_verse_text_leak_scrubbing() {
    use std::collections::BTreeMap;

    // 1. Calvin: single-verse ref heading + English/Latin pair, pure bilingual verse entry dropped,
    //    Harmony multi-verse inline header stripped, and standalone Latin verse dropped.
    let calvin_json = r#"{
      "commentary": { "id": "john-calvin", "name": "John Calvin's Commentaries" },
      "books": [
        {
          "id": "ROM",
          "chapters": [{
            "number": 4,
            "content": [{
              "type": "verse",
              "number": 13,
              "text": "Romans 4:13\n\n13. For the promise, that he should be the heir of the world, was not to Abraham, or to his seed, through the law, but through the righteousness of faith.\n\n13. Non enim per Legem promissio Abrahae et semini ejus data est, ut esset haeres mundi; sed per justitiam fidei.\n\n13. For the promise, etc. He now more clearly sets the law and faith in opposition."
            }]
          }]
        },
        {
          "id": "EXO",
          "chapters": [{
            "number": 20,
            "content": [{
              "type": "verse",
              "number": 8,
              "text": "Exodus 20:8-11\n\n8. Remember the sabbath day, to keep it holy.\n\n8. Recordare diei Sabbathi, ut sanctifices eum:\n\n9. Six days shalt thou labour, and do all thy work:\n\n9. Sex diebus operaberis et facies universum opus tuum."
            }]
          }]
        },
        {
          "id": "MAT",
          "chapters": [{
            "number": 1,
            "content": [{
              "type": "verse",
              "number": 1,
              "text": "Matthew 1:1-17\n\nMatthew 1:1-17\n\nLuke 3:23-38\n\n1. The book of the generation of Jesus Christ. 2. And Abraham begat Isaac. 3. And Judah begat Pharez.\n\n23. Jesus was supposed to be the son of Joseph. 24. Who was the son of Matthat.\n\nAs all are not agreed about these two genealogies, we must examine them carefully."
            }]
          }]
        },
        {
          "id": "NUM",
          "chapters": [{
            "number": 22,
            "content": [{
              "type": "verse",
              "number": 34,
              "text": "Dixit igitur Balaam ad angelum Jehovae, Peccavi: non enim sciebam quod tu stares in occursum mei in via."
            }]
          }]
        }
      ]
    }"#;
    let calvin_res = import_to_leaf(calvin_json, &ImportOptions::default());
    assert_eq!(calvin_res.imported_notes, 2, "Pure bilingual EXO.20.8 and pure Latin NUM.22.34 must be dropped");
    assert!(calvin_res.source.contains("He now more clearly sets the law and faith in opposition."));
    assert!(!calvin_res.source.contains("Non enim per Legem"));
    assert!(!calvin_res.source.contains("[[ROM.4.13]]"));
    assert!(!calvin_res.source.contains("Recordare diei"));
    assert!(calvin_res.source.contains("As all are not agreed about these two genealogies"));
    assert!(!calvin_res.source.contains("The book of the generation of Jesus Christ."));
    assert!(!calvin_res.source.contains("Dixit igitur Balaam"));
    assert_clean_idempotent_leaf(&calvin_res.source, "calvin-scrubbed");

    // 2. Geneva: `{i}` multiline verse + `{i}` footnote, single-line `{a} ... (a) ...`, and duplicate `(h) ... (h) ...`
    let geneva_json = r#"{
      "commentary": { "id": "geneva", "name": "Geneva Bible Notes" },
      "books": [{
        "id": "GEN",
        "chapters": [
          {
            "number": 4,
            "content": [{
              "type": "verse",
              "number": 10,
              "text": "And he said, What hast thou done? the {i} voice of thy brother's blood crieth unto me from the ground.\n{i} God avenges the wrongs against his saints."
            }]
          },
          {
            "number": 29,
            "content": [{
              "type": "verse",
              "number": 1,
              "text": "Then Jacob {a} went on his journey, and came into the land of the people of the east. (a) Or, \"lifted up his feet\"."
            }]
          },
          {
            "number": 27,
            "content": [{
              "type": "verse",
              "number": 37,
              "text": "And Isaac answered and said unto Esau, Behold, I have made him (h) thy lord, and all his brethren have I given to him. (h) Meaning the preeminence of the birthright."
            }]
          }
        ]
      }]
    }"#;
    let geneva_res = import_to_leaf(geneva_json, &ImportOptions::default());
    assert_eq!(geneva_res.imported_notes, 3);
    assert!(geneva_res.source.contains("(i) God avenges the wrongs against his saints."));
    assert!(!geneva_res.source.contains("What hast thou done?"));
    assert!(geneva_res.source.contains("(a) Or, \"lifted up his feet\"."));
    assert!(!geneva_res.source.contains("Then Jacob"));
    assert!(geneva_res.source.contains("(h) Meaning the preeminence of the birthright."));
    assert!(!geneva_res.source.contains("And Isaac answered"));
    assert_clean_idempotent_leaf(&geneva_res.source, "geneva-scrubbed");

    // 3. Catena Aurea: `Ver 12-15.`, `24.Then`, and bare `9. And, lo` Gospel headers stripped
    let catena_json = r#"{
      "commentary": { "id": "catena", "name": "Catena Aurea" },
      "books": [{
        "id": "MAT",
        "chapters": [
          {
            "number": 1,
            "content": [{
              "type": "verse",
              "number": 24,
              "text": "24.Then Joseph being raised from sleep did as the angel of the Lord had bidden him: 25. And knew her not till she had brought forth her first-born Son.\nJerome: From this it is clear that Joseph obeyed immediately."
            }]
          },
          {
            "number": 2,
            "content": [{
              "type": "verse",
              "number": 9,
              "text": "9. And, lo, the star, which they saw in the east, went before them.\nPseudo-Chrysostom: This passage shews that the star guided the Magi."
            }]
          }
        ]
      }]
    }"#;
    let catena_res = import_to_leaf(catena_json, &ImportOptions::default());
    assert_eq!(catena_res.imported_notes, 2);
    assert!(catena_res.source.contains("@MAT.1.24-25"));
    assert!(!catena_res.source.contains("Then Joseph being raised"));
    assert!(!catena_res.source.contains("And, lo, the star"));
    assert!(catena_res.source.contains("From this it is clear that Joseph obeyed immediately."));
    assert!(catena_res.source.contains("This passage shews that the star guided the Magi."));
    assert_clean_idempotent_leaf(&catena_res.source, "catena-scrubbed");

    // 4. Luther: `LUTHER ON ...` + `V.10. <verse>` stripped while commentary preserved
    let luther_json = r#"{
      "commentary": { "id": "luther", "name": "Luther's Commentary" },
      "books": [{
        "id": "GEN",
        "chapters": [{
          "number": 4,
          "content": [{
            "type": "verse",
            "number": 10,
            "text": "LUTHER ON SIN AND THE FLOOD\nCHAPTER IV.\nV.10. And he said, What hast thou done? The voice of thy brother's blood crieth unto me from the ground.\n162. Cain's sin hath hitherto lain at the door."
          }]
        }]
      }]
    }"#;
    let luther_res = import_to_leaf(luther_json, &ImportOptions::default());
    assert_eq!(luther_res.imported_notes, 1);
    assert!(luther_res.source.contains("162. Cain's sin hath hitherto lain at the door."));
    assert!(!luther_res.source.contains("V.10."));
    assert!(!luther_res.source.contains("What hast thou done?"));
    assert!(!luther_res.source.contains("LUTHER ON SIN"));
    assert_clean_idempotent_leaf(&luther_res.source, "luther-scrubbed");

    // 5. Patristic (author-delimited + corpus-matched verse prefix) and JFB pure-verse vs grammatical lemma
    let mut ref_verses = BTreeMap::new();
    ref_verses.insert(
        "ROM.1.1".to_string(),
        vec!["Paul, a servant of Jesus Christ, called to be an apostle, separated unto the gospel of God,".to_string()],
    );
    ref_verses.insert(
        "MAT.4.20".to_string(),
        vec!["And they straightway left their nets, and followed him.".to_string()],
    );
    ref_verses.insert(
        "GEN.6.8".to_string(),
        vec!["But Noah found grace in the eyes of the LORD.".to_string()],
    );

    let pat_json = r#"{
      "verses": [{
        "verse_reference": "ROM 1:1",
        "book": "rom",
        "chapter": 1,
        "verse": 1,
        "commentaries": [
          {
            "author": "Irenaeus of Lyons",
            "period": "AD202",
            "content": "Paul, a servant of Jesus Christ, called to be an apostle, separated unto the gospel of God, Irenaeus of Lyons Paul, when writing to the Romans, has explained this very point."
          },
          {
            "author": "George Leo Haydock",
            "period": "AD1849",
            "content": "Paul, a servant of Jesus Christ, called to be an apostle, separated unto the gospel of God, Called to be an apostle, or a called apostle."
          }
        ]
      }]
    }"#;
    let pat_res = import_to_leaf(
        pat_json,
        &ImportOptions {
            reference_verses: ref_verses.clone(),
            ..Default::default()
        },
    );
    assert_eq!(pat_res.imported_notes, 2);
    assert!(!pat_res.source.contains("separated unto the gospel of God"));
    assert!(pat_res.source.contains("Paul, when writing to the Romans, has explained this very point."));
    assert!(pat_res.source.contains("Called to be an apostle, or a called apostle."));
    assert_clean_idempotent_leaf(&pat_res.source, "patristic-scrubbed");

    let jfb_json = r#"{
      "commentary": { "id": "jamieson-fausset-brown", "name": "Jamieson-Fausset-Brown" },
      "books": [
        {
          "id": "MAT",
          "chapters": [{
            "number": 4,
            "content": [{
              "type": "verse",
              "number": 20,
              "text": "And they straightway left their nets, and followed him."
            }]
          }]
        },
        {
          "id": "GEN",
          "chapters": [{
            "number": 6,
            "content": [{
              "type": "verse",
              "number": 8,
              "text": "But Noah found grace in the eyes of the Lord--favor. What an awful state of things!"
            }]
          }]
        }
      ]
    }"#;
    let jfb_res = import_to_leaf(
        jfb_json,
        &ImportOptions {
            reference_verses: ref_verses,
            ..Default::default()
        },
    );
    assert_eq!(jfb_res.imported_notes, 1, "Pure verse MAT.4.20 must be dropped while grammatical lemma GEN.6.8 is kept");
    assert!(!jfb_res.source.contains("MAT.4.20"));
    assert!(jfb_res.source.contains("But Noah found grace in the eyes of the Lord--favor."));
    assert_clean_idempotent_leaf(&jfb_res.source, "jfb-scrubbed");
}

#[test]
fn commentary_cross_reference_completeness_and_deduplication() {
    // 1. SWORD suffix-digit codes, chained same-book ch:v continuations, triple-bracket guard,
    //    editorial [[...]] unwrapping, and Roman-numeral chapter citations.
    let comm_json = r#"{
      "commentary": { "id": "jamieson-fausset-brown", "name": "JFB" },
      "books": [{
        "id": "GEN",
        "chapters": [{
          "number": 1,
          "content": [
            {
              "type": "verse",
              "number": 1,
              "text": "Compare Pe2 3:13, Co1 15:35, Kg2 7:2, Sa1 2:1, Ch2 7:14, Jo1 2:16, Jde 1:11, Sol 1:1, Es 3:13, Ja 1:6, and Jg 18:27."
            },
            {
              "type": "verse",
              "number": 2,
              "text": "See Ps 19:1-6; 97:11; 104:2 and Exod 12:14,21:6 plus [Gen 2:18, Gen 2:23] and [Gen 3:15; 11:7] and [Matt 4:14]."
            },
            {
              "type": "verse",
              "number": 3,
              "text": "[[This editorial note cites Rom. xi. 25, John xx. 21, Lev. i. 4, and Is. liii. 5; not Ex. ill. 4]]"
            }
          ]
        }]
      }]
    }"#;
    let comm_res = import_to_leaf(comm_json, &ImportOptions::default());
    assert_clean_idempotent_leaf(&comm_res.source, "jfb-cross-refs");
    for expected in [
        "[[2PE.3.13]]",
        "[[1CO.15.35]]",
        "[[2KI.7.2]]",
        "[[1SA.2.1]]",
        "[[2CH.7.14]]",
        "[[1JN.2.16]]",
        "[[JUD.1.11]]",
        "[[SNG.1.1]]",
        "[[EST.3.13]]",
        "[[JAS.1.6]]",
        "[[JDG.18.27]]",
        "[[PSA.19.1-6]]; [[PSA.97.11]]; [[PSA.104.2]]",
        "[[EXO.12.14]], [[EXO.21.6]]",
        "[ [[GEN.2.18]], [[GEN.2.23]] ]",
        "[ [[GEN.3.15]]; [[GEN.11.7]] ]",
        "[[MAT.4.14]]",
        "[[ROM.11.25]]",
        "[[JHN.20.21]]",
        "[[LEV.1.4]]",
        "[[ISA.53.5]]",
    ] {
        assert!(
            comm_res.source.contains(expected),
            "Missing expected link `{expected}` in:\n{}",
            comm_res.source
        );
    }
    assert!(!comm_res.source.contains("[[["), "No triple opening brackets:\n{}", comm_res.source);
    assert!(!comm_res.source.contains("]]]"), "No triple closing brackets:\n{}", comm_res.source);
    assert!(!comm_res.source.contains("[[This editorial"), "Editorial double brackets unwrapped:\n{}", comm_res.source);
    assert!(comm_res.source.contains("Ex. ill. 4"), "Invalid Roman token must not false-link:\n{}", comm_res.source);

    // 2. QuotingPassages deduplication, range coalescing, bidirectional symmetry collapse,
    //    verse-part suffix (`2:9c`), and upstream typo (`Exekiel`).
    let qp_json = r#"{
      "commentary": { "id": "quotingpassages", "name": "Quoting Scripture" },
      "books": [
        {
          "id": "ISA",
          "chapters": [
            {
              "number": 14,
              "content": [
                { "type": "verse", "number": 8, "text": "Related to: Ezek 31:16-17;" },
                { "type": "verse", "number": 9, "text": "Related to: Ezek 31:16-17;" }
              ]
            },
            {
              "number": 43,
              "content": [
                { "type": "verse", "number": 21, "text": "Cited in: 1Pet 2:9c;" }
              ]
            }
          ]
        },
        {
          "id": "JER",
          "chapters": [
            {
              "number": 25,
              "content": [
                { "type": "verse", "number": 11, "text": "Cited in: Dan 9:2;" },
                { "type": "verse", "number": 12, "text": "Cited in: Dan 9:2;" }
              ]
            },
            {
              "number": 29,
              "content": [
                { "type": "verse", "number": 10, "text": "Cited in: Dan 9:2;" }
              ]
            }
          ]
        },
        {
          "id": "EZK",
          "chapters": [
            {
              "number": 31,
              "content": [
                { "type": "verse", "number": 16, "text": "Related to: Isa 14:8-9;" },
                { "type": "verse", "number": 17, "text": "Related to: Isa 14:8-9;" }
              ]
            }
          ]
        },
        {
          "id": "DAN",
          "chapters": [
            {
              "number": 9,
              "content": [
                { "type": "verse", "number": 2, "text": "Refs: Jer 25:11-12; Jer 29:10; Jer 29:14;" }
              ]
            }
          ]
        },
        {
          "id": "JOL",
          "chapters": [
            {
              "number": 2,
              "content": [
                { "type": "verse", "number": 3, "text": "Cited in: Exekiel 36:35;" }
              ]
            }
          ]
        }
      ]
    }"#;
    let qp_res = import_to_leaf(qp_json, &ImportOptions::default());
    assert_clean_idempotent_leaf(&qp_res.source, "quotingpassages-deduped");
    assert_eq!(qp_res.imported_notes, 0, "Zero leftover unparsed note blocks:\n{}", qp_res.source);
    assert!(
        qp_res.source.contains("@ISA.14.8-9\n  xref <-> EZK.31.16-17 [rel parallel]"),
        "Symmetric parallel xrefs collapse into one canonical range:\n{}",
        qp_res.source
    );
    assert!(
        !qp_res.source.contains("@EZK.31.16"),
        "Reverse duplicate of bidirectional parallel must be eliminated:\n{}",
        qp_res.source
    );
    assert!(
        qp_res.source.contains("@DAN.9.2\n  xref -> JER.25.11-12, JER.29.10 [rel quotes]\n  xref -> JER.29.14"),
        "Covered Refs: pruned while non-duplicate Refs: (JER.29.14) preserved:\n{}",
        qp_res.source
    );
    assert!(
        qp_res.source.contains("@1PE.2.9\n  xref -> ISA.43.21 [rel quotes]"),
        "Verse-part suffix 1Pet 2:9c resolved cleanly:\n{}",
        qp_res.source
    );
    assert!(
        qp_res.source.contains("@EZK.36.35\n  xref -> JOL.2.3 [rel quotes]"),
        "Upstream Exekiel typo resolved cleanly:\n{}",
        qp_res.source
    );

    // 3. unfoldingWord multi-ref markdown links & malformed stray Door43 `.md` links
    let utn_tsv = concat!(
        "Reference\tID\tTags\tSupportReference\tQuote\tOccurrence\tNote\n",
        "11:17\tabc1\t\t\t\t0\tSee [2:8, 10, 15](../02/08.md), [Joshua 3 and 4](../../jos/03/01.md), ",
        "In 11:17, 25\u{2013}26, and 29](../11/29.md), and the Introduction (../front/intro.md) for more.\n",
    );
    let utn_res = import_to_leaf(
        utn_tsv,
        &ImportOptions {
            filename: Some("tn_NUM.tsv".into()),
            ..Default::default()
        },
    );
    assert_clean_idempotent_leaf(&utn_res.source, "utn-md-links");
    assert!(utn_res.source.contains("[[NUM.2.8]], [[NUM.2.10]], [[NUM.2.15]]"), "utn:\n{}", utn_res.source);
    assert!(utn_res.source.contains("[[JOS.3]], [[JOS.4]]"), "utn:\n{}", utn_res.source);
    assert!(!utn_res.source.contains(".md)"), "No leftover .md) links:\n{}", utn_res.source);
    assert!(utn_res.source.contains("and the Introduction for more."), "Clean spacing after bare .md removal:\n{}", utn_res.source);
}

#[test]
fn importer_ccel_thml_xml_calvin_catena_and_luther() {
    // 1. CCEL Calvin ThML XML: <div class="Commentary">, bare <scripCom> (Isaiah style),
    //    real UTF-8 Hebrew & Greek, <table> bilingual verse stripping, <note place="foot"> stripping,
    //    <scripRef> -> [[CANON.REF]], and <div1 title="Indexes"> skipping.
    let calvin_thml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE ThML PUBLIC "-//CCEL/DTD Theological Markup Language//EN" "http://www.ccel.org/dtd/ThML10.dtd">
<ThML>
  <ThML.head>
    <electronicEdInfo>
      <authorID>calvin</authorID>
      <bookID>calcom01</bookID>
      <DC><DC.Title sub="Main">Commentary on Genesis - Volume 1</DC.Title></DC>
    </electronicEdInfo>
  </ThML.head>
  <ThML.body>
    <div1 type="front" title="Preface"><p>Translator preface skipped.</p></div1>
    <div1 type="chapter" title="Chapter 1">
      <div2 type="scripture" title="Genesis 1:1-2">
        <p class="TableCaption19"><scripRef osisRef="Bible:Gen.1.1-Gen.1.2">Genesis 1:1-2</scripRef></p>
        <table><tr><td><p>1. In the beginning God created the heaven and the earth.</p></td><td><p>1. In principio creavit Deus coelum et terram.</p></td></tr></table>
        <p class="Normal"><scripCom type="Commentary" osisRef="Bible:Gen.1.1" passage="Ge 1:1" /></p>
        <div class="Commentary" id="Bible:Gen.1.1">
          <p><b>1.</b> He has not used <span lang="he" dir="rtl">יצר</span> (<i>yatsar</i>) but <span lang="he" dir="rtl">ברא</span> (<i>bara</i>), echoed in <span lang="el" class="Greek">πόλεις ὀχυρὰς</span>.<note place="foot" n="36"><p class="Footnote">19th century editor footnote omitted.</p></note></p>
          <p>Compare <scripRef osisRef="Bible:John.1.3">John 1:3</scripRef> and <scripRef osisRef="Bible:Amos.2.4-Amos.2.5">Amos 2:4, 5</scripRef>.</p>
        </div>
        <p class="Normal"><scripCom type="Commentary" osisRef="Bible:Isa.1.1" passage="Isa 1:1" /></p>
        <p><b>1.</b> <i>The vision of Isaiah.</i> The Hebrew word <span lang="he" dir="rtl">חזון</span> denotes prophecy (<scripRef osisRef="Bible:1Sam.3.1">1 Samuel 3:1</scripRef>).</p>
      </div2>
    </div1>
    <div1 title="Indexes"><p>Index boilerplate skipped.</p></div1>
  </ThML.body>
</ThML>"#;
    assert_eq!(detect_import_format(calvin_thml, Some("calcom01.xml")), "thml");
    let calv = import_to_leaf(calvin_thml, &ImportOptions::default());
    assert_eq!(calv.format, "thml");
    assert_eq!(calv.imported_notes, 2, "calv:\n{}", calv.source);
    assert!(calv.source.contains("by source:john-calvin"));
    assert!(calv.source.contains("@GEN.1.1\n  note:\n    He has not used יצר (yatsar) but ברא (bara)"));
    assert!(calv.source.contains("πόλεις ὀχυρὰς"));
    assert!(calv.source.contains("[[JHN.1.3]]") && calv.source.contains("[[AMO.2.4-5]]"));
    assert!(calv.source.contains("@ISA.1.1\n  note:\n    The vision of Isaiah. The Hebrew word חזון denotes prophecy ([[1SA.3.1]])."));
    assert!(!calv.source.contains("In principio creavit"), "Table bilingual verse text must be skipped");
    assert!(!calv.source.contains("19th century editor footnote"), "Footnotes must be skipped");
    assert!(!calv.source.contains("Translator preface") && !calv.source.contains("Index boilerplate"));
    assert_clean_idempotent_leaf(&calv.source, "thml-calvin");

    // 2. CCEL Aquinas Catena Aurea ThML XML: <p class="scripture"> anchors (`Ver. 1.`, `3-6.`, `l.`),
    //    per-Father [by source:...] attribution, continuation paragraphs, and [<scripRef>] bracket safety.
    let catena_thml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ThML>
  <ThML.head><electronicEdInfo><authorID>aquinas</authorID><bookID>catena1</bookID><DC><DC.Title>Catena Aurea - Matthew</DC.Title></DC></electronicEdInfo></ThML.head>
  <ThML.body>
    <div1 title="Chapter 1">
      <scripCom osisRef="Bible:Matt.1" type="Commentary" />
      <p class="scripture"><scripRef osisRef="Bible:Matt.1.1">Ver. 1.</scripRef> The book of the generation of Jesus Christ.</p>
      <p class="normal">Jerome, Comm. in Matt.: We read in Isaiah [<scripRef osisRef="Bible:Isa.53.8">Isa 53:8</scripRef>] of His generation.</p>
      <p class="normal">Gloss. Ordinaria: This is the usual ellipse.</p>
      <p class="normal">Continuation paragraph for Glossa Ordinaria.</p>
      <p class="scripture">3-6. And Judas begat Phares and Zara of Thamar.</p>
      <p class="normal">Chrys., Hom. in Matt., Hom. iii: Note why women are named here.</p>
    </div1>
    <div1 title="Chapter 14">
      <scripCom osisRef="Bible:Matt.14" type="Commentary" />
      <p class="scripture">l. At that time Herod the tetrarch heard of the fame of Jesus.</p>
      <p class="normal">Rabanus: Herod's guilty conscience spoke.</p>
      <p class="scripture">Theophylact: Mis-tagged Father commentary recovered cleanly.</p>
    </div1>
  </ThML.body>
</ThML>"#;
    let cat = import_to_leaf(catena_thml, &ImportOptions::default());
    assert_eq!(cat.format, "thml");
    assert_eq!(cat.imported_notes, 5, "cat:\n{}", cat.source);
    assert!(cat.source.contains("@MAT.1.1"));
    assert!(cat.source.contains("[by source:jerome]"));
    assert!(cat.source.contains("[[ISA.53.8]]") && !cat.source.contains("[[[") && !cat.source.contains("]]]"));
    assert!(cat.source.contains("[by source:glossa-ordinaria]") && cat.source.contains("Continuation paragraph"));
    assert!(cat.source.contains("@MAT.1.3-6") && cat.source.contains("[by source:john-chrysostom]"));
    assert!(cat.source.contains("@MAT.14.1") && cat.source.contains("[by source:rabanus-maurus]") && cat.source.contains("[by source:theophylact]"));
    assert!(!cat.source.contains("And Judas begat Phares"), "Printed Gospel header must not leak");
    assert_clean_idempotent_leaf(&cat.source, "thml-catena");

    // 3. CCEL Luther on Galatians ThML XML: <p class="text">Verse N.</p> anchors + short clause cues
    let luther_thml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ThML>
  <ThML.head><electronicEdInfo><authorID>luther</authorID><bookID>galatians</bookID><DC><DC.Title>Commentary on Galatians</DC.Title></DC></electronicEdInfo></ThML.head>
  <ThML.body>
    <div1 type="Chapter" title="Galatians 1">
      <scripCom osisRef="Bible:Gal.1" type="Commentary" />
      <p class="text"><span class="sc">Verse</span> 1. <i>Paul, an apostle, (not of men, neither by man, but by Jesus Christ, and God the Father, who raised him from the dead).</i></p>
      <p>St. Paul wrote this epistle to defend justification by faith.</p>
      <p class="text"><span class="sc">Verse</span> 6. <i>I marvel.</i></p>
      <p>How quickly the Galatians turned aside from grace (<scripRef osisRef="Bible:Rom.3.28">Rom 3:28</scripRef>).</p>
    </div1>
  </ThML.body>
</ThML>"#;
    let luth = import_to_leaf(luther_thml, &ImportOptions::default());
    assert_eq!(luth.format, "thml");
    assert_eq!(luth.imported_notes, 2, "luth:\n{}", luth.source);
    assert!(luth.source.contains("by source:luther"));
    assert!(luth.source.contains("@GAL.1.1\n  note:\n    St. Paul wrote this epistle"));
    assert!(!luth.source.contains("neither by man"), "Full verse text in <p class=\"text\"> must not leak");
    assert!(luth.source.contains("@GAL.1.6\n  note:\n    \"I marvel.\""));
    assert!(luth.source.contains("[[ROM.3.28]]"));
    assert_clean_idempotent_leaf(&luth.source, "thml-luther");

    // 4. HelloAO Catena glued inline Father splitting (`...Himself?Ambrose: But...`)
    let glued_catena = r#"{
      "commentary": { "id": "catena", "name": "Catena Aurea" },
      "books": [{
        "id": "LUK",
        "chapters": [{
          "number": 4,
          "content": [{
            "type": "verse",
            "number": 3,
            "text": "Jerome: Who can behold Him as He is in Himself?Ambrose: But as Satan transfigures himself, watch closely."
          }]
        }]
      }]
    }"#;
    let glued = import_to_leaf(glued_catena, &ImportOptions::default());
    assert_eq!(glued.imported_notes, 2, "Glued Father attribution must split into 2 notes:\n{}", glued.source);
    assert!(glued.source.contains("[by source:jerome]") && glued.source.contains("[by source:ambrose]"));
    assert_clean_idempotent_leaf(&glued.source, "catena-glued-split");

    // 5. CCEL Matthew Henry ThML XML: <p class="passage"> KJV block excluded structurally
    let henry_thml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ThML>
  <ThML.head><electronicEdInfo><authorID>henry</authorID><bookID>mhc6</bookID><DC><DC.Title>Matthew Henry's Commentary</DC.Title></DC></electronicEdInfo></ThML.head>
  <ThML.body>
    <div2 title="Chapter I">
      <p class="intro">General chapter overview before verse commentary.</p>
      <scripCom osisRef="Bible:Acts.1.1-Acts.1.5" type="Commentary" />
      <div class="Commentary">
        <p class="passage">1 The former treatise have I made, O Theophilus, of all that Jesus began both to do and teach.</p>
        <p class="indent">In these verses, Theophilus is reminded of Luke's gospel (<scripRef osisRef="Bible:Luke.1.3">Luke 1:3</scripRef>).</p>
      </div>
    </div2>
  </ThML.body>
</ThML>"#;
    let henry = import_to_leaf(henry_thml, &ImportOptions::default());
    assert_eq!(henry.format, "thml");
    assert_eq!(henry.imported_notes, 1, "henry:\n{}", henry.source);
    assert!(henry.source.contains("by source:matthew-henry"));
    assert!(henry.source.contains("@ACT.1.1-5\n  note:\n    In these verses, Theophilus is reminded"));
    assert!(henry.source.contains("[[LUK.1.3]]"));
    assert!(!henry.source.contains("The former treatise have I made"), "<p class=\"passage\"> KJV block must not leak");
    assert_clean_idempotent_leaf(&henry.source, "thml-henry");

    // 6. CCEL John Wesley Notes ThML XML: skip <div4 title="Introduction">, anchor monotonic <p>N. ...</p>
    let wesley_thml = r#"<?xml version="1.0" encoding="UTF-8"?>
<ThML>
  <ThML.head><electronicEdInfo><authorID>wesley</authorID><bookID>notes</bookID><DC><DC.Title>John Wesley's Explanatory Notes</DC.Title></DC></electronicEdInfo></ThML.head>
  <ThML.body>
    <div3 title="23">
      <scripCom osisRef="Bible:Ps.23" type="Commentary" />
      <div4 title="Introduction to Chapter 23">
        <p>David extols the goodness of God as his shepherd.</p>
      </div4>
      <div4 title="Commentary on Chapter 23">
        <p>2. Lie down - To repose myself at noon.</p>
        <p>3-4. Restoreth - He bringeth it back (<scripRef osisRef="Bible:Isa.40.11">Isa 40:11</scripRef>).</p>
      </div4>
    </div3>
    <div3 title="Philemon">
      <scripCom osisRef="Bible:Phlm.1.1" type="Commentary" />
      <p>1. Paul a prisoner of Christ - To whom Philemon could deny nothing.</p>
      <p>2. To Apphia - His wife.</p>
    </div3>
    <div3 title="Proverbs 10">
      <scripCom osisRef="Bible:Prov.10" type="Commentary" />
      <p>32. The lips - Knowledge is ascribed to the lips.</p>
      <p>XI</p>
      <p>1. A false balance - The use of all false weights.</p>
    </div3>
  </ThML.body>
</ThML>"#;
    let wes = import_to_leaf(wesley_thml, &ImportOptions::default());
    assert_eq!(wes.format, "thml");
    assert_eq!(wes.imported_notes, 6, "wesley:\n{}", wes.source);
    assert!(wes.source.contains("by source:john-wesley"));
    assert!(!wes.source.contains("extols the goodness"), "Introduction <div4> must be skipped");
    assert!(wes.source.contains("@PSA.23.2\n  note:\n    Lie down - To repose myself at noon."));
    assert!(wes.source.contains("@PSA.23.3-4\n  note:\n    Restoreth - He bringeth it back ([[ISA.40.11]])."));
    assert!(wes.source.contains("@PHM.1.1\n  note:\n    Paul a prisoner of Christ"));
    assert!(wes.source.contains("@PHM.1.2\n  note:\n    To Apphia - His wife."));
    assert!(wes.source.contains("@PRO.10.32\n  note:\n    The lips - Knowledge"));
    assert!(wes.source.contains("@PRO.11.1\n  note:\n    A false balance - The use of all false weights."));
    assert_clean_idempotent_leaf(&wes.source, "thml-wesley");
}

#[test]
fn importer_andcross_points_tsv_commentaries_fathers_hymns_and_ccc() {
    // 1. Commentary notes (Spurgeon Treasury of David + Haydock Deuterocanonical PrAzar/Wis)
    let comm_tsv = concat!(
        "vol1\th1\thv1\t{\"record\":\"volume\",\"title\":\"The Treasury of David\",\"edition_id\":\"treasury-of-david-1869-spurgeon-en\"}\t{}\n",
        "p1\th2\thv2\t{\"kind\":\"passage\",\"anchor\":\"Ps.1.1\",\"commentary_ref\":\"Ps.1.1\",\"edition_id\":\"treasury-of-david-1869-spurgeon-en\",\"scope\":\"verse\",\"section_title\":\"Exposition\",\"text\":\"Verse 1. BLESSED — see Matt 5:3.\"}\t{}\n",
        "p2\th3\thv3\t{\"kind\":\"passage\",\"anchor\":\"Ps.1.1\",\"commentary_ref\":\"Ps.1.1\",\"edition_id\":\"treasury-of-david-1869-spurgeon-en\",\"scope\":\"verse\",\"section_title\":\"Hints to the Village Preacher\",\"text\":\"Verse 1. Speak of true blessedness.\"}\t{}\n",
        "p3\th4\thv4\t{\"kind\":\"passage\",\"anchor\":\"PrAzar.1.1\",\"commentary_ref\":\"PrAzar.1.1\",\"edition_id\":\"haydock-1859-husenbeth-en\",\"scope\":\"verse\",\"text\":\"Ver. 1. Prayer of Azarias in the furnace.\"}\t{}\n"
    );
    assert_eq!(detect_import_format(comm_tsv, Some("book.points.tsv")), "andcross");
    let c = import_to_leaf(comm_tsv, &ImportOptions::default());
    assert_eq!(c.format, "andcross");
    assert_eq!(c.imported_notes, 3, "c:\n{}", c.source);
    assert!(c.source.contains("by source:charles-spurgeon"));
    assert!(c.source.contains("@PSA.1.1"));
    assert!(c.source.contains("#exposition") && c.source.contains("#hints-for-preachers"));
    assert!(c.source.contains("[[MAT.5.3]]"));
    assert!(!c.source.contains("Verse 1. BLESSED"), "Redundant Verse 1. prefix should be stripped");
    assert!(c.source.contains("@S3Y.1.1\n  note:\n    Prayer of Azarias"), "PrAzar must map to S3Y:\n{}", c.source);
    assert_clean_idempotent_leaf(&c.source, "andcross-commentary");

    // 2. Early Church Fathers citations by verse (with æ ligature -> irenaeus)
    let fathers_tsv = "f1\th1\thv1\t{\"record\":\"verse_citations\",\"ref\":\"John.5.44\",\"vk\":43005044,\"passages\":[{\"author\":\"Irenæus\",\"work\":\"Against Heresies\",\"place\":\"Book IV\",\"snippet\":\"Glory must be sought from God alone.\",\"citations\":[[0,\"John.5.44\",43005044,43005044,\"John 5:44\",10,\"quote\",\"margin\",0,10,\"quote\"]]}]}\t{}\n";
    let f = import_to_leaf(fathers_tsv, &ImportOptions::default());
    assert_eq!(f.format, "andcross");
    assert_eq!(f.imported_notes, 1);
    assert!(f.source.contains("[by source:irenaeus]"), "Irenæus must fold to source:irenaeus:\n{}", f.source);
    assert!(f.source.contains("#patristic #quote"));
    assert!(f.source.contains("Against Heresies (Book IV) — Glory must be sought from God alone."));
    assert_clean_idempotent_leaf(&f.source, "andcross-fathers");

    // 3. Classic Christian Hymns by verse
    let hymns_tsv = "hy1\th1\thv1\t{\"format\":\"andcross-hymns/1\",\"record\":\"hymn_ref\",\"osis\":\"Rom.3.19-Rom.3.22\",\"tier\":\"paraphrase\",\"title\":\"HYMN XIV. Justification by Faith.\",\"first_line\":\"VAIN are the hopes▪\",\"year\":1785,\"hymnal\":\"hymnal:barlow-watts-psalms-1785\"}\t{}\n";
    let h = import_to_leaf(hymns_tsv, &ImportOptions::default());
    assert_eq!(h.format, "andcross");
    assert_eq!(h.imported_notes, 1);
    assert!(h.source.contains("@ROM.3.19-22"));
    assert!(h.source.contains("#hymn #paraphrase"));
    assert!(h.source.contains("Barlow Watts Psalms, 1785"));
    assert!(!h.source.contains('\u{25aa}'), "OCR square bullet must be cleaned");
    assert_clean_idempotent_leaf(&h.source, "andcross-hymns");

    // 4. Catechism & CCC verse index
    let ccc_tsv = "c1\th1\thv1\t{\"record\":\"ccc_rows\",\"ref\":\"Matt.2.1\",\"ccc\":[{\"n\":528},{\"n\":486}],\"catechisms\":[{\"w\":\"philaret-longer-catechism-blackmore\",\"pl\":\"Q1\",\"s\":\"Christ was born in Bethlehem.\"}]}\t{}\n";
    let ccc = import_to_leaf(ccc_tsv, &ImportOptions::default());
    assert_eq!(ccc.format, "andcross");
    assert_eq!(ccc.imported_notes, 2);
    assert!(ccc.source.contains("Catechism of the Catholic Church (1992): §486, §528"));
    assert!(ccc.source.contains("[by source:ccc]"));
    assert!(ccc.source.contains("[by source:philaret-catechism]"));
    assert!(ccc.source.contains("#catechism #orthodox"));
    assert_clean_idempotent_leaf(&ccc.source, "andcross-ccc");
}

#[test]
fn plain_text_shorthand_xrefs_and_prose_safety() {
    let raw = "\
Romans 8:1
Forensic acquittal: no condemnation in Christ Jesus.
cf. John 3:18, Romans 5:1.
See also John 3:16, 36
Compare Galatians 3:13
-> Ephesians 2:8
<-> Romans 5:16

1 Samuel 14:6
Nothing can hinder the Lord from saving by many or by few.
cf 1 Samuel 17:47
See how Paul echoes this theme in Romans 8:31.
Compare Saul and Jonathan.
See Ruth
";
    let res = import_to_leaf(
        raw,
        &ImportOptions {
            format: Some("auto".into()),
            filename: Some("study-notes.txt".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.format, "markdown");
    assert_eq!(res.imported_notes, 3, "source:\n{}", res.source);
    assert_eq!(res.imported_xrefs, 8, "source:\n{}", res.source);
    assert!(res.source.contains("JHN.3.18"), "source:\n{}", res.source);
    assert!(res.source.contains("ROM.5.1"), "source:\n{}", res.source);
    assert!(res.source.contains("JHN.3.16"), "source:\n{}", res.source);
    assert!(res.source.contains("JHN.3.36"), "source:\n{}", res.source);
    assert!(res.source.contains("GAL.3.13"), "source:\n{}", res.source);
    assert!(res.source.contains("EPH.2.8"), "source:\n{}", res.source);
    assert!(res.source.contains("xref <-> ROM.5.16"), "source:\n{}", res.source);
    assert!(res.source.contains("1SA.17.47"), "source:\n{}", res.source);
    assert!(
        res.source.contains("See how Paul echoes this theme in Romans 8:31."),
        "Prose starting with See must stay verbatim:\n{}",
        res.source
    );
    assert!(
        res.source.contains("Compare Saul and Jonathan."),
        "Prose starting with Compare must stay verbatim:\n{}",
        res.source
    );
    assert!(
        res.source.contains("See Ruth"),
        "Bare book name without chapter must stay verbatim:\n{}",
        res.source
    );
    assert_clean_idempotent_leaf(&res.source, "plain-text-shorthand-xrefs");
}

#[test]
fn importer_bible_rs_json_v2_and_v1() {
    let json_v2 = r#"{
  "app": "bible-rs",
  "format": 2,
  "exported_at": "2026-12-21T15:00:00Z",
  "translation": "KJV",
  "highlights": [
    {
      "reference": "John 3:16",
      "book": "JHN",
      "chapter": 3,
      "verse": 16,
      "text": "For God so loved the world, that he gave his only begotten Son.",
      "color": "yellow",
      "created": "2026-11-01T10:00:00Z",
      "updated_ms": 1793527200000,
      "device": "0123456789abcdef"
    },
    {
      "reference": "John 3:17",
      "book": "JHN",
      "chapter": 3,
      "verse": 17,
      "text": "For God sent not his Son into the world to condemn the world.",
      "color": "yellow",
      "created": "2026-11-01T10:05:00Z",
      "updated_ms": 1793527500000,
      "device": "0123456789abcdef"
    },
    {
      "reference": "Romans 8:1",
      "book": "ROM",
      "chapter": 8,
      "verse": 1,
      "text": "There is therefore now no condemnation to them which are in Christ Jesus.",
      "color": "blue",
      "created": "2026-11-02T08:00:00Z",
      "start": 23,
      "end": 38,
      "quote": "no condemnation",
      "edited": "2026-11-04T09:00:00Z",
      "updated_ms": 1793782800000,
      "device": "0123456789abcdef"
    },
    {
      "reference": "Psalm 23:1",
      "book": "PSA",
      "chapter": 23,
      "verse": 1,
      "text": "The LORD is my shepherd; I shall not want.",
      "color": "green",
      "created": "2026-11-03T08:00:00Z",
      "start": 4,
      "end": 23
    }
  ],
  "notes": [
    {
      "reference": "John 3:16",
      "book": "JHN",
      "chapter": 3,
      "verse": 16,
      "text": "For God so loved the world, that he gave his only begotten Son.",
      "note": "Heart of the gospel #grace\n\nSecond paragraph.",
      "created": "2026-11-01T10:00:00Z",
      "updated": "2026-11-03T12:00:00Z",
      "updated_ms": 1793707200000,
      "device": "0123456789abcdef",
      "conflicts": [
        {
          "body": "Earlier phone draft before sync.",
          "updated_ms": 1793620800000,
          "device": "fedcba9876543210",
          "found": 1793707201
        }
      ]
    }
  ],
  "bookmarks": [
    {
      "reference": "John 3:16",
      "book": "JHN",
      "chapter": 3,
      "verse": 16,
      "text": "For God so loved the world, that he gave his only begotten Son.",
      "label": "",
      "created": "2026-11-01T10:00:00Z"
    },
    {
      "reference": "Romans 8:28",
      "book": "ROM",
      "chapter": 8,
      "verse": 28,
      "text": "And we know that all things work together for good.",
      "label": "Memory verse #providence",
      "created": "2026-11-05T10:00:00Z"
    }
  ],
  "history": [
    {
      "started": "2026-11-05T07:00:00Z",
      "book": "ROM",
      "chapter": 8,
      "translation": "bsb",
      "seconds": 320,
      "furthest": 39,
      "verses": 39
    },
    {
      "started": "2026-11-06T07:00:00Z",
      "book": "JHN",
      "chapter": 3,
      "translation": "kjv",
      "seconds": 95,
      "furthest": 12,
      "verses": 36
    }
  ],
  "plans": [
    {
      "id": "sermon-mount",
      "started": "2026-11-01T00:00:00Z",
      "read": [[1, 0]],
      "reads": [
        {"day": 1, "passage": 0, "at": 1793527200, "updated_ms": 1793527200000, "device": "0123456789abcdef"}
      ]
    },
    {
      "id": "psalms-proverbs",
      "started": "2026-11-01T00:00:00Z",
      "read": [[1, 5]]
    },
    {
      "id": "custom-romans",
      "started": "2026-11-10T00:00:00Z",
      "read": [[1, 0]]
    }
  ],
  "custom_plans": [
    {
      "id": "custom-romans",
      "title": "Romans Slow Walk",
      "description": "One passage per day",
      "created": "2026-11-10T00:00:00Z",
      "days": [
        [{"book": "ROM", "chapter": 8, "verses": [1, 16]}]
      ]
    }
  ],
  "deleted": {
    "highlights": [
      {"book": "GEN", "chapter": 1, "verse": 1, "updated_ms": 1793527200000, "device": "0123456789abcdef", "deleted": true}
    ]
  }
}"#;

    assert_eq!(detect_import_format(json_v2, Some("bible-backup.json")), "bible-rs");
    let res = import_to_leaf(
        json_v2,
        &ImportOptions {
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.format, "bible-rs");
    assert_eq!(res.skipped, 0, "warnings: {:?}", res.warnings);
    assert!(
        res.warnings.iter().any(|w| w.contains("#conflict")),
        "expected sync conflict warning: {:?}",
        res.warnings
    );

    // Whole-verse highlights collapsed cleanly (yellow -> gold), without copying verse text
    assert!(
        res.source.contains("@JHN.3.16-17\n  mark gold [date 2026-11-01]"),
        "contiguous yellow highlights should collapse:\n{}",
        res.source
    );
    // Partial highlights preserve quote + edited date + char-range recovery from `text`
    assert!(
        res.source.contains("@ROM.8.1\n  mark blue \"no condemnation\" [date 2026-11-04, tr KJV]"),
        "phrase highlight with edited date:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@PSA.23.1\n  mark green \"LORD is my shepherd\" [date 2026-11-03, tr KJV]"),
        "char-offset highlight recovered from text:\n{}",
        res.source
    );
    // Notes strictly read `note`, never verse `text`, and keep conflict copies tagged #conflict
    assert!(
        res.source.contains("Heart of the gospel #grace") && res.source.contains("Second paragraph."),
        "multiline note body:\n{}",
        res.source
    );
    assert!(
        res.source.contains("#conflict") && res.source.contains("Earlier phone draft before sync."),
        "sync conflict copy preserved:\n{}",
        res.source
    );
    assert!(
        !res.source.contains("For God so loved the world"),
        "embedded verse text must never leak into notes or whole-verse marks:\n{}",
        res.source
    );
    assert!(
        !res.source.contains("And we know that all things work together"),
        "bookmark verse text must never become a spurious note:\n{}",
        res.source
    );
    // Bookmarks: empty-label emits styleless mark #bookmark; labeled emits mark #bookmark + #bookmark note
    assert!(
        res.source.contains("mark #bookmark [date 2026-11-01]"),
        "empty-label bookmark:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@ROM.8.28")
            && res.source.contains("mark #bookmark [date 2026-11-05]")
            && res.source.contains("Memory verse #providence"),
        "labeled bookmark:\n{}",
        res.source
    );
    // Reading history + built-in & custom plans
    assert!(
        res.source.contains("@ROM.8\n  read 2026-11-05 [tr BSB]"),
        "finished chapter history:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@JHN.3.1-12\n  read 2026-11-06 [tr KJV]"),
        "partial chapter history:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@MAT.5.1-16\n  read 2026-11-01 [plan \"Sermon on the Mount\"]"),
        "built-in sermon-mount plan:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@PRO.1\n  read 2026-11-01 [plan \"Psalms & Proverbs\"]"),
        "built-in psalms-proverbs v1 fallback:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@ROM.8.1-16\n  read 2026-11-10 [plan \"Romans Slow Walk\"]"),
        "custom plan progress:\n{}",
        res.source
    );
    // Tombstones ignored
    assert!(
        !res.source.contains("@GEN.1.1"),
        "deleted tombstone must be ignored:\n{}",
        res.source
    );
    assert_clean_idempotent_leaf(&res.source, "bible-rs-json-v2");

    // Non-bible-rs JSON that mentions "bible-rs" inside nested text must NOT false-trigger detection
    let nested_mention = r#"{"items":[{"ref":"ROM.8.1","note":"Compared with \"app\": \"bible-rs\" export"}]}"#;
    assert_eq!(detect_import_format(nested_mention, Some("notes.json")), "json");

    // All 6 colors, Unicode char offsets, remaining 5 built-in plans, unknown plan warning, and explicit aliases
    let edge_json = r#"{
  "app": "bible-rs",
  "format": 1,
  "exported_at": "2026-12-21T15:00:00Z",
  "translation": "WEB",
  "highlights": [
    {"reference":"Romans 8:1","book":"ROM","chapter":8,"verse":1,"color":"pink","created":"2026-11-01T00:00:00Z"},
    {"reference":"Romans 8:2","book":"ROM","chapter":8,"verse":2,"color":"purple","created":"2026-11-01T00:00:00Z"},
    {"reference":"Romans 8:3","book":"ROM","chapter":8,"verse":3,"color":"orange","created":"2026-11-01T00:00:00Z"},
    {"reference":"John 1:1","book":"JHN","chapter":1,"verse":1,"text":"“In the beginning” was the Word.","color":"yellow","created":"2026-11-01T00:00:00Z","start":1,"end":17}
  ],
  "plans": [
    {"id":"gospels-30","started":"2026-11-01T00:00:00Z","read":[[30,2]]},
    {"id":"year-streams","started":"2026-11-01T00:00:00Z","read":[[1,0],[1,2],[2,3]]},
    {"id":"nt-90","started":"2026-11-01T00:00:00Z","read":[[90,2]]},
    {"id":"bible-year","started":"2026-11-01T00:00:00Z","read":[[365,3]]},
    {"id":"john-21","started":"2026-11-01T00:00:00Z","read":[[21,0]]},
    {"id":"future-unknown-plan","started":"2026-11-01T00:00:00Z","read":[[1,0]]}
  ]
}"#;
    let edge = import_to_leaf(
        edge_json,
        &ImportOptions {
            format: Some("simplymybible".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(edge.format, "bible-rs");
    assert_eq!(edge.skipped, 1, "unknown plan ticked passage counted as skipped");
    assert!(edge.warnings.iter().any(|w| w.contains("future-unknown-plan")));
    assert!(edge.source.contains("@ROM.8.1\n  mark pink"));
    assert!(edge.source.contains("@ROM.8.2\n  mark purple"));
    assert!(edge.source.contains("@ROM.8.3\n  mark orange"));
    assert!(
        edge.source.contains("@JHN.1.1\n  mark gold \"In the beginning\" [date 2026-11-01, tr WEB]"),
        "Unicode scalar char offset slicing:\n{}",
        edge.source
    );
    assert!(edge.source.contains(
        "@JHN.21\n  read 2026-11-21 [plan \"Gospel of John\"]\n  read 2026-11-30 [plan \"Gospels in 30 Days\"]"
    ), "grouped JHN.21 plan reads:\n{}", edge.source);
    assert!(edge.source.contains("@GEN.1\n  read 2026-11-01 [plan \"Through the Bible in a Year\"]"));
    assert!(edge.source.contains("@MAT.1\n  read 2026-11-01 [plan \"Through the Bible in a Year\"]"));
    assert!(edge.source.contains("@PSA.1\n  read 2026-11-02 [plan \"Through the Bible in a Year\"]"));
    assert!(edge.source.contains(
        "@REV.22\n  read 2027-01-29 [plan \"New Testament in 90 Days\"]\n  read 2027-10-31 [plan \"Bible in a Year\"]"
    ), "grouped REV.22 plan reads:\n{}", edge.source);
    assert_clean_idempotent_leaf(&edge.source, "bible-rs-edge-cases");
}

#[test]
fn importer_bible_rs_markdown() {
    let md = "\
# Bible study notes

Exported from Bible on 2026-12-21 · verse text: KJV

## Bookmarks

- **John 3:16**
- **Romans 8:28** — Memory verse #hope

## Reading plans

### Romans Slow Walk

One chapter a day

- Day 1: Romans 1

## Highlights

### John

- **John 3:16** (yellow) For God so loved the world, that he gave his only begotten Son.
- **John 3:17** (yellow) For God sent not his Son into the world to condemn the world.
- **John 3:18** (purple) …is not condemned…

## Notes

### John 3:16

> For God so loved the world, that he gave his only begotten Son.

> \"God's love is giving love.\"

Notice how verse 16 flows into verse 17 #gospel.

## Reading history

- 2026-12-20 — Romans 8 (bsb), 4 min, finished
- 2026-12-21 — John 3 (KJV), 2 min, 50 %
";

    assert_eq!(detect_import_format(md, Some("bible-notes.md")), "bible-rs");
    let res = import_to_leaf(
        md,
        &ImportOptions {
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.format, "bible-rs");
    assert_eq!(res.skipped, 0);
    assert!(
        res.source.contains("@JHN.3.16-17\n  mark gold"),
        "whole-verse highlights collapsed without verse text:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@JHN.3.18\n  mark purple \"is not condemned\" [tr KJV]"),
        "partial excerpt quote preserved:\n{}",
        res.source
    );
    assert!(
        res.source.contains("mark #bookmark")
            && res.source.contains("Memory verse #hope"),
        "bookmarks imported:\n{}",
        res.source
    );
    assert!(
        res.source.contains("> \"God's love is giving love.\"")
            && res.source.contains("Notice how verse 16 flows into verse 17 #gospel."),
        "user blockquote and note text preserved:\n{}",
        res.source
    );
    assert!(
        !res.source.contains("For God so loved the world"),
        "embedded Scripture blockquote and full verse highlight text must not leak:\n{}",
        res.source
    );
    assert!(
        res.source.contains("@ROM.8\n  read 2026-12-20 [tr BSB]")
            && res.source.contains("@JHN.3\n  read 2026-12-21 [tr KJV]"),
        "reading history with lowercase & uppercase translation codes:\n{}",
        res.source
    );
    assert!(
        !res.source.contains("@ROM.1"),
        "unread Reading plans section must not fabricate reads:\n{}",
        res.source
    );
    assert_clean_idempotent_leaf(&res.source, "bible-rs-markdown");
}

#[test]
fn thematic_prose_markdown_and_html_treatise_inversion() {
    // 1. Plain Markdown sermon/essay with topical headings & inline citations (colon and dot forms)
    let md_sermon = r#"# Grace in Suffering

## 1. Endurance Under Trial
Paul teaches that suffering produces endurance (Rom. 5:3-5), echoing James's call to count trials as joy (Jas. 1.2-4).

Uncited pastoral reflection with zero Scripture citations should be skipped cleanly.

## 2. Sovereign Purpose
God works all things for good (Rom. 8:28), just as Joseph testified to his brothers (Gen. 50:20).
"#;
    let res = import_to_leaf(
        md_sermon,
        &ImportOptions {
            filename: Some("grace-in-suffering.md".into()),
            by: Some("human:dylan".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.imported_notes, 2, "expected 2 deduped notes:\n{}", res.source);
    assert!(res.source.contains("title \"Grace in Suffering\""), "{}", res.source);
    assert!(res.source.contains("@ROM.5.3-5"), "{}", res.source);
    assert!(res.source.contains("xref <-> JAS.1.2-4"), "{}", res.source);
    assert!(res.source.contains("@ROM.8.28"), "{}", res.source);
    assert!(res.source.contains("xref <-> GEN.50.20"), "{}", res.source);
    assert!(res.source.contains("[[JAS.1.2-4]]") && res.source.contains("[[GEN.50.20]]"), "{}", res.source);
    assert!(!res.source.contains("Uncited pastoral reflection"), "{}", res.source);
    assert!(
        res.source.contains("chain \"Grace in Suffering\"\n  ROM.5.3-5 -> JAS.1.2-4 -> ROM.8.28 -> GEN.50.20"),
        "{}",
        res.source
    );
    assert_clean_idempotent_leaf(&res.source, "md-sermon-treatise");

    // 2. HTML treatise with route.bible links (including relative display label "1.7" & "ff.")
    let html_essay = r#"<!doctype html>
<html><body>
<h1><span class="num">I</span>Fellowship in the Light</h1>
<p><span class="sc">god is</span> light (<a href="https://route.bible/1jn.1.5">I John 1.5</a>), and walking in the <i>light</i> brings fellowship (<a href="https://route.bible/1jn.1.7">1.7</a>; <a href="https://route.bible/jas.3.2">James 3.2ff.</a>).</p>
</body></html>"#;
    let html_res = import_to_leaf(
        html_essay,
        &ImportOptions {
            filename: Some("fellowship.html".into()),
            by: Some("source:Dietrich Bonhoeffer".into()),
            ..Default::default()
        },
    );
    assert_eq!(html_res.imported_notes, 1, "{}", html_res.source);
    assert!(html_res.source.contains("@1JN.1.5"), "{}", html_res.source);
    assert!(html_res.source.contains("xref <-> JAS.3.2, 1JN.1.7") || html_res.source.contains("xref <-> 1JN.1.7, JAS.3.2"), "{}", html_res.source);
    assert!(html_res.source.contains("God is light ([[1JN.1.5]])"), "{}", html_res.source);
    assert!(html_res.source.contains("*light*"), "{}", html_res.source);
    assert!(html_res.source.contains("([[1JN.1.7]]; [[JAS.3.2]] ff.)"), "{}", html_res.source);
    assert_clean_idempotent_leaf(&html_res.source, "html-treatise");
}

#[test]
fn markdown_h1_passage_heading_imports_note() {
    let md = "# Romans 8:1\n\nPaul opens with a verdict.\n";
    let res = import_to_leaf(
        md,
        &ImportOptions {
            filename: Some("romans-8-1.md".into()),
            ..Default::default()
        },
    );
    assert_eq!(res.imported_notes, 1, "{}", res.source);
    assert!(res.source.contains("@ROM.8.1"), "{}", res.source);
    assert!(res.source.contains("Paul opens with a verdict."), "{}", res.source);
    assert_clean_idempotent_leaf(&res.source, "md-h1-passage");

    let md_book = "# Romans\n\nOverview of the letter to Rome.\n";
    let res_book = import_to_leaf(
        md_book,
        &ImportOptions {
            filename: Some("romans.md".into()),
            ..Default::default()
        },
    );
    assert_eq!(res_book.imported_notes, 1, "{}", res_book.source);
    assert!(res_book.source.contains("@ROM\n"), "{}", res_book.source);
    assert!(res_book.source.contains("Overview of the letter to Rome."), "{}", res_book.source);
    assert_clean_idempotent_leaf(&res_book.source, "md-h1-book");
}
