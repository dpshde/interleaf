"""Zero-dependency native Python bindings for the Interleaf (.leaf) Rust core.

Loads the bundled `libinterleaf_ffi` C-ABI dynamic library via Python's stdlib
`ctypes` (zero runtime dependencies, Python 3.9+ and PyPy compatible).
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import platform
import sys
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence, TypedDict, Union

__all__ = [
    "InterleafEngine",
    "ConvertParaphraseLink",
    "ConvertDraftResult",
    "ScopedFormatResult",
    "PhraseSpan",
    "load_interleaf",
    "parse",
    "merge_documents",
    "format",
    "format_scoped",
    "canonicalize",
    "safe_canonicalize",
    "has_semantic_changes",
    "prepare_semantic_diff_pair",
    "describe_commit",
    "resolve_commit_message",
    "serialize",
    "order",
    "load_corpus",
    "query",
    "evaluate_rules",
    "apply_tag_rules",
    "validate_where",
    "lift_query",
    "parse_query_parts",
    "apply_mutation",
    "books_catalog",
    "eng_verse_counts",
    "eng_max_verse",
    "parse_ref",
    "expand_ref",
    "ref_in_scope",
    "human_ref_label",
    "normalize_tag",
    "compare_refs",
    "build_verse_range",
    "combine",
    "merge_for_sync",
    "import_to_leaf",
    "export_markdown",
    "export_html",
    "export_csv",
    "export_json",
    "extract_leaf_container",
    "embed_leaf_container",
    "complete_leaf",
    "load_search_pack",
    "search_scripture",
    "register_layer",
    "query_layer",
    "build_leaf_atlas",
    "find_phrase_spans",
    "find_phrase_span",
    "validate_proposal",
    "convert_draft_blocks",
    "load_extract_pack",
    "extract_spans",
    "plan_capture",
    "engrave_scripture_label",
]


class ConvertParaphraseLink(TypedDict):
    fromRef: str
    toRef: str
    rel: str
    paraphrase: str


class ConvertEvidenceCandidate(TypedDict):
    ref: str
    text: str
    reason: str
    kind: str


class ConvertFocusedDraft(TypedDict):
    line: int
    endLine: int
    text: str
    tags: list[str]
    ownerRef: Optional[str]
    hint: Optional[str]
    date: Optional[str]


class ConvertArtifactPreview(TypedDict):
    index: int
    kind: str
    ref: str
    preview: str


class ConvertDraftResult(TypedDict):
    source: str
    preview: str
    convertedBlocks: int
    convertedArtifacts: int
    remainingBlocks: int
    changed: bool
    hasElidedProse: bool
    paraphraseLinks: list[ConvertParaphraseLink]
    evidenceCandidates: list[ConvertEvidenceCandidate]
    focusedDraft: Optional[ConvertFocusedDraft]
    effectiveDate: Optional[str]
    artifacts: list[ConvertArtifactPreview]


class ScopedFormatResult(TypedDict):
    text: str
    changed: bool
    preserveLines: bool
    hasConvertDrafts: bool


class PhraseSpan(TypedDict):
    start: int
    end: int


_FFI_STR0_FUNCS: tuple[str, ...] = (
    "interleaf_books_catalog",
    "interleaf_eng_verse_counts",
)

_FFI_STR1_FUNCS: tuple[str, ...] = (
    "interleaf_parse_document",
    "interleaf_merge_documents",
    "interleaf_format_document",
    "interleaf_canonicalize_document",
    "interleaf_safe_canonicalize_document",
    "interleaf_has_semantic_leaf_changes",
    "interleaf_prepare_semantic_leaf_diff_pair",
    "interleaf_describe_leaf_commit",
    "interleaf_resolve_commit_message",
    "interleaf_serialize_document",
    "interleaf_order_document",
    "interleaf_load_corpus",
    "interleaf_evaluate_query",
    "interleaf_evaluate_rules",
    "interleaf_apply_tag_rules",
    "interleaf_validate_where",
    "interleaf_lift_query",
    "interleaf_parse_query_parts",
    "interleaf_guide_query",
    "interleaf_apply_mutation",
    "interleaf_parse_ref",
    "interleaf_expand_ref",
    "interleaf_ref_in_scope",
    "interleaf_human_ref_label",
    "interleaf_normalize_tag",
    "interleaf_compare_canonical_ref",
    "interleaf_build_verse_range",
    "interleaf_combine_documents",
    "interleaf_merge_leaf_for_sync",
    "interleaf_import_to_leaf",
    "interleaf_export_markdown",
    "interleaf_export_html",
    "interleaf_export_csv",
    "interleaf_export_json",
    "interleaf_extract_leaf_container",
    "interleaf_embed_leaf_container",
    "interleaf_complete_leaf",
    "interleaf_load_search_pack",
    "interleaf_search_scripture",
    "interleaf_register_layer",
    "interleaf_query_layer",
    "interleaf_build_leaf_atlas",
    "interleaf_find_phrase_spans",
    "interleaf_validate_proposal",
    "interleaf_convert_draft_blocks",
    "interleaf_load_extract_pack",
    "interleaf_extract_spans",
    "interleaf_plan_capture",
    "interleaf_engrave_scripture_label",
)


def _native_lib_names() -> tuple[str, ...]:
    if sys.platform == "darwin":
        return ("libinterleaf_ffi.dylib",)
    if sys.platform == "win32":
        return ("interleaf_ffi.dll", "libinterleaf_ffi.dll")
    return ("libinterleaf_ffi.so",)


def _discover_library_path(explicit_path: Optional[Union[str, os.PathLike[str]]] = None) -> Path:
    if explicit_path is not None:
        p = Path(explicit_path)
        if not p.is_file():
            raise FileNotFoundError(f"Interleaf native library not found at {p}")
        return p

    env_path = os.environ.get("INTERLEAF_LIB_PATH")
    if env_path:
        p = Path(env_path)
        if not p.is_file():
            raise FileNotFoundError(f"INTERLEAF_LIB_PATH does not exist: {p}")
        return p

    pkg_dir = Path(__file__).resolve().parent
    names = _native_lib_names()
    candidates: list[Path] = []
    for name in names:
        candidates.append(pkg_dir / "_native" / name)
        candidates.append(pkg_dir / name)

    # Local monorepo development fallback (crates/target/{release,debug})
    repo_root = pkg_dir.parent.parent.parent
    for profile in ("release", "debug"):
        for name in names:
            candidates.append(repo_root / "crates" / "target" / profile / name)

    for cand in candidates:
        if cand.is_file():
            return cand

    searched = ", ".join(str(c) for c in candidates[:4])
    raise OSError(
        f"Could not locate native Interleaf library for {sys.platform}/{platform.machine()}. "
        f"Searched: {searched}. Install a platform wheel or set INTERLEAF_LIB_PATH."
    )


def _serialize_corpus_input(tsv_or_verses: Union[str, Sequence[Mapping[str, Any]]]) -> str:
    if isinstance(tsv_or_verses, str):
        return tsv_or_verses
    lines: list[str] = []
    for v in tsv_or_verses:
        ref = v.get("ref")
        if not ref:
            continue
        primary = str(v.get("text") if v.get("text") is not None else v.get("bsb", ""))
        kjv = str(v.get("kjv", ""))
        strongs_raw = v.get("strongs", "")
        strongs = ",".join(str(s) for s in strongs_raw) if isinstance(strongs_raw, (list, tuple)) else str(strongs_raw or "")
        entities_raw = v.get("entities", "")
        entities = "|".join(str(e) for e in entities_raw) if isinstance(entities_raw, (list, tuple)) else str(entities_raw or "")
        clean = lambda s: s.replace("\t", " ").replace("\r", " ").replace("\n", " ")
        lines.append(f"{clean(str(ref))}\t{clean(primary)}\t{clean(kjv)}\t{clean(strongs)}\t{clean(entities)}")
    return "\n".join(lines)


def _doc_request(
    source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
    extra: Mapping[str, Any],
) -> dict[str, Any]:
    if isinstance(source_or_files_or_doc, str):
        return {"source": source_or_files_or_doc, **extra}
    if isinstance(source_or_files_or_doc, Mapping):
        return {"doc": dict(source_or_files_or_doc), **extra}
    return {"files": list(source_or_files_or_doc), **extra}


class InterleafEngine:
    """Thread-safe native Interleaf (.leaf) engine backed by `libinterleaf_ffi`."""

    def __init__(self, lib_path: Optional[Union[str, os.PathLike[str]]] = None) -> None:
        resolved = _discover_library_path(lib_path)
        self.library_path: Path = resolved
        self._lib = ctypes.CDLL(str(resolved))

        free_fn = self._lib.interleaf_free_string
        free_fn.argtypes = [ctypes.c_void_p]
        free_fn.restype = None
        self._free = free_fn

        self._fns: dict[str, Any] = {}
        for name in _FFI_STR0_FUNCS:
            fn = getattr(self._lib, name)
            fn.argtypes = []
            fn.restype = ctypes.c_void_p
            self._fns[name] = fn

        for name in _FFI_STR1_FUNCS:
            fn = getattr(self._lib, name)
            fn.argtypes = [ctypes.c_char_p]
            fn.restype = ctypes.c_void_p
            self._fns[name] = fn

        self._cached_books: Optional[list[dict[str, Any]]] = None
        self._cached_eng_counts: Optional[dict[str, list[int]]] = None

    def _take_cstr(self, ptr: Any) -> str:
        if not ptr:
            return ""
        try:
            return ctypes.string_at(ptr).decode("utf-8", errors="replace")
        finally:
            self._free(ptr)

    def _call0(self, fn_name: str) -> str:
        return self._take_cstr(self._fns[fn_name]())

    def _call1(self, fn_name: str, arg: Union[str, bytes]) -> str:
        raw = arg if isinstance(arg, bytes) else arg.encode("utf-8")
        if b"\x00" in raw:
            raw = raw.replace(b"\x00", b"")
        return self._take_cstr(self._fns[fn_name](raw))

    def _call_json(self, fn_name: str, payload: Any) -> str:
        return self._call1(fn_name, json.dumps(payload, separators=(",", ":"), ensure_ascii=False))

    # --- Documents, formatting, canonicalization, merge & semantic diffs ---

    def parse(self, source: str) -> dict[str, Any]:
        return json.loads(self._call1("interleaf_parse_document", source))

    def merge_documents(self, files: Sequence[Mapping[str, str]]) -> dict[str, Any]:
        return json.loads(self._call_json("interleaf_merge_documents", list(files)))

    def format(self, source: str) -> str:
        return self._call1("interleaf_format_document", source)

    def format_scoped(self, full_source: str, slice_text: str, mode: str = "recent") -> ScopedFormatResult:
        out = self._call_json(
            "interleaf_apply_mutation",
            {
                "op": "formatScopedScript",
                "source": full_source,
                "sliceText": slice_text,
                "mode": mode,
            },
        )
        if not out:
            return {
                "text": slice_text,
                "changed": False,
                "preserveLines": False,
                "hasConvertDrafts": False,
            }
        return json.loads(out)

    def canonicalize(self, source: str) -> str:
        return self._call1("interleaf_canonicalize_document", source)

    def safe_canonicalize(self, source: str) -> str:
        return self._call1("interleaf_safe_canonicalize_document", source)

    def has_semantic_changes(self, before: str, after: str) -> bool:
        return self._call_json("interleaf_has_semantic_leaf_changes", {"before": before, "after": after}) == "1"

    def prepare_semantic_diff_pair(self, before: str, after: str) -> dict[str, str]:
        return json.loads(
            self._call_json("interleaf_prepare_semantic_leaf_diff_pair", {"before": before, "after": after})
        )

    def describe_commit(self, before: Optional[str], after: str, path: str = "study.leaf") -> dict[str, Any]:
        return json.loads(
            self._call_json(
                "interleaf_describe_leaf_commit",
                {"before": before, "after": after, "path": path},
            )
        )

    def resolve_commit_message(
        self,
        before: Optional[str],
        after: str,
        *,
        message: Optional[str] = None,
        path: str = "study.leaf",
        include_body: bool = False,
    ) -> str:
        return self._call_json(
            "interleaf_resolve_commit_message",
            {
                "before": before,
                "after": after,
                "message": message,
                "path": path,
                "includeBody": bool(include_body),
            },
        )

    def serialize(self, doc: Mapping[str, Any]) -> str:
        return self._call_json("interleaf_serialize_document", dict(doc))

    def order(self, source: str, mode: str = "recent") -> str:
        return self._call_json("interleaf_order_document", {"source": source, "mode": mode})

    def combine(
        self,
        files: Sequence[Mapping[str, str]],
        options: Optional[Mapping[str, Any]] = None,
    ) -> dict[str, Any]:
        return json.loads(
            self._call_json(
                "interleaf_combine_documents",
                {"files": list(files), "options": dict(options or {})},
            )
        )

    def merge_for_sync(
        self,
        local_source: str,
        remote_source: str,
        base_source: Optional[str] = None,
    ) -> dict[str, Any]:
        return json.loads(
            self._call_json(
                "interleaf_merge_leaf_for_sync",
                {
                    "localSource": local_source,
                    "remoteSource": remote_source,
                    "baseSource": base_source,
                },
            )
        )

    # --- Canon & References (v11n: eng, 85 books) ---

    def books_catalog(self) -> list[dict[str, Any]]:
        if self._cached_books is None:
            self._cached_books = json.loads(self._call0("interleaf_books_catalog"))
        return self._cached_books

    def eng_verse_counts(self) -> dict[str, list[int]]:
        if self._cached_eng_counts is None:
            self._cached_eng_counts = json.loads(self._call0("interleaf_eng_verse_counts"))
        return self._cached_eng_counts

    def eng_max_verse(self, book: str, chapter: int) -> Optional[int]:
        counts = self.eng_verse_counts().get(book.upper())
        if not counts or chapter < 1 or chapter > len(counts):
            return None
        return counts[chapter - 1]

    def parse_ref(self, raw: str) -> Optional[dict[str, Any]]:
        out = self._call1("interleaf_parse_ref", raw)
        if not out or out == "null":
            return None
        return json.loads(out)

    def expand_ref(self, ref: str) -> list[str]:
        out = self._call1("interleaf_expand_ref", ref)
        return json.loads(out) if out else []

    def ref_in_scope(self, ref: str, scope: str) -> bool:
        return self._call_json("interleaf_ref_in_scope", {"ref": ref, "scope": scope}) == "1"

    def human_ref_label(self, ref: str) -> str:
        return self._call1("interleaf_human_ref_label", ref)

    def normalize_tag(self, raw: str) -> Optional[str]:
        out = self._call1("interleaf_normalize_tag", raw)
        return out or None

    def compare_refs(self, a: str, b: str) -> int:
        n = int(self._call_json("interleaf_compare_canonical_ref", {"a": a, "b": b}) or "0")
        return -1 if n < 0 else (1 if n > 0 else 0)

    def build_verse_range(self, anchor: str, focus: str) -> dict[str, Any]:
        return json.loads(self._call_json("interleaf_build_verse_range", {"anchor": anchor, "focus": focus}))

    # --- Corpus, Queries, Rules & Search ---

    def load_corpus(self, tsv_or_verses: Union[str, Sequence[Mapping[str, Any]]]) -> int:
        out = self._call1("interleaf_load_corpus", _serialize_corpus_input(tsv_or_verses))
        return int(out) if out.isdigit() else 0

    def query(
        self,
        source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
        expr: str,
        *,
        active_translation: str = "BSB",
        include_computed_rules: bool = False,
    ) -> dict[str, Any]:
        payload = _doc_request(
            source_or_files_or_doc,
            {
                "query": expr,
                "activeTranslation": active_translation,
                "includeComputedRules": bool(include_computed_rules),
            },
        )
        return json.loads(self._call_json("interleaf_evaluate_query", payload))

    def evaluate_rules(
        self,
        source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
        *,
        active_translation: str = "BSB",
    ) -> list[dict[str, Any]]:
        payload = _doc_request(source_or_files_or_doc, {"activeTranslation": active_translation})
        out = self._call_json("interleaf_evaluate_rules", payload)
        return json.loads(out) if out else []

    def apply_tag_rules(
        self,
        source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
        *,
        active_translation: str = "BSB",
    ) -> dict[str, Any]:
        payload = _doc_request(source_or_files_or_doc, {"activeTranslation": active_translation})
        return json.loads(self._call_json("interleaf_apply_tag_rules", payload))

    def validate_where(self, expr: str) -> Optional[str]:
        out = self._call1("interleaf_validate_where", expr)
        return out or None

    def lift_query(self, raw: str) -> Optional[str]:
        out = self._call1("interleaf_lift_query", raw)
        return out or None

    def parse_query_parts(self, raw: str) -> dict[str, Any]:
        return json.loads(self._call1("interleaf_parse_query_parts", raw))

    def guide_query(self, request: Union[str, Mapping[str, Any]]) -> dict[str, Any]:
        payload = {"query": request} if isinstance(request, str) else dict(request)
        return json.loads(self._call_json("interleaf_guide_query", payload))

    def load_search_pack(self, pack_json: Union[str, bytes]) -> dict[str, Any]:
        out = self._call1("interleaf_load_search_pack", pack_json)
        return json.loads(out) if out else {"ok": False, "error": "empty ffi response"}

    def load_extract_pack(self, pack_json: Union[str, bytes]) -> dict[str, Any]:
        out = self._call1("interleaf_load_extract_pack", pack_json)
        return json.loads(out) if out else {"ok": False, "error": "empty ffi response"}

    def extract_spans(self, text: str) -> dict[str, Any]:
        out = self._call1("interleaf_extract_spans", text)
        return json.loads(out) if out else {"ok": False, "wordCount": 0, "spans": []}

    def plan_capture(self, request: dict[str, Any]) -> dict[str, Any]:
        out = self._call1("interleaf_plan_capture", json.dumps(request))
        return json.loads(out) if out else {"ok": False, "upgradedCount": 0, "xrefCount": 0, "plan": {}}

    def search_scripture(
        self,
        query_text: str,
        *,
        active_translation: str = "BSB",
        limit: int = 10,
        ignore_book_hint: bool = False,
    ) -> dict[str, Any]:
        out = self._call_json(
            "interleaf_search_scripture",
            {
                "query": query_text,
                "activeTranslation": active_translation,
                "limit": int(limit),
                "ignoreBookHint": bool(ignore_book_hint),
            },
        )
        if not out:
            return {
                "ok": False,
                "packLoaded": False,
                "bareBook": False,
                "bookHint": None,
                "chapterHint": None,
                "snapped": [],
                "results": [],
            }
        return json.loads(out)

    # --- Mutations, IntelliSense, Phrase Spans, Proposals & Draft Conversion ---

    def apply_mutation(self, payload: Mapping[str, Any]) -> str:
        return self._call_json("interleaf_apply_mutation", dict(payload))

    def complete_leaf(self, request: Mapping[str, Any]) -> dict[str, Any]:
        return json.loads(self._call_json("interleaf_complete_leaf", dict(request)))

    def find_phrase_spans(self, text: str, quote: str, *, all_matches: bool = False) -> list[PhraseSpan]:
        if not text or not quote:
            return []
        out = self._call_json(
            "interleaf_find_phrase_spans",
            {"text": text, "quote": quote, "all": bool(all_matches)},
        )
        return json.loads(out) if out and out != "[]" else []

    def find_phrase_span(self, text: str, quote: str) -> Optional[PhraseSpan]:
        spans = self.find_phrase_spans(text, quote, all_matches=False)
        return spans[0] if spans else None

    def validate_proposal(self, source: str) -> dict[str, Any]:
        return json.loads(self._call1("interleaf_validate_proposal", source))

    def convert_draft_blocks(
        self,
        source: str,
        *,
        active_translation: str = "BSB",
        today: str = "",
        hint: str = "",
        keep_prose: bool = False,
        header_source: Optional[str] = None,
        target_line: Optional[int] = None,
        draft_text: Optional[str] = None,
        anchor_ref: Optional[str] = None,
        evidence_refs: Optional[Sequence[Mapping[str, str]]] = None,
        human_anchored: bool = False,
        selected_artifacts: Optional[Sequence[int]] = None,
        date_override: Optional[str] = None,
    ) -> ConvertDraftResult:
        payload: dict[str, Any] = {
            "source": source,
            "activeTranslation": active_translation,
            "today": today,
            "hint": hint,
            "keepProse": bool(keep_prose),
        }
        if header_source:
            payload["headerSource"] = header_source
        if target_line is not None and target_line > 0:
            payload["targetLine"] = int(target_line)
        if draft_text:
            payload["draftText"] = draft_text
        if anchor_ref:
            payload["anchorRef"] = anchor_ref
        if evidence_refs:
            payload["evidenceRefs"] = [dict(e) for e in evidence_refs]
        if human_anchored:
            payload["humanAnchored"] = True
        if selected_artifacts is not None:
            payload["selectedArtifacts"] = [int(i) for i in selected_artifacts]
        if date_override and date_override.strip():
            payload["dateOverride"] = date_override.strip()
        out = self._call_json("interleaf_convert_draft_blocks", payload)
        if not out:
            return {
                "source": source,
                "preview": "",
                "convertedBlocks": 0,
                "convertedArtifacts": 0,
                "remainingBlocks": 0,
                "changed": False,
                "hasElidedProse": False,
                "paraphraseLinks": [],
                "evidenceCandidates": [],
                "focusedDraft": None,
                "effectiveDate": None,
                "artifacts": [],
            }
        return json.loads(out)

    # --- Overlays, Atlas, Importers & Exporters ---

    def register_layer(self, key: str, source: str) -> bool:
        return self._call1("interleaf_register_layer", f"{key}\n{source}") == "1"

    def query_layer(self, payload: Mapping[str, Any]) -> str:
        return self._call_json("interleaf_query_layer", dict(payload))

    def build_leaf_atlas(self, input_json_or_obj: Union[str, Mapping[str, Any]]) -> dict[str, Any]:
        raw = (
            input_json_or_obj
            if isinstance(input_json_or_obj, str)
            else json.dumps(dict(input_json_or_obj), separators=(",", ":"), ensure_ascii=False)
        )
        out = self._call1("interleaf_build_leaf_atlas", raw)
        return json.loads(out) if out else {}

    def import_to_leaf(
        self,
        content: str,
        options: Optional[Mapping[str, Any]] = None,
    ) -> dict[str, Any]:
        return json.loads(
            self._call_json(
                "interleaf_import_to_leaf",
                {"content": content, "options": dict(options or {})},
            )
        )

    def export_markdown(self, source: str, options: Optional[Mapping[str, Any]] = None) -> str:
        return self._call_json("interleaf_export_markdown", {"source": source, "options": dict(options or {})})

    def export_html(self, source: str, options: Optional[Mapping[str, Any]] = None) -> str:
        return self._call_json("interleaf_export_html", {"source": source, "options": dict(options or {})})

    def export_csv(self, source: str) -> str:
        return self._call1("interleaf_export_csv", source)

    def export_json(self, source: str) -> str:
        return self._call1("interleaf_export_json", source)

    def extract_leaf_container(self, data: Union[bytes, bytearray, memoryview, str]) -> dict[str, Any]:
        b64 = data if isinstance(data, str) else base64.b64encode(bytes(data)).decode("ascii")
        out = self._call_json("interleaf_extract_leaf_container", {"bytesBase64": b64})
        if not out:
            return {"ok": False, "format": None, "leaf": None, "filename": None, "error": "empty ffi response"}
        return json.loads(out)

    def embed_leaf_container(
        self,
        data: Union[bytes, bytearray, memoryview, str],
        leaf: str,
        *,
        filename: Optional[str] = None,
    ) -> dict[str, Any]:
        b64 = data if isinstance(data, str) else base64.b64encode(bytes(data)).decode("ascii")
        payload: dict[str, Any] = {"bytesBase64": b64, "leaf": leaf}
        if filename:
            payload["filename"] = filename
        out = self._call_json("interleaf_embed_leaf_container", payload)
        if not out:
            return {"ok": False, "format": None, "bytes": None, "error": "empty ffi response"}
        parsed = json.loads(out)
        raw_b64 = parsed.get("bytesBase64")
        return {
            "ok": bool(parsed.get("ok")),
            "format": parsed.get("format"),
            "bytes": base64.b64decode(raw_b64) if parsed.get("ok") and raw_b64 else None,
            "error": parsed.get("error"),
        }

    def engrave_scripture_label(
        self,
        source: str,
        *,
        output_format: str = "svg",
        title_override: str = "",
        scope_label: str = "",
        theme: str = "paper",
        embed: bool = False,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "format": "json" if output_format == "json" else "svg",
            "source": source,
            "titleOverride": title_override,
            "scopeLabel": scope_label,
        }
        if payload["format"] == "svg":
            payload["theme"] = theme
            payload["embed"] = bool(embed)
        out = self._call_json("interleaf_engrave_scripture_label", payload)
        return json.loads(out) if out else {"ok": False, "error": "empty ffi response"}


_DEFAULT_ENGINE: Optional[InterleafEngine] = None


def load_interleaf(lib_path: Optional[Union[str, os.PathLike[str]]] = None) -> InterleafEngine:
    """Return a cached default engine (or a dedicated instance when `lib_path` is provided)."""
    global _DEFAULT_ENGINE
    if lib_path is not None:
        return InterleafEngine(lib_path)
    if _DEFAULT_ENGINE is None:
        _DEFAULT_ENGINE = InterleafEngine()
    return _DEFAULT_ENGINE


# --- Module-level convenience wrappers delegating to the default engine ---

def parse(source: str) -> dict[str, Any]:
    return load_interleaf().parse(source)

def merge_documents(files: Sequence[Mapping[str, str]]) -> dict[str, Any]:
    return load_interleaf().merge_documents(files)

def format(source: str) -> str:
    return load_interleaf().format(source)

def format_scoped(full_source: str, slice_text: str, mode: str = "recent") -> ScopedFormatResult:
    return load_interleaf().format_scoped(full_source, slice_text, mode=mode)

def canonicalize(source: str) -> str:
    return load_interleaf().canonicalize(source)

def safe_canonicalize(source: str) -> str:
    return load_interleaf().safe_canonicalize(source)

def has_semantic_changes(before: str, after: str) -> bool:
    return load_interleaf().has_semantic_changes(before, after)

def prepare_semantic_diff_pair(before: str, after: str) -> dict[str, str]:
    return load_interleaf().prepare_semantic_diff_pair(before, after)

def describe_commit(before: Optional[str], after: str, path: str = "study.leaf") -> dict[str, Any]:
    return load_interleaf().describe_commit(before, after, path=path)

def resolve_commit_message(
    before: Optional[str],
    after: str,
    *,
    message: Optional[str] = None,
    path: str = "study.leaf",
    include_body: bool = False,
) -> str:
    return load_interleaf().resolve_commit_message(
        before, after, message=message, path=path, include_body=include_body
    )

def serialize(doc: Mapping[str, Any]) -> str:
    return load_interleaf().serialize(doc)

def order(source: str, mode: str = "recent") -> str:
    return load_interleaf().order(source, mode=mode)

def load_corpus(tsv_or_verses: Union[str, Sequence[Mapping[str, Any]]]) -> int:
    return load_interleaf().load_corpus(tsv_or_verses)

def query(
    source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
    expr: str,
    *,
    active_translation: str = "BSB",
    include_computed_rules: bool = False,
) -> dict[str, Any]:
    return load_interleaf().query(
        source_or_files_or_doc,
        expr,
        active_translation=active_translation,
        include_computed_rules=include_computed_rules,
    )

def evaluate_rules(
    source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
    *,
    active_translation: str = "BSB",
) -> list[dict[str, Any]]:
    return load_interleaf().evaluate_rules(source_or_files_or_doc, active_translation=active_translation)

def apply_tag_rules(
    source_or_files_or_doc: Union[str, Sequence[Mapping[str, Any]], Mapping[str, Any]],
    *,
    active_translation: str = "BSB",
) -> dict[str, Any]:
    return load_interleaf().apply_tag_rules(source_or_files_or_doc, active_translation=active_translation)

def validate_where(expr: str) -> Optional[str]:
    return load_interleaf().validate_where(expr)

def lift_query(raw: str) -> Optional[str]:
    return load_interleaf().lift_query(raw)

def parse_query_parts(raw: str) -> dict[str, Any]:
    return load_interleaf().parse_query_parts(raw)

def apply_mutation(payload: Mapping[str, Any]) -> str:
    return load_interleaf().apply_mutation(payload)

def books_catalog() -> list[dict[str, Any]]:
    return load_interleaf().books_catalog()

def eng_verse_counts() -> dict[str, list[int]]:
    return load_interleaf().eng_verse_counts()

def eng_max_verse(book: str, chapter: int) -> Optional[int]:
    return load_interleaf().eng_max_verse(book, chapter)

def parse_ref(raw: str) -> Optional[dict[str, Any]]:
    return load_interleaf().parse_ref(raw)

def expand_ref(ref: str) -> list[str]:
    return load_interleaf().expand_ref(ref)

def ref_in_scope(ref: str, scope: str) -> bool:
    return load_interleaf().ref_in_scope(ref, scope)

def human_ref_label(ref: str) -> str:
    return load_interleaf().human_ref_label(ref)

def normalize_tag(raw: str) -> Optional[str]:
    return load_interleaf().normalize_tag(raw)

def compare_refs(a: str, b: str) -> int:
    return load_interleaf().compare_refs(a, b)

def build_verse_range(anchor: str, focus: str) -> dict[str, Any]:
    return load_interleaf().build_verse_range(anchor, focus)

def combine(
    files: Sequence[Mapping[str, str]],
    options: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    return load_interleaf().combine(files, options=options)

def merge_for_sync(
    local_source: str,
    remote_source: str,
    base_source: Optional[str] = None,
) -> dict[str, Any]:
    return load_interleaf().merge_for_sync(local_source, remote_source, base_source=base_source)

def import_to_leaf(
    content: str,
    options: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    return load_interleaf().import_to_leaf(content, options=options)

def export_markdown(source: str, options: Optional[Mapping[str, Any]] = None) -> str:
    return load_interleaf().export_markdown(source, options=options)

def export_html(source: str, options: Optional[Mapping[str, Any]] = None) -> str:
    return load_interleaf().export_html(source, options=options)

def export_csv(source: str) -> str:
    return load_interleaf().export_csv(source)

def export_json(source: str) -> str:
    return load_interleaf().export_json(source)

def extract_leaf_container(data: Union[bytes, bytearray, memoryview, str]) -> dict[str, Any]:
    return load_interleaf().extract_leaf_container(data)

def embed_leaf_container(
    data: Union[bytes, bytearray, memoryview, str],
    leaf: str,
    *,
    filename: Optional[str] = None,
) -> dict[str, Any]:
    return load_interleaf().embed_leaf_container(data, leaf, filename=filename)

def complete_leaf(request: Mapping[str, Any]) -> dict[str, Any]:
    return load_interleaf().complete_leaf(request)

def load_search_pack(pack_json: Union[str, bytes]) -> dict[str, Any]:
    return load_interleaf().load_search_pack(pack_json)

def load_extract_pack(pack_json: Union[str, bytes]) -> dict[str, Any]:
    return load_interleaf().load_extract_pack(pack_json)

def extract_spans(text: str) -> dict[str, Any]:
    return load_interleaf().extract_spans(text)

def plan_capture(request: dict[str, Any]) -> dict[str, Any]:
    return load_interleaf().plan_capture(request)

def engrave_scripture_label(
    source: str,
    *,
    output_format: str = "svg",
    title_override: str = "",
    scope_label: str = "",
    theme: str = "paper",
    embed: bool = False,
) -> dict[str, Any]:
    return load_interleaf().engrave_scripture_label(
        source,
        output_format=output_format,
        title_override=title_override,
        scope_label=scope_label,
        theme=theme,
        embed=embed,
    )

def search_scripture(
    query_text: str,
    *,
    active_translation: str = "BSB",
    limit: int = 10,
    ignore_book_hint: bool = False,
) -> dict[str, Any]:
    return load_interleaf().search_scripture(
        query_text,
        active_translation=active_translation,
        limit=limit,
        ignore_book_hint=ignore_book_hint,
    )

def register_layer(key: str, source: str) -> bool:
    return load_interleaf().register_layer(key, source)

def query_layer(payload: Mapping[str, Any]) -> str:
    return load_interleaf().query_layer(payload)

def build_leaf_atlas(input_json_or_obj: Union[str, Mapping[str, Any]]) -> dict[str, Any]:
    return load_interleaf().build_leaf_atlas(input_json_or_obj)

def find_phrase_spans(text: str, quote: str, *, all_matches: bool = False) -> list[PhraseSpan]:
    return load_interleaf().find_phrase_spans(text, quote, all_matches=all_matches)

def find_phrase_span(text: str, quote: str) -> Optional[PhraseSpan]:
    return load_interleaf().find_phrase_span(text, quote)

def validate_proposal(source: str) -> dict[str, Any]:
    return load_interleaf().validate_proposal(source)

def convert_draft_blocks(
    source: str,
    *,
    active_translation: str = "BSB",
    today: str = "",
    hint: str = "",
    keep_prose: bool = False,
    header_source: Optional[str] = None,
    target_line: Optional[int] = None,
    draft_text: Optional[str] = None,
    anchor_ref: Optional[str] = None,
    evidence_refs: Optional[Sequence[Mapping[str, str]]] = None,
    human_anchored: bool = False,
) -> ConvertDraftResult:
    return load_interleaf().convert_draft_blocks(
        source,
        active_translation=active_translation,
        today=today,
        hint=hint,
        keep_prose=keep_prose,
        header_source=header_source,
        target_line=target_line,
        draft_text=draft_text,
        anchor_ref=anchor_ref,
        evidence_refs=evidence_refs,
        human_anchored=human_anchored,
    )
