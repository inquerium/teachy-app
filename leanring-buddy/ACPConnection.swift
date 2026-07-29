//
//  ACPConnection.swift
//  JSON-RPC 2.0 over an ACP adapter's stdio, newline-delimited.
//
//  Transport only — it knows nothing about sessions or prompts. ACPBrain layers
//  the protocol semantics on top.
//
//  Traffic is bidirectional in a way plain request/response plumbing isn't: the
//  agent sends us notifications (streaming text) *and* requests we must answer
//  (permission prompts). Leaving a permission request unanswered hangs the turn
//  forever, so `onIncomingRequest` is not optional in practice.
//

import Foundation

enum ACPError: LocalizedError {
    case adapterNotInstalled(runtimeLabel: String, adapterCommand: String)
    case vendorCLINotInstalled(runtimeLabel: String, vendorCommand: String)
    case spawnFailed(String)
    case authenticationRequired(runtimeLabel: String)
    case agentError(code: Int, message: String)
    case protocolViolation(String)
    case connectionClosed(String)
    case timedOut(String)

    var errorDescription: String? {
        switch self {
        case let .adapterNotInstalled(runtimeLabel, adapterCommand):
            return "\(runtimeLabel)'s ACP adapter (\(adapterCommand)) isn't installed."
        case let .vendorCLINotInstalled(runtimeLabel, vendorCommand):
            return "The \(runtimeLabel) CLI (\(vendorCommand)) isn't installed."
        case let .spawnFailed(detail):
            return "Couldn't start the ACP adapter: \(detail)"
        case let .authenticationRequired(runtimeLabel):
            return "Not signed in to \(runtimeLabel). Sign in and try again."
        case let .agentError(code, message):
            return "Agent error \(code): \(message)"
        case let .protocolViolation(detail):
            return "Unexpected ACP response: \(detail)"
        case let .connectionClosed(detail):
            return "The ACP adapter stopped: \(detail)"
        case let .timedOut(detail):
            return "Timed out waiting for \(detail)."
        }
    }
}

final class ACPConnection {
    private let process = Process()
    private let standardInputPipe = Pipe()
    private let standardOutputPipe = Pipe()
    private let standardErrorPipe = Pipe()

    private let lock = NSLock()
    private var nextRequestID = 1
    private var pendingRequests: [Int: CheckedContinuation<[String: Any], Error>] = [:]
    private var incomingBuffer = Data()
    private var hasFinished = false
    /// Kept so a crash can be reported with the adapter's own last words rather
    /// than a bare exit code.
    private var recentStandardError: [String] = []

    /// Fired for every notification (no `id`), e.g. `session/update`.
    var onNotification: (([String: Any]) -> Void)?
    /// Fired for agent → client requests that need an answer, e.g. `session/request_permission`.
    var onIncomingRequest: ((_ requestID: Any, _ method: String, _ params: [String: Any]) -> Void)?

    var isRunning: Bool { process.isRunning }

    // MARK: - Lifecycle

    init(
        executableURL: URL,
        arguments: [String],
        environment: [String: String],
        currentDirectoryURL: URL
    ) throws {
        process.executableURL = executableURL
        process.arguments = arguments
        process.environment = environment
        process.currentDirectoryURL = currentDirectoryURL
        process.standardInput = standardInputPipe
        process.standardOutput = standardOutputPipe
        process.standardError = standardErrorPipe

        standardOutputPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard !chunk.isEmpty else { return }
            self?.ingest(chunk)
        }

        standardErrorPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            guard !chunk.isEmpty, let self else { return }
            let text = String(data: chunk, encoding: .utf8) ?? ""
            self.lock.lock()
            self.recentStandardError.append(text)
            if self.recentStandardError.count > 20 { self.recentStandardError.removeFirst() }
            self.lock.unlock()
        }

        process.terminationHandler = { [weak self] finished in
            self?.finish(reason: "adapter exited with status \(finished.terminationStatus)")
        }

        do {
            try process.run()
        } catch {
            throw ACPError.spawnFailed("\(error)")
        }
    }

    deinit {
        terminate()
    }

    func terminate() {
        standardOutputPipe.fileHandleForReading.readabilityHandler = nil
        standardErrorPipe.fileHandleForReading.readabilityHandler = nil
        if process.isRunning {
            process.terminate()
        }
        finish(reason: "connection closed by Teachy")
    }

    /// Fails every in-flight request exactly once. Without this an adapter crash
    /// leaves callers awaiting a continuation that will never resume.
    private func finish(reason: String) {
        lock.lock()
        guard !hasFinished else { lock.unlock(); return }
        hasFinished = true
        let orphaned = pendingRequests
        pendingRequests.removeAll()
        let stderrTail = recentStandardError.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        lock.unlock()

        guard !orphaned.isEmpty else { return }
        let detail = stderrTail.isEmpty ? reason : "\(reason) — \(stderrTail.suffix(400))"
        for (_, continuation) in orphaned {
            continuation.resume(throwing: ACPError.connectionClosed(detail))
        }
    }

    // MARK: - Reading

    private func ingest(_ chunk: Data) {
        lock.lock()
        incomingBuffer.append(chunk)
        var completeLines: [Data] = []
        while let newlineIndex = incomingBuffer.firstIndex(of: UInt8(ascii: "\n")) {
            let line = incomingBuffer[incomingBuffer.startIndex..<newlineIndex]
            incomingBuffer.removeSubrange(incomingBuffer.startIndex...newlineIndex)
            if !line.isEmpty { completeLines.append(Data(line)) }
        }
        lock.unlock()

        for line in completeLines {
            handle(line: line)
        }
    }

    private func handle(line: Data) {
        guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
            // Adapters occasionally print non-JSON diagnostics to stdout. Skipping is
            // correct — treating it as a protocol error would kill working sessions.
            return
        }

        let method = message["method"] as? String
        let identifier = message["id"]

        // Agent → client request: has both a method and an id, and we owe a reply.
        if let method, let identifier, !(identifier is NSNull) {
            let params = message["params"] as? [String: Any] ?? [:]
            onIncomingRequest?(identifier, method, params)
            return
        }

        // Notification: method, no id.
        if method != nil {
            onNotification?(message)
            return
        }

        // Response to something we sent.
        guard let responseID = message["id"] as? Int else { return }
        lock.lock()
        let continuation = pendingRequests.removeValue(forKey: responseID)
        lock.unlock()
        guard let continuation else { return }

        if let errorObject = message["error"] as? [String: Any] {
            let code = errorObject["code"] as? Int ?? -1
            let errorMessage = errorObject["message"] as? String ?? "unknown error"
            continuation.resume(throwing: ACPError.agentError(code: code, message: errorMessage))
            return
        }
        continuation.resume(returning: message["result"] as? [String: Any] ?? [:])
    }

    // MARK: - Writing

    private func reserveRequestID() throws -> Int {
        lock.lock()
        defer { lock.unlock() }
        guard !hasFinished else {
            throw ACPError.connectionClosed("adapter is no longer running")
        }
        let requestID = nextRequestID
        nextRequestID += 1
        return requestID
    }

    /// Sends a request and awaits its response.
    ///
    /// `timeout` is generous by default because `session/prompt` covers a whole
    /// model turn — a reasoning model working through a screenshot routinely runs
    /// past a minute.
    func send(
        method: String,
        params: [String: Any],
        timeout: TimeInterval = 180
    ) async throws -> [String: Any] {
        // Taken in a synchronous helper on purpose: NSLock across an async boundary
        // is a warning in Swift 5 and an error in Swift 6.
        let requestID = try reserveRequestID()

        let payload: [String: Any] = [
            "jsonrpc": "2.0",
            "id": requestID,
            "method": method,
            "params": params,
        ]

        return try await withCheckedThrowingContinuation { continuation in
            lock.lock()
            if hasFinished {
                lock.unlock()
                continuation.resume(throwing: ACPError.connectionClosed("adapter is no longer running"))
                return
            }
            pendingRequests[requestID] = continuation
            lock.unlock()

            let watchdog = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.lock.lock()
                let pending = self.pendingRequests.removeValue(forKey: requestID)
                self.lock.unlock()
                pending?.resume(throwing: ACPError.timedOut(method))
            }
            DispatchQueue.global(qos: .userInitiated)
                .asyncAfter(deadline: .now() + timeout, execute: watchdog)

            do {
                try writeFrame(payload)
            } catch {
                watchdog.cancel()
                lock.lock()
                let pending = pendingRequests.removeValue(forKey: requestID)
                lock.unlock()
                pending?.resume(throwing: error)
            }
        }
    }

    /// Answers an agent → client request. Fire-and-forget: failing to reply hangs
    /// the agent's turn, but there is nothing useful to do if the write itself fails.
    func respond(to requestID: Any, result: [String: Any]) {
        try? writeFrame(["jsonrpc": "2.0", "id": requestID, "result": result])
    }

    func respond(to requestID: Any, errorCode: Int, message: String) {
        try? writeFrame([
            "jsonrpc": "2.0",
            "id": requestID,
            "error": ["code": errorCode, "message": message],
        ])
    }

    func notify(method: String, params: [String: Any]) {
        try? writeFrame(["jsonrpc": "2.0", "method": method, "params": params])
    }

    private func writeFrame(_ payload: [String: Any]) throws {
        guard process.isRunning else {
            throw ACPError.connectionClosed("adapter is no longer running")
        }
        var data = try JSONSerialization.data(withJSONObject: payload)
        data.append(UInt8(ascii: "\n"))
        do {
            // The throwing variant matters: the plain `write(_:)` raises SIGPIPE and
            // takes the whole app down when the adapter has already exited.
            try standardInputPipe.fileHandleForWriting.write(contentsOf: data)
        } catch {
            throw ACPError.connectionClosed("write failed: \(error)")
        }
    }
}
