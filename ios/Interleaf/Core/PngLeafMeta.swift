import Foundation

/// Zero-dependency ISO/IEC 15948 PNG `iTXt` chunk encoder & decoder for embedding
/// lossless `.leaf` source text directly inside every engraved Washi card PNG.
///
/// Format: `iTXt` chunk with keyword `"interleaf"`, compressionFlag = 0 (uncompressed),
/// compressionMethod = 0, languageTag = "", translatedKeyword = "", followed by raw UTF-8 `.leaf`.
/// Byte-compatible with Web's `src/engrave/png-meta.ts`.
enum PngLeafMeta {
    static let keyword = "interleaf"
    private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    private static let chunkITXt: [UInt8] = [0x69, 0x54, 0x58, 0x74] // "iTXt"
    private static let chunkIEND: [UInt8] = [0x49, 0x45, 0x4E, 0x44] // "IEND"

    private static let crcTable: [UInt32] = {
        var table = [UInt32](repeating: 0, count: 256)
        for n in 0..<256 {
            var c = UInt32(n)
            for _ in 0..<8 {
                c = (c & 1) != 0 ? (0xEDB88320 ^ (c >> 1)) : (c >> 1)
            }
            table[n] = c
        }
        return table
    }()

    static func crc32(_ bytes: UnsafeBufferPointer<UInt8>) -> UInt32 {
        var c: UInt32 = 0xFFFFFFFF
        for b in bytes {
            c = crcTable[Int((c ^ UInt32(b)) & 0xFF)] ^ (c >> 8)
        }
        return c ^ 0xFFFFFFFF
    }

    static func isPng(_ data: Data) -> Bool {
        guard data.count >= 8 else { return false }
        return data.prefix(8).elementsEqual(pngSignature)
    }

    /// Embeds UTF-8 `.leaf` source inside an `iTXt` chunk right before `IEND`.
    /// Idempotent: removes any existing `"interleaf"` `iTXt` chunk first.
    /// Returns original data untouched if `data` is not a valid PNG or `leafSource` is empty.
    static func embedLeaf(_ leafSource: String, in data: Data) -> Data {
        let trimmed = leafSource.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, isPng(data) else { return data }

        let bytes = [UInt8](data)
        let keywordBytes = Array(keyword.utf8)

        // Build iTXt payload: keyword + NUL + compFlag(0) + compMethod(0) + NUL + NUL + UTF-8 text
        let textBytes = Array(leafSource.utf8)
        var payload = [UInt8]()
        payload.reserveCapacity(keywordBytes.count + 5 + textBytes.count)
        payload.append(contentsOf: keywordBytes)
        payload.append(0) // NUL after keyword
        payload.append(0) // compression flag: uncompressed
        payload.append(0) // compression method
        payload.append(0) // NUL after language tag (empty)
        payload.append(0) // NUL after translated keyword (empty)
        payload.append(contentsOf: textBytes)

        var newChunk = [UInt8]()
        newChunk.reserveCapacity(12 + payload.count)
        appendUInt32BE(UInt32(payload.count), to: &newChunk)
        newChunk.append(contentsOf: chunkITXt)
        newChunk.append(contentsOf: payload)

        let crc: UInt32 = newChunk.withUnsafeBufferPointer { buf in
            let typeAndPayload = UnsafeBufferPointer(start: buf.baseAddress!.advanced(by: 4), count: 4 + payload.count)
            return crc32(typeAndPayload)
        }
        appendUInt32BE(crc, to: &newChunk)

        var out = [UInt8]()
        out.reserveCapacity(bytes.count + newChunk.count)
        out.append(contentsOf: pngSignature)

        var offset = 8
        var inserted = false

        while offset + 12 <= bytes.count {
            let len = Int(readUInt32BE(bytes, at: offset))
            let total = 12 + len
            guard len >= 0, offset + total <= bytes.count else {
                // Malformed tail — return original safely
                return data
            }

            let isITXt = bytes[offset + 4] == chunkITXt[0]
                && bytes[offset + 5] == chunkITXt[1]
                && bytes[offset + 6] == chunkITXt[2]
                && bytes[offset + 7] == chunkITXt[3]

            let isIEND = bytes[offset + 4] == chunkIEND[0]
                && bytes[offset + 5] == chunkIEND[1]
                && bytes[offset + 6] == chunkIEND[2]
                && bytes[offset + 7] == chunkIEND[3]

            if isITXt && matchesKeyword(bytes, payloadStart: offset + 8, payloadLen: len, keywordBytes: keywordBytes) {
                // Skip prior interleaf chunk to keep embedding idempotent
                offset += total
                continue
            }

            if isIEND && !inserted {
                out.append(contentsOf: newChunk)
                inserted = true
            }

            out.append(contentsOf: bytes[offset..<(offset + total)])
            offset += total
        }

        if !inserted {
            return data
        }
        return Data(out)
    }

    /// Extracts embedded `.leaf` source from a PNG `iTXt` chunk with keyword `"interleaf"`.
    /// Returns `nil` for non-PNG data or PNGs without embedded Interleaf metadata.
    static func extractLeaf(from data: Data) -> String? {
        guard isPng(data) else { return nil }
        let bytes = [UInt8](data)
        let keywordBytes = Array(keyword.utf8)

        var offset = 8
        while offset + 12 <= bytes.count {
            let len = Int(readUInt32BE(bytes, at: offset))
            let total = 12 + len
            guard len >= 0, offset + total <= bytes.count else { return nil }

            let isITXt = bytes[offset + 4] == chunkITXt[0]
                && bytes[offset + 5] == chunkITXt[1]
                && bytes[offset + 6] == chunkITXt[2]
                && bytes[offset + 7] == chunkITXt[3]

            if isITXt && matchesKeyword(bytes, payloadStart: offset + 8, payloadLen: len, keywordBytes: keywordBytes) {
                let pStart = offset + 8
                let pEnd = pStart + len
                var cursor = pStart + keywordBytes.count + 1 // past keyword + NUL
                guard cursor + 2 <= pEnd else { return nil }
                let compressionFlag = bytes[cursor]
                cursor += 2 // skip compressionFlag + compressionMethod
                guard compressionFlag == 0 else { return nil }

                // Skip languageTag NUL
                while cursor < pEnd && bytes[cursor] != 0 { cursor += 1 }
                guard cursor < pEnd else { return nil }
                cursor += 1

                // Skip translatedKeyword NUL
                while cursor < pEnd && bytes[cursor] != 0 { cursor += 1 }
                guard cursor < pEnd else { return nil }
                cursor += 1

                let textSlice = bytes[cursor..<pEnd]
                return String(bytes: textSlice, encoding: .utf8)
            }

            offset += total
        }
        return nil
    }

    private static func matchesKeyword(
        _ bytes: [UInt8],
        payloadStart: Int,
        payloadLen: Int,
        keywordBytes: [UInt8]
    ) -> Bool {
        guard payloadLen > keywordBytes.count else { return false }
        for i in 0..<keywordBytes.count {
            if bytes[payloadStart + i] != keywordBytes[i] { return false }
        }
        return bytes[payloadStart + keywordBytes.count] == 0
    }

    private static func readUInt32BE(_ bytes: [UInt8], at offset: Int) -> UInt32 {
        (UInt32(bytes[offset]) << 24)
            | (UInt32(bytes[offset + 1]) << 16)
            | (UInt32(bytes[offset + 2]) << 8)
            | UInt32(bytes[offset + 3])
    }

    private static func appendUInt32BE(_ value: UInt32, to out: inout [UInt8]) {
        out.append(UInt8((value >> 24) & 0xFF))
        out.append(UInt8((value >> 16) & 0xFF))
        out.append(UInt8((value >> 8) & 0xFF))
        out.append(UInt8(value & 0xFF))
    }
}
