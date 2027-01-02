import Foundation
import Security

enum LeafAPIError: LocalizedError, Sendable {
    case invalidOrigin
    case missingAPIKey
    case unauthorized(String)
    case readOnlyScope(String)
    case preconditionFailed(etag: String?, remoteSource: String)
    case shrinkGuardRequired(String)
    case httpStatus(Int, String)
    case invalidResponse

    var errorDescription: String? {
        switch self {
        case .invalidOrigin: return "Invalid server URL."
        case .missingAPIKey: return "Enter an Interleaf API key."
        case .unauthorized(let detail): return detail.isEmpty ? "Unauthorized — check API key." : detail
        case .readOnlyScope(let detail): return detail.isEmpty ? "Read-only API key — duplicate leaf to edit locally." : detail
        case .preconditionFailed: return "Remote study changed concurrently."
        case .shrinkGuardRequired(let msg): return msg.isEmpty ? "Large deletion requires confirmation." : msg
        case .httpStatus(let code, let msg): return msg.isEmpty ? "HTTP \(code)" : "HTTP \(code): \(msg)"
        case .invalidResponse: return "Unexpected response from server."
        }
    }
}

struct LeafPullResponse: Sendable {
    let text: String?
    let etag: String?
    let modified: Bool
    /// Parsed from `X-Leaf-Scopes` header or `/auth/me` fallback; `nil` only if server omits both.
    let scopes: [String]?

    var canWrite: Bool? {
        guard let scopes else { return nil }
        return Self.scopesAllowWrite(scopes)
    }

    static func scopesAllowWrite(_ scopes: [String]) -> Bool {
        scopes.contains("*") || scopes.contains("leaf:write")
    }
}

struct LeafPutResponse: Sendable {
    let rev: Int
    let etag: String
    let merged: Bool
    let source: String?
}

/// Minimal Keychain-backed `/v1/leaf` API-key client (read & write, scope detection, ETag concurrency, 409 shrink confirmation).
enum LeafKeychain {
    private static let service = "interleaf.raw.apikey"
    private static let account = "default"

    static func save(_ token: String) {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let data = trimmed.data(using: .utf8), !trimmed.isEmpty else {
            delete()
            return
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    static func load() -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var ref: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &ref)
        guard status == errSecSuccess, let data = ref as? Data else { return nil }
        let val = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (val?.isEmpty == false) ? val : nil
    }

    static func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

struct LeafAPIClient: Sendable {
    static let defaultOrigin = "https://interleaf.bible"

    let origin: String
    let apiKey: String

    init(origin: String, apiKey: String) {
        let cleaned = origin.trimmingCharacters(in: .whitespacesAndNewlines)
        self.origin = cleaned.isEmpty ? Self.defaultOrigin : cleaned.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.apiKey = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func makeRequest(method: String, path: String) throws -> URLRequest {
        guard !apiKey.isEmpty else { throw LeafAPIError.missingAPIKey }
        guard let url = URL(string: origin + path) else { throw LeafAPIError.invalidOrigin }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
        return req
    }

    private static func extractErrorMessage(_ data: Data) -> String {
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let msg = (json["detail"] as? String) ?? (json["error"] as? String) ?? (json["message"] as? String) {
            return msg
        }
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    static func parseScopesHeader(_ raw: String?) -> [String]? {
        guard let raw else { return nil }
        let parts = raw
            .split(whereSeparator: { $0.isWhitespace || $0 == "," })
            .map(String.init)
            .filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts
    }

    func fetchScopesFallback() async -> [String]? {
        guard let req = try? makeRequest(method: "GET", path: "/auth/me"),
              let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              http.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let scopes = json["scopes"] as? [String],
              !scopes.isEmpty
        else { return nil }
        return scopes
    }

    func pullText(ifNoneMatch: String? = nil) async throws -> LeafPullResponse {
        var req = try makeRequest(method: "GET", path: "/v1/leaf")
        req.setValue("text/plain", forHTTPHeaderField: "Accept")
        if let ifNoneMatch, !ifNoneMatch.isEmpty {
            req.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw LeafAPIError.invalidResponse }
        let etag = http.value(forHTTPHeaderField: "ETag") ?? ifNoneMatch
        let headerScopes = Self.parseScopesHeader(http.value(forHTTPHeaderField: "X-Leaf-Scopes"))

        switch http.statusCode {
        case 304:
            let scopes = if let headerScopes { headerScopes } else { await fetchScopesFallback() }
            return LeafPullResponse(text: nil, etag: etag, modified: false, scopes: scopes)
        case 200:
            guard let text = String(data: data, encoding: .utf8) else { throw LeafAPIError.invalidResponse }
            let scopes = if let headerScopes { headerScopes } else { await fetchScopesFallback() }
            return LeafPullResponse(text: text, etag: etag, modified: true, scopes: scopes)
        case 401:
            throw LeafAPIError.unauthorized(Self.extractErrorMessage(data))
        case 403:
            throw LeafAPIError.readOnlyScope(Self.extractErrorMessage(data))
        default:
            throw LeafAPIError.httpStatus(http.statusCode, Self.extractErrorMessage(data))
        }
    }

    func putText(_ source: String, ifMatch: String, allowShrink: Bool = false) async throws -> LeafPutResponse {
        var req = try makeRequest(method: "PUT", path: "/v1/leaf")
        req.setValue("text/plain; charset=utf-8", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue(ifMatch, forHTTPHeaderField: "If-Match")
        req.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "Idempotency-Key")
        if allowShrink {
            req.setValue("true", forHTTPHeaderField: "X-Leaf-Allow-Shrink")
        }
        req.httpBody = Data(source.utf8)

        let (data, response) = try await URLSession.shared.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw LeafAPIError.invalidResponse }

        switch http.statusCode {
        case 200:
            let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
            let rev = (json["rev"] as? Int) ?? 0
            let merged = (json["merged"] as? Bool) ?? false
            let mergedSource = json["source"] as? String
            let etag = http.value(forHTTPHeaderField: "ETag") ?? "\"\(rev)\""
            return LeafPutResponse(rev: rev, etag: etag, merged: merged, source: mergedSource)
        case 412:
            let remote = String(data: data, encoding: .utf8) ?? ""
            throw LeafAPIError.preconditionFailed(etag: http.value(forHTTPHeaderField: "ETag"), remoteSource: remote)
        case 409:
            throw LeafAPIError.shrinkGuardRequired(Self.extractErrorMessage(data))
        case 401:
            throw LeafAPIError.unauthorized(Self.extractErrorMessage(data))
        case 403:
            throw LeafAPIError.readOnlyScope(Self.extractErrorMessage(data))
        default:
            throw LeafAPIError.httpStatus(http.statusCode, Self.extractErrorMessage(data))
        }
    }
}
