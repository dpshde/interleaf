import CoreGraphics
import Foundation
import ImageIO
import UIKit
import Vision

/// Normalized text-line observation returned by Apple Vision (`VNRecognizeTextRequest`).
/// Coordinates follow Vision's normalized bottom-left space (`0...1`).
struct VisionOcrBox: Sendable, Equatable {
    let text: String
    /// Vision normalized bounding box (origin at bottom-left, `0...1`).
    let boundingBox: CGRect
    let confidence: Float
}

/// Output of offline on-device Apple Vision OCR across one or more notebook/Bible pages.
struct VisionOcrResult: Sendable, Equatable {
    /// Clean reconstructed study text (with standalone metadata date lines stripped once lifted to `detectedDateISO`).
    let text: String
    /// Raw reconstructed reading-order lines (including standalone date lines).
    let lines: [String]
    /// ISO `YYYY-MM-DD` date detected from a header or standalone date line on the note, if any.
    let detectedDateISO: String?
    let pageCount: Int
}

enum OfflineVisionOCRError: LocalizedError, Sendable {
    case unreadableImage
    case noTextDetected

    var errorDescription: String? {
        switch self {
        case .unreadableImage:
            return "Could not decode image data for offline OCR."
        case .noTextDetected:
            return "No handwritten or printed text detected in this image."
        }
    }
}

/// 100% offline, zero-dependency on-device OCR powered by Apple Vision (`VNRecognizeTextRequest`).
/// Runs on the Neural Engine with zero network calls and zero added app binary size.
enum OfflineVisionOCR {
    private static let supportedImageExtensions: Set<String> = [
        "png", "jpg", "jpeg", "heic", "heif", "webp", "tif", "tiff", "gif", "bmp",
    ]

    nonisolated static func isSupportedImageURL(_ url: URL) -> Bool {
        supportedImageExtensions.contains(url.pathExtension.lowercased())
    }

    nonisolated static func isSupportedImageData(_ data: Data) -> Bool {
        guard !data.isEmpty,
              let src = CGImageSourceCreateWithData(data as CFData, nil),
              let uti = CGImageSourceGetType(src) as String?
        else {
            return false
        }
        return !uti.isEmpty && CGImageSourceGetCount(src) > 0
    }

    /// Recognize handwritten or printed text from raw image bytes (PNG, JPEG, HEIC, WebP, etc.) offline.
    nonisolated static func recognize(imageData: Data, referenceDate: Date = Date()) async throws -> VisionOcrResult {
        try await recognize(pages: [imageData], referenceDate: referenceDate)
    }

    /// Recognize text across one or more page images offline on a background thread.
    nonisolated static func recognize(pages: [Data], referenceDate: Date = Date()) async throws -> VisionOcrResult {
        guard !pages.isEmpty else { throw OfflineVisionOCRError.unreadableImage }
        return try await Task.detached(priority: .userInitiated) {
            var allBlocks: [String] = []
            var allLines: [String] = []
            var firstDetectedDate: String? = nil

            for pageData in pages {
                let (cgImage, orientation) = try decodeCGImage(from: pageData)
                let boxes = try performVisionRecognition(cgImage: cgImage, orientation: orientation)
                let pageResult = reconstructLayout(boxes: boxes, referenceDate: referenceDate)
                if firstDetectedDate == nil, let d = pageResult.detectedDateISO {
                    firstDetectedDate = d
                }
                if !pageResult.text.isEmpty {
                    allBlocks.append(pageResult.text)
                }
                allLines.append(contentsOf: pageResult.lines)
            }

            let combinedText = allBlocks.joined(separator: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !combinedText.isEmpty || !allLines.isEmpty else {
                throw OfflineVisionOCRError.noTextDetected
            }
            return VisionOcrResult(
                text: combinedText.isEmpty ? allLines.joined(separator: "\n") : combinedText,
                lines: allLines,
                detectedDateISO: firstDetectedDate,
                pageCount: pages.count
            )
        }.value
    }

    /// Recognize text directly from a `CGImage` (e.g., from `VNDocumentCameraScan` or unit tests).
    nonisolated static func recognize(
        cgImage: CGImage,
        orientation: CGImagePropertyOrientation = .up,
        referenceDate: Date = Date()
    ) async throws -> VisionOcrResult {
        try await Task.detached(priority: .userInitiated) {
            let boxes = try performVisionRecognition(cgImage: cgImage, orientation: orientation)
            let result = reconstructLayout(boxes: boxes, referenceDate: referenceDate)
            guard !result.text.isEmpty || !result.lines.isEmpty else {
                throw OfflineVisionOCRError.noTextDetected
            }
            return result
        }.value
    }

    // MARK: - Vision Execution

    private nonisolated static func decodeCGImage(from data: Data) throws -> (CGImage, CGImagePropertyOrientation) {
        if let src = CGImageSourceCreateWithData(data as CFData, nil),
           let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) {
            let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
            let rawOri = (props?[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let ori = CGImagePropertyOrientation(rawValue: rawOri) ?? .up
            return (cg, ori)
        }
        if let ui = UIImage(data: data), let cg = ui.cgImage {
            return (cg, cgOrientation(from: ui.imageOrientation))
        }
        throw OfflineVisionOCRError.unreadableImage
    }

    private nonisolated static func cgOrientation(from ui: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch ui {
        case .up: return .up
        case .down: return .down
        case .left: return .left
        case .right: return .right
        case .upMirrored: return .upMirrored
        case .downMirrored: return .downMirrored
        case .leftMirrored: return .leftMirrored
        case .rightMirrored: return .rightMirrored
        @unknown default: return .up
        }
    }

    private nonisolated static func performVisionRecognition(
        cgImage: CGImage,
        orientation: CGImagePropertyOrientation
    ) throws -> [VisionOcrBox] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = true

        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
        try handler.perform([request])

        var boxes: [VisionOcrBox] = []
        for obs in request.results ?? [] {
            guard let top = obs.topCandidates(1).first else { continue }
            let trimmed = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            boxes.append(VisionOcrBox(text: trimmed, boundingBox: obs.boundingBox, confidence: top.confidence))
        }
        return boxes
    }

    // MARK: - Geometric Layout Reconstruction & Note Date Extraction

    private struct TopDownBox {
        let text: String
        let x0: CGFloat
        let x1: CGFloat
        let y0: CGFloat // top (0 = top of page, 1 = bottom)
        let y1: CGFloat // bottom
        let confidence: Float
        var centerY: CGFloat { (y0 + y1) / 2 }
        var height: CGFloat { max(0.008, y1 - y0) }
    }

    private struct VisualRow {
        let text: String
        let x0: CGFloat
        let x1: CGFloat
        let y0: CGFloat
        let y1: CGFloat
        var height: CGFloat { max(0.008, y1 - y0) }
    }

    /// Pure deterministic layout reconstruction from Vision bounding boxes:
    /// - Groups boxes on the same visual row while splitting far-right corner metadata (e.g. `12/20/2026`).
    /// - Joins tightly wrapped bullet/paragraph continuation lines into cohesive thoughts.
    /// - Extracts a written note date (`YYYY-MM-DD`) from standalone/header date lines.
    nonisolated static func reconstructLayout(
        boxes: [VisionOcrBox],
        referenceDate: Date = Date()
    ) -> VisionOcrResult {
        let normalized: [TopDownBox] = boxes.compactMap { b in
            let cleaned = normalizeOcrSpacing(b.text)
            if cleaned.isEmpty || (b.confidence < 0.25 && cleaned.count < 3) { return nil }
            let top = max(0, min(1, 1 - b.boundingBox.maxY))
            let bottom = max(top, min(1, 1 - b.boundingBox.minY))
            return TopDownBox(
                text: cleaned,
                x0: b.boundingBox.minX,
                x1: b.boundingBox.maxX,
                y0: top,
                y1: bottom,
                confidence: b.confidence
            )
        }
        guard !normalized.isEmpty else {
            return VisionOcrResult(text: "", lines: [], detectedDateISO: nil, pageCount: 1)
        }

        // 1. Group boxes into visual rows by vertical center proximity
        let sorted = normalized.sorted { $0.centerY < $1.centerY }
        var groups: [[TopDownBox]] = []
        for box in sorted {
            var placed = false
            for idx in groups.indices {
                let grp = groups[idx]
                let refY = grp.reduce(CGFloat(0)) { $0 + $1.centerY } / CGFloat(grp.count)
                let refH = grp.reduce(CGFloat(0)) { $0 + $1.height } / CGFloat(grp.count)
                if abs(box.centerY - refY) <= max(box.height, refH) * 0.6 {
                    groups[idx].append(box)
                    placed = true
                    break
                }
            }
            if !placed { groups.append([box]) }
        }

        // 2. Sort each row left-to-right and split far-right corner metadata (e.g., dates) onto their own row
        var rows: [VisualRow] = []
        for var grp in groups {
            grp.sort { $0.x0 < $1.x0 }
            var current: [TopDownBox] = [grp[0]]
            func flush(_ seg: [TopDownBox]) {
                let joined = seg.map(\.text).joined(separator: " ")
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let y0 = seg.map(\.y0).min() ?? 0
                let y1 = seg.map(\.y1).max() ?? y0
                let x0 = seg.map(\.x0).min() ?? 0
                let x1 = seg.map(\.x1).max() ?? x0
                rows.append(VisualRow(text: joined, x0: x0, x1: x1, y0: y0, y1: y1))
            }

            for i in 1..<grp.count {
                let prev = current[current.count - 1]
                let cur = grp[i]
                let gap = cur.x0 - prev.x1
                let isCornerMeta = gap > 0.20 && (isStandaloneDateLine(cur.text) || (cur.x0 > 0.65 && cur.text.count <= 16))
                if isCornerMeta {
                    flush(current)
                    current = [cur]
                } else {
                    current.append(cur)
                }
            }
            flush(current)
        }

        // 3. Merge tightly wrapped continuation lines while keeping headings, dates, and bullets separate
        let sortedHeights = rows.map(\.height).sorted()
        let medH = sortedHeights[sortedHeights.count / 2]

        var blocks: [(text: String, blankBefore: Bool)] = []
        var prevRow: VisualRow? = nil
        var prevStartedBullet = false
        var prevLineX0: CGFloat = 0

        for (idx, row) in rows.enumerated() {
            let isBullet = startsWithBullet(row.text)
            let isDate = isStandaloneDateLine(row.text)
            guard let prev = prevRow else {
                blocks.append((row.text, false))
                prevRow = row
                prevStartedBullet = isBullet
                prevLineX0 = row.x0
                continue
            }

            let vGap = row.y0 - prev.y1
            let prevText = blocks[blocks.count - 1].text
            let prevIsDate = isStandaloneDateLine(prevText)
            let prevIsShortHeader = idx <= 2 && prevText.count <= 42 && !startsWithBullet(prevText) && !endsWithTerminalPunct(prevText)
            let tightWrap = vGap <= medH * 0.95
            let prevEndsMidSentence = !endsWithTerminalPunct(prevText)
            let indentedUnderBullet = prevStartedBullet && row.x0 >= prevLineX0 + medH * 0.25 && vGap <= medH * 1.1

            if !isBullet && !isDate && !prevIsDate && !prevIsShortHeader && tightWrap && (prevEndsMidSentence || indentedUnderBullet) {
                blocks[blocks.count - 1].text = "\(prevText) \(row.text)"
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                prevRow = row
            } else {
                let addBlank = vGap > medH * 1.35 || prevIsDate
                blocks.append((row.text, addBlank))
                prevRow = row
                prevStartedBullet = isBullet
                prevLineX0 = row.x0
            }
        }

        let rawLines = blocks.map(\.text)
        let detectedDate = extractNoteDateISO(from: rawLines, referenceDate: referenceDate)

        // Omit bare standalone date lines from convert body once lifted into `detectedDateISO`
        var textParts: [String] = []
        for blk in blocks {
            if detectedDate != nil && isStandaloneDateLine(blk.text) {
                continue
            }
            if blk.blankBefore && !textParts.isEmpty && textParts.last != "" {
                textParts.append("")
            }
            textParts.append(blk.text)
        }

        let finalText = textParts.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return VisionOcrResult(
            text: finalText,
            lines: rawLines,
            detectedDateISO: detectedDate,
            pageCount: 1
        )
    }

    /// Extract an ISO `YYYY-MM-DD` date written on header/metadata lines of a note (e.g. `12/20/2026`,
    /// `Oct 19, 2026 - Morning study`, `2026-12-20`, `20 Dec 2026`, `Dec 20`, `12/20`).
    nonisolated static func extractNoteDateISO(from lines: [String], referenceDate: Date = Date()) -> String? {
        for (idx, rawLine) in lines.enumerated() {
            let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            let isMetadataPosition = idx < 3 || isStandaloneDateLine(trimmed)
            guard isMetadataPosition else { continue }
            // Skip long prose sentences so historical dates inside notes are never mistaken for note dates
            if !isStandaloneDateLine(trimmed) && (trimmed.count > 64 || trimmed.split(whereSeparator: \.isWhitespace).count > 9) {
                continue
            }
            if let iso = parseDateISO(in: trimmed, referenceDate: referenceDate) {
                return iso
            }
        }
        return nil
    }

    // MARK: - Pure Formatting & Date Helpers

    private nonisolated static func normalizeOcrSpacing(_ text: String) -> String {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.range(of: "^[-–—](?=[A-Za-z])", options: .regularExpression) != nil {
            s = "- " + s.dropFirst()
        }
        s = s.replacingOccurrences(of: "([a-z])([.,;!?])([A-Z])", with: "$1$2 $3", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private nonisolated static func startsWithBullet(_ text: String) -> Bool {
        text.range(of: "^(?:[-*•–—]\\s*\\S|\\d{1,2}[.)]\\s+\\S)", options: .regularExpression) != nil
    }

    private nonisolated static func endsWithTerminalPunct(_ text: String) -> Bool {
        guard let last = text.last else { return false }
        return last == "." || last == "!" || last == "?"
    }

    private nonisolated static func isStandaloneDateLine(_ text: String) -> Bool {
        let s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty && s.count <= 40 else { return false }
        let pattern = "^(?:(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)[.,]?\\s+)?(?:date[:\\s]+)?(?:\\d{1,2}\\s*[/.-]\\s*\\d{1,2}(?:\\s*[/.-]\\s*\\d{2,4})?|\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z.]*\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s*\\d{2,4})?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z.]*(?:,?\\s*\\d{2,4})?)[.]?$"
        return s.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    private nonisolated static let monthMap: [String: Int] = [
        "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3,
        "apr": 4, "april": 4, "may": 5, "jun": 6, "june": 6, "jul": 7, "july": 7,
        "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
        "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
    ]

    private nonisolated static func formatValidISO(year: Int, month: Int, day: Int) -> String? {
        guard (1900...2100).contains(year), (1...12).contains(month), (1...31).contains(day) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        let comps = DateComponents(year: year, month: month, day: day)
        guard let date = cal.date(from: comps) else { return nil }
        let verified = cal.dateComponents([.year, .month, .day], from: date)
        guard verified.year == year, verified.month == month, verified.day == day else { return nil }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    private nonisolated static func resolveYearlessISO(month: Int, day: Int, referenceDate: Date) -> String? {
        let cal = Calendar(identifier: .gregorian)
        let refYear = cal.component(.year, from: referenceDate)
        let maxFuture = cal.date(byAdding: .day, value: 7, to: referenceDate) ?? referenceDate
        for offset in 0...4 {
            let y = refYear - offset
            guard let iso = formatValidISO(year: y, month: month, day: day) else { continue }
            let comps = DateComponents(year: y, month: month, day: day)
            if let cand = cal.date(from: comps), cand <= maxFuture {
                return iso
            }
        }
        return nil
    }

    private nonisolated static func firstMatch(_ pattern: String, in text: String, caseInsensitive: Bool = true) -> [String]? {
        let opts: NSRegularExpression.Options = caseInsensitive ? [.caseInsensitive] : []
        guard let rx = try? NSRegularExpression(pattern: pattern, options: opts) else { return nil }
        let ns = text as NSString
        guard let m = rx.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<m.numberOfRanges).map { idx in
            let r = m.range(at: idx)
            return r.location == NSNotFound ? "" : ns.substring(with: r)
        }
    }

    private nonisolated static func parseDateISO(in text: String, referenceDate: Date) -> String? {
        let months = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"

        // 1. ISO YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD
        if let m = firstMatch("(?<![0-9A-Za-z/.-])((?:19|20)\\d{2})([-/.])(\\d{1,2})\\2(\\d{1,2})(?![0-9/:.-])", in: text),
           let y = Int(m[1]), let mo = Int(m[3]), let d = Int(m[4]),
           let iso = formatValidISO(year: y, month: mo, day: d) {
            return iso
        }
        // 2. Month Day, Year (Oct 19, 2026)
        if let m = firstMatch("\\b(\(months))\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,\\s*|\\s+)((?:19|20)\\d{2})\\b", in: text),
           let mo = monthMap[m[1].lowercased()], let d = Int(m[2]), let y = Int(m[3]),
           let iso = formatValidISO(year: y, month: mo, day: d) {
            return iso
        }
        // 3. Day Month Year (20 Dec 2026)
        if let m = firstMatch("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(\(months))\\.?(?:\\s*,\\s*|\\s+)((?:19|20)\\d{2})\\b", in: text),
           let d = Int(m[1]), let mo = monthMap[m[2].lowercased()], let y = Int(m[3]),
           let iso = formatValidISO(year: y, month: mo, day: d) {
            return iso
        }
        // 4. Numeric 3-part (12/20/2026, 12/20/26, 20/12/2026, 12-20-2026)
        if let m = firstMatch("(?<![0-9A-Za-z/:.-])(\\d{1,2})\\s*([/.-])\\s*(\\d{1,2})\\s*\\2\\s*((?:19|20)\\d{2}|\\d{2})(?![0-9/:.-])", in: text),
           let a = Int(m[1]), let b = Int(m[3]), let rawY = Int(m[4]) {
            let y = m[4].count == 4 ? rawY : (rawY <= 69 ? 2000 + rawY : 1900 + rawY)
            let (mo, d) = (a > 12 && b <= 12) ? (b, a) : (a, b)
            if let iso = formatValidISO(year: y, month: mo, day: d) { return iso }
        }
        // 5. Yearless Month Day (Dec 20)
        if let m = firstMatch("\\b(\(months))\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![0-9A-Za-z:-])", in: text),
           let mo = monthMap[m[1].lowercased()], let d = Int(m[2]),
           let iso = resolveYearlessISO(month: mo, day: d, referenceDate: referenceDate) {
            return iso
        }
        // 6. Yearless numeric slash (12/20)
        if let m = firstMatch("(?<![0-9A-Za-z/:.-])(\\d{1,2})/(\\d{1,2})(?![0-9/:.-])", in: text),
           let a = Int(m[1]), let b = Int(m[2]) {
            let (mo, d) = (a > 12 && b <= 12) ? (b, a) : (a, b)
            if let iso = resolveYearlessISO(month: mo, day: d, referenceDate: referenceDate) { return iso }
        }
        return nil
    }
}
