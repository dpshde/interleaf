import Foundation

/// Thin wrapper over the single-source Rust container engine (`crates/interleaf-import/src/container.rs`
/// via `InterleafFFI.embedLeafContainer` / `InterleafFFI.extractLeafContainer`).
///
/// Supports PNG (`iTXt` keyword `"interleaf"`, ISO/IEC 15948), PDF
/// (`/EmbeddedFiles` + `/AF` incremental update, ISO 32000-1 / PDF/A-3), and
/// EPUB (ZIP + OPF spine treatise inversion, read-only extraction).
enum PngLeafMeta {
    private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    private static let pdfSignature: [UInt8] = Array("%PDF-".utf8)
    private static let zipSignature: [UInt8] = [0x50, 0x4B, 0x03, 0x04]
    private static let epubMime: [UInt8] = Array("application/epub+zip".utf8)

    static func isPng(_ data: Data) -> Bool {
        data.count >= 24 && data.prefix(8).elementsEqual(pngSignature)
    }

    static func isPdf(_ data: Data) -> Bool {
        guard data.count >= 5 else { return false }
        let head = data.prefix(1024)
        return head.range(of: Data(pdfSignature)) != nil
    }

    static func isEpub(_ data: Data) -> Bool {
        guard data.count >= 30, data.prefix(4).elementsEqual(zipSignature) else { return false }
        let head = data.prefix(128)
        return head.range(of: Data(epubMime)) != nil
    }

    /// Embeds UTF-8 `.leaf` source inside a PNG (`iTXt`) or PDF (`/EmbeddedFiles`) container.
    /// Returns original data untouched if `data` is unsupported or `leafSource` is empty.
    static func embedLeaf(_ leafSource: String, in data: Data, filename: String? = nil) -> Data {
        let trimmed = leafSource.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return data }
        let res = InterleafFFI.embedLeafContainer(leafSource, in: data, filename: filename)
        return res.ok ? (res.data ?? data) : data
    }

    /// Extracts embedded UTF-8 `.leaf` source from a PNG (`iTXt`) or PDF (`/EmbeddedFiles`) container.
    static func extractLeaf(from data: Data) -> String? {
        let res = InterleafFFI.extractLeafContainer(from: data)
        return res.ok ? res.leaf : nil
    }

    /// Extracts embedded `.leaf` source plus optional attachment filename (for stamped PDFs).
    static func extractContainer(from data: Data) -> CoreContainerExtractResult {
        InterleafFFI.extractLeafContainer(from: data)
    }
}
