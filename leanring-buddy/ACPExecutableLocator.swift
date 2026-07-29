//
//  ACPExecutableLocator.swift
//  Finds CLI tools from inside a GUI app, where PATH is nearly empty.
//
//  This file exists because of one specific failure. A .app launched from Finder
//  or the Dock does not inherit the shell's environment — it gets
//  PATH=/usr/bin:/bin:/usr/sbin:/sbin. On this very machine `claude` lives in
//  ~/.local/bin and `node` in /opt/homebrew/bin, so a naive `which claude` from
//  inside Teachy finds nothing and the whole feature reports "not installed" to
//  a learner who has it installed and working in their terminal.
//
//  So: probe the learner's real login shell once, cache the PATH it reports, and
//  hand that same PATH to every adapter we spawn (the ACP adapter itself shells
//  out to `node` and the vendor CLI, so it needs a real PATH too, not just us).
//

import Foundation

struct ACPCommandResult {
    let status: Int32
    let standardOutput: String
    let standardError: String
    let timedOut: Bool

    var succeeded: Bool { status == 0 && !timedOut }
    var trimmedOutput: String {
        standardOutput.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Blocking short-command runner. Everything here is called off the main thread.
enum ACPShell {
    /// Runs a command to completion, killing it at `timeout`.
    ///
    /// Both pipes are drained on background queues while the process runs. Reading
    /// them sequentially after `waitUntilExit()` deadlocks as soon as a command
    /// writes more than a pipe buffer (64 KB) — `npm install -g` blows past that.
    static func run(
        executableURL: URL,
        arguments: [String],
        environment: [String: String]? = nil,
        currentDirectoryURL: URL? = nil,
        timeout: TimeInterval = 15
    ) -> ACPCommandResult {
        let process = Process()
        process.executableURL = executableURL
        process.arguments = arguments
        process.environment = environment
        process.currentDirectoryURL = currentDirectoryURL

        let standardOutputPipe = Pipe()
        let standardErrorPipe = Pipe()
        process.standardOutput = standardOutputPipe
        process.standardError = standardErrorPipe
        process.standardInput = FileHandle.nullDevice

        let collectedLock = NSLock()
        var collectedOutput = Data()
        var collectedError = Data()

        standardOutputPipe.fileHandleForReading.readabilityHandler = { handle in
            let chunk = handle.availableData
            guard !chunk.isEmpty else { return }
            collectedLock.lock(); collectedOutput.append(chunk); collectedLock.unlock()
        }
        standardErrorPipe.fileHandleForReading.readabilityHandler = { handle in
            let chunk = handle.availableData
            guard !chunk.isEmpty else { return }
            collectedLock.lock(); collectedError.append(chunk); collectedLock.unlock()
        }

        do {
            try process.run()
        } catch {
            return ACPCommandResult(
                status: -1,
                standardOutput: "",
                standardError: "\(error)",
                timedOut: false
            )
        }

        // Watchdog. An interactive login shell can hang forever on a misbehaving
        // rc file, and a hung probe would freeze whatever called us.
        let didTimeOut = UnsafeMutablePointer<Bool>.allocate(capacity: 1)
        didTimeOut.initialize(to: false)
        defer { didTimeOut.deallocate() }

        let watchdog = DispatchWorkItem {
            if process.isRunning {
                didTimeOut.pointee = true
                process.terminate()
            }
        }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + timeout, execute: watchdog)

        process.waitUntilExit()
        watchdog.cancel()

        standardOutputPipe.fileHandleForReading.readabilityHandler = nil
        standardErrorPipe.fileHandleForReading.readabilityHandler = nil

        // Drain whatever landed between the last handler call and exit.
        let residualOutput = standardOutputPipe.fileHandleForReading.availableData
        let residualError = standardErrorPipe.fileHandleForReading.availableData

        collectedLock.lock()
        collectedOutput.append(residualOutput)
        collectedError.append(residualError)
        let finalOutput = collectedOutput
        let finalError = collectedError
        collectedLock.unlock()

        return ACPCommandResult(
            status: process.terminationStatus,
            standardOutput: String(data: finalOutput, encoding: .utf8) ?? "",
            standardError: String(data: finalError, encoding: .utf8) ?? "",
            timedOut: didTimeOut.pointee
        )
    }
}

enum ACPExecutableLocator {
    private static let cacheLock = NSLock()
    private static var cachedSearchPATH: String?
    private static var cachedExecutablePaths: [String: String] = [:]

    /// Directories checked directly, before and in addition to whatever the login
    /// shell reports. Covers the standard installers when the shell probe fails or
    /// the learner's rc files never export these.
    private static var fallbackSearchDirectories: [String] {
        let home = NSHomeDirectory()
        return [
            "\(home)/.local/bin",           // claude.ai/install.sh
            "/opt/homebrew/bin",            // Apple silicon Homebrew
            "/usr/local/bin",               // Intel Homebrew, node
            "\(home)/.bun/bin",
            "\(home)/.volta/bin",
            "\(home)/.npm-global/bin",
            "\(home)/.nvm/versions/node",   // expanded below
            "\(home)/.cargo/bin",
            "/usr/bin",
            "/bin",
        ]
    }

    /// The PATH to search, and to hand to spawned adapters.
    ///
    /// `-ilc` so both .zprofile (Homebrew's shellenv) and .zshrc (where people add
    /// ~/.local/bin) are sourced. The sentinel is not decoration: interactive rc
    /// files print banners, version managers, motd — the marker is the only way to
    /// pick our line out of that noise.
    static var searchPATH: String {
        cacheLock.lock()
        if let cached = cachedSearchPATH {
            cacheLock.unlock()
            return cached
        }
        cacheLock.unlock()

        var discovered = loginShellPATH() ?? ProcessInfo.processInfo.environment["PATH"] ?? ""
        var directories = discovered.split(separator: ":").map(String.init)

        for candidate in fallbackSearchDirectories where !directories.contains(candidate) {
            directories.append(candidate)
        }
        // nvm keeps binaries a level deeper: ~/.nvm/versions/node/<version>/bin
        directories.append(contentsOf: nvmBinDirectories())

        discovered = directories.joined(separator: ":")

        cacheLock.lock()
        cachedSearchPATH = discovered
        cacheLock.unlock()
        return discovered
    }

    private static func loginShellPATH() -> String? {
        let shellPath = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        guard FileManager.default.isExecutableFile(atPath: shellPath) else { return nil }

        let beginMarker = "__TEACHY_PATH_BEGIN__"
        let endMarker = "__TEACHY_PATH_END__"
        let result = ACPShell.run(
            executableURL: URL(fileURLWithPath: shellPath),
            arguments: ["-ilc", "printf '%s%s%s' '\(beginMarker)' \"$PATH\" '\(endMarker)'"],
            timeout: 8
        )

        let combined = result.standardOutput + result.standardError
        guard let beginRange = combined.range(of: beginMarker),
              let endRange = combined.range(of: endMarker, range: beginRange.upperBound..<combined.endIndex)
        else {
            print("⚠️ ACP: login shell PATH probe found no marker (timedOut=\(result.timedOut))")
            return nil
        }
        let extracted = String(combined[beginRange.upperBound..<endRange.lowerBound])
        return extracted.isEmpty ? nil : extracted
    }

    private static func nvmBinDirectories() -> [String] {
        let versionsRoot = "\(NSHomeDirectory())/.nvm/versions/node"
        guard let versions = try? FileManager.default.contentsOfDirectory(atPath: versionsRoot) else {
            return []
        }
        return versions.map { "\(versionsRoot)/\($0)/bin" }
    }

    /// Absolute path to `command`, or nil when it isn't installed anywhere we look.
    ///
    /// An explicit `TEACHY_ACP_PATH_<COMMAND>` environment variable wins over
    /// discovery — the escape hatch for a non-standard install, and how the test
    /// harness points at a mock agent.
    static func locate(_ command: String) -> String? {
        let overrideKey = "TEACHY_ACP_PATH_" + command
            .uppercased()
            .replacingOccurrences(of: "-", with: "_")
        if let override = ProcessInfo.processInfo.environment[overrideKey],
           FileManager.default.isExecutableFile(atPath: override) {
            return override
        }

        // A custom harness may name an absolute path rather than something on PATH
        // — an internal tool often lives at /opt/company/bin/agent.
        if command.hasPrefix("/") || command.contains("/") {
            return FileManager.default.isExecutableFile(atPath: command) ? command : nil
        }

        cacheLock.lock()
        if let cached = cachedExecutablePaths[command] {
            cacheLock.unlock()
            return cached.isEmpty ? nil : cached
        }
        cacheLock.unlock()

        let fileManager = FileManager.default
        var resolved: String?
        for directory in searchPATH.split(separator: ":") {
            let candidate = "\(directory)/\(command)"
            if fileManager.isExecutableFile(atPath: candidate) {
                resolved = candidate
                break
            }
        }

        cacheLock.lock()
        cachedExecutablePaths[command] = resolved ?? ""
        cacheLock.unlock()
        return resolved
    }

    /// Environment for a spawned adapter: the learner's real PATH plus a marker so
    /// the vendor CLI can attribute traffic. Inherits everything else so vendor
    /// config (ANTHROPIC_*, CODEX_*, proxies) keeps working.
    static func adapterEnvironment() -> [String: String] {
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = searchPATH
        environment["CLAUDE_CODE_ENTRYPOINT"] = "teachy-acp"
        // Adapters emit ANSI colour into their logs otherwise, which pollutes stderr.
        environment["NO_COLOR"] = "1"
        return environment
    }

    /// Drops the caches. Called after an install so a freshly-installed binary is
    /// visible without relaunching Teachy.
    static func invalidateCaches() {
        cacheLock.lock()
        cachedSearchPATH = nil
        cachedExecutablePaths.removeAll()
        cacheLock.unlock()
    }
}
