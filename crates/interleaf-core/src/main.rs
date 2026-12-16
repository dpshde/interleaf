use interleaf_core::{eng_max_verse, format_document, parse_document};
use std::env;
use std::fs;
use std::process;
use std::time::Instant;

fn usage() {
    eprintln!(
        "interleaf v0.1.0 (tentative name) — Zero-dependency Bible study language CLI\n\n\
         Usage:\n  \
           interleaf check <file.leaf>           Validate syntax, refs (1,189-ch v11n:eng), and strict blame\n  \
           interleaf fmt [--write] <file.leaf>   Format canonically (prints to stdout, or overwrites with --write)\n  \
           interleaf info <file.leaf>            Print artifact, chain, rule, and blame summary\n  \
           interleaf bench                       Run 50-year lifelong archive benchmark (20,000 annotations)"
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let Some(cmd) = args.get(1).map(String::as_str) else {
        usage();
        process::exit(2);
    };

    match cmd {
        "check" | "info" => {
            let Some(path) = args.get(2) else {
                eprintln!("Missing file path.");
                usage();
                process::exit(2);
            };
            let source = match fs::read_to_string(path) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("Failed to read '{path}': {e}");
                    process::exit(1);
                }
            };
            let t0 = Instant::now();
            let doc = parse_document(&source);
            let ms = t0.elapsed().as_secs_f64() * 1000.0;
            let errs: Vec<_> = doc.diagnostics.iter().filter(|d| d.severity == "error").collect();
            let warns: Vec<_> = doc.diagnostics.iter().filter(|d| d.severity == "warning").collect();

            if cmd == "info" || errs.is_empty() {
                println!(
                    "{path}: OK ({:.2} ms) | by={} v11n={} tr={} | artifacts={} chains={} rules={} warnings={}",
                    ms,
                    doc.header.by.as_deref().unwrap_or("<missing>"),
                    doc.header.v11n,
                    doc.header.translation,
                    doc.artifacts.len(),
                    doc.chains.len(),
                    doc.rules.len(),
                    warns.len()
                );
            }
            for d in &doc.diagnostics {
                eprintln!("  {}:{} [{}] {}", path, d.line, d.code, d.message);
            }
            if !errs.is_empty() {
                process::exit(1);
            }
        }
        "fmt" => {
            let write_in_place = args.iter().any(|a| a == "--write" || a == "-w");
            let Some(path) = args.iter().skip(2).find(|a| !a.starts_with('-')) else {
                eprintln!("Missing file path.");
                usage();
                process::exit(2);
            };
            let source = match fs::read_to_string(path) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("Failed to read '{path}': {e}");
                    process::exit(1);
                }
            };
            let formatted = format_document(&source);
            if write_in_place {
                if let Err(e) = fs::write(path, &formatted) {
                    eprintln!("Failed to write '{path}': {e}");
                    process::exit(1);
                }
                println!("Formatted {path}");
            } else {
                print!("{formatted}");
            }
        }
        "bench" => {
            let mut huge = String::with_capacity(1_400_000);
            huge.push_str(
                "title \"50-Year Lifelong Bible Study Archive\"\nv11n eng\ntranslation BSB\nby human:dylan\ndate 2076-12-15\n\n",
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
