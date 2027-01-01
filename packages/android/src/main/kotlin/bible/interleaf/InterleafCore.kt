package bible.interleaf

import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets

internal object InterleafNative {
    init {
        System.loadLibrary("interleaf_jni")
    }

    @JvmStatic external fun booksCatalog(): ByteArray
    @JvmStatic external fun engVerseCounts(): ByteArray
    @JvmStatic external fun parseDocument(input: ByteArray): ByteArray
    @JvmStatic external fun mergeDocuments(input: ByteArray): ByteArray
    @JvmStatic external fun formatDocument(input: ByteArray): ByteArray
    @JvmStatic external fun canonicalizeDocument(input: ByteArray): ByteArray
    @JvmStatic external fun safeCanonicalizeDocument(input: ByteArray): ByteArray
    @JvmStatic external fun hasSemanticLeafChanges(input: ByteArray): ByteArray
    @JvmStatic external fun prepareSemanticLeafDiffPair(input: ByteArray): ByteArray
    @JvmStatic external fun describeLeafCommit(input: ByteArray): ByteArray
    @JvmStatic external fun resolveCommitMessage(input: ByteArray): ByteArray
    @JvmStatic external fun serializeDocument(input: ByteArray): ByteArray
    @JvmStatic external fun orderDocument(input: ByteArray): ByteArray
    @JvmStatic external fun loadCorpus(input: ByteArray): ByteArray
    @JvmStatic external fun evaluateQuery(input: ByteArray): ByteArray
    @JvmStatic external fun evaluateRules(input: ByteArray): ByteArray
    @JvmStatic external fun applyTagRules(input: ByteArray): ByteArray
    @JvmStatic external fun validateWhere(input: ByteArray): ByteArray
    @JvmStatic external fun liftQuery(input: ByteArray): ByteArray
    @JvmStatic external fun parseQueryParts(input: ByteArray): ByteArray
    @JvmStatic external fun guideQuery(input: ByteArray): ByteArray
    @JvmStatic external fun applyMutation(input: ByteArray): ByteArray
    @JvmStatic external fun parseRef(input: ByteArray): ByteArray
    @JvmStatic external fun expandRef(input: ByteArray): ByteArray
    @JvmStatic external fun refInScope(input: ByteArray): ByteArray
    @JvmStatic external fun humanRefLabel(input: ByteArray): ByteArray
    @JvmStatic external fun normalizeTag(input: ByteArray): ByteArray
    @JvmStatic external fun compareCanonicalRef(input: ByteArray): ByteArray
    @JvmStatic external fun buildVerseRange(input: ByteArray): ByteArray
    @JvmStatic external fun combineDocuments(input: ByteArray): ByteArray
    @JvmStatic external fun mergeLeafForSync(input: ByteArray): ByteArray
    @JvmStatic external fun importToLeaf(input: ByteArray): ByteArray
    @JvmStatic external fun exportMarkdown(input: ByteArray): ByteArray
    @JvmStatic external fun exportHtml(input: ByteArray): ByteArray
    @JvmStatic external fun exportCsv(input: ByteArray): ByteArray
    @JvmStatic external fun exportJson(input: ByteArray): ByteArray
    @JvmStatic external fun extractLeafContainer(input: ByteArray): ByteArray
    @JvmStatic external fun embedLeafContainer(input: ByteArray): ByteArray
    @JvmStatic external fun completeLeaf(input: ByteArray): ByteArray
    @JvmStatic external fun loadSearchPack(input: ByteArray): ByteArray
    @JvmStatic external fun searchScripture(input: ByteArray): ByteArray
    @JvmStatic external fun registerLayer(input: ByteArray): ByteArray
    @JvmStatic external fun queryLayer(input: ByteArray): ByteArray
    @JvmStatic external fun buildLeafAtlas(input: ByteArray): ByteArray
    @JvmStatic external fun findPhraseSpans(input: ByteArray): ByteArray
    @JvmStatic external fun validateProposal(input: ByteArray): ByteArray
    @JvmStatic external fun convertDraftBlocks(input: ByteArray): ByteArray
    @JvmStatic external fun loadExtractPack(input: ByteArray): ByteArray
    @JvmStatic external fun extractSpans(input: ByteArray): ByteArray
    @JvmStatic external fun planCapture(input: ByteArray): ByteArray
    @JvmStatic external fun engraveScriptureLabel(input: ByteArray): ByteArray
}

data class LeafFile(val name: String, val source: String)

data class CorpusVerse(
    val ref: String,
    val text: String,
    val kjv: String = "",
    val strongs: List<String> = emptyList(),
    val entities: List<String> = emptyList(),
)

data class BookInfo(
    val code: String,
    val name: String,
    val short: String,
    val aliases: List<String>,
    val testament: String,
    val section: String,
    val sections: List<String>,
    val chapters: Int,
    val order: Int,
    val catholicDc: Boolean,
)

data class ParsedRef(
    val book: String,
    val chapter: Int?,
    val verseStart: Int?,
    val endChapter: Int?,
    val verseEnd: Int?,
    val canonical: String,
)

data class VerseRange(val canonical: String, val verses: List<String>)

data class ScopedFormatResult(
    val text: String,
    val changed: Boolean,
    val preserveLines: Boolean,
    val hasConvertDrafts: Boolean,
)

data class ConvertParaphraseLink(
    val fromRef: String,
    val toRef: String,
    val rel: String,
    val paraphrase: String,
)

data class ConvertArtifactPreview(
    val index: Int,
    val kind: String,
    val ref: String,
    val preview: String,
)

data class ConvertDraftResult(
    val source: String,
    val preview: String,
    val convertedBlocks: Int,
    val convertedArtifacts: Int,
    val remainingBlocks: Int,
    val changed: Boolean,
    val hasElidedProse: Boolean,
    val paraphraseLinks: List<ConvertParaphraseLink> = emptyList(),
    val evidenceCandidates: List<ConvertEvidenceCandidate> = emptyList(),
    val focusedDraft: ConvertFocusedDraft? = null,
    val effectiveDate: String? = null,
    val artifacts: List<ConvertArtifactPreview> = emptyList(),
)

data class ConvertEvidenceCandidate(
    val ref: String,
    val text: String,
    val reason: String,
    val kind: String,
)

data class ConvertFocusedDraft(
    val line: Int,
    val endLine: Int,
    val text: String,
    val tags: List<String>,
    val ownerRef: String? = null,
    val hint: String? = null,
    val date: String? = null,
)

data class ConvertEvidenceSelection(
    val ref: String,
    val rel: String = "see",
)

data class PhraseSpan(val start: Int, val end: Int)

data class ProposalValidation(
    val ok: Boolean,
    val kind: String,
    val error: String?,
    val diagnosticsJson: String,
)

data class SemanticDiffPair(val before: String, val after: String)

data class SyncMergeResult(val merged: String, val changed: Boolean, val strategy: String)

data class CombineResult(
    val source: String,
    val added: Int,
    val skippedDuplicates: Int,
    val filesMerged: Int,
)

data class ImportResult(
    val format: String,
    val source: String,
    val importedMarks: Int,
    val importedNotes: Int,
    val importedXrefs: Int,
    val importedReads: Int,
    val skipped: Int,
    val warnings: List<String>,
)

data class SearchPackLoadResult(val ok: Boolean, val error: String?)

data class ScriptureSearchHit(
    val idx: Int,
    val ref: String,
    val book: String,
    val chapter: Int,
    val verse: Int,
    val text: String,
    val score: Double,
    val pop: Int,
)

data class ScriptureSearchResponse(
    val ok: Boolean,
    val packLoaded: Boolean,
    val bareBook: Boolean,
    val bookHint: List<String>?,
    val chapterHint: Int?,
    val snapped: List<String>,
    val results: List<ScriptureSearchHit>,
)

/**
 * Thread-safe, zero-dependency Kotlin API for the single-source Rust Interleaf (`.leaf`)
 * Scripture study engine (`libinterleaf_jni.so`).
 */
object InterleafCore {
    private fun utf8(s: String): ByteArray = s.toByteArray(StandardCharsets.UTF_8)
    private fun str(bytes: ByteArray): String = String(bytes, StandardCharsets.UTF_8)

    private fun jsonStringList(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            out.add(arr.optString(i))
        }
        return out
    }

    private fun optNullableInt(obj: JSONObject, key: String): Int? =
        if (obj.isNull(key) || !obj.has(key)) null else obj.optInt(key)

    private fun optNullableString(obj: JSONObject, key: String): String? =
        if (obj.isNull(key) || !obj.has(key)) null else obj.optString(key)

    // --- Documents, formatting, canonicalization, merge & semantic diffs ---

    fun parseDocumentJson(source: String): String = str(InterleafNative.parseDocument(utf8(source)))

    fun mergeDocumentsJson(files: List<LeafFile>): String {
        val arr = JSONArray()
        for (f in files) {
            arr.put(JSONObject().put("name", f.name).put("source", f.source))
        }
        return str(InterleafNative.mergeDocuments(utf8(arr.toString())))
    }

    fun formatDocument(source: String): String = str(InterleafNative.formatDocument(utf8(source)))

    fun formatScoped(fullSource: String, sliceText: String, mode: String = "recent"): ScopedFormatResult {
        val payload = JSONObject()
            .put("op", "formatScopedScript")
            .put("source", fullSource)
            .put("sliceText", sliceText)
            .put("mode", mode)
        val out = str(InterleafNative.applyMutation(utf8(payload.toString())))
        if (out.isEmpty()) {
            return ScopedFormatResult(sliceText, false, false, false)
        }
        val obj = JSONObject(out)
        return ScopedFormatResult(
            text = obj.optString("text", sliceText),
            changed = obj.optBoolean("changed", false),
            preserveLines = obj.optBoolean("preserveLines", false),
            hasConvertDrafts = obj.optBoolean("hasConvertDrafts", false),
        )
    }

    fun canonicalizeDocument(source: String): String =
        str(InterleafNative.canonicalizeDocument(utf8(source)))

    fun safeCanonicalizeDocument(source: String): String =
        str(InterleafNative.safeCanonicalizeDocument(utf8(source)))

    fun hasSemanticChanges(before: String, after: String): Boolean {
        val payload = JSONObject().put("before", before).put("after", after)
        return str(InterleafNative.hasSemanticLeafChanges(utf8(payload.toString()))) == "1"
    }

    fun prepareSemanticDiffPair(before: String, after: String): SemanticDiffPair {
        val payload = JSONObject().put("before", before).put("after", after)
        val out = str(InterleafNative.prepareSemanticLeafDiffPair(utf8(payload.toString())))
        val obj = JSONObject(out)
        return SemanticDiffPair(obj.optString("before", before), obj.optString("after", after))
    }

    fun describeCommitJson(before: String?, after: String, path: String = "study.leaf"): String {
        val payload = JSONObject()
            .put("before", before ?: JSONObject.NULL)
            .put("after", after)
            .put("path", path)
        return str(InterleafNative.describeLeafCommit(utf8(payload.toString())))
    }

    fun resolveCommitMessage(
        before: String?,
        after: String,
        message: String? = null,
        path: String = "study.leaf",
        includeBody: Boolean = false,
    ): String {
        val payload = JSONObject()
            .put("before", before ?: JSONObject.NULL)
            .put("after", after)
            .put("message", message ?: JSONObject.NULL)
            .put("path", path)
            .put("includeBody", includeBody)
        val out = str(InterleafNative.resolveCommitMessage(utf8(payload.toString())))
        return if (out.isEmpty()) "Update $path" else out
    }

    fun serializeDocumentJson(docJson: String): String =
        str(InterleafNative.serializeDocument(utf8(docJson)))

    fun orderDocument(source: String, mode: String = "recent"): String {
        val payload = JSONObject().put("source", source).put("mode", mode)
        val out = str(InterleafNative.orderDocument(utf8(payload.toString())))
        return if (out.isEmpty()) source else out
    }

    fun combineDocuments(
        files: List<LeafFile>,
        extraTags: List<String> = emptyList(),
        dedupe: Boolean = true,
        order: String = "canonical",
    ): CombineResult {
        val filesArr = JSONArray()
        for (f in files) {
            filesArr.put(JSONObject().put("name", f.name).put("source", f.source))
        }
        val tagsArr = JSONArray()
        for (t in extraTags) tagsArr.put(t)
        val payload = JSONObject()
            .put("files", filesArr)
            .put("options", JSONObject().put("extraTags", tagsArr).put("dedupe", dedupe).put("order", order))
        val obj = JSONObject(str(InterleafNative.combineDocuments(utf8(payload.toString()))))
        return CombineResult(
            source = obj.optString("source", ""),
            added = obj.optInt("added", 0),
            skippedDuplicates = obj.optInt("skippedDuplicates", 0),
            filesMerged = obj.optInt("filesMerged", 0),
        )
    }

    fun mergeForSync(local: String, remote: String, base: String? = null): SyncMergeResult {
        val payload = JSONObject()
            .put("localSource", local)
            .put("remoteSource", remote)
            .put("baseSource", base ?: JSONObject.NULL)
        val obj = JSONObject(str(InterleafNative.mergeLeafForSync(utf8(payload.toString()))))
        return SyncMergeResult(
            merged = obj.optString("merged", local),
            changed = obj.optBoolean("changed", false),
            strategy = obj.optString("strategy", ""),
        )
    }

    // --- Canon & References (v11n: eng, 85 books) ---

    val booksCatalog: List<BookInfo> by lazy {
        val arr = JSONArray(str(InterleafNative.booksCatalog()))
        val out = ArrayList<BookInfo>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out.add(
                BookInfo(
                    code = o.optString("code"),
                    name = o.optString("name"),
                    short = o.optString("short"),
                    aliases = jsonStringList(o.optJSONArray("aliases")),
                    testament = o.optString("testament"),
                    section = o.optString("section"),
                    sections = jsonStringList(o.optJSONArray("sections")),
                    chapters = o.optInt("chapters"),
                    order = o.optInt("order"),
                    catholicDc = o.optBoolean("catholicDc"),
                ),
            )
        }
        out
    }

    val engVerseCounts: Map<String, List<Int>> by lazy {
        val obj = JSONObject(str(InterleafNative.engVerseCounts()))
        val out = LinkedHashMap<String, List<Int>>(obj.length())
        val keys = obj.keys()
        while (keys.hasNext()) {
            val code = keys.next()
            val arr = obj.getJSONArray(code)
            val counts = ArrayList<Int>(arr.length())
            for (i in 0 until arr.length()) counts.add(arr.getInt(i))
            out[code] = counts
        }
        out
    }

    fun engMaxVerse(book: String, chapter: Int): Int? {
        val counts = engVerseCounts[book.uppercase()] ?: return null
        return if (chapter in 1..counts.size) counts[chapter - 1] else null
    }

    fun parseRef(raw: String): ParsedRef? {
        val out = str(InterleafNative.parseRef(utf8(raw)))
        if (out.isEmpty() || out == "null") return null
        val o = JSONObject(out)
        return ParsedRef(
            book = o.optString("book"),
            chapter = optNullableInt(o, "chapter"),
            verseStart = optNullableInt(o, "verseStart"),
            endChapter = optNullableInt(o, "endChapter"),
            verseEnd = optNullableInt(o, "verseEnd"),
            canonical = o.optString("canonical"),
        )
    }

    fun expandRef(ref: String): List<String> {
        val out = str(InterleafNative.expandRef(utf8(ref)))
        return if (out.isEmpty()) emptyList() else jsonStringList(JSONArray(out))
    }

    fun refInScope(ref: String, scope: String): Boolean {
        val payload = JSONObject().put("ref", ref).put("scope", scope)
        return str(InterleafNative.refInScope(utf8(payload.toString()))) == "1"
    }

    fun humanRefLabel(ref: String): String = str(InterleafNative.humanRefLabel(utf8(ref)))

    fun normalizeTag(raw: String): String? {
        val out = str(InterleafNative.normalizeTag(utf8(raw)))
        return if (out.isEmpty()) null else out
    }

    fun compareRefs(a: String, b: String): Int {
        val payload = JSONObject().put("a", a).put("b", b)
        val n = str(InterleafNative.compareCanonicalRef(utf8(payload.toString()))).toIntOrNull() ?: 0
        return when {
            n < 0 -> -1
            n > 0 -> 1
            else -> 0
        }
    }

    fun buildVerseRange(anchor: String, focus: String): VerseRange {
        val payload = JSONObject().put("anchor", anchor).put("focus", focus)
        val o = JSONObject(str(InterleafNative.buildVerseRange(utf8(payload.toString()))))
        return VerseRange(o.optString("canonical", anchor), jsonStringList(o.optJSONArray("verses")))
    }

    // --- Corpus, Queries, Rules & Search ---

    fun loadCorpusTsv(tsv: String): Int =
        str(InterleafNative.loadCorpus(utf8(tsv))).toIntOrNull() ?: 0

    fun loadCorpus(verses: List<CorpusVerse>): Int {
        fun clean(s: String): String = s.replace('\t', ' ').replace('\r', ' ').replace('\n', ' ')
        val tsv = verses.joinToString("\n") { v ->
            "${clean(v.ref)}\t${clean(v.text)}\t${clean(v.kjv)}\t${v.strongs.joinToString(",")}\t${v.entities.joinToString("|")}"
        }
        return loadCorpusTsv(tsv)
    }

    fun evaluateQueryJson(
        query: String,
        source: String,
        activeTranslation: String = "BSB",
        includeComputedRules: Boolean = false,
    ): String {
        val payload = JSONObject()
            .put("query", query)
            .put("source", source)
            .put("activeTranslation", activeTranslation)
            .put("includeComputedRules", includeComputedRules)
        return str(InterleafNative.evaluateQuery(utf8(payload.toString())))
    }

    fun evaluateRulesJson(source: String, activeTranslation: String = "BSB"): String {
        val payload = JSONObject().put("source", source).put("activeTranslation", activeTranslation)
        return str(InterleafNative.evaluateRules(utf8(payload.toString())))
    }

    fun applyTagRulesJson(source: String, activeTranslation: String = "BSB"): String {
        val payload = JSONObject().put("source", source).put("activeTranslation", activeTranslation)
        return str(InterleafNative.applyTagRules(utf8(payload.toString())))
    }

    fun validateWhere(expr: String): String? {
        val out = str(InterleafNative.validateWhere(utf8(expr)))
        return if (out.isEmpty()) null else out
    }

    fun liftQuery(raw: String): String? {
        val out = str(InterleafNative.liftQuery(utf8(raw)))
        return if (out.isEmpty()) null else out
    }

    fun parseQueryPartsJson(raw: String): String = str(InterleafNative.parseQueryParts(utf8(raw)))

    fun guideQueryJson(requestJson: String): String = str(InterleafNative.guideQuery(utf8(requestJson)))

    fun loadSearchPack(packJson: String): SearchPackLoadResult {
        val out = str(InterleafNative.loadSearchPack(utf8(packJson)))
        if (out.isEmpty()) return SearchPackLoadResult(false, "Empty FFI response")
        val o = JSONObject(out)
        return SearchPackLoadResult(o.optBoolean("ok", false), optNullableString(o, "error"))
    }

    fun searchScripture(
        query: String,
        activeTranslation: String = "BSB",
        limit: Int = 10,
        ignoreBookHint: Boolean = false,
    ): ScriptureSearchResponse {
        val payload = JSONObject()
            .put("query", query)
            .put("activeTranslation", activeTranslation)
            .put("limit", limit.coerceIn(1, 50))
            .put("ignoreBookHint", ignoreBookHint)
        val out = str(InterleafNative.searchScripture(utf8(payload.toString())))
        if (out.isEmpty()) {
            return ScriptureSearchResponse(false, false, false, null, null, emptyList(), emptyList())
        }
        val o = JSONObject(out)
        val hitsArr = o.optJSONArray("results")
        val hits = ArrayList<ScriptureSearchHit>(hitsArr?.length() ?: 0)
        if (hitsArr != null) {
            for (i in 0 until hitsArr.length()) {
                val h = hitsArr.getJSONObject(i)
                hits.add(
                    ScriptureSearchHit(
                        idx = h.optInt("idx"),
                        ref = h.optString("ref"),
                        book = h.optString("book"),
                        chapter = h.optInt("chapter"),
                        verse = h.optInt("verse"),
                        text = h.optString("text"),
                        score = h.optDouble("score"),
                        pop = h.optInt("pop"),
                    ),
                )
            }
        }
        val bookHintArr = if (o.isNull("bookHint")) null else o.optJSONArray("bookHint")
        return ScriptureSearchResponse(
            ok = o.optBoolean("ok", false),
            packLoaded = o.optBoolean("packLoaded", false),
            bareBook = o.optBoolean("bareBook", false),
            bookHint = bookHintArr?.let { jsonStringList(it) },
            chapterHint = optNullableInt(o, "chapterHint"),
            snapped = jsonStringList(o.optJSONArray("snapped")),
            results = hits,
        )
    }

    // --- Mutations, IntelliSense, Phrase Spans, Proposals & Draft Conversion ---

    fun applyMutationJson(payloadJson: String): String =
        str(InterleafNative.applyMutation(utf8(payloadJson)))

    fun applyMutation(payload: JSONObject): String = applyMutationJson(payload.toString())

    fun completeLeafJson(requestJson: String): String =
        str(InterleafNative.completeLeaf(utf8(requestJson)))

    fun findPhraseSpans(text: String, quote: String, all: Boolean = false): List<PhraseSpan> {
        if (text.isEmpty() || quote.isEmpty()) return emptyList()
        val payload = JSONObject().put("text", text).put("quote", quote).put("all", all)
        val out = str(InterleafNative.findPhraseSpans(utf8(payload.toString())))
        if (out.isEmpty() || out == "[]") return emptyList()
        val arr = JSONArray(out)
        val spans = ArrayList<PhraseSpan>(arr.length())
        for (i in 0 until arr.length()) {
            val s = arr.getJSONObject(i)
            spans.add(PhraseSpan(s.optInt("start"), s.optInt("end")))
        }
        return spans
    }

    fun findPhraseSpan(text: String, quote: String): PhraseSpan? =
        findPhraseSpans(text, quote, all = false).firstOrNull()

    fun validateProposal(source: String): ProposalValidation {
        val out = str(InterleafNative.validateProposal(utf8(source)))
        val o = JSONObject(out)
        return ProposalValidation(
            ok = o.optBoolean("ok", false),
            kind = o.optString("kind", ""),
            error = optNullableString(o, "error"),
            diagnosticsJson = o.optJSONArray("diagnostics")?.toString() ?: "[]",
        )
    }

    fun convertDraftBlocks(
        source: String,
        activeTranslation: String = "BSB",
        today: String = "",
        hint: String = "",
        keepProse: Boolean = false,
        headerSource: String? = null,
        targetLine: Int? = null,
        draftText: String? = null,
        anchorRef: String? = null,
        evidenceRefs: List<ConvertEvidenceSelection> = emptyList(),
        humanAnchored: Boolean = false,
        selectedArtifacts: List<Int>? = null,
        dateOverride: String? = null,
    ): ConvertDraftResult {
        val payload = JSONObject()
            .put("source", source)
            .put("activeTranslation", activeTranslation)
            .put("today", today)
            .put("hint", hint)
            .put("keepProse", keepProse)
        if (!headerSource.isNullOrEmpty()) {
            payload.put("headerSource", headerSource)
        }
        if (targetLine != null && targetLine > 0) {
            payload.put("targetLine", targetLine)
        }
        if (!draftText.isNullOrEmpty()) {
            payload.put("draftText", draftText)
        }
        if (!anchorRef.isNullOrEmpty()) {
            payload.put("anchorRef", anchorRef)
        }
        if (evidenceRefs.isNotEmpty()) {
            val evArr = JSONArray()
            for (ev in evidenceRefs) {
                evArr.put(JSONObject().put("ref", ev.ref).put("rel", ev.rel))
            }
            payload.put("evidenceRefs", evArr)
        }
        if (humanAnchored) {
            payload.put("humanAnchored", true)
        }
        if (selectedArtifacts != null) {
            val selArr = JSONArray()
            for (idx in selectedArtifacts) {
                selArr.put(idx)
            }
            payload.put("selectedArtifacts", selArr)
        }
        if (!dateOverride.isNullOrEmpty()) {
            payload.put("dateOverride", dateOverride)
        }
        val out = str(InterleafNative.convertDraftBlocks(utf8(payload.toString())))
        if (out.isEmpty()) {
            return ConvertDraftResult(source, "", 0, 0, 0, false, false)
        }
        val o = JSONObject(out)
        val linksArr = o.optJSONArray("paraphraseLinks")
        val links = if (linksArr != null) {
            buildList(linksArr.length()) {
                for (i in 0 until linksArr.length()) {
                    val item = linksArr.optJSONObject(i) ?: continue
                    add(
                        ConvertParaphraseLink(
                            fromRef = item.optString("fromRef", ""),
                            toRef = item.optString("toRef", ""),
                            rel = item.optString("rel", "see"),
                            paraphrase = item.optString("paraphrase", ""),
                        )
                    )
                }
            }
        } else {
            emptyList()
        }
        val evCandArr = o.optJSONArray("evidenceCandidates")
        val evCandidates = if (evCandArr != null) {
            buildList(evCandArr.length()) {
                for (i in 0 until evCandArr.length()) {
                    val item = evCandArr.optJSONObject(i) ?: continue
                    add(
                        ConvertEvidenceCandidate(
                            ref = item.optString("ref", ""),
                            text = item.optString("text", ""),
                            reason = item.optString("reason", ""),
                            kind = item.optString("kind", "facet"),
                        )
                    )
                }
            }
        } else {
            emptyList()
        }
        val fdObj = o.optJSONObject("focusedDraft")
        val focusedDraft = fdObj?.let { fd ->
            val tagsArr = fd.optJSONArray("tags")
            val tags = if (tagsArr != null) {
                buildList(tagsArr.length()) {
                    for (i in 0 until tagsArr.length()) {
                        add(tagsArr.optString(i, ""))
                    }
                }
            } else {
                emptyList()
            }
            ConvertFocusedDraft(
                line = fd.optInt("line", 0),
                endLine = fd.optInt("endLine", 0),
                text = fd.optString("text", ""),
                tags = tags,
                ownerRef = optNullableString(fd, "ownerRef"),
                hint = optNullableString(fd, "hint"),
                date = optNullableString(fd, "date"),
            )
        }
        val artArr = o.optJSONArray("artifacts")
        val artifacts = if (artArr != null) {
            buildList(artArr.length()) {
                for (i in 0 until artArr.length()) {
                    val item = artArr.optJSONObject(i) ?: continue
                    add(
                        ConvertArtifactPreview(
                            index = item.optInt("index", i),
                            kind = item.optString("kind", "note"),
                            ref = item.optString("ref", ""),
                            preview = item.optString("preview", ""),
                        )
                    )
                }
            }
        } else {
            emptyList()
        }
        return ConvertDraftResult(
            source = o.optString("source", source),
            preview = o.optString("preview", ""),
            convertedBlocks = o.optInt("convertedBlocks", 0),
            convertedArtifacts = o.optInt("convertedArtifacts", 0),
            remainingBlocks = o.optInt("remainingBlocks", 0),
            changed = o.optBoolean("changed", false),
            hasElidedProse = o.optBoolean("hasElidedProse", false),
            paraphraseLinks = links,
            evidenceCandidates = evCandidates,
            focusedDraft = focusedDraft,
            effectiveDate = optNullableString(o, "effectiveDate"),
            artifacts = artifacts,
        )
    }

    fun loadExtractPackJson(packJson: String): String =
        str(InterleafNative.loadExtractPack(utf8(packJson)))

    fun extractSpansJson(text: String): String =
        str(InterleafNative.extractSpans(utf8(text)))

    fun planCaptureJson(inputJson: String): String =
        str(InterleafNative.planCapture(utf8(inputJson)))

    // --- Overlays, Atlas, Importers & Exporters ---

    fun registerLayer(key: String, source: String): Boolean =
        str(InterleafNative.registerLayer(utf8("$key\n$source"))) == "1"

    fun queryLayerJson(payloadJson: String): String =
        str(InterleafNative.queryLayer(utf8(payloadJson)))

    fun buildLeafAtlasJson(inputJson: String): String =
        str(InterleafNative.buildLeafAtlas(utf8(inputJson)))

    fun importToLeaf(content: String, options: JSONObject = JSONObject()): ImportResult {
        val payload = JSONObject().put("content", content).put("options", options)
        val o = JSONObject(str(InterleafNative.importToLeaf(utf8(payload.toString()))))
        return ImportResult(
            format = o.optString("format", "unknown"),
            source = o.optString("source", ""),
            importedMarks = o.optInt("importedMarks", 0),
            importedNotes = o.optInt("importedNotes", 0),
            importedXrefs = o.optInt("importedXrefs", 0),
            importedReads = o.optInt("importedReads", 0),
            skipped = o.optInt("skipped", 0),
            warnings = jsonStringList(o.optJSONArray("warnings")),
        )
    }

    fun exportMarkdown(source: String, options: JSONObject = JSONObject()): String {
        val payload = JSONObject().put("source", source).put("options", options)
        return str(InterleafNative.exportMarkdown(utf8(payload.toString())))
    }

    fun exportHtml(source: String, options: JSONObject = JSONObject()): String {
        val payload = JSONObject().put("source", source).put("options", options)
        return str(InterleafNative.exportHtml(utf8(payload.toString())))
    }

    fun exportCsv(source: String): String = str(InterleafNative.exportCsv(utf8(source)))

    fun exportJson(source: String): String = str(InterleafNative.exportJson(utf8(source)))

    fun extractLeafContainerJson(bytesBase64: String): String {
        val payload = JSONObject().put("bytesBase64", bytesBase64)
        return str(InterleafNative.extractLeafContainer(utf8(payload.toString())))
    }

    fun embedLeafContainerJson(bytesBase64: String, leaf: String, filename: String? = null): String {
        val payload = JSONObject().put("bytesBase64", bytesBase64).put("leaf", leaf)
        if (!filename.isNullOrEmpty()) {
            payload.put("filename", filename)
        }
        return str(InterleafNative.embedLeafContainer(utf8(payload.toString())))
    }

    fun engraveScriptureLabelJson(inputJson: String): String =
        str(InterleafNative.engraveScriptureLabel(utf8(inputJson)))
}
