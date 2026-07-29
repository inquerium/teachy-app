//
//  ACPInstaller.swift
//  Gets the two missing pieces installed without making the learner read a README.
//
//  Split by risk, on purpose:
//
//  • The ACP adapter is a normal npm package, so Teachy installs it in-process and
//    shows the log.
//  • The vendor CLI installer is `curl … | bash`, and the login flow needs a real
//    TTY plus a browser handoff. Both of those open Terminal with the command
//    visible instead. Piping a remote script into a shell silently, from inside a
//    GUI app, on the learner's behalf, is not something Teachy should do quietly —
//    and `claude auth login` genuinely cannot work headless.
//

import Foundation
import AppKit

enum ACPInstallerError: LocalizedError {
    case npmNotFound
    case installFailed(log: String)

    var errorDescription: String? {
        switch self {
        case .npmNotFound:
            return "Node.js and npm are required to install the ACP adapter. Install Node 18+ first."
        case let .installFailed(log):
            let tail = log.trimmingCharacters(in: .whitespacesAndNewlines).suffix(300)
            return "Install failed: \(tail)"
        }
    }
}

enum ACPInstaller {
    /// `npm install -g <adapter package>`.
    ///
    /// Blocking and slow (tens of seconds) — call it off the main thread. Returns the
    /// combined log so the settings pane can show what happened rather than a spinner
    /// that silently stops.
    static func installAdapter(for runtime: ACPRuntime) throws -> String {
        guard !runtime.adapterPackage.isEmpty else {
            throw ACPInstallerError.installFailed(log: "No npm package is defined for \(runtime.label).")
        }
        guard let npmPath = ACPExecutableLocator.locate("npm") else {
            throw ACPInstallerError.npmNotFound
        }

        let result = ACPShell.run(
            executableURL: URL(fileURLWithPath: npmPath),
            arguments: ["install", "-g", runtime.adapterPackage],
            environment: ACPExecutableLocator.adapterEnvironment(),
            timeout: 300
        )
        let log = result.standardOutput + result.standardError

        // A freshly-installed binary lives in a directory we may have already cached
        // a miss for.
        ACPExecutableLocator.invalidateCaches()

        guard result.succeeded else {
            throw ACPInstallerError.installFailed(log: log)
        }
        return log
    }

    /// Opens Terminal and runs the vendor CLI's install command, leaving it on screen.
    static func openTerminalToInstallVendorCLI(for runtime: ACPRuntime) {
        guard !runtime.vendorInstallHint.isEmpty else { return }
        runInTerminal(runtime.vendorInstallHint)
    }

    /// Opens Terminal and starts the interactive login. Both vendors open a browser
    /// and expect a TTY, so there is no in-process version of this.
    static func openTerminalToSignIn(for runtime: ACPRuntime) {
        guard !runtime.loginCommandLine.isEmpty else { return }
        runInTerminal(runtime.loginCommandLine)
    }

    static func openDocumentation(for runtime: ACPRuntime) {
        guard let url = URL(string: runtime.docsURL), !runtime.docsURL.isEmpty else { return }
        NSWorkspace.shared.open(url)
    }

    /// Hands a command to Terminal.app via AppleScript.
    ///
    /// The learner sees the command before it runs and owns whatever happens next —
    /// which is the point for anything involving a remote install script or a
    /// credential prompt.
    private static func runInTerminal(_ commandLine: String) {
        let escaped = commandLine
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let script = """
        tell application "Terminal"
            activate
            do script "\(escaped)"
        end tell
        """

        // NSAppleScript needs the main thread; the callers are all button handlers.
        DispatchQueue.main.async {
            var errorInfo: NSDictionary?
            NSAppleScript(source: script)?.executeAndReturnError(&errorInfo)
            if let errorInfo {
                print("⚠️ ACP: couldn't open Terminal — \(errorInfo)")
            }
        }
    }
}
