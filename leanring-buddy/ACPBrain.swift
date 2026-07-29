//
//  ACPBrain.swift
//  Teachy's tutor brain, borrowed from a subscription the learner already pays for.
//
//  Shape of the thing: one long-lived adapter process, one fresh ACP session per
//  request. The process is expensive to start (node boot plus vendor CLI init) and
//  cheap to keep; sessions are the opposite. Per-session-per-request also preserves
//  the semantics the rest of Teachy already assumes — `ClaudeAPI` passes the whole
//  conversation on every call, so a reused stateful session would see history twice.
//
//  What this deliberately does NOT do: let the agent act. These adapters front real
//  coding agents with file and shell tools. Teachy wants tutoring prose, so the
//  session runs with no filesystem capability advertised, the most restrictive mode
//  the runtime offers, an empty working directory, and blanket rejection of every
//  permission request. `ACPBrainStore.allowsAgentTools` relaxes that and is off by
//  default.
//

import Foundation

/// Streamed pieces of one turn.
enum ACPStreamEvent {
    /// Text the learner should see.
    case text(String)
    /// Model reasoning. Surfaced separately so it never lands in the answer.
    case thought(String)
}

/// Routes `session/update` notifications, which arrive on a pipe queue, to whichever
/// call is currently awaiting that session.
private final class ACPStreamRouter {
    private let lock = NSLock()
    private var sinks: [String: (ACPStreamEvent) -> Void] = [:]

    func register(sessionID: String, sink: @escaping (ACPStreamEvent) -> Void) {
        lock.lock(); sinks[sessionID] = sink; lock.unlock()
    }

    func unregister(sessionID: String) {
        lock.lock(); sinks.removeValue(forKey: sessionID); lock.unlock()
    }

    func route(sessionID: String, event: ACPStreamEvent) {
        lock.lock(); let sink = sinks[sessionID]; lock.unlock()
        sink?(event)
    }
}

actor ACPBrain {
    static let shared = ACPBrain()

    private var connection: ACPConnection?
    private var connectedRuntimeID: String?
    private var agentPromptCapabilities: [String: Any] = [:]
    private let router = ACPStreamRouter()

    private init() {}

    /// Whether the connected agent accepts image content blocks. Both shipping
    /// adapters advertise `image: true`, but a custom harness might not, and sending
    /// images to an agent that can't read them wastes a whole turn.
    var supportsImages: Bool {
        agentPromptCapabilities["image"] as? Bool ?? false
    }

    // MARK: - Public entry point

    /// Runs one stateless turn and returns the agent's text.
    ///
    /// `onDelta` receives the full accumulated text each time more arrives, matching
    /// the callback contract `ClaudeAPI.analyzeImageStreaming` already exposes.
    func complete(
        systemPrompt: String,
        userPrompt: String,
        images: [(data: Data, label: String)] = [],
        conversationHistory: [(userPlaceholder: String, assistantResponse: String)] = [],
        onDelta: ((String) async -> Void)? = nil
    ) async throws -> String {
        let runtime = ACPBrainStore.selectedRuntime

        do {
            return try await runTurn(
                runtime: runtime,
                systemPrompt: systemPrompt,
                userPrompt: userPrompt,
                images: images,
                conversationHistory: conversationHistory,
                onDelta: onDelta
            )
        } catch let error as ACPError {
            // A dead adapter is the common failure — the vendor CLI updates itself out
            // from under us, or the machine slept. One clean respawn, then give up.
            guard case .connectionClosed = error else { throw error }
            print("⚠️ ACP: connection closed, respawning once")
            await teardown()
            return try await runTurn(
                runtime: runtime,
                systemPrompt: systemPrompt,
                userPrompt: userPrompt,
                images: images,
                conversationHistory: conversationHistory,
                onDelta: onDelta
            )
        }
    }

    private func runTurn(
        runtime: ACPRuntime,
        systemPrompt: String,
        userPrompt: String,
        images: [(data: Data, label: String)],
        conversationHistory: [(userPlaceholder: String, assistantResponse: String)],
        onDelta: ((String) async -> Void)?
    ) async throws -> String {
        let connection = try await ensureConnection(runtime: runtime)

        let sessionResult = try await connection.send(
            method: "session/new",
            params: [
                "cwd": ACPBrainStore.scratchWorkspaceURL.path,
                "mcpServers": [],
            ],
            timeout: 60
        )
        guard let sessionID = sessionResult["sessionId"] as? String else {
            throw ACPError.protocolViolation("session/new returned no sessionId")
        }
        defer { router.unregister(sessionID: sessionID) }

        await applyRestrictiveMode(
            connection: connection,
            runtime: runtime,
            sessionID: sessionID,
            sessionResult: sessionResult
        )

        // Accumulation happens on the pipe queue, so it needs its own lock rather
        // than actor isolation.
        let accumulator = ACPTextAccumulator()
        router.register(sessionID: sessionID) { event in
            guard case let .text(chunk) = event else { return }
            let full = accumulator.append(chunk)
            if let onDelta {
                Task { await onDelta(full) }
            }
        }

        let promptBlocks = buildPromptBlocks(
            systemPrompt: systemPrompt,
            userPrompt: userPrompt,
            images: images,
            conversationHistory: conversationHistory
        )

        do {
            let promptResult = try await connection.send(
                method: "session/prompt",
                params: ["sessionId": sessionID, "prompt": promptBlocks],
                timeout: 240
            )
            let stopReason = promptResult["stopReason"] as? String ?? "end_turn"
            let text = accumulator.current

            if text.isEmpty {
                if stopReason == "refusal" {
                    throw ACPError.agentError(code: -1, message: "\(runtime.label) declined to answer.")
                }
                throw ACPError.protocolViolation("agent returned no text (stopReason: \(stopReason))")
            }
            closeSession(connection: connection, sessionID: sessionID)
            return text
        } catch let error as ACPError {
            closeSession(connection: connection, sessionID: sessionID)
            throw mapAuthenticationError(error, runtime: runtime)
        }
    }

    /// The adapters report a missing subscription session as a JSON-RPC error at
    /// prompt time, not at initialize — verified as `-32000 "Authentication required"`
    /// against claude-agent-acp 0.63.0. Translating it here is what lets the UI offer
    /// a Sign In button instead of showing a raw protocol error.
    private func mapAuthenticationError(_ error: ACPError, runtime: ACPRuntime) -> ACPError {
        guard case let .agentError(_, message) = error else { return error }
        let normalized = message.lowercased()
        let looksLikeAuth = normalized.contains("authentication required")
            || normalized.contains("not logged in")
            || normalized.contains("unauthorized")
            || normalized.contains("please log in")
            || normalized.contains("sign in")
        return looksLikeAuth ? .authenticationRequired(runtimeLabel: runtime.label) : error
    }

    private func closeSession(connection: ACPConnection, sessionID: String) {
        // Best effort — adapters that don't implement it just error back, and the
        // session dies with the process anyway.
        connection.notify(method: "session/close", params: ["sessionId": sessionID])
    }

    /// Pins the session to the runtime's most locked-down mode when it offers one.
    private func applyRestrictiveMode(
        connection: ACPConnection,
        runtime: ACPRuntime,
        sessionID: String,
        sessionResult: [String: Any]
    ) async {
        guard !ACPBrainStore.allowsAgentTools,
              let desiredModeID = runtime.restrictiveModeID
        else { return }

        // Only set a mode the agent actually advertises; an unknown id is an error
        // on some adapters and silently ignored on others.
        let modes = sessionResult["modes"] as? [String: Any]
        let available = (modes?["availableModes"] as? [[String: Any]])?
            .compactMap { $0["id"] as? String } ?? []
        guard available.contains(desiredModeID) else { return }
        guard (modes?["currentModeId"] as? String) != desiredModeID else { return }

        _ = try? await connection.send(
            method: "session/set_mode",
            params: ["sessionId": sessionID, "modeId": desiredModeID],
            timeout: 20
        )
    }

    // MARK: - Prompt construction

    /// ACP has no system-prompt field, so the system prompt becomes the first text
    /// block. The no-tools line goes first and the caller's prompt last, so the
    /// caller's formatting instructions (several of Teachy's callers demand raw JSON)
    /// are the closest thing to the answer.
    private func buildPromptBlocks(
        systemPrompt: String,
        userPrompt: String,
        images: [(data: Data, label: String)],
        conversationHistory: [(userPlaceholder: String, assistantResponse: String)]
    ) -> [[String: Any]] {
        var blocks: [[String: Any]] = []

        var preamble = ""
        if !ACPBrainStore.allowsAgentTools {
            preamble += """
            Answer directly from what you are given. Do not call tools, read or write \
            files, or run commands — this session has no filesystem access and any \
            tool call will be rejected.

            """
        }
        if !systemPrompt.isEmpty {
            preamble += systemPrompt
        }
        if !preamble.isEmpty {
            blocks.append(["type": "text", "text": preamble])
        }

        if !conversationHistory.isEmpty {
            let transcript = conversationHistory
                .map { "User: \($0.userPlaceholder)\nAssistant: \($0.assistantResponse)" }
                .joined(separator: "\n\n")
            blocks.append([
                "type": "text",
                "text": "Earlier in this conversation:\n\n\(transcript)",
            ])
        }

        if supportsImages {
            for image in images {
                blocks.append([
                    "type": "image",
                    "mimeType": Self.detectImageMIMEType(image.data),
                    "data": image.data.base64EncodedString(),
                ])
                if !image.label.isEmpty {
                    blocks.append(["type": "text", "text": image.label])
                }
            }
        } else if !images.isEmpty {
            blocks.append([
                "type": "text",
                "text": "(A screenshot was attached, but this agent cannot read images.)",
            ])
        }

        blocks.append(["type": "text", "text": userPrompt])
        return blocks
    }

    /// Screen captures are JPEG; clipboard images are PNG. Declaring the wrong type
    /// gets the whole turn rejected, so sniff the magic bytes rather than guessing.
    static func detectImageMIMEType(_ data: Data) -> String {
        if data.count >= 4 {
            let header = [UInt8](data.prefix(4))
            if header == [0x89, 0x50, 0x4E, 0x47] { return "image/png" }
            if header[0] == 0xFF, header[1] == 0xD8 { return "image/jpeg" }
            if header == [0x47, 0x49, 0x46, 0x38] { return "image/gif" }
        }
        return "image/jpeg"
    }

    // MARK: - Connection management

    private func ensureConnection(runtime: ACPRuntime) async throws -> ACPConnection {
        if let connection, connection.isRunning, connectedRuntimeID == runtime.id {
            return connection
        }
        await teardown()

        guard let adapterPath = ACPExecutableLocator.locate(runtime.adapterCommand) else {
            // Distinguish the two "not installed" states — they have different fixes,
            // and telling someone to install the adapter when the CLI is missing sends
            // them down the wrong path.
            if ACPExecutableLocator.locate(runtime.vendorCommand) == nil {
                throw ACPError.vendorCLINotInstalled(
                    runtimeLabel: runtime.label,
                    vendorCommand: runtime.vendorCommand
                )
            }
            throw ACPError.adapterNotInstalled(
                runtimeLabel: runtime.label,
                adapterCommand: runtime.adapterCommand
            )
        }

        // A custom harness may need arguments and its own endpoint in the
        // environment; the built-ins supply neither.
        var environment = ACPExecutableLocator.adapterEnvironment()
        for (key, value) in runtime.adapterEnvironmentOverrides {
            environment[key] = value
        }

        let newConnection = try ACPConnection(
            executableURL: URL(fileURLWithPath: adapterPath),
            arguments: runtime.adapterArguments,
            environment: environment,
            currentDirectoryURL: ACPBrainStore.scratchWorkspaceURL
        )

        newConnection.onNotification = { [router] message in
            guard message["method"] as? String == "session/update",
                  let params = message["params"] as? [String: Any],
                  let sessionID = params["sessionId"] as? String,
                  let update = params["update"] as? [String: Any],
                  let kind = update["sessionUpdate"] as? String
            else { return }

            guard let content = update["content"] as? [String: Any],
                  let text = content["text"] as? String
            else { return }

            switch kind {
            case "agent_message_chunk":
                router.route(sessionID: sessionID, event: .text(text))
            case "agent_thought_chunk":
                router.route(sessionID: sessionID, event: .thought(text))
            default:
                // tool_call, plan, usage_update, available_commands_update — all
                // irrelevant to a tutoring turn.
                break
            }
        }

        newConnection.onIncomingRequest = { [weak newConnection] requestID, method, params in
            guard let newConnection else { return }
            Self.answerAgentRequest(
                connection: newConnection,
                requestID: requestID,
                method: method,
                params: params
            )
        }

        let initializeResult = try await newConnection.send(
            method: "initialize",
            params: [
                "protocolVersion": 1,
                "clientCapabilities": [
                    // Advertising no filesystem is the load-bearing half of the sandbox:
                    // a well-behaved agent won't even try once we say we can't.
                    "fs": ["readTextFile": false, "writeTextFile": false],
                    "terminal": false,
                ],
                "clientInfo": ["name": "Teachy", "version": Self.teachyVersion],
            ],
            timeout: 60
        )

        let capabilities = initializeResult["agentCapabilities"] as? [String: Any] ?? [:]
        agentPromptCapabilities = capabilities["promptCapabilities"] as? [String: Any] ?? [:]
        connection = newConnection
        connectedRuntimeID = runtime.id

        let agentName = (initializeResult["agentInfo"] as? [String: Any])?["name"] as? String ?? runtime.adapterCommand
        print("🔌 ACP: connected to \(agentName), images=\(supportsImages)")
        return newConnection
    }

    /// Answers agent → client requests. An unanswered request hangs the turn forever,
    /// so every branch must reply.
    private static func answerAgentRequest(
        connection: ACPConnection,
        requestID: Any,
        method: String,
        params: [String: Any]
    ) {
        switch method {
        case "session/request_permission":
            let options = params["options"] as? [[String: Any]] ?? []
            let wantedKinds = ACPBrainStore.allowsAgentTools
                ? ["allow_always", "allow_once"]
                : ["reject_always", "reject_once"]

            let chosen = wantedKinds
                .lazy
                .compactMap { kind in options.first { ($0["kind"] as? String) == kind } }
                .first

            guard let optionID = chosen?["optionId"] as? String else {
                // No option matched — cancelling is the honest answer and still
                // unblocks the agent.
                connection.respond(to: requestID, result: ["outcome": ["outcome": "cancelled"]])
                return
            }
            connection.respond(
                to: requestID,
                result: ["outcome": ["outcome": "selected", "optionId": optionID]]
            )

        case "fs/read_text_file", "fs/write_text_file":
            // We advertised fs: false. Anything asking anyway gets a refusal, not a hang.
            connection.respond(
                to: requestID,
                errorCode: -32601,
                message: "Teachy does not grant filesystem access to the tutor."
            )

        default:
            connection.respond(to: requestID, errorCode: -32601, message: "Method not supported by Teachy.")
        }
    }

    private static var teachyVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0"
    }

    /// Kills the adapter. Called on runtime switch, on respawn, and when the learner
    /// turns the feature off.
    func teardown() async {
        connection?.terminate()
        connection = nil
        connectedRuntimeID = nil
        agentPromptCapabilities = [:]
    }

    /// Full round trip against the live adapter — the only honest way to answer
    /// "does this work". Used by the settings pane's Test button.
    func verifyConnection() async throws -> String {
        try await complete(
            systemPrompt: "You are being health-checked by an application.",
            userPrompt: "Reply with exactly: OK",
            images: [],
            conversationHistory: [],
            onDelta: nil
        )
    }
}

/// Thread-safe text accumulation for one turn.
private final class ACPTextAccumulator {
    private let lock = NSLock()
    private var text = ""

    func append(_ chunk: String) -> String {
        lock.lock(); defer { lock.unlock() }
        text += chunk
        return text
    }

    var current: String {
        lock.lock(); defer { lock.unlock() }
        return text
    }
}
