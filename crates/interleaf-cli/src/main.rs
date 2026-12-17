use interleaf_import::{
    export_to_csv, export_to_html, export_to_json, export_to_markdown, export_to_obsidian_vault,
    import_to_leaf, ExportMarkdownOptions, ImportOptions,
};
use interleaf_core::{
    collect_leaf_paths, combine_documents_to_source, eng_max_verse, evaluate_query,
    format_document, merge_documents, order_document, parse_document,
    CombineOptions, LeafSourceFile, OrderMode,
};
use std::env;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process;
use std::time::Instant;

fn usage() {
    eprintln!(
        "interleaf v0.1.0 (tentative name) — Zero-dependency Bible study language CLI\n\n\
         Usage:\n  \
           interleaf check <path...>                             Validate 1+ .leaf files or directories\n  \
           interleaf fmt [--write] [--order <mode>] <path...>    Format (and optionally reorder: canonical|chronological|recent|date-added|date-modified)\n  \
           interleaf info <path...>                              Print artifact, chain, rule, and blame summary\n  \
           interleaf query <path...> \"<q>\" [--json] [--count]    Query 1+ .leaf files or directories\n  \
           interleaf merge <path...> [options]                   Collapse multiple .leaf files into one canonical file\n  \
           interleaf import <path... | -> [options]              Import route.bible (.jsonl), Markdown/Obsidian, HTML, Olive Tree/Readwise CSV, YouVersion, Logos, TSK, JSON (use - for stdin)\n  \
           interleaf export <path...> [options]                  Export Markdown (.md), Obsidian vault, printable HTML (.html), CSV (.csv), or JSON (.json)\n  \
           interleaf sync <study.leaf> <vault-dir>               Two-way local sync between a .leaf file and an Obsidian/Markdown folder\n  \
           interleaf bench                                       Run 50-year lifelong archive benchmark (20,000 annotations)\n\n\
         Merge options:\n  \
           --by <actor>            Override header actor (e.g. human:reader)\n  \
           --title \"<title>\"       Set merged document title\n  \
           --tag <#tag>            Attach tag to merged marks/notes (repeatable)\n  \
           --tag-from-file         Attach each source filename stem as a #tag\n  \
           --no-dedupe             Keep duplicate artifacts\n  \
           --order <mode>          canonical | chronological | recent | date-added | date-modified\n  \
           --out <file.leaf>       Write output to file (default: stdout)\n\n\
         Import options:\n  \
           --from <fmt>            auto (default) | route-bible | markdown | obsidian | html | csv | tsv | olive-tree | readwise | youversion | logos | tsk | json | leaf\n  \
           --by <actor>            Author/source actor (default: human:reader, or source:tsk for tsk)\n  \
           --title \"<title>\"       Document title\n  \
           --style <style>         Default highlight style (gold|blue|green|pink|purple|orange|underline)\n  \
           --tr <CODE>             Default translation tag (e.g. ESV, BSB, KJV)\n  \
           --tag <#tag>            Attach tag to imported marks/notes (repeatable)\n  \
           --tag-from-file         Attach each input filename stem as a #tag\n  \
           --min-votes <n>         Minimum vote threshold for OpenBible/TSK TSV imports\n  \
           --into <master.leaf>    Merge imported entries directly into an existing single .leaf file\n  \
           --out <file.leaf>       Write standalone .leaf layer to file (default: stdout)\n\n\
         Export options:\n  \
           --format <fmt>          markdown (default, single .md) | obsidian (vault folder) | html (printable standalone .html) | csv (RFC 4180) | json (document IR)\n  \
           --wikilinks             Emit Obsidian [[REF]] wikilinks in single-file Markdown\n  \
           --no-frontmatter        Omit YAML frontmatter\n  \
           --out <path>            Output file (.md/.html/.csv/.json) or directory (required for --format obsidian)"
    );
}

fn load_leaf_sources(inputs: &[String]) -> Result<Vec<LeafSourceFile>, String> {
    let paths = collect_leaf_paths(inputs)?;
    if paths.is_empty() {
        return Err("No .leaf files found in the provided path(s).".into());
    }
    let mut files = Vec::with_capacity(paths.len());
    for p in paths {
        let source = fs::read_to_string(&p)
            .map_err(|e| format!("Failed to read '{}': {e}", p.display()))?;
        let display = p.to_string_lossy().to_string();
        files.push(LeafSourceFile { name: display, source });
    }
    Ok(files)
}

fn collect_import_paths(inputs: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    for raw in inputs {
        let p = Path::new(raw);
        if !p.exists() {
            return Err(format!("Path does not exist: '{raw}'"));
        }
        if p.is_file() {
            out.push(p.to_path_buf());
        } else if p.is_dir() {
            let mut found = Vec::new();
            walk_import_dir(p, &mut found)?;
            found.sort();
            out.extend(found);
        }
    }
    Ok(out)
}

fn walk_import_dir(dir: &Path, out: &mut Vec<PathBuf>) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|e| format!("Failed to read dir '{}': {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Dir entry error in '{}': {e}", dir.display()))?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') || name_str == "node_modules" || name_str == "target" {
            continue;
        }
        if path.is_dir() {
            walk_import_dir(&path, out)?;
        } else if path.is_file() {
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "md" | "markdown" | "html" | "htm" | "txt" | "csv" | "tsv" | "json" | "jsonl" | "ndjson" | "leaf") {
                out.push(path);
            }
        }
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let Some(cmd) = args.get(1).map(String::as_str) else {
        usage();
        process::exit(2);
    };

    match cmd {
        "check" | "info" => {
            let inputs: Vec<String> = args.iter().skip(2).cloned().collect();
            if inputs.is_empty() {
                eprintln!("Missing file or directory path.");
                usage();
                process::exit(2);
            }
            let files = match load_leaf_sources(&inputs) {
                Ok(f) => f,
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            };

            let mut total_errs = 0usize;
            let mut total_warns = 0usize;
            let mut total_arts = 0usize;
            let mut total_chains = 0usize;
            let mut total_rules = 0usize;
            let t_all = Instant::now();

            for f in &files {
                let t0 = Instant::now();
                let doc = parse_document(&f.source);
                let ms = t0.elapsed().as_secs_f64() * 1000.0;
                let errs: Vec<_> = doc.diagnostics.iter().filter(|d| d.severity == "error").collect();
                let warns: Vec<_> = doc.diagnostics.iter().filter(|d| d.severity == "warning").collect();
                total_errs += errs.len();
                total_warns += warns.len();
                total_arts += doc.artifacts.len();
                total_chains += doc.chains.len();
                total_rules += doc.rules.len();

                if cmd == "info" || errs.is_empty() {
                    println!(
                        "{}: OK ({:.2} ms) | by={} v11n={} | artifacts={} chains={} rules={} warnings={}",
                        f.name,
                        ms,
                        doc.header.by.as_deref().unwrap_or("<missing>"),
                        doc.header.v11n,
                        doc.artifacts.len(),
                        doc.chains.len(),
                        doc.rules.len(),
                        warns.len()
                    );
                }
                for d in &doc.diagnostics {
                    eprintln!("  {}:{} [{}] {}", f.name, d.line, d.code, d.message);
                }
            }

            if files.len() > 1 {
                println!(
                    "Total ({} files, {:.2} ms): artifacts={} chains={} rules={} warnings={} errors={}",
                    files.len(),
                    t_all.elapsed().as_secs_f64() * 1000.0,
                    total_arts,
                    total_chains,
                    total_rules,
                    total_warns,
                    total_errs
                );
            }
            if total_errs > 0 {
                process::exit(1);
            }
        }
        "fmt" => {
            let mut write_in_place = false;
            let mut order_mode: Option<OrderMode> = None;
            let mut inputs: Vec<String> = Vec::new();
            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--write" | "-w" => write_in_place = true,
                    "--order" => {
                        i += 1;
                        let Some(raw) = args.get(i) else {
                            eprintln!("Missing value after --order (expected canonical|chronological|recent|date-added|date-modified)");
                            process::exit(2);
                        };
                        match OrderMode::parse(raw) {
                            Some(m) => order_mode = Some(m),
                            None => {
                                eprintln!("Unknown --order '{raw}'. Expected: canonical, chronological, recent, date-added, date-modified.");
                                process::exit(2);
                            }
                        }
                    }
                    other => inputs.push(other.to_string()),
                }
                i += 1;
            }
            if inputs.is_empty() {
                eprintln!("Missing file or directory path.");
                usage();
                process::exit(2);
            }
            let paths = match collect_leaf_paths(&inputs) {
                Ok(p) if !p.is_empty() => p,
                Ok(_) => {
                    eprintln!("No .leaf files found.");
                    process::exit(1);
                }
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            };
            if paths.len() > 1 && !write_in_place {
                eprintln!("Formatting multiple files requires --write (-w).");
                process::exit(2);
            }
            for path in paths {
                let source = match fs::read_to_string(&path) {
                    Ok(s) => s,
                    Err(e) => {
                        eprintln!("Failed to read '{}': {e}", path.display());
                        process::exit(1);
                    }
                };
                let formatted = match order_mode {
                    Some(m) => order_document(&source, m),
                    None => format_document(&source),
                };
                if write_in_place {
                    if let Err(e) = fs::write(&path, &formatted) {
                        eprintln!("Failed to write '{}': {e}", path.display());
                        process::exit(1);
                    }
                    println!("Formatted {}", path.display());
                } else {
                    print!("{formatted}");
                }
            }
        }
        "query" => {
            let mut as_json = false;
            let mut count_only = false;
            let mut explicit_query: Option<String> = None;
            let mut positional: Vec<String> = Vec::new();

            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--json" => as_json = true,
                    "--count" => count_only = true,
                    "-q" | "--query" => {
                        i += 1;
                        let Some(q) = args.get(i) else {
                            eprintln!("Missing value after --query");
                            process::exit(2);
                        };
                        explicit_query = Some(q.clone());
                    }
                    other => positional.push(other.to_string()),
                }
                i += 1;
            }

            let (path_inputs, raw_query) = if let Some(q) = explicit_query {
                if positional.is_empty() {
                    eprintln!("Usage: interleaf query <path...> --query \"<q>\" [--json] [--count]");
                    process::exit(2);
                }
                (positional, q)
            } else {
                if positional.len() < 2 {
                    eprintln!("Usage: interleaf query <path...> \"<query>\" [--json] [--count]");
                    process::exit(2);
                }
                // Split positional args into existing filesystem paths + trailing query tokens.
                // Supports both `interleaf query a.leaf b.leaf "notes where ref in ROM.8"`
                // and unquoted single-file `interleaf query a.leaf notes where ref in ROM.8`.
                let mut split_at = 0usize;
                while split_at + 1 < positional.len() && Path::new(&positional[split_at]).exists() {
                    split_at += 1;
                }
                if split_at == 0 {
                    split_at = 1;
                }
                let q = positional[split_at..].join(" ");
                (positional[..split_at].to_vec(), q)
            };

            let files = match load_leaf_sources(&path_inputs) {
                Ok(f) => f,
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            };
            let multi = files.len() > 1;
            let doc = if multi {
                merge_documents(&files)
            } else {
                parse_document(&files[0].source)
            };

            let res = evaluate_query(&raw_query, &doc);
            if !res.ok {
                if as_json {
                    println!("{}", res.to_json());
                } else {
                    eprintln!("Query error: {}", res.error.as_deref().unwrap_or("Invalid query"));
                }
                process::exit(1);
            }
            if as_json {
                println!("{}", res.to_json());
            } else if count_only {
                println!("{}", res.items.len());
            } else {
                let mut current_group = String::new();
                for item in &res.items {
                    if res.group_by.is_some() && item.group_key != current_group {
                        if !current_group.is_empty() {
                            println!();
                        }
                        println!("## {}", item.group_key);
                        current_group = item.group_key.clone();
                    }
                    let loc_tag = match (multi, &item.source_file, item.source_line) {
                        (true, Some(f), Some(l)) => {
                            let short = Path::new(f)
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or(f);
                            format!(" ({short}:{l})")
                        }
                        (_, _, Some(l)) => format!(":{l}"),
                        _ => String::new(),
                    };
                    let by_tag = item
                        .blame
                        .as_ref()
                        .map(|b| format!(" [{} · {}]", b.by, b.status))
                        .unwrap_or_default();
                    let flat_snip = item.snippet.replace('\n', " ");
                    println!(
                        "{:<7} {}{:<6}  {}{}",
                        item.kind, item.title, loc_tag, flat_snip, by_tag
                    );
                }
                if res.limit.is_some() && res.total_before_limit > res.items.len() {
                    eprintln!(
                        "({} shown of {} matching)",
                        res.items.len(),
                        res.total_before_limit
                    );
                }
            }
        }
        "merge" => {
            let mut opts = CombineOptions { dedupe: true, ..Default::default() };
            let mut out_path: Option<String> = None;
            let mut inputs: Vec<String> = Vec::new();

            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--by" => {
                        i += 1;
                        opts.by = args.get(i).cloned();
                    }
                    "--title" => {
                        i += 1;
                        opts.title = args.get(i).cloned();
                    }
                    "--date" => {
                        i += 1;
                        opts.date = args.get(i).cloned();
                    }
                    "--tag" => {
                        i += 1;
                        if let Some(t) = args.get(i) {
                            opts.extra_tags.push(t.clone());
                        }
                    }
                    "--tag-from-file" => opts.tag_from_filename = true,
                    "--no-dedupe" => opts.dedupe = false,
                    "--order" => {
                        i += 1;
                        if let Some(raw) = args.get(i) {
                            match OrderMode::parse(raw) {
                                Some(m) => opts.order = m,
                                None => {
                                    eprintln!("Unknown --order '{raw}'. Expected: canonical, chronological, recent, date-added, date-modified.");
                                    process::exit(2);
                                }
                            }
                        }
                    }
                    "--out" | "-o" => {
                        i += 1;
                        out_path = args.get(i).cloned();
                    }
                    other => inputs.push(other.to_string()),
                }
                i += 1;
            }
            if inputs.is_empty() {
                eprintln!("Usage: interleaf merge <path...> [--by <actor>] [--title \"...\"] [--tag #tag] [--tag-from-file] [--out <file.leaf>]");
                process::exit(2);
            }
            let files = match load_leaf_sources(&inputs) {
                Ok(f) => f,
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            };
            let res = combine_documents_to_source(&files, &opts);
            if let Some(dest) = out_path {
                if let Err(e) = fs::write(&dest, &res.source) {
                    eprintln!("Failed to write '{dest}': {e}");
                    process::exit(1);
                }
                eprintln!(
                    "Merged {} file(s) -> {dest} ({} items kept, {} duplicates skipped)",
                    res.files_merged, res.added, res.skipped_duplicates
                );
            } else {
                print!("{}", res.source);
                eprintln!(
                    "Merged {} file(s) ({} items kept, {} duplicates skipped)",
                    res.files_merged, res.added, res.skipped_duplicates
                );
            }
        }
        "import" => {
            let mut opts = ImportOptions::default();
            let mut out_path: Option<String> = None;
            let mut into_path: Option<String> = None;
            let mut inputs: Vec<String> = Vec::new();

            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--from" | "-f" => {
                        i += 1;
                        opts.format = args.get(i).cloned();
                    }
                    "--by" => {
                        i += 1;
                        opts.by = args.get(i).cloned();
                    }
                    "--title" => {
                        i += 1;
                        opts.title = args.get(i).cloned();
                    }
                    "--style" => {
                        i += 1;
                        opts.default_style = args.get(i).cloned();
                    }
                    "--tr" => {
                        i += 1;
                        opts.default_tr = args.get(i).cloned();
                    }
                    "--tag" => {
                        i += 1;
                        if let Some(t) = args.get(i) {
                            opts.extra_tags.push(t.clone());
                        }
                    }
                    "--tag-from-file" => opts.tag_from_filename = true,
                    "--min-votes" => {
                        i += 1;
                        if let Some(v) = args.get(i).and_then(|s| s.parse::<i64>().ok()) {
                            opts.min_votes = v;
                        }
                    }
                    "--into" => {
                        i += 1;
                        into_path = args.get(i).cloned();
                    }
                    "--out" | "-o" => {
                        i += 1;
                        out_path = args.get(i).cloned();
                    }
                    other => inputs.push(other.to_string()),
                }
                i += 1;
            }
            if inputs.is_empty() {
                eprintln!("Usage: interleaf import <path... | -> [--from auto|route-bible|markdown|obsidian|html|csv|tsv|olive-tree|readwise|youversion|logos|tsk|json|leaf] [--tag #tag] [--into master.leaf | --out layer.leaf]");
                process::exit(2);
            }
            let use_stdin = inputs.len() == 1 && inputs[0] == "-";
            let loaded_inputs: Vec<(String, String)> = if use_stdin {
                let mut buf = String::new();
                if let Err(e) = io::stdin().read_to_string(&mut buf) {
                    eprintln!("Failed to read stdin: {e}");
                    process::exit(1);
                }
                vec![("stdin.txt".to_string(), buf)]
            } else {
                let paths = match collect_import_paths(&inputs) {
                    Ok(p) if !p.is_empty() => p,
                    Ok(_) => {
                        eprintln!("No supported files found to import.");
                        process::exit(1);
                    }
                    Err(e) => {
                        eprintln!("{e}");
                        process::exit(1);
                    }
                };
                let mut pairs = Vec::with_capacity(paths.len());
                for p in &paths {
                    let raw = match fs::read_to_string(p) {
                        Ok(s) => s,
                        Err(e) => {
                            eprintln!("Failed to read '{}': {e}", p.display());
                            process::exit(1);
                        }
                    };
                    pairs.push((p.to_string_lossy().to_string(), raw));
                }
                pairs
            };

            let mut imported_layers: Vec<LeafSourceFile> = Vec::new();
            let mut total_marks = 0usize;
            let mut total_notes = 0usize;
            let mut total_xrefs = 0usize;
            let mut total_reads = 0usize;
            let mut total_skipped = 0usize;

            for (name, raw) in &loaded_inputs {
                let mut file_opts = opts.clone();
                file_opts.filename = Some(name.clone());
                let res = import_to_leaf(raw, &file_opts);
                total_marks += res.imported_marks;
                total_notes += res.imported_notes;
                total_xrefs += res.imported_xrefs;
                total_reads += res.imported_reads;
                total_skipped += res.skipped;
                for w in &res.warnings {
                    eprintln!("  warn [{name}]: {w}");
                }
                imported_layers.push(LeafSourceFile {
                    name: name.clone(),
                    source: res.source,
                });
            }

            let final_source = if let Some(ref master_path) = into_path {
                let mut all_layers = Vec::new();
                if Path::new(master_path).exists() {
                    let existing = match fs::read_to_string(master_path) {
                        Ok(s) => s,
                        Err(e) => {
                            eprintln!("Failed to read '--into' target '{master_path}': {e}");
                            process::exit(1);
                        }
                    };
                    all_layers.push(LeafSourceFile {
                        name: master_path.clone(),
                        source: existing,
                    });
                }
                all_layers.extend(imported_layers);
                combine_documents_to_source(
                    &all_layers,
                    &CombineOptions {
                        title: opts.title.clone(),
                        by: opts.by.clone(),
                        date: None,
                        extra_tags: Vec::new(),
                        tag_from_filename: false,
                        dedupe: true,
                        ..Default::default()
                    },
                )
                .source
            } else if imported_layers.len() == 1 {
                imported_layers.into_iter().next().unwrap().source
            } else {
                combine_documents_to_source(
                    &imported_layers,
                    &CombineOptions {
                        title: opts.title.clone(),
                        by: opts.by.clone(),
                        date: None,
                        extra_tags: Vec::new(),
                        tag_from_filename: false,
                        dedupe: true,
                        ..Default::default()
                    },
                )
                .source
            };

            let target_file = into_path.as_deref().or(out_path.as_deref());
            if let Some(dest) = target_file {
                if let Err(e) = fs::write(dest, &final_source) {
                    eprintln!("Failed to write '{dest}': {e}");
                    process::exit(1);
                }
                eprintln!(
                    "Imported {} source(s) -> {dest} (marks={total_marks} notes={total_notes} xrefs={total_xrefs} reads={total_reads} skipped={total_skipped})",
                    loaded_inputs.len()
                );
            } else {
                print!("{final_source}");
                eprintln!(
                    "Imported {} source(s) (marks={total_marks} notes={total_notes} xrefs={total_xrefs} reads={total_reads} skipped={total_skipped})",
                    loaded_inputs.len()
                );
            }
        }
        "export" => {
            let mut format = "markdown".to_string();
            let mut wikilinks = false;
            let mut include_frontmatter = true;
            let mut out_path: Option<String> = None;
            let mut inputs: Vec<String> = Vec::new();

            let mut i = 2;
            while i < args.len() {
                match args[i].as_str() {
                    "--format" | "-f" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            format = v.to_ascii_lowercase();
                        }
                    }
                    "--obsidian" => {
                        format = "obsidian".to_string();
                        wikilinks = true;
                    }
                    "--wikilinks" => wikilinks = true,
                    "--no-frontmatter" => include_frontmatter = false,
                    "--out" | "-o" => {
                        i += 1;
                        out_path = args.get(i).cloned();
                    }
                    other => inputs.push(other.to_string()),
                }
                i += 1;
            }
            if inputs.is_empty() {
                eprintln!("Usage: interleaf export <path...> [--format markdown|obsidian|html|csv|json] [--wikilinks] [--out <file | dir/>]");
                process::exit(2);
            }
            let files = match load_leaf_sources(&inputs) {
                Ok(f) => f,
                Err(e) => {
                    eprintln!("{e}");
                    process::exit(1);
                }
            };
            let source = if files.len() == 1 {
                files[0].source.clone()
            } else {
                combine_documents_to_source(&files, &CombineOptions { dedupe: true, ..Default::default() }).source
            };

            match format.as_str() {
                "obsidian" => {
                    let Some(dest_dir) = out_path else {
                        eprintln!("Obsidian vault export requires --out <vault-dir>.");
                        process::exit(2);
                    };
                    let opts = ExportMarkdownOptions {
                        wikilinks: true,
                        include_rules: true,
                        include_frontmatter,
                    };
                    let vault = export_to_obsidian_vault(&source, &opts);
                    let root = Path::new(&dest_dir);
                    for f in &vault.files {
                        let full = root.join(&f.path);
                        if let Some(parent) = full.parent() {
                            if let Err(e) = fs::create_dir_all(parent) {
                                eprintln!("Failed to create '{}': {e}", parent.display());
                                process::exit(1);
                            }
                        }
                        if let Err(e) = fs::write(&full, &f.content) {
                            eprintln!("Failed to write '{}': {e}", full.display());
                            process::exit(1);
                        }
                    }
                    eprintln!(
                        "Exported Obsidian vault -> {dest_dir} ({} files, {} books, {} chains, {} artifacts)",
                        vault.files.len(),
                        vault.book_count,
                        vault.chain_count,
                        vault.artifact_count
                    );
                }
                "html" | "htm" => {
                    let html = export_to_html(&source, true);
                    if let Some(dest) = out_path {
                        if let Err(e) = fs::write(&dest, &html) {
                            eprintln!("Failed to write '{dest}': {e}");
                            process::exit(1);
                        }
                        eprintln!("Exported archival HTML -> {dest}");
                    } else {
                        print!("{html}");
                    }
                }
                "csv" => {
                    let csv = export_to_csv(&source);
                    if let Some(dest) = out_path {
                        if let Err(e) = fs::write(&dest, &csv) {
                            eprintln!("Failed to write '{dest}': {e}");
                            process::exit(1);
                        }
                        eprintln!("Exported CSV -> {dest}");
                    } else {
                        print!("{csv}");
                    }
                }
                "json" => {
                    let json = export_to_json(&source);
                    if let Some(dest) = out_path {
                        if let Err(e) = fs::write(&dest, &json) {
                            eprintln!("Failed to write '{dest}': {e}");
                            process::exit(1);
                        }
                        eprintln!("Exported JSON -> {dest}");
                    } else {
                        print!("{json}");
                    }
                }
                "markdown" | "md" => {
                    let opts = ExportMarkdownOptions {
                        wikilinks,
                        include_rules: true,
                        include_frontmatter,
                    };
                    let md = export_to_markdown(&source, &opts);
                    if let Some(dest) = out_path {
                        if let Err(e) = fs::write(&dest, &md) {
                            eprintln!("Failed to write '{dest}': {e}");
                            process::exit(1);
                        }
                        eprintln!("Exported Markdown -> {dest}");
                    } else {
                        print!("{md}");
                    }
                }
                other => {
                    eprintln!("Unknown --format '{other}'. Expected: markdown, obsidian, html, csv, json.");
                    process::exit(2);
                }
            }
        }
        "sync" => {
            let Some(leaf_path_str) = args.get(2) else {
                eprintln!("Usage: interleaf sync <study.leaf> <vault-dir>");
                process::exit(2);
            };
            let Some(vault_dir_str) = args.get(3) else {
                eprintln!("Usage: interleaf sync <study.leaf> <vault-dir>");
                process::exit(2);
            };
            let leaf_path = Path::new(leaf_path_str);
            let vault_dir = Path::new(vault_dir_str);
            let existing_leaf = if leaf_path.exists() {
                match fs::read_to_string(leaf_path) {
                    Ok(s) => s,
                    Err(e) => {
                        eprintln!("Failed to read '{}': {e}", leaf_path.display());
                        process::exit(1);
                    }
                }
            } else {
                "title \"Bible Study\"\nv11n eng\nby human:reader\n".to_string()
            };

            let mut layers = vec![LeafSourceFile {
                name: leaf_path_str.clone(),
                source: existing_leaf,
            }];
            let mut imported_md_files = 0usize;
            if vault_dir.is_dir() {
                let mut md_paths = Vec::new();
                if let Err(e) = walk_import_dir(vault_dir, &mut md_paths) {
                    eprintln!("{e}");
                    process::exit(1);
                }
                md_paths.sort();
                for p in md_paths {
                    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
                    if ext != "md" && ext != "markdown" {
                        continue;
                    }
                    let Ok(raw) = fs::read_to_string(&p) else { continue };
                    // Skip Index.md & Chains/*.md generated MOCs; import user-authored notes & edited Books/*.md
                    let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
                    if fname.eq_ignore_ascii_case("index.md") || p.components().any(|c| c.as_os_str() == "Chains") {
                        continue;
                    }
                    if raw.contains("interleaf-generated: true") {
                        // Still allow user-added notes inside generated book notes? Only skip untouched generated files if no new entries
                        let res = import_to_leaf(
                            &raw,
                            &ImportOptions {
                                format: Some("markdown".into()),
                                filename: Some(p.to_string_lossy().to_string()),
                                ..Default::default()
                            },
                        );
                        if res.imported_marks + res.imported_notes + res.imported_xrefs + res.imported_reads > 0 {
                            layers.push(LeafSourceFile {
                                name: p.to_string_lossy().to_string(),
                                source: res.source,
                            });
                            imported_md_files += 1;
                        }
                    } else {
                        let res = import_to_leaf(
                            &raw,
                            &ImportOptions {
                                format: Some("obsidian".into()),
                                filename: Some(p.to_string_lossy().to_string()),
                                ..Default::default()
                            },
                        );
                        if res.imported_marks + res.imported_notes + res.imported_xrefs + res.imported_reads > 0 {
                            layers.push(LeafSourceFile {
                                name: p.to_string_lossy().to_string(),
                                source: res.source,
                            });
                            imported_md_files += 1;
                        }
                    }
                }
            }

            let merged = combine_documents_to_source(
                &layers,
                &CombineOptions {
                    dedupe: true,
                    ..Default::default()
                },
            );
            if let Some(parent) = leaf_path.parent() {
                if !parent.as_os_str().is_empty() {
                    let _ = fs::create_dir_all(parent);
                }
            }
            if let Err(e) = fs::write(leaf_path, &merged.source) {
                eprintln!("Failed to write '{}': {e}", leaf_path.display());
                process::exit(1);
            }

            let vault = export_to_obsidian_vault(&merged.source, &ExportMarkdownOptions::obsidian_default());
            for f in &vault.files {
                let full = vault_dir.join(&f.path);
                if let Some(parent) = full.parent() {
                    if let Err(e) = fs::create_dir_all(parent) {
                        eprintln!("Failed to create '{}': {e}", parent.display());
                        process::exit(1);
                    }
                }
                if let Err(e) = fs::write(&full, &f.content) {
                    eprintln!("Failed to write '{}': {e}", full.display());
                    process::exit(1);
                }
            }
            eprintln!(
                "Synced {} <-> {} (scanned {} markdown files, wrote {} vault notes across {} books)",
                leaf_path.display(),
                vault_dir.display(),
                imported_md_files,
                vault.files.len(),
                vault.book_count
            );
        }
        "bench" => {
            let mut huge = String::with_capacity(1_400_000);
            huge.push_str(
                "title \"50-Year Lifelong Bible Study Archive\"\nv11n eng\nby human:dylan\ndate 2076-12-15\n\n",
            );
            for i in 0..5000usize {
                let ch = ((i % 16) + 1) as u16;
                let max_v = eng_max_verse("ROM", ch).unwrap() as usize;
                let v = (i % max_v) + 1;
                huge.push_str(&format!(
                    "@ROM.{ch}.{v}\n  mark blue \"no condemnation\" #study-{}\n  xref -> PSA.51.1, ISA.53.5 [rel parallel, by source:tsk]\n  note \"Lifelong reflection #{i} comparing [[GAL.4.6]] and union with Christ.\" [by ai:claude-sonnet-4, verified human:dylan 2026-12-15]\n\n",
                    i % 50
                ));
            }
            let bytes = huge.len();
            let t0 = Instant::now();
            let doc = parse_document(&huge);
            let elapsed = t0.elapsed();
            let errs = doc.diagnostics.iter().filter(|d| d.severity == "error").count();
            println!(
                "Interleaf 50-year benchmark: {} artifacts ({:.2} MB) | {} errors | {:.2} ms ({:.1} MB/s)",
                doc.artifacts.len(),
                bytes as f64 / (1024.0 * 1024.0),
                errs,
                elapsed.as_secs_f64() * 1000.0,
                (bytes as f64 / (1024.0 * 1024.0)) / elapsed.as_secs_f64()
            );
            if errs > 0 {
                process::exit(1);
            }
        }
        _ => {
            usage();
            process::exit(2);
        }
    }
}
