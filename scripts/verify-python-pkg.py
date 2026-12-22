#!/usr/bin/env python3
"""Verify the zero-dependency Python wheel end-to-end against vectors/v0.1.json & SearchPackV3."""

from __future__ import annotations

import base64
import gzip
import hashlib
import importlib
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD_SCRIPT = ROOT / "scripts" / "build-python-wheel.py"

checks = 0


def check(cond: object, msg: str) -> None:
    global checks
    checks += 1
    if not cond:
        print(f"PYTHON PKG CHECK FAIL: {msg}", file=sys.stderr)
        raise SystemExit(1)


def verify_wheel_record(wheel_path: Path) -> None:
    with zipfile.ZipFile(wheel_path, "r") as zf:
        record_names = [n for n in zf.namelist() if n.endswith(".dist-info/RECORD")]
        check(len(record_names) == 1, f"wheel must contain exactly one RECORD file (found {record_names})")
        record_name = record_names[0]
        record_lines = zf.read(record_name).decode("utf-8").strip().splitlines()
        seen: set[str] = set()
        for line in record_lines:
            arcname, digest_spec, size_str = line.split(",")
            seen.add(arcname)
            if arcname == record_name:
                check(digest_spec == "" and size_str == "", "RECORD self-entry must omit hash/size")
                continue
            data = zf.read(arcname)
            expected = "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")
            check(digest_spec == expected, f"RECORD sha256 mismatch for {arcname}")
            check(int(size_str) == len(data), f"RECORD size mismatch for {arcname}")
        check(seen == set(zf.namelist()), "RECORD must account for every wheel member")


def run_assertions(unpack_dir: Path, wheel_name: str) -> int:
    # Import strictly from the unpacked wheel (never from repo source tree)
    sys.path.insert(0, str(unpack_dir))
    if "interleaf_core" in sys.modules:
        del sys.modules["interleaf_core"]
    leaf = importlib.import_module("interleaf_core")
    engine = leaf.load_interleaf()
    check(
        str(engine.library_path.resolve()).startswith(str(unpack_dir.resolve())),
        f"expected wheel-bundled native library under {unpack_dir.resolve()}, got {engine.library_path.resolve()}",
    )

    # 1. Full vectors/v0.1.json conformance (refs, documents, queries, phraseMatches)
    vectors = json.loads((ROOT / "vectors" / "v0.1.json").read_text(encoding="utf-8"))

    for r in vectors["refs"]:
        parsed = leaf.parse_ref(r["input"])
        if r.get("invalid"):
            check(parsed is None, f"expected invalid ref for {r['input']!r}")
        else:
            check(parsed is not None and parsed["canonical"] == r["canonical"], f"ref {r['input']!r} canonical mismatch")
            check(leaf.human_ref_label(parsed["canonical"]) == r["label"], f"ref {r['input']!r} label mismatch")

    for d in vectors["documents"]:
        parsed = leaf.parse(d["source"])
        actual_errors = [x["code"] for x in parsed["diagnostics"] if x["severity"] == "error"]
        actual_warnings = [x["code"] for x in parsed["diagnostics"] if x["severity"] == "warning"]
        for code in d.get("expectErrors", []):
            check(code in actual_errors, f"doc {d['id']} missing expected error {code} (got {actual_errors})")
        for code in d.get("expectWarnings", []):
            check(code in actual_warnings, f"doc {d['id']} missing expected warning {code} (got {actual_warnings})")
        if not d.get("expectErrors"):
            check(len(actual_errors) == 0, f"doc {d['id']} had unexpected errors: {actual_errors}")
            fmt1 = leaf.format(d["source"])
            fmt2 = leaf.format(fmt1)
            check(fmt1 == fmt2, f"doc {d['id']} formatter not idempotent")
        if isinstance(d.get("expectArtifacts"), int):
            check(len(parsed["artifacts"]) == d["expectArtifacts"], f"doc {d['id']} artifact count mismatch")

    ran_queries = 0
    for q in vectors["queries"]:
        if q.get("shorthand"):
            continue
        qstr = str(q.get("query", ""))
        expect_err = bool(q.get("expectError"))
        if qstr.startswith("verses ") and not expect_err:
            continue
        ran_queries += 1
        res = leaf.query(vectors["queryFixture"], qstr)
        if expect_err:
            check(res["ok"] is False, f"query {qstr!r} should have failed")
        else:
            check(res["ok"] is True, f"query {qstr!r} failed: {res.get('error')}")
            if isinstance(q.get("expectCount"), int):
                check(len(res["items"]) == q["expectCount"], f"query {qstr!r} count mismatch")
    check(ran_queries >= 23, f"expected >=23 query vectors, ran {ran_queries}")

    for pm in vectors["phraseMatches"]:
        got = leaf.find_phrase_spans(pm["text"], pm["quote"], all_matches=bool(pm.get("all")))
        check(got == pm["expectSpans"], f"phrase vector {pm['id']} mismatch: {got} != {pm['expectSpans']}")
        if not pm.get("all"):
            expected_first = pm["expectSpans"][0] if pm["expectSpans"] else None
            check(leaf.find_phrase_span(pm["text"], pm["quote"]) == expected_first, f"find_phrase_span {pm['id']} mismatch")

    # 2. Canon, refs, tags, rules, queries, mutations, 3-way merge, semantic diffs, import/export
    check(len(leaf.books_catalog()) == 85, "books_catalog must return 85 canonical books")
    check(len(leaf.eng_verse_counts()) == 85, "eng_verse_counts must return 85 canonical books")
    check(leaf.eng_max_verse("MAT", 12) == 50, "MAT 12 max verse must be 50")
    check(leaf.eng_max_verse("MAT", 29) is None, "MAT 29 must be out of range")
    check(leaf.expand_ref("ROM.8.1-2") == ["ROM.8.1", "ROM.8.2"], "expand_ref ROM.8.1-2")
    check(leaf.ref_in_scope("ROM.8.1", "NT") is True, "ROM.8.1 in NT")
    check(leaf.normalize_tag("  #Study/John:3! ") == "#study-john-3", "normalize_tag")
    check(leaf.compare_refs("GEN.1.1", "REV.22.21") == -1, "compare_refs order")
    check(leaf.build_verse_range("ROM.8.2", "ROM.8.1")["canonical"] == "ROM.8.1-2", "build_verse_range")
    check(leaf.validate_where("ref in ROM.8") is None, "validate_where valid")
    check(leaf.lift_query("all where ref in ROM.8") == "artifacts where ref in ROM.8", "lift_query shorthand")
    check(isinstance(leaf.parse_query_parts("artifacts where ref in ROM.8"), dict), "parse_query_parts")

    loaded = leaf.load_corpus([
        {
            "ref": "ROM.8.1",
            "text": "Therefore, there is now no condemnation for those who are in Christ Jesus.",
            "strongs": ["G2631", "G4151"],
        },
        {
            "ref": "ROM.8.2",
            "text": "For in Christ Jesus the law of the Spirit of life set you free.",
            "strongs": ["G4151"],
        },
    ])
    check(loaded == 2, f"load_corpus expected 2, got {loaded}")

    rule_doc = 'by human:dylan\n\nrule "Spirit"\n  where ref in ROM.8 and strongs = G4151\n  mark gold #pneuma\n'
    check(len(leaf.evaluate_rules(rule_doc)) == 2, "evaluate_rules must emit 2 marks")
    tagged = leaf.apply_tag_rules(rule_doc)
    check(isinstance(tagged, dict) and "rules" in tagged, "apply_tag_rules")

    mutated = leaf.apply_mutation({
        "op": "applyGuiMark",
        "source": "by human:dylan\n",
        "ref": "ROM.8.1",
        "style": "gold",
        "actor": "human:dylan",
        "date": "2026-12-20",
    })
    check("@ROM.8.1\n  mark gold" in mutated, "apply_mutation applyGuiMark")
    check("@ROM.8.1" in leaf.canonicalize(mutated), "canonicalize")
    check("@ROM.8.1" in leaf.safe_canonicalize(mutated), "safe_canonicalize")
    check("@ROM.8.1" in leaf.order(mutated, "canonical"), "order")
    check("@ROM.8.1" in leaf.serialize({"header": {"by": "human:dylan"}, "artifacts": leaf.parse(mutated)["artifacts"]}), "serialize")
    check(len(leaf.merge_documents([{"name": "a.leaf", "source": mutated}])["artifacts"]) == 1, "merge_documents")
    check(leaf.combine([{"name": "a.leaf", "source": mutated}])["filesMerged"] == 1, "combine")

    base_doc = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n"
    local_del = "by human:dylan\n\n@ROM.8.1\n  mark gold\n"
    remote_add = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n  note:\n    Remote note\n"
    merged = leaf.merge_for_sync(local_del, remote_add, base_doc)
    check("Remote note" in merged["merged"] and "mark blue" not in merged["merged"], "merge_for_sync")
    check(leaf.has_semantic_changes(base_doc, merged["merged"]) is True, "has_semantic_changes")
    diff_pair = leaf.prepare_semantic_diff_pair(base_doc, merged["merged"])
    check("before" in diff_pair and "after" in diff_pair, "prepare_semantic_diff_pair")
    check(leaf.describe_commit(base_doc, merged["merged"])["hasChanges"] is True, "describe_commit")
    check(len(leaf.resolve_commit_message(base_doc, merged["merged"])) > 0, "resolve_commit_message")

    imported = leaf.import_to_leaf("Reference,Note,Tags\nROM.8.1,No condemnation,#justification\n", {"format": "csv", "by": "human:dylan"})
    check(imported["importedNotes"] == 1, "import_to_leaf csv")
    check("Romans 8:1" in leaf.export_markdown(imported["source"]), "export_markdown")
    check("<html" in leaf.export_html(imported["source"]).lower(), "export_html")
    check("ROM.8.1" in leaf.export_csv(imported["source"]), "export_csv")
    check(len(json.loads(leaf.export_json(imported["source"]))["artifacts"]) == 1, "export_json")

    tiny_pdf = (
        b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n"
        b"xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n"
        b"trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n"
    )
    stamped_pdf = leaf.embed_leaf_container(tiny_pdf, imported["source"], filename="notes.leaf")
    check(stamped_pdf["ok"] and stamped_pdf["format"] == "pdf" and isinstance(stamped_pdf["bytes"], bytes), "embed_leaf_container pdf")
    extracted_pdf = leaf.extract_leaf_container(stamped_pdf["bytes"])
    check(
        extracted_pdf["ok"] and extracted_pdf["format"] == "pdf" and extracted_pdf["leaf"] == imported["source"] and extracted_pdf["filename"] == "notes.leaf",
        "extract_leaf_container pdf",
    )

    comp = leaf.complete_leaf({"mode": "script", "text": "@ROM.8.1\n  m", "cursor": 12, "manual": True})
    check(isinstance(comp.get("items"), list), "complete_leaf")
    prop = leaf.validate_proposal("by human:dylan\n@ROM.8.1\n  note: [via tool:capture]\n    Margin note.\n")
    check(prop["ok"] is True, "validate_proposal")
    check(leaf.register_layer("test-layer", "by source:test\n@ROM.8.1\n  note:\n    Overlay.\n") is True, "register_layer")
    check(leaf.query_layer({"op": "hasLayer", "layerKey": "test-layer"}) == "1", "query_layer")
    check(isinstance(leaf.build_leaf_atlas({"source": mutated}), dict), "build_leaf_atlas")

    # 3. Scoped format + scoped draft conversion with header_source
    scoped_full = (
        "by human:dylan\n"
        "date 2026-12-18\n\n"
        "@GEN.1.1\n"
        "  mark   gold   #z #a\n\n"
        "@HAG.1.14\n"
        "  mark gold [by human:dylan, date 2026-12-18]\n"
        "  :::\n"
        "  Sermon takeaway on stirred spirits\n"
        "  :::\n"
        "@HAG.1.1\n"
        "  mark   blue   #b #a\n"
    )
    hag_slice = json.loads(
        leaf.apply_mutation({"op": "extractScopedScript", "source": scoped_full, "scopeKind": "chapter", "scopeRef": "HAG.1"})
    )["text"]
    sfmt = leaf.format_scoped(scoped_full, hag_slice, mode="canonical")
    check(sfmt["changed"] and sfmt["hasConvertDrafts"] and "by human:dylan" not in sfmt["text"], "format_scoped")
    check(sfmt["text"].startswith("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14"), f"format_scoped order:\n{sfmt['text']}")

    conv = leaf.convert_draft_blocks(hag_slice, today="2026-12-21", hint="#sermon", header_source=scoped_full)
    check(conv["changed"] and conv["convertedBlocks"] == 1 and "#sermon" in conv["preview"] and not conv["source"].startswith("by "), "convert_draft_blocks scoped")

    # 4. Zero-ML v6-Det SearchPackV3 load + search
    search_pack_gz = ROOT / "cli" / "internal" / "bible" / "search-pack.json.gz"
    if search_pack_gz.is_file():
        pack_bytes = gzip.decompress(search_pack_gz.read_bytes())
        pack_res = leaf.load_search_pack(pack_bytes)
        check(pack_res.get("ok") is True, f"load_search_pack failed: {pack_res}")
        sres = leaf.search_scripture("no condemnation", limit=5)
        check(
            sres.get("ok") is True and len(sres.get("results", [])) >= 1 and sres["results"][0]["ref"] == "ROM.8.1",
            f"search_scripture failed: {sres}",
        )

    total_vectors = len(vectors["refs"]) + len(vectors["documents"]) + len(vectors["queries"])
    print(
        f"ALL PYTHON WHEEL CHECKS PASSED ({checks} assertions, {total_vectors} conformance vectors, "
        f"wheel={wheel_name}, zero external deps)."
    )
    return 0


def main() -> int:
    if len(sys.argv) == 4 and sys.argv[1] == "--run-in-site":
        return run_assertions(Path(sys.argv[2]), sys.argv[3])

    with tempfile.TemporaryDirectory(prefix="interleaf-py-verify-") as tmp:
        tmp_path = Path(tmp)
        dist_dir = tmp_path / "dist"
        unpack_dir = tmp_path / "site"

        proc = subprocess.run(
            [sys.executable, str(BUILD_SCRIPT), "--out-dir", str(dist_dir)],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        check(proc.returncode == 0, f"build-python-wheel.py failed:\n{proc.stdout}\n{proc.stderr}")

        wheels = list(dist_dir.glob("interleaf_core-*.whl"))
        check(len(wheels) == 1, f"expected 1 built wheel, found {wheels}")
        wheel_path = wheels[0]
        verify_wheel_record(wheel_path)

        with zipfile.ZipFile(wheel_path, "r") as zf:
            zf.extractall(unpack_dir)

        # Run assertions in a clean child process so native DLL handles are released
        # before TemporaryDirectory cleanup on Windows and sys.path is isolated.
        child = subprocess.run(
            [sys.executable, str(Path(__file__).resolve()), "--run-in-site", str(unpack_dir), wheel_path.name],
            cwd=str(ROOT),
            check=False,
        )
        if child.returncode != 0:
            raise SystemExit(child.returncode)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
