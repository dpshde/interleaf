# Interleaf Android (`interleaf-android.aar`)

Zero-dependency native Android AAR (Kotlin + C99 JNI) wrapping the single-source Rust **Interleaf (`.leaf`)** Scripture study engine.

Bundles 16 KB page-aligned native libraries (`arm64-v8a`, `armeabi-v7a`, `x86_64`) and uses raw UTF-8 `ByteArray` JNI transport so emojis and supplementary Unicode characters never trigger ART Modified-UTF-8 crashes.

## Install

Add the Maven Central dependency in `app/build.gradle.kts`:

```kotlin
dependencies {
    implementation("bible.interleaf:interleaf-android:0.12.0")
}
```

Or download `interleaf-android-0.12.0.aar` directly from [GitHub Releases](https://github.com/dpshde/interleaf/releases), place it in `app/libs/`, and add `implementation(files("libs/interleaf-android-0.12.0.aar"))`.

## Quickstart

```kotlin
import bible.interleaf.InterleafCore
import org.json.JSONObject

val source = """
by human:dylan

@ROM.8.1
  mark gold "no condemnation" #gospel
""".trimIndent() + "\n"

val mutated = InterleafCore.applyMutation(
    JSONObject()
        .put("op", "applyGuiMark")
        .put("source", source)
        .put("ref", "ROM.8.28")
        .put("style", "blue")
        .put("actor", "human:dylan")
)
val formatted = InterleafCore.formatDocument(mutated)

// 85-book Paratext v11n: eng canon
check(InterleafCore.engMaxVerse("MAT", 12) == 50)
check(InterleafCore.humanRefLabel("ROM.8.1-2") == "Romans 8:1-2")

// 3-way semantic merge
val merged = InterleafCore.mergeForSync(local = formatted, remote = source, base = source)
```

## Scoped Formatting & Offline Draft Conversion

```kotlin
val scoped = InterleafCore.formatScoped(
    fullSource = fullSource,
    sliceText = chapterSlice,
    mode = "canonical",
)

// Optional: load verse corpus + SearchPackV3 (https://interleaf.bible/pack/search-pack.json)
// once for zero-ML v6-Det paraphrase grounding inside ::: ... ::: draft blocks.
InterleafCore.loadCorpus(verses)
InterleafCore.loadSearchPack(packJsonString)
val conv = InterleafCore.convertDraftBlocks(
    source = chapterSlice,
    today = "2026-12-21",
    hint = "#sermon",
    headerSource = fullSource,
)
```

## Build from Source

Requires Android NDK + Android SDK platform (`android.jar`) + `kotlinc` + Rust Android targets (`aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`):

```bash
./scripts/build-android-aar.sh
```
