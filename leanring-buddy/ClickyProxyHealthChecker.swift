//
//  ClickyProxyHealthChecker.swift
//  leanring-buddy
//
//  Lightweight GET /health probe so the app can fail fast with one clear
//  message instead of starting a course and then speaking a proxy error.
//

import Foundation

enum ClickyProxyHealthChecker {
    struct HealthResult: Equatable {
        let isReachable: Bool
        let isOpenRouterConfigured: Bool
        let serviceName: String?

        static let unreachable = HealthResult(
            isReachable: false,
            isOpenRouterConfigured: false,
            serviceName: nil
        )
    }

    static func fetchHealth() async -> HealthResult {
        // Borrowed-subscription mode — the brain is a local subprocess, so there is
        // no proxy and no OpenRouter key to check. Without this branch a learner on
        // Claude Pro with no OpenRouter key gets told Teachy has no AI backend.
        if ACPBrainStore.isActive {
            return HealthResult(
                isReachable: true,
                isOpenRouterConfigured: true,
                serviceName: "acp-\(ACPBrainStore.selectedRuntimeID)"
            )
        }

        // Direct API mode — user has configured their own key, no proxy needed
        if TeachyAPIKeyStore.isConfigured {
            return HealthResult(
                isReachable: true,
                isOpenRouterConfigured: true,
                serviceName: "openrouter-direct"
            )
        }

        guard let healthURL = URL(string: "\(ClickyWorkerConfiguration.workerBaseURL)/health") else {
            return .unreachable
        }

        var request = URLRequest(url: healthURL)
        request.timeoutInterval = 4
        request.cachePolicy = .reloadIgnoringLocalCacheData

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let httpResponse = response as? HTTPURLResponse,
                  (200...299).contains(httpResponse.statusCode) else {
                return .unreachable
            }

            guard let healthObject = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                return HealthResult(
                    isReachable: true,
                    isOpenRouterConfigured: true,
                    serviceName: nil
                )
            }

            let isOK = healthObject["ok"] as? Bool ?? true
            return HealthResult(
                isReachable: isOK,
                isOpenRouterConfigured: healthObject["openrouter"] as? Bool ?? true,
                serviceName: healthObject["service"] as? String
            )
        } catch {
            print("⚠️ ClickyProxyHealthChecker: \(error.localizedDescription)")
            return .unreachable
        }
    }
}
