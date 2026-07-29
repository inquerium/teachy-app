//
//  NotchACPBrainSection.swift
//  Settings card for borrowing a subscription instead of buying credits.
//
//  The whole card is a state machine over one question — what is missing right
//  now — because every failure has a different one-tap fix: no CLI, no adapter,
//  not signed in, or ready. Showing a generic "not available" would leave the
//  learner to figure out which of the four they're in.
//

import SwiftUI

@MainActor
final class ACPBrainViewModel: ObservableObject {
    @Published var isEnabled: Bool = ACPBrainStore.isEnabled
    @Published var selectedRuntimeID: String = ACPBrainStore.selectedRuntimeID
    @Published var allowsAgentTools: Bool = ACPBrainStore.allowsAgentTools

    @Published var status: ACPRuntimeStatus?
    @Published var isProbing: Bool = false
    @Published var isInstalling: Bool = false
    @Published var isTesting: Bool = false
    @Published var message: String?
    @Published var isMessageAnError: Bool = false

    var runtimes: [ACPRuntime] { ACPRuntime.all }
    var selectedRuntime: ACPRuntime { ACPRuntime.runtime(forID: selectedRuntimeID) }

    func refreshStatus() {
        guard !isProbing else { return }
        isProbing = true
        let runtime = selectedRuntime
        Task {
            // Probing shells out to the vendor CLI, which is slow enough to stutter
            // the panel if it runs inline.
            let probed = await Task.detached(priority: .userInitiated) {
                ACPStatusProbe.probe(runtime)
            }.value
            self.status = probed
            self.isProbing = false
        }
    }

    func setEnabled(_ enabled: Bool) {
        isEnabled = enabled
        ACPBrainStore.isEnabled = enabled
        if enabled {
            refreshStatus()
        } else {
            Task { await ACPBrain.shared.teardown() }
        }
    }

    func selectRuntime(_ runtimeID: String) {
        guard runtimeID != selectedRuntimeID else { return }
        selectedRuntimeID = runtimeID
        ACPBrainStore.selectedRuntimeID = runtimeID
        status = nil
        message = nil
        // The live adapter belongs to the old runtime.
        Task { await ACPBrain.shared.teardown() }
        refreshStatus()
    }

    func setAllowsAgentTools(_ allows: Bool) {
        allowsAgentTools = allows
        ACPBrainStore.allowsAgentTools = allows
        // Capabilities are negotiated at initialize, so the change needs a new process.
        Task { await ACPBrain.shared.teardown() }
    }

    func installAdapter() {
        guard !isInstalling else { return }
        isInstalling = true
        message = nil
        let runtime = selectedRuntime
        Task {
            do {
                _ = try await Task.detached(priority: .userInitiated) {
                    try ACPInstaller.installAdapter(for: runtime)
                }.value
                self.message = "Installed \(runtime.adapterPackage)."
                self.isMessageAnError = false
            } catch {
                self.message = error.localizedDescription
                self.isMessageAnError = true
            }
            self.isInstalling = false
            self.refreshStatus()
        }
    }

    func signIn() {
        ACPInstaller.openTerminalToSignIn(for: selectedRuntime)
        message = "Finish signing in in Terminal, then tap Recheck."
        isMessageAnError = false
    }

    func installVendorCLI() {
        ACPInstaller.openTerminalToInstallVendorCLI(for: selectedRuntime)
        message = "Run the install in Terminal, then tap Recheck."
        isMessageAnError = false
    }

    /// A real prompt round trip. Status probing only proves the CLI thinks it's
    /// signed in — this proves the whole path answers.
    func testConnection() {
        guard !isTesting else { return }
        isTesting = true
        message = nil
        Task {
            do {
                let reply = try await ACPBrain.shared.verifyConnection()
                let condensed = reply.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60)
                self.message = "Working — \(selectedRuntime.label) replied \"\(condensed)\""
                self.isMessageAnError = false
            } catch {
                self.message = error.localizedDescription
                self.isMessageAnError = true
            }
            self.isTesting = false
            self.refreshStatus()
        }
    }
}

struct NotchACPBrainSection: View {
    @StateObject private var viewModel = ACPBrainViewModel()

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header

            Text("Already paying for Claude Pro or ChatGPT Plus? Teachy can borrow that session instead of asking you for OpenRouter credits. Your login stays in the \(viewModel.selectedRuntime.label) CLI — Teachy never sees a token.")
                .font(.system(size: 11))
                .foregroundColor(DS.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)

            if viewModel.isEnabled {
                runtimePicker
                statusRow
                actionRow
                advancedRow
            }

            if let message = viewModel.message {
                Text(message)
                    .font(.system(size: 10))
                    .foregroundColor(viewModel.isMessageAnError ? .red : DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard()
        .onAppear {
            if viewModel.isEnabled { viewModel.refreshStatus() }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text("Use your own AI subscription")
                .font(.system(size: 12, weight: .bold))
                .foregroundColor(DS.Colors.textPrimary)

            Spacer()

            Toggle("", isOn: Binding(
                get: { viewModel.isEnabled },
                set: { viewModel.setEnabled($0) }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.mini)
            .pointerCursor()
        }
    }

    private var runtimePicker: some View {
        HStack(spacing: 6) {
            ForEach(viewModel.runtimes) { runtime in
                Button {
                    viewModel.selectRuntime(runtime.id)
                } label: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(runtime.label)
                            .font(.system(size: 11, weight: .semibold))
                        Text(runtime.subscriptionName)
                            .font(.system(size: 9))
                            .opacity(0.7)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(
                        RoundedRectangle(cornerRadius: 8)
                            .fill(viewModel.selectedRuntimeID == runtime.id
                                  ? DS.Colors.learnAccentSoft
                                  : Color.white.opacity(0.04))
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8)
                            .stroke(viewModel.selectedRuntimeID == runtime.id
                                    ? DS.Colors.learnAccent
                                    : Color.clear, lineWidth: 1)
                    )
                    .foregroundColor(viewModel.selectedRuntimeID == runtime.id
                                     ? DS.Colors.textPrimary
                                     : DS.Colors.textSecondary)
                }
                .buttonStyle(.plain)
                .pointerCursor()
            }
        }
    }

    private var statusRow: some View {
        HStack(spacing: 8) {
            Image(systemName: statusIconName)
                .font(.system(size: 11))
                .foregroundColor(statusColor)

            Text(viewModel.isProbing
                 ? "Checking \(viewModel.selectedRuntime.label)…"
                 : (viewModel.status?.summary ?? "Not checked yet"))
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            Spacer()

            Button {
                viewModel.refreshStatus()
            } label: {
                Text("Recheck")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(DS.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .pointerCursor()
        }
    }

    private var statusIconName: String {
        switch viewModel.status?.availability {
        case .ready: return "checkmark.circle.fill"
        case .loggedOut: return "person.crop.circle.badge.exclamationmark"
        case .adapterMissing, .vendorMissing: return "arrow.down.circle"
        case .unknown, .none: return "circle.dotted"
        }
    }

    private var statusColor: Color {
        switch viewModel.status?.availability {
        case .ready: return DS.Colors.learnAccent
        case .loggedOut, .adapterMissing, .vendorMissing: return .orange
        case .unknown, .none: return DS.Colors.textTertiary
        }
    }

    /// Exactly one primary action, chosen by whatever is missing.
    @ViewBuilder
    private var actionRow: some View {
        switch viewModel.status?.availability {
        case .vendorMissing:
            primaryButton(
                title: "Install the \(viewModel.selectedRuntime.label) CLI",
                isBusy: false,
                action: viewModel.installVendorCLI
            )
        case .adapterMissing:
            primaryButton(
                title: viewModel.isInstalling ? "Installing…" : "Install the ACP adapter",
                isBusy: viewModel.isInstalling,
                action: viewModel.installAdapter
            )
        case .loggedOut:
            primaryButton(
                title: "Sign in to \(viewModel.selectedRuntime.label)",
                isBusy: false,
                action: viewModel.signIn
            )
        case .ready:
            primaryButton(
                title: viewModel.isTesting ? "Testing…" : "Test connection",
                isBusy: viewModel.isTesting,
                action: viewModel.testConnection
            )
        case .unknown, .none:
            EmptyView()
        }
    }

    private func primaryButton(title: String, isBusy: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if isBusy {
                    ProgressView().scaleEffect(0.6)
                }
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 8).fill(DS.Colors.learnAccent))
            .foregroundColor(.white)
        }
        .buttonStyle(.plain)
        .pointerCursor()
        .disabled(isBusy)
    }

    private var advancedRow: some View {
        HStack(alignment: .top, spacing: 8) {
            Toggle("", isOn: Binding(
                get: { viewModel.allowsAgentTools },
                set: { viewModel.setAllowsAgentTools($0) }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.mini)
            .pointerCursor()

            VStack(alignment: .leading, spacing: 1) {
                Text("Let the agent use tools")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(DS.Colors.textSecondary)
                Text("Off by default. On, \(viewModel.selectedRuntime.label) can read and write files and run commands on this Mac.")
                    .font(.system(size: 9))
                    .foregroundColor(DS.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
