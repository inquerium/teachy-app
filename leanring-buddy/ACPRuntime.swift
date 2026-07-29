//
//  ACPRuntime.swift
//  Catalog of Agent Client Protocol backends Teachy can borrow a brain from.
//
//  The point of this whole subsystem: a learner who already pays for Claude Pro
//  or ChatGPT Plus shouldn't also have to fund OpenRouter credits to use Teachy.
//  Both vendors ship a CLI that holds a logged-in subscription session, and both
//  have an ACP adapter that exposes that session over stdio JSON-RPC. Teachy
//  spawns the adapter and talks to the subscription the learner already has.
//
//  Verified against @agentclientprotocol/claude-agent-acp 0.63.0 and
//  @zed-industries/codex-acp 0.16.0: both answer `initialize` with
//  protocolVersion 1 and `promptCapabilities.image: true`, which is what makes
//  screen coaching possible over this transport at all.
//

import Foundation

/// How to ask a vendor CLI whether it currently holds a logged-in session.
///
/// The two CLIs disagree on format, and neither is reliable by exit code —
/// `claude auth status` exits 0 whether or not you are logged in, so anything
/// that branches on the status code reports "logged in" for logged-out users.
enum ACPAuthProbe: Equatable {
    /// Run the command, parse stdout as JSON, read a boolean at `key`.
    /// `claude auth status` → `{"loggedIn":false,"authMethod":"none",...}`
    case jsonBool(arguments: [String], key: String)
    /// Run the command and treat stdout as logged-out when it contains `loggedOutMarker`.
    /// `codex login status` → "Not logged in" / "Logged in using ChatGPT"
    case stdoutMarker(arguments: [String], loggedOutMarker: String)
    /// No way to ask. Used by custom harnesses: treat the runtime as usable once
    /// the command exists and let the first real turn surface any auth failure.
    /// Inventing a check here would only produce a confident wrong answer.
    case assumeReady
}

/// One borrowable backend: a vendor CLI holding the session, plus the ACP
/// adapter that speaks protocol on its behalf.
struct ACPRuntime: Identifiable, Equatable {
    let id: String
    /// Shown in the picker, e.g. "Claude".
    let label: String
    /// What the learner is actually spending, e.g. "Claude Pro or Max".
    let subscriptionName: String
    /// Executable that speaks ACP on stdio.
    let adapterCommand: String
    /// npm package providing `adapterCommand`.
    let adapterPackage: String
    /// Vendor CLI that owns the login session. May be absent while the adapter is present.
    let vendorCommand: String
    /// One-liner shown when the vendor CLI is missing entirely.
    let vendorInstallHint: String
    /// Shell command that starts an interactive login. Run in Terminal, never in-process —
    /// both vendors open a browser and expect a TTY.
    let loginCommandLine: String
    let authProbe: ACPAuthProbe
    /// The most locked-down session mode this runtime offers. Teachy wants a tutor,
    /// not a coding agent with a shell, so we pin to this and reject every
    /// permission request on top of it.
    let restrictiveModeID: String?
    let docsURL: String
    /// Arguments for the adapter. Built-ins need none; an internal company tool is
    /// commonly `company-cli acp` or `node /opt/agent/index.js --acp`.
    var adapterArguments: [String] = []
    /// Extra environment for the adapter — a private endpoint or profile name.
    var adapterEnvironmentOverrides: [String: String] = [:]

    static let claude = ACPRuntime(
        id: "claude",
        label: "Claude",
        subscriptionName: "Claude Pro or Max",
        adapterCommand: "claude-agent-acp",
        adapterPackage: "@agentclientprotocol/claude-agent-acp",
        vendorCommand: "claude",
        vendorInstallHint: "curl -fsSL https://claude.ai/install.sh | bash",
        loginCommandLine: "claude auth login",
        // Exits 0 in both states; the JSON body is the only trustworthy signal.
        authProbe: .jsonBool(arguments: ["auth", "status"], key: "loggedIn"),
        // Adapter offers auto / default / acceptEdits / plan / dontAsk. "plan" sounds
        // safer but changes the answer shape — it returns plans instead of tutoring.
        // "default" plus blanket permission rejection keeps the prose and drops the tools.
        restrictiveModeID: "default",
        docsURL: "https://code.claude.com/docs/en/getting-started"
    )

    static let codex = ACPRuntime(
        id: "codex",
        label: "Codex",
        subscriptionName: "ChatGPT Plus, Pro, or Business",
        adapterCommand: "codex-acp",
        adapterPackage: "@zed-industries/codex-acp",
        vendorCommand: "codex",
        vendorInstallHint: "brew install codex",
        loginCommandLine: "codex login",
        authProbe: .stdoutMarker(arguments: ["login", "status"], loggedOutMarker: "not logged in"),
        // Codex names its modes read-only / auto / full-access.
        restrictiveModeID: "read-only",
        docsURL: "https://developers.openai.com/codex/cli"
    )

    static let builtIn: [ACPRuntime] = [.claude, .codex]

    static func runtime(forID runtimeID: String) -> ACPRuntime {
        all.first(where: { $0.id == runtimeID }) ?? .claude
    }

    /// Built-ins plus any custom harnesses the learner dropped in. Read fresh each
    /// time so adding a harness file doesn't require relaunching Teachy.
    static var all: [ACPRuntime] {
        builtIn + ACPCustomHarnessLoader.loadCustomRuntimes()
    }
}

/// Loads user-authored harness JSON so a learner can point Teachy at an ACP agent
/// Teachy has never heard of. Same escape hatch Buzz exposes, same reasoning:
/// the adapter ecosystem moves faster than Teachy releases do.
///
/// Drop a file in `~/Library/Application Support/Teachy/ACPHarnesses/`:
/// ```json
/// { "id": "my-agent", "label": "My Agent", "command": "my-agent-acp" }
/// ```
enum ACPCustomHarnessLoader {
    static var harnessDirectoryURL: URL {
        let appSupport = FileManager.default
            .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return appSupport
            .appendingPathComponent("Teachy", isDirectory: true)
            .appendingPathComponent("ACPHarnesses", isDirectory: true)
    }

    static func loadCustomRuntimes() -> [ACPRuntime] {
        let fileManager = FileManager.default
        guard let entries = try? fileManager.contentsOfDirectory(
            at: harnessDirectoryURL,
            includingPropertiesForKeys: nil
        ) else {
            return []
        }

        return entries
            .filter { $0.pathExtension.lowercased() == "json" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .compactMap(parseHarness(at:))
    }

    private static func parseHarness(at fileURL: URL) -> ACPRuntime? {
        guard let data = try? Data(contentsOf: fileURL),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["id"] as? String, !id.isEmpty,
              let command = json["command"] as? String, !command.isEmpty
        else {
            print("⚠️ ACP: ignoring unparseable harness at \(fileURL.lastPathComponent)")
            return nil
        }

        guard id != ACPRuntime.claude.id, id != ACPRuntime.codex.id else {
            print("⚠️ ACP: harness \(fileURL.lastPathComponent) uses built-in id \"\(id)\" — ignored")
            return nil
        }

        let arguments = (json["args"] as? [Any])?.compactMap { $0 as? String } ?? []
        var environmentOverrides: [String: String] = [:]
        for (key, value) in json["env"] as? [String: Any] ?? [:] {
            if let stringValue = value as? String {
                environmentOverrides[key] = stringValue
            } else if let numberValue = value as? NSNumber {
                environmentOverrides[key] = numberValue.stringValue
            }
        }

        return ACPRuntime(
            id: id,
            label: json["label"] as? String ?? id,
            subscriptionName: json["subscription"] as? String ?? "your own account",
            adapterCommand: command,
            adapterPackage: json["package"] as? String ?? "",
            vendorCommand: json["vendorCommand"] as? String ?? command,
            vendorInstallHint: json["install_hint"] as? String ?? "",
            loginCommandLine: json["login_command"] as? String ?? "",
            authProbe: .assumeReady,
            restrictiveModeID: json["restrictive_mode"] as? String,
            docsURL: json["install_instructions_url"] as? String ?? "",
            adapterArguments: arguments,
            adapterEnvironmentOverrides: environmentOverrides
        )
    }
}
