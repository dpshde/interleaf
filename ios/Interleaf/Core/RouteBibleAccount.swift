import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

/// First-party `route.bible` OAuth 2.1 + PKCE (S256) authentication, Keychain grant storage,
/// and Hibernatable WebSocket live `.leaf` Durable Object sync client matching `src/core/account-sync.ts`.
enum RouteBibleConfig {
    static let defaultOrigin = "https://account.route.bible"
    static let clientId = "interleaf-ios"
    static let callbackScheme = "interleaf"
    static let redirectURI = "interleaf://oauth/callback"
    static let scopes = "read leaf:write"
    static let wsMaxEditChars = 512_000
}

enum RouteBibleSyncStatus: String, Equatable, Sendable {
    case disconnected
    case connecting
    case connected
    case reconnecting

    var label: String {
        switch self {
        case .disconnected: return "Offline"
        case .connecting: return "Connecting…"
        case .connected: return "Live sync"
        case .reconnecting: return "Reconnecting…"
        }
    }
}

struct RouteBibleGrant: Codable, Equatable, Sendable {
    let origin: String
    let accessToken: String
    let refreshToken: String?
    let expiresAt: Double?
    let userId: String
    let userName: String
    let scopes: [String]
}

struct RouteBibleLeafStats: Equatable, Sendable {
    let marks: Int
    let notes: Int
    let xrefs: Int
    let reads: Int
}

struct RouteBibleColdBackupStatus: Codable, Equatable, Sendable {
    let configured: Bool
    let connected: Bool
    let owner: String?
    let repo: String?
    let branch: String
    let path: String
    let login: String?
    let dirty: Bool
    let lastBackedUpAt: Double?
    let lastCommitSha: String?
    let nextBackupAt: Double?
    let lastError: String?

    var repoSlug: String? {
        guard let owner, let repo, !owner.isEmpty, !repo.isEmpty else { return nil }
        return "\(owner)/\(repo)"
    }

    var repoFileURL: URL? {
        guard let owner, let repo, !owner.isEmpty, !repo.isEmpty else { return nil }
        let encodedBranch = branch.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? branch
        return URL(string: "https://github.com/\(owner)/\(repo)/blob/\(encodedBranch)/\(path)")
    }
}

struct RouteBibleCompactDiffLine: Codable, Equatable, Sendable {
    let kind: String
    let text: String
    let oldLine: Int?
    let newLine: Int?
}

struct RouteBibleCompactDiffHunk: Codable, Equatable, Sendable {
    let header: String?
    let lines: [RouteBibleCompactDiffLine]
}

struct RouteBibleCompactDiff: Codable, Equatable, Sendable {
    let hunks: [RouteBibleCompactDiffHunk]
    let added: Int
    let removed: Int
    let truncated: Int?
}

struct RouteBibleLiveShare: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let token: String
    let title: String
    let scopeKind: String
    let scopeRef: String
    let createdAt: Int

    var shareURLString: String {
        "https://interleaf.bible/live/\(token)"
    }
}

struct RouteBibleEmailIngestEvent: Codable, Equatable, Sendable {
    let at: Int
    let status: String
    let subject: String
    let added: Int
    let detail: String?
}

struct RouteBibleEmailIngestStatus: Equatable, Sendable {
    let enabled: Bool
    let configured: Bool
    let address: String?
    let recent: [RouteBibleEmailIngestEvent]
}

struct RouteBibleBackupCommit: Codable, Equatable, Identifiable, Sendable {
    let sha: String
    let shortSha: String
    let parentSha: String?
    let message: String
    let author: String
    let timestampSec: Int
    let htmlUrl: String
    let diff: RouteBibleCompactDiff?

    var id: String { sha }
}

enum RouteBibleEvent: Sendable {
    case status(RouteBibleSyncStatus, userId: String?, userName: String?)
    case snapshot(rev: Int, source: String, userId: String, userName: String, stats: RouteBibleLeafStats?, coldBackup: RouteBibleColdBackupStatus?)
    case syncUpdate(rev: Int, source: String, userId: String, userName: String, isSelf: Bool, stats: RouteBibleLeafStats?, coldBackup: RouteBibleColdBackupStatus?)
    case error(String)
}

enum RouteBibleAuthError: LocalizedError, Sendable {
    case cancelled
    case invalidCallback
    case stateMismatch
    case serverError(String)
    case networkError(String)

    var errorDescription: String? {
        switch self {
        case .cancelled:
            return "route.bible sign-in was cancelled."
        case .invalidCallback:
            return "Invalid OAuth callback from route.bible."
        case .stateMismatch:
            return "route.bible sign-in state mismatch. Please try again."
        case .serverError(let msg):
            return msg
        case .networkError(let msg):
            return msg
        }
    }
}

// MARK: - PKCE (RFC 7636 S256)

enum RouteBiblePKCE {
    static func base64URLEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func randomBase64URL(byteCount: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        let status = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        if status != errSecSuccess {
            for i in 0..<byteCount {
                bytes[i] = UInt8.random(in: 0...255)
            }
        }
        return base64URLEncode(Data(bytes))
    }

    static func sha256Base64URL(_ input: String) -> String {
        let digest = SHA256.hash(data: Data(input.utf8))
        return base64URLEncode(Data(digest))
    }

    static func buildAuthorizeURL(
        origin: String = RouteBibleConfig.defaultOrigin,
        clientId: String = RouteBibleConfig.clientId,
        redirectURI: String = RouteBibleConfig.redirectURI,
        scopes: String = RouteBibleConfig.scopes,
        codeChallenge: String,
        state: String
    ) -> URL? {
        let trimmed = origin.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var comps = URLComponents(string: "\(trimmed)/oauth/authorize") else { return nil }
        comps.queryItems = [
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirectURI),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: scopes),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
        ]
        return comps.url
    }
}

// MARK: - Keychain Grant Persistence

enum RouteBibleKeychain {
    private static let service = "dev.dpshade.interleaf.routebible"
    private static let account = "grant.v1"

    static func load() -> RouteBibleGrant? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(RouteBibleGrant.self, from: data)
    }

    static func save(_ grant: RouteBibleGrant?) {
        clear()
        guard let grant, let data = try? JSONEncoder().encode(grant) else { return }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: data,
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    static func clear() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

// MARK: - OAuth 2.1 Token Payloads

private struct OAuthTokenResponse: Decodable {
    struct User: Decodable {
        let id: String?
        let name: String?
    }
    let access_token: String?
    let refresh_token: String?
    let expires_in: Double?
    let scope: String?
    let user: User?
    let error: String?
    let error_description: String?
}

// MARK: - Native ASWebAuthenticationSession Coordinator

@MainActor
final class RouteBibleOAuthCoordinator: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var activeSession: ASWebAuthenticationSession?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        for scene in scenes {
            if let key = scene.windows.first(where: { $0.isKeyWindow }) {
                return key
            }
            if let first = scene.windows.first {
                return first
            }
        }
        if let firstScene = scenes.first {
            return ASPresentationAnchor(windowScene: firstScene)
        }
        preconditionFailure("No active UIWindowScene available for route.bible OAuth presentation")
    }

    /// Starts the native iOS OAuth 2.1 + PKCE sign-in sheet against `account.route.bible`.
    func signIn(origin: String = RouteBibleConfig.defaultOrigin) async throws -> RouteBibleGrant {
        let cleanOrigin = origin.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let verifier = RouteBiblePKCE.randomBase64URL(byteCount: 32)
        let challenge = RouteBiblePKCE.sha256Base64URL(verifier)
        let state = "rb_\(RouteBiblePKCE.randomBase64URL(byteCount: 16))"

        guard let authURL = RouteBiblePKCE.buildAuthorizeURL(
            origin: cleanOrigin,
            codeChallenge: challenge,
            state: state
        ) else {
            throw RouteBibleAuthError.serverError("Could not build route.bible sign-in URL.")
        }

        let callbackURL: URL = try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: authURL,
                callbackURLScheme: RouteBibleConfig.callbackScheme
            ) { [weak self] url, error in
                Task { @MainActor in
                    self?.activeSession = nil
                }
                if let error {
                    let nsErr = error as NSError
                    if nsErr.domain == ASWebAuthenticationSessionErrorDomain &&
                        nsErr.code == ASWebAuthenticationSessionError.canceledLogin.rawValue {
                        continuation.resume(throwing: RouteBibleAuthError.cancelled)
                    } else {
                        continuation.resume(throwing: RouteBibleAuthError.networkError(error.localizedDescription))
                    }
                    return
                }
                guard let url else {
                    continuation.resume(throwing: RouteBibleAuthError.invalidCallback)
                    return
                }
                continuation.resume(returning: url)
            }
            session.presentationContextProvider = self
            // Share Safari cookies/passkeys so already-signed-in route.bible users get 1-tap approval
            session.prefersEphemeralWebBrowserSession = false
            self.activeSession = session
            if !session.start() {
                self.activeSession = nil
                continuation.resume(throwing: RouteBibleAuthError.serverError("Could not open route.bible sign-in session."))
            }
        }

        guard let comps = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
            throw RouteBibleAuthError.invalidCallback
        }
        let items = comps.queryItems ?? []
        if let err = items.first(where: { $0.name == "error" })?.value {
            let desc = items.first(where: { $0.name == "error_description" })?.value
            if err == "access_denied" {
                throw RouteBibleAuthError.cancelled
            }
            throw RouteBibleAuthError.serverError(desc ?? err)
        }
        let returnedState = items.first(where: { $0.name == "state" })?.value
        if returnedState != state {
            throw RouteBibleAuthError.stateMismatch
        }
        guard let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else {
            throw RouteBibleAuthError.invalidCallback
        }

        return try await Self.exchangeCode(
            code: code,
            verifier: verifier,
            origin: cleanOrigin
        )
    }

    static func exchangeCode(
        code: String,
        verifier: String,
        origin: String = RouteBibleConfig.defaultOrigin
    ) async throws -> RouteBibleGrant {
        guard let url = URL(string: "\(origin)/oauth/token") else {
            throw RouteBibleAuthError.serverError("Invalid route.bible token endpoint.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let payload: [String: String] = [
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": RouteBibleConfig.redirectURI,
            "client_id": RouteBibleConfig.clientId,
            "code_verifier": verifier,
        ]
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)

        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch {
            throw RouteBibleAuthError.networkError("Could not reach route.bible account server.")
        }

        let httpStatus = (response as? HTTPURLResponse)?.statusCode ?? 0
        let decoded = try? JSONDecoder().decode(OAuthTokenResponse.self, from: data)
        guard (200..<300).contains(httpStatus),
              let token = decoded?.access_token, !token.isEmpty,
              let userId = decoded?.user?.id, !userId.isEmpty else {
            let msg = decoded?.error_description ?? decoded?.error ?? "Sign-in failed (\(httpStatus))."
            throw RouteBibleAuthError.serverError(msg)
        }

        let name = decoded?.user?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let scopes = (decoded?.scope ?? RouteBibleConfig.scopes)
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        let expiresAt = decoded?.expires_in.map { Date().timeIntervalSince1970 * 1000 + $0 * 1000 }

        let grant = RouteBibleGrant(
            origin: origin,
            accessToken: token,
            refreshToken: decoded?.refresh_token,
            expiresAt: expiresAt,
            userId: userId,
            userName: (name?.isEmpty == false ? name! : "Personal"),
            scopes: scopes.isEmpty ? ["read", "leaf:write"] : scopes
        )
        RouteBibleKeychain.save(grant)
        return grant
    }

    static func refreshGrant(_ grant: RouteBibleGrant) async -> RouteBibleGrant? {
        guard let refresh = grant.refreshToken, !refresh.isEmpty,
              let url = URL(string: "\(grant.origin)/oauth/token") else {
            return nil
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let payload: [String: String] = [
            "grant_type": "refresh_token",
            "refresh_token": refresh,
            "client_id": RouteBibleConfig.clientId,
        ]
        guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        req.httpBody = body

        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(OAuthTokenResponse.self, from: data),
              let token = decoded.access_token, !token.isEmpty else {
            return nil
        }

        let trimmedName = decoded.user?.name?.trimmingCharacters(in: .whitespacesAndNewlines)
        let scopes = decoded.scope?
            .split(whereSeparator: \.isWhitespace)
            .map(String.init) ?? grant.scopes
        let next = RouteBibleGrant(
            origin: grant.origin,
            accessToken: token,
            refreshToken: decoded.refresh_token ?? grant.refreshToken,
            expiresAt: decoded.expires_in.map { Date().timeIntervalSince1970 * 1000 + $0 * 1000 } ?? grant.expiresAt,
            userId: decoded.user?.id ?? grant.userId,
            userName: (trimmedName?.isEmpty == false ? trimmedName! : grant.userName),
            scopes: scopes
        )
        RouteBibleKeychain.save(next)
        return next
    }

    static func revokeGrant(_ grant: RouteBibleGrant) async {
        guard let url = URL(string: "\(grant.origin)/api/me/grants/self") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "DELETE"
        req.setValue("Bearer \(grant.accessToken)", forHTTPHeaderField: "Authorization")
        _ = try? await URLSession.shared.data(for: req)
    }
}

// MARK: - Live Personal `.leaf` Durable Object Sync Client

struct AnyCodablePlaceholder: Decodable {
    init(from decoder: Decoder) throws {
        // Accept any JSON element without failing on unknown/nested shapes
        if let container = try? decoder.singleValueContainer() {
            _ = container.decodeNil()
        }
    }
}

struct ServerSnapshotPayload: Decodable {
    struct Library: Decodable {
        let id: String?
        let name: String?
    }
    struct Stats: Decodable {
        let marks: Int?
        let notes: Int?
        let xrefs: Int?
        let reads: Int?
    }
    let rev: Int?
    let seq: Int?
    let leafSource: String?
    let library: Library?
    let stats: Stats?
    let coldBackup: RouteBibleColdBackupStatus?
    let highlights: [AnyCodablePlaceholder]?
    let blocks: [AnyCodablePlaceholder]?
    let xrefs: [AnyCodablePlaceholder]?
    let reads: [AnyCodablePlaceholder]?

    func extractStats() -> RouteBibleLeafStats? {
        if let stats {
            return RouteBibleLeafStats(
                marks: stats.marks ?? 0,
                notes: stats.notes ?? 0,
                xrefs: stats.xrefs ?? 0,
                reads: stats.reads ?? 0
            )
        }
        if highlights != nil || blocks != nil || xrefs != nil || reads != nil {
            return RouteBibleLeafStats(
                marks: highlights?.count ?? 0,
                notes: blocks?.count ?? 0,
                xrefs: xrefs?.count ?? 0,
                reads: reads?.count ?? 0
            )
        }
        return nil
    }
}

struct WSMessageEnvelope: Decodable {
    let type: String?
    let opId: String?
    let rev: Int?
    let seq: Int?
    let originClientId: String?
    let snapshot: ServerSnapshotPayload?
    let error: String?
}

private struct HTTPSyncResponse: Decodable {
    let ok: Bool?
    let rev: Int?
    let snapshot: ServerSnapshotPayload?
    let error: String?
}

private struct BackupHistoryResponse: Decodable {
    let ok: Bool?
    let commits: [RouteBibleBackupCommit]?
    let error: String?
}

private struct BackupDiffResponse: Decodable {
    let ok: Bool?
    let sha: String?
    let diff: RouteBibleCompactDiff?
    let error: String?
}

/// Bridges `URLSessionWebSocketDelegate` callbacks cleanly back to `@MainActor`.
private final class WSDelegateBridge: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var onOpen: (@Sendable (URLSessionWebSocketTask, String?) -> Void)?
    var onClose: (@Sendable (URLSessionWebSocketTask, URLSessionWebSocketTask.CloseCode, Data?) -> Void)?
    var onComplete: (@Sendable (URLSessionTask, Error?) -> Void)?

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocol: String?
    ) {
        onOpen?(webSocketTask, `protocol`)
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        onClose?(webSocketTask, closeCode, reason)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        onComplete?(task, error)
    }
}

@MainActor
final class RouteBibleLiveSyncClient {
    var onEvent: ((RouteBibleEvent) -> Void)?

    private var grant: RouteBibleGrant?
    private let clientId = "ios-\(UUID().uuidString.prefix(8).lowercased())"
    private var baseSource: String?
    private var lastKnownRev: Int = 0
    private var wsSession: URLSession?
    private var wsDelegate: WSDelegateBridge?
    private var wsTask: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var keepaliveTask: Task<Void, Never>?
    private var snapshotFallbackTask: Task<Void, Never>?
    private var reconnectTask: Task<Void, Never>?
    private var identityTask: Task<Void, Never>?
    private var editCoalesceTask: Task<Void, Never>?
    private var syncStatus: RouteBibleSyncStatus = .disconnected
    private var pendingEdit: (source: String, forceUnion: Bool)?
    private var inFlightOpId: String?
    private var inFlightSince: Date?
    private var lastSendAt: Date = .distantPast
    private var opSeq: Int = 0
    private var backoffSec: TimeInterval = 1.0
    private var refreshing = false
    private var receivedInitialSnapshot = false

    private let editCoalesceNs: UInt64 = 350_000_000
    private let keepaliveIntervalNs: UInt64 = 25_000_000_000
    private let inFlightStaleSec: TimeInterval = 5.0

    func currentGrant() -> RouteBibleGrant? { grant }

    func connect(grant: RouteBibleGrant, initialBaseSource: String? = nil) {
        if let current = self.grant,
           current.userId == grant.userId,
           current.accessToken == grant.accessToken,
           let existing = wsTask,
           existing.state == .running {
            return
        }
        disconnect(emitEvent: false)
        self.grant = grant
        self.baseSource = initialBaseSource
        self.backoffSec = 1.0
        openSocket()
        refreshAccountIdentity(for: grant)
    }

    private func currentUserName(fallback: String) -> String {
        grant?.userName ?? fallback
    }

    private func emitStatus(_ status: RouteBibleSyncStatus, userId: String?, userName: String?) {
        syncStatus = status
        onEvent?(.status(status, userId: userId, userName: userName))
    }

    private struct AuthMePayload: Decodable {
        struct User: Decodable {
            let id: String?
            let name: String?
        }
        let user: User?
    }

    private func refreshAccountIdentity(for active: RouteBibleGrant) {
        identityTask?.cancel()
        identityTask = Task { @MainActor [weak self] in
            guard let url = URL(string: "\(active.origin)/auth/me?profile=1") else { return }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.cachePolicy = .reloadIgnoringLocalCacheData
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")

            guard let (data, response) = try? await URLSession.shared.data(for: req),
                  !Task.isCancelled,
                  let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let decoded = try? JSONDecoder().decode(AuthMePayload.self, from: data),
                  let rawName = decoded.user?.name else {
                return
            }
            let nextName = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !nextName.isEmpty,
                  let self,
                  let current = self.grant,
                  current.userId == active.userId,
                  current.userName != nextName else {
                return
            }
            let updated = RouteBibleGrant(
                origin: current.origin,
                accessToken: current.accessToken,
                refreshToken: current.refreshToken,
                expiresAt: current.expiresAt,
                userId: current.userId,
                userName: nextName,
                scopes: current.scopes
            )
            self.grant = updated
            RouteBibleKeychain.save(updated)
            let status: RouteBibleSyncStatus = self.syncStatus == .disconnected ? .connecting : self.syncStatus
            self.emitStatus(status, userId: updated.userId, userName: updated.userName)
        }
    }

    /// Verifies the WebSocket is genuinely alive after foregrounding / network changes,
    /// reopening immediately if dead or suspended by iOS, and pulling the latest snapshot.
    func ensureConnectedAndFresh() {
        guard let active = grant else { return }
        if let task = wsTask, task.state == .running {
            // Probe live socket with a ping; if the OS killed it while backgrounded, reopen immediately
            task.sendPing { [weak self] error in
                Task { @MainActor [weak self] in
                    guard let self, self.grant?.userId == active.userId else { return }
                    if error != nil {
                        self.teardownSocketOnly()
                        self.backoffSec = 1.0
                        self.openSocket()
                    } else {
                        await self.fetchSnapshot()
                    }
                }
            }
        } else {
            teardownSocketOnly()
            backoffSec = 1.0
            openSocket()
        }
    }

    private func teardownSocketOnly() {
        reconnectTask?.cancel()
        reconnectTask = nil
        receiveTask?.cancel()
        receiveTask = nil
        keepaliveTask?.cancel()
        keepaliveTask = nil
        snapshotFallbackTask?.cancel()
        snapshotFallbackTask = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
        wsSession?.invalidateAndCancel()
        wsSession = nil
        wsDelegate = nil
    }

    func disconnect(emitEvent: Bool = true) {
        let hadGrant = grant != nil
        grant = nil
        lastKnownRev = 0
        identityTask?.cancel()
        identityTask = nil
        editCoalesceTask?.cancel()
        editCoalesceTask = nil
        pendingEdit = nil
        inFlightOpId = nil
        inFlightSince = nil
        teardownSocketOnly()
        syncStatus = .disconnected
        if emitEvent && hadGrant {
            emitStatus(.disconnected, userId: nil, userName: nil)
        }
    }

    func signOut() async {
        let active = grant
        disconnect(emitEvent: true)
        RouteBibleKeychain.clear()
        if let active {
            await RouteBibleOAuthCoordinator.revokeGrant(active)
        }
    }

    private func wsURL(origin: String) -> URL? {
        guard var comps = URLComponents(string: "\(origin)/api/me/ws") else { return nil }
        comps.scheme = comps.scheme == "https" ? "wss" : "ws"
        comps.queryItems = [URLQueryItem(name: "clientId", value: clientId)]
        return comps.url
    }

    private func openSocket() {
        guard let active = grant, let url = wsURL(origin: active.origin) else { return }
        teardownSocketOnly()
        receivedInitialSnapshot = false
        emitStatus(.connecting, userId: active.userId, userName: currentUserName(fallback: active.userName))

        // Native iOS can send standard RFC 6750 Bearer auth directly (checked first by worker/auth/clients.ts)
        // plus clean `Sec-WebSocket-Protocol: interleaf-v1` (avoids token-in-subprotocol issues on CFNetwork).
        var req = URLRequest(url: url)
        req.timeoutInterval = 20
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")
        req.setValue("interleaf-v1", forHTTPHeaderField: "Sec-WebSocket-Protocol")

        let bridge = WSDelegateBridge()
        let config = URLSessionConfiguration.default
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config, delegate: bridge, delegateQueue: nil)
        let task = session.webSocketTask(with: req)
        // Default URLSessionWebSocketTask limit is 1MB; raise to 16MB for large personal `.leaf` snapshots
        task.maximumMessageSize = 16 * 1024 * 1024

        bridge.onOpen = { [weak self] openedTask, _ in
            Task { @MainActor [weak self] in
                guard let self, self.wsTask === openedTask else { return }
                self.backoffSec = 1.0
                self.emitStatus(.connected, userId: active.userId, userName: self.currentUserName(fallback: active.userName))
                self.clearInFlight(opId: nil)
                self.startKeepaliveLoop(task: openedTask, active: active)

                // Safety net: if initial snapshot frame wasn't pushed within 2s, pull via HTTP
                self.snapshotFallbackTask?.cancel()
                self.snapshotFallbackTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                    guard !Task.isCancelled, let self, self.wsTask === openedTask, !self.receivedInitialSnapshot else { return }
                    await self.fetchSnapshot()
                }
            }
        }

        bridge.onClose = { [weak self] closedTask, closeCode, _ in
            Task { @MainActor [weak self] in
                guard let self, self.wsTask === closedTask else { return }
                await self.handleSocketDrop(task: closedTask, active: active, closeCode: closeCode.rawValue)
            }
        }

        self.wsDelegate = bridge
        self.wsSession = session
        self.wsTask = task
        task.resume()

        receiveTask = Task { @MainActor [weak self] in
            await self?.runReceiveLoop(task: task, active: active)
        }
    }

    private func startKeepaliveLoop(task: URLSessionWebSocketTask, active: RouteBibleGrant) {
        keepaliveTask?.cancel()
        keepaliveTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: self?.keepaliveIntervalNs ?? 25_000_000_000)
                guard !Task.isCancelled, let self, self.wsTask === task else { return }
                // Application-level `"ping"` wakes the Hibernatable Durable Object and returns `{"type":"pong","rev":N}`
                do {
                    try await task.send(.string("ping"))
                } catch {
                    await self.handleSocketDrop(task: task, active: active, closeCode: task.closeCode.rawValue)
                    return
                }
            }
        }
    }

    private func runReceiveLoop(task: URLSessionWebSocketTask, active: RouteBibleGrant) async {
        while !Task.isCancelled && wsTask === task {
            do {
                let message = try await task.receive()
                guard wsTask === task else { return }
                let text: String?
                switch message {
                case .string(let s): text = s
                case .data(let d): text = String(data: d, encoding: .utf8)
                @unknown default: text = nil
                }
                if let text {
                    handleWSFrame(text, active: active)
                }
            } catch {
                guard wsTask === task else { return }
                await handleSocketDrop(task: task, active: active, closeCode: task.closeCode.rawValue)
                return
            }
        }
    }

    private func handleSocketDrop(task: URLSessionWebSocketTask, active: RouteBibleGrant, closeCode: Int) async {
        guard wsTask === task else { return }
        let httpStatus = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        teardownSocketOnly()
        clearInFlight(opId: nil)
        guard grant?.userId == active.userId else { return }

        if closeCode == 4001 || httpStatus == 401 {
            await tryRefreshOrDisconnect(expired: active)
            return
        }

        emitStatus(.reconnecting, userId: active.userId, userName: currentUserName(fallback: active.userName))
        let delay = backoffSec
        backoffSec = min(backoffSec * 2.0, 15.0)
        reconnectTask?.cancel()
        reconnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled, let self, self.grant?.userId == active.userId else { return }
            self.openSocket()
        }
    }

    nonisolated static func decodeWSFrame(_ text: String) -> WSMessageEnvelope? {
        guard let data = text.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(WSMessageEnvelope.self, from: data)
    }

    private func handleWSFrame(_ text: String, active: RouteBibleGrant) {
        guard let msg = Self.decodeWSFrame(text) else { return }
        switch msg.type {
        case "snapshot":
            guard let snap = msg.snapshot, let leaf = snap.leafSource else { return }
            receivedInitialSnapshot = true
            snapshotFallbackTask?.cancel()
            snapshotFallbackTask = nil
            baseSource = leaf
            backoffSec = 1.0
            let rev = msg.rev ?? snap.rev ?? snap.seq ?? 0
            lastKnownRev = max(lastKnownRev, rev)
            let uid = snap.library?.id ?? active.userId
            let uname = currentUserName(fallback: active.userName)
            emitStatus(.connected, userId: uid, userName: uname)
            onEvent?(.snapshot(
                rev: rev,
                source: leaf,
                userId: uid,
                userName: uname,
                stats: snap.extractStats(),
                coldBackup: snap.coldBackup
            ))

        case "sync_update":
            guard let snap = msg.snapshot, let leaf = snap.leafSource else { return }
            receivedInitialSnapshot = true
            baseSource = leaf
            let rev = msg.rev ?? snap.rev ?? snap.seq ?? 0
            lastKnownRev = max(lastKnownRev, rev)
            let isSelf = msg.originClientId == clientId
            onEvent?(.syncUpdate(
                rev: rev,
                source: leaf,
                userId: snap.library?.id ?? active.userId,
                userName: currentUserName(fallback: active.userName),
                isSelf: isSelf,
                stats: snap.extractStats(),
                coldBackup: snap.coldBackup
            ))
            if isSelf { clearInFlight(opId: msg.opId) }

        case "ack":
            guard let snap = msg.snapshot, let leaf = snap.leafSource else { return }
            baseSource = leaf
            let rev = msg.rev ?? snap.rev ?? snap.seq ?? 0
            lastKnownRev = max(lastKnownRev, rev)
            onEvent?(.syncUpdate(
                rev: rev,
                source: leaf,
                userId: snap.library?.id ?? active.userId,
                userName: currentUserName(fallback: active.userName),
                isSelf: true,
                stats: snap.extractStats(),
                coldBackup: snap.coldBackup
            ))
            clearInFlight(opId: msg.opId)

        case "poke":
            clearInFlight(opId: msg.opId)
            Task { @MainActor [weak self] in
                await self?.fetchSnapshot()
            }

        case "pong":
            let serverRev = msg.rev ?? msg.seq ?? 0
            if serverRev > lastKnownRev {
                Task { @MainActor [weak self] in
                    await self?.fetchSnapshot()
                }
            }

        case "error":
            clearInFlight(opId: msg.opId)
            onEvent?(.error(msg.error ?? "route.bible sync error."))

        default:
            break
        }
    }

    private func tryRefreshOrDisconnect(expired: RouteBibleGrant) async {
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        if let refreshed = await RouteBibleOAuthCoordinator.refreshGrant(expired),
           grant?.userId == expired.userId {
            grant = refreshed
            backoffSec = 1.0
            openSocket()
            return
        }
        RouteBibleKeychain.clear()
        disconnect(emitEvent: true)
        onEvent?(.error("route.bible session expired. Sign in again to resume live sync."))
    }

    func fetchSnapshot() async {
        guard let active = grant, let url = URL(string: "\(active.origin)/api/me/snapshot") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return
        }
        if http.statusCode == 401 {
            await tryRefreshOrDisconnect(expired: active)
            return
        }
        guard (200..<300).contains(http.statusCode),
              let snap = try? JSONDecoder().decode(ServerSnapshotPayload.self, from: data),
              let leaf = snap.leafSource else {
            return
        }
        receivedInitialSnapshot = true
        baseSource = leaf
        let rev = snap.rev ?? snap.seq ?? 0
        lastKnownRev = max(lastKnownRev, rev)
        onEvent?(.syncUpdate(
            rev: rev,
            source: leaf,
            userId: snap.library?.id ?? active.userId,
            userName: currentUserName(fallback: active.userName),
            isSelf: false,
            stats: snap.extractStats(),
            coldBackup: snap.coldBackup
        ))
    }

    func fetchColdBackupHistory(limit: Int = 25, retriedAuth: Bool = false) async -> [RouteBibleBackupCommit]? {
        guard let active = grant,
              let url = URL(string: "\(active.origin)/api/me/backup/github/history?limit=\(limit)") else {
            return nil
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return nil
        }
        if http.statusCode == 401 && !retriedAuth {
            await tryRefreshOrDisconnect(expired: active)
            return await fetchColdBackupHistory(limit: limit, retriedAuth: true)
        }
        guard (200..<300).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(BackupHistoryResponse.self, from: data),
              decoded.ok == true else {
            return nil
        }
        return decoded.commits ?? []
    }

    func fetchColdBackupCommitDiff(sha: String, parentSha: String?, retriedAuth: Bool = false) async -> RouteBibleCompactDiff? {
        guard let active = grant,
              var comps = URLComponents(string: "\(active.origin)/api/me/backup/github/diff") else {
            return nil
        }
        var items = [URLQueryItem(name: "sha", value: sha)]
        if let parentSha, !parentSha.isEmpty {
            items.append(URLQueryItem(name: "parent", value: parentSha))
        }
        comps.queryItems = items
        guard let url = comps.url else { return nil }

        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")

        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return nil
        }
        if http.statusCode == 401 && !retriedAuth {
            await tryRefreshOrDisconnect(expired: active)
            return await fetchColdBackupCommitDiff(sha: sha, parentSha: parentSha, retriedAuth: true)
        }
        guard (200..<300).contains(http.statusCode),
              let decoded = try? JSONDecoder().decode(BackupDiffResponse.self, from: data),
              decoded.ok == true else {
            return nil
        }
        return decoded.diff
    }

    private func hasActiveInFlight() -> Bool {
        guard inFlightOpId != nil else { return false }
        if let since = inFlightSince, Date().timeIntervalSince(since) >= inFlightStaleSec {
            inFlightOpId = nil
            inFlightSince = nil
            return false
        }
        return true
    }

    private func clearInFlight(opId: String?) {
        if let opId, let current = inFlightOpId, current != opId { return }
        inFlightOpId = nil
        inFlightSince = nil
        if pendingEdit != nil && editCoalesceTask == nil {
            flushPendingEdit()
        }
    }

    private static func normalized(_ s: String) -> String {
        s.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    func sendEdit(_ source: String, forceUnion: Bool = false) {
        guard grant != nil else { return }
        if forceUnion {
            editCoalesceTask?.cancel()
            editCoalesceTask = nil
            pendingEdit = nil
            dispatchEdit(source: source, forceUnion: true)
            return
        }

        let inFlight = hasActiveInFlight()
        if !inFlight, pendingEdit == nil, let base = baseSource, Self.normalized(source) == Self.normalized(base) {
            return
        }

        let now = Date()
        if !inFlight, editCoalesceTask == nil, now.timeIntervalSince(lastSendAt) >= 0.35 {
            dispatchEdit(source: source, forceUnion: false)
            return
        }

        let carryUnion = pendingEdit?.forceUnion ?? false
        pendingEdit = (source, carryUnion)
        editCoalesceTask?.cancel()
        editCoalesceTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: self?.editCoalesceNs ?? 350_000_000)
            guard !Task.isCancelled, let self else { return }
            self.editCoalesceTask = nil
            self.flushPendingEdit()
        }
    }

    func flushPendingEdit() {
        guard grant != nil, let next = pendingEdit else { return }
        if hasActiveInFlight() {
            if editCoalesceTask == nil {
                editCoalesceTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: self?.editCoalesceNs ?? 350_000_000)
                    guard !Task.isCancelled, let self else { return }
                    self.editCoalesceTask = nil
                    self.flushPendingEdit()
                }
            }
            return
        }
        editCoalesceTask?.cancel()
        editCoalesceTask = nil
        pendingEdit = nil
        dispatchEdit(source: next.source, forceUnion: next.forceUnion)
    }

    private func dispatchEdit(source: String, forceUnion: Bool) {
        guard let active = grant else { return }
        if !forceUnion, let base = baseSource,
           (Self.normalized(source) == Self.normalized(base) || !InterleafFFI.hasSemanticLeafChanges(before: base, after: source)) {
            return
        }
        let now = Date()
        opSeq += 1
        let opId = "\(clientId)-\(Int(now.timeIntervalSince1970 * 1000))-\(opSeq)"
        let baseToSend: String? = forceUnion ? nil : baseSource

        lastSendAt = now
        inFlightOpId = opId
        inFlightSince = now

        var frameObj: [String: Any] = [
            "type": "sync",
            "opId": opId,
            "source": source,
        ]
        if let baseToSend { frameObj["baseSource"] = baseToSend } else { frameObj["baseSource"] = NSNull() }

        if let ws = wsTask,
           ws.state == .running,
           let frameData = try? JSONSerialization.data(withJSONObject: frameObj),
           let frameStr = String(data: frameData, encoding: .utf8),
           frameStr.count <= RouteBibleConfig.wsMaxEditChars {
            ws.send(.string(frameStr)) { [weak self] error in
                if error != nil {
                    Task { @MainActor [weak self] in
                        await self?.sendViaHTTP(active: active, opId: opId, source: source, baseSource: baseToSend, forceUnion: forceUnion)
                    }
                }
            }
            return
        }

        Task { @MainActor [weak self] in
            await self?.sendViaHTTP(active: active, opId: opId, source: source, baseSource: baseToSend, forceUnion: forceUnion)
        }
    }

    func listLiveShares() async -> (ok: Bool, shares: [RouteBibleLiveShare], error: String?) {
        guard let active = grant ?? RouteBibleKeychain.load(),
              let url = URL(string: "\(active.origin)/api/me/live-shares") else {
            return (false, [], "Sign in to manage Live links.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return (false, [], "Network error loading Live links.")
        }
        struct ListResp: Decodable {
            let shares: [RouteBibleLiveShare]?
            let error: String?
        }
        let decoded = try? JSONDecoder().decode(ListResp.self, from: data)
        guard (200..<300).contains(http.statusCode) else {
            return (false, [], decoded?.error ?? "Could not load Live links (\(http.statusCode)).")
        }
        return (true, decoded?.shares ?? [], nil)
    }

    func createLiveShare(
        scopeKind: String,
        scopeRef: String,
        title: String
    ) async -> (ok: Bool, share: RouteBibleLiveShare?, error: String?) {
        guard let active = grant ?? RouteBibleKeychain.load(),
              let url = URL(string: "\(active.origin)/api/me/live-shares") else {
            return (false, nil, "Sign in to create a Live link.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")
        let payload: [String: String] = [
            "scopeKind": scopeKind,
            "scopeRef": scopeRef,
            "title": title,
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return (false, nil, "Network error creating Live link.")
        }
        struct CreateResp: Decodable {
            let share: RouteBibleLiveShare?
            let error: String?
        }
        let decoded = try? JSONDecoder().decode(CreateResp.self, from: data)
        guard (200..<300).contains(http.statusCode), let share = decoded?.share else {
            return (false, nil, decoded?.error ?? "Could not create Live link (\(http.statusCode)).")
        }
        return (true, share, nil)
    }

    func revokeLiveShare(id: String) async -> (ok: Bool, error: String?) {
        guard let active = grant ?? RouteBibleKeychain.load(),
              let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "\(active.origin)/api/me/live-shares/\(encoded)") else {
            return (false, "Sign in to revoke Live links.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = "DELETE"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return (false, "Network error revoking Live link.")
        }
        if (200..<300).contains(http.statusCode) {
            return (true, nil)
        }
        struct ErrResp: Decodable { let error: String? }
        let decoded = try? JSONDecoder().decode(ErrResp.self, from: data)
        return (false, decoded?.error ?? "Could not revoke Live link (\(http.statusCode)).")
    }

    func manageEmailIngest(method: String) async -> (ok: Bool, status: RouteBibleEmailIngestStatus?, error: String?) {
        guard let active = grant ?? RouteBibleKeychain.load(),
              let url = URL(string: "\(active.origin)/api/me/email-ingest") else {
            return (false, nil, "Sign in to manage Email-to-.leaf.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return (false, nil, "Network error loading Email-to-.leaf.")
        }
        struct EmailResp: Decodable {
            let enabled: Bool?
            let emailRoutingConfigured: Bool?
            let address: String?
            let recent: [RouteBibleEmailIngestEvent]?
            let error: String?
        }
        let decoded = try? JSONDecoder().decode(EmailResp.self, from: data)
        guard (200..<300).contains(http.statusCode) else {
            return (false, nil, decoded?.error ?? "Email-to-.leaf request failed (\(http.statusCode)).")
        }
        let status = RouteBibleEmailIngestStatus(
            enabled: decoded?.enabled ?? false,
            configured: decoded?.emailRoutingConfigured ?? false,
            address: decoded?.address,
            recent: decoded?.recent ?? []
        )
        return (true, status, nil)
    }

    private func sendViaHTTP(
        active: RouteBibleGrant,
        opId: String,
        source: String,
        baseSource: String?,
        forceUnion: Bool
    ) async {
        defer { clearInFlight(opId: opId) }
        guard let url = URL(string: "\(active.origin)/api/me/sync") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(active.accessToken)", forHTTPHeaderField: "Authorization")

        var bodyObj: [String: Any] = [
            "opId": opId,
            "source": source,
            "clientId": clientId,
        ]
        if let baseSource { bodyObj["baseSource"] = baseSource } else { bodyObj["baseSource"] = NSNull() }
        guard let body = try? JSONSerialization.data(withJSONObject: bodyObj) else { return }
        req.httpBody = body

        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else {
            return
        }
        if http.statusCode == 401 {
            await tryRefreshOrDisconnect(expired: active)
            return
        }
        let decoded = try? JSONDecoder().decode(HTTPSyncResponse.self, from: data)
        if decoded?.ok == true, let snap = decoded?.snapshot, let leaf = snap.leafSource {
            self.baseSource = leaf
            onEvent?(.syncUpdate(
                rev: decoded?.rev ?? snap.rev ?? 0,
                source: leaf,
                userId: snap.library?.id ?? active.userId,
                userName: currentUserName(fallback: active.userName),
                isSelf: !forceUnion,
                stats: snap.extractStats(),
                coldBackup: snap.coldBackup
            ))
        } else if let err = decoded?.error {
            onEvent?(.error(err))
        } else if !(200..<300).contains(http.statusCode) {
            onEvent?(.error("route.bible sync failed (\(http.statusCode))."))
        }
    }
}
