//
//  ACPBrainStore.swift
//  What the learner chose, and whether that choice currently works.
//
//  Nothing secret lives here — that's the point of the whole feature. The
//  subscription session stays in the vendor CLI's own credential store, so
//  Teachy never sees, copies, or persists a token. All we keep is "which
//  runtime" and "on or off".
//

import Foundation

enum ACPBrainStore {
    private static let isEnabledKey = "teachy_acp_brain_enabled"
    private static let runtimeIDKey = "teachy_acp_runtime_id"
    private static let allowToolsKey = "teachy_acp_allow_tools"

    /// Whether Teachy routes model calls through a borrowed subscription instead
    /// of OpenRouter.
    static var isEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: isEnabledKey) }
        set { UserDefaults.standard.set(newValue, forKey: isEnabledKey) }
    }

    static var selectedRuntimeID: String {
        get { UserDefaults.standard.string(forKey: runtimeIDKey) ?? ACPRuntime.claude.id }
        set { UserDefaults.standard.set(newValue, forKey: runtimeIDKey) }
    }

    static var selectedRuntime: ACPRuntime {
        ACPRuntime.runtime(forID: selectedRuntimeID)
    }

    /// Off by default, and it should stay off for almost everyone.
    ///
    /// These adapters front real coding agents that can edit files and run shell
    /// commands. Teachy wants prose from a tutor, so the default posture is: no
    /// filesystem capability advertised, most restrictive session mode, every
    /// permission request rejected, working directory pointed at an empty folder.
    /// Turning this on relaxes all of that on a learner's own machine.
    static var allowsAgentTools: Bool {
        get { UserDefaults.standard.bool(forKey: allowToolsKey) }
        set { UserDefaults.standard.set(newValue, forKey: allowToolsKey) }
    }

    /// True only when the feature is on *and* a runtime is picked. Callers use this
    /// to decide routing; it deliberately does not probe the network or the CLI,
    /// because it's read on every model call.
    static var isActive: Bool { isEnabled }

    /// Empty directory handed to the adapter as its working directory. An ACP agent
    /// treats cwd as its workspace, so pointing it at a folder with nothing in it
    /// means a stray file-read tool call finds nothing worth reading.
    static var scratchWorkspaceURL: URL {
        let appSupport = FileManager.default
            .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let url = appSupport
            .appendingPathComponent("Teachy", isDirectory: true)
            .appendingPathComponent("ACPScratch", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

// MARK: - Status

enum ACPRuntimeAvailability: Equatable {
    /// Adapter present, vendor CLI present, session logged in.
    case ready
    /// Everything installed, but the learner needs to sign in.
    case loggedOut
    /// Vendor CLI is there; the ACP adapter isn't. One `npm install -g` away.
    case adapterMissing
    /// Vendor CLI missing — nothing to borrow a session from yet.
    case vendorMissing
    case unknown
}

struct ACPRuntimeStatus {
    let runtime: ACPRuntime
    let adapterPath: String?
    let vendorPath: String?
    let availability: ACPRuntimeAvailability

    var isUsable: Bool { availability == .ready }

    /// One line, written for a learner rather than a developer.
    var summary: String {
        switch availability {
        case .ready:
            return "Signed in — Teachy is using your \(runtime.subscriptionName)"
        case .loggedOut:
            return "Installed, but not signed in to \(runtime.label) yet"
        case .adapterMissing:
            return "\(runtime.label) is installed — Teachy needs its ACP adapter too"
        case .vendorMissing:
            return "\(runtime.label) isn't installed on this Mac"
        case .unknown:
            return "Checking \(runtime.label)…"
        }
    }
}

enum ACPStatusProbe {
    /// Inspects one runtime: is the adapter there, is the vendor CLI there, is it
    /// signed in. Blocking — call it off the main thread.
    static func probe(_ runtime: ACPRuntime) -> ACPRuntimeStatus {
        let adapterPath = ACPExecutableLocator.locate(runtime.adapterCommand)
        let vendorPath = ACPExecutableLocator.locate(runtime.vendorCommand)

        guard let vendorPath else {
            return ACPRuntimeStatus(
                runtime: runtime,
                adapterPath: adapterPath,
                vendorPath: nil,
                availability: .vendorMissing
            )
        }
        guard adapterPath != nil else {
            return ACPRuntimeStatus(
                runtime: runtime,
                adapterPath: nil,
                vendorPath: vendorPath,
                availability: .adapterMissing
            )
        }

        let isLoggedIn = probeAuthentication(runtime, vendorPath: vendorPath)
        return ACPRuntimeStatus(
            runtime: runtime,
            adapterPath: adapterPath,
            vendorPath: vendorPath,
            availability: isLoggedIn ? .ready : .loggedOut
        )
    }

    static func probeAll() -> [ACPRuntimeStatus] {
        ACPRuntime.all.map(probe)
    }

    private static func probeAuthentication(_ runtime: ACPRuntime, vendorPath: String) -> Bool {
        switch runtime.authProbe {
        case .assumeReady:
            return true

        case let .jsonBool(arguments, key):
            let result = ACPShell.run(
                executableURL: URL(fileURLWithPath: vendorPath),
                arguments: arguments,
                environment: ACPExecutableLocator.adapterEnvironment(),
                timeout: 12
            )
            // Deliberately not branching on exit status: `claude auth status` exits 0
            // whether or not a session exists, so status-code logic reports every
            // logged-out user as signed in. The JSON body is the only real signal.
            guard let data = result.trimmedOutput.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let loggedIn = json[key] as? Bool
            else {
                return false
            }
            return loggedIn

        case let .stdoutMarker(arguments, loggedOutMarker):
            let result = ACPShell.run(
                executableURL: URL(fileURLWithPath: vendorPath),
                arguments: arguments,
                environment: ACPExecutableLocator.adapterEnvironment(),
                timeout: 12
            )
            guard result.succeeded else { return false }
            let combined = (result.standardOutput + result.standardError).lowercased()
            return !combined.contains(loggedOutMarker.lowercased())
        }
    }
}
