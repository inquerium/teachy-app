// Which ACP runtimes an edition is allowed to use.
//
// This is the enforceable half of B2B policy. Hiding the personal Claude Pro /
// ChatGPT options in the UI is not enough: the chosen runtime id is persisted in
// localStorage, so a B2C install later rebuilt as B2B — or anyone editing that
// value — would keep using a personal subscription for corporate work. The main
// process is the only place that decision can actually be enforced, because it is
// what spawns the adapter.
//
// Pure and separately exported so the rule is unit-tested rather than trusted.

/**
 * @param {Array<{id: string, isCustom?: boolean}>} runtimes
 * @param {{allowPersonalAcpRuntimes: boolean, allowCustomAcpHarnesses: boolean}} features
 */
function permittedRuntimes(runtimes, features) {
  return runtimes.filter((runtime) => {
    // A harness the company installed is company-provisioned by definition — that
    // is the compliant path, and blocking it would leave B2B with no backend.
    if (runtime.isCustom) return features.allowCustomAcpHarnesses !== false;
    // Built-ins (claude, codex) sign in with a person's own subscription.
    return features.allowPersonalAcpRuntimes !== false;
  });
}

/** True when this edition may spawn `runtimeId`. */
function isRuntimePermitted(runtimeId, runtimes, features) {
  return permittedRuntimes(runtimes, features).some((runtime) => runtime.id === runtimeId);
}

module.exports = { permittedRuntimes, isRuntimePermitted };
