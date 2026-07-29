#!/bin/bash
set -euo pipefail

# =============================================================================
# build-gbrain-bundle.sh — assemble the gbrain runtime the installer ships
#
# Produces apps/b2c/gbrain-runtime/ (gitignored), which electron-builder copies
# into the app as an extraResource:
#
#   gbrain-runtime/
#     bun                      the bun runtime binary from this machine
#     gbrain/                  pinned source + production node_modules
#     teachy-learner-v1.yaml   the schema pack (installed into the brain home)
#     manifest.json            pin SHA + build metadata
#
# We ship bun + source, NOT a compiled binary: `bun build --compile` cannot
# extract PGLite's WASM from its read-only VFS (upstream #1340). Decision 0020.
#
# The pin is a SHA, never a branch — re-pinning is a deliberate act with the
# Phase 0 contract checks re-run (docs/design/2026-07-29-consumer-brain.md).
# =============================================================================

# Flip to the teachy-gbrain fork once it exists (decision 0020). At the pinned
# SHA the trees are identical, so upstream is safe until then.
GBRAIN_REPO="${GBRAIN_REPO:-https://github.com/garrytan/gbrain.git}"
GBRAIN_PIN="${GBRAIN_PIN:-1057bf4368d945d04e45b728b460618b73284298}"   # v0.42.67.0, Phase 0 verified

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE_DIR="${REPO_ROOT}/apps/b2c/gbrain-runtime"

BUN_BINARY="$(command -v bun || true)"
if [ -z "${BUN_BINARY}" ]; then
    echo "bun is required to build the bundle (https://bun.sh). Aborting."
    exit 1
fi

echo "🧠 Building gbrain bundle @ ${GBRAIN_PIN:0:12} with $(bun --version)…"
# Clear previous bundle contents but keep the committed README placeholder.
mkdir -p "${BUNDLE_DIR}"
find "${BUNDLE_DIR}" -mindepth 1 -maxdepth 1 ! -name README.md -exec rm -rf {} +

WORK_DIR=$(mktemp -d)
trap 'rm -rf "${WORK_DIR}"' EXIT
git clone --quiet "${GBRAIN_REPO}" "${WORK_DIR}/gbrain"
git -C "${WORK_DIR}/gbrain" checkout --quiet "${GBRAIN_PIN}"

(cd "${WORK_DIR}/gbrain" && bun install --frozen-lockfile --production 2>&1 | tail -1)

# Prune what the CLI never loads at runtime. Source stays — bun runs cli.ts.
# skills/, admin/ and tools/ are IMPORTED from src/ (grep before widening
# this list); the smoke test below is what catches an over-eager prune.
rm -rf "${WORK_DIR}/gbrain/.git" \
       "${WORK_DIR}/gbrain/test" "${WORK_DIR}/gbrain/tests" \
       "${WORK_DIR}/gbrain/evals" "${WORK_DIR}/gbrain/docs" \
       "${WORK_DIR}/gbrain/examples" "${WORK_DIR}/gbrain/recipes" \
       "${WORK_DIR}/gbrain/templates"

cp -R "${WORK_DIR}/gbrain" "${BUNDLE_DIR}/gbrain"
cp "${BUN_BINARY}" "${BUNDLE_DIR}/bun"
chmod +x "${BUNDLE_DIR}/bun"
cp "${REPO_ROOT}/learner-brain/teachy-learner-v1.yaml" "${BUNDLE_DIR}/teachy-learner-v1.yaml"

cat > "${BUNDLE_DIR}/manifest.json" <<MANIFEST
{
  "gbrainPin": "${GBRAIN_PIN}",
  "gbrainRepo": "${GBRAIN_REPO}",
  "bunVersion": "$(bun --version)",
  "builtAt": "$(date -u +%FT%TZ)",
  "platform": "$(uname -sm)"
}
MANIFEST

# Smoke: not just --help — the FULL CLI contract the app uses, against a
# throwaway brain. This is what catches an over-eager prune (skills/ was
# imported at module load; tree-sitter et al load lazily on put).
SMOKE_HOME=$(mktemp -d)/brain
mkdir -p "${SMOKE_HOME}"
run_smoke() {
    GBRAIN_HOME="${SMOKE_HOME}" "${BUNDLE_DIR}/bun" run "${BUNDLE_DIR}/gbrain/src/cli.ts" "$@"
}
{
    run_smoke init --pglite --no-embedding >/dev/null 2>&1 &&
    printf -- '---\ntype: note\n---\n\nBundle smoke page.\n' | run_smoke put notes/smoke >/dev/null 2>&1 &&
    printf -- '---\ntype: note\n---\n\nSecond page.\n' | run_smoke put notes/smoke-2 >/dev/null 2>&1 &&
    run_smoke link notes/smoke notes/smoke-2 --link-type about >/dev/null 2>&1 &&
    run_smoke backlinks notes/smoke-2 2>/dev/null | grep -q 'notes/smoke' &&
    run_smoke search "smoke page" 2>/dev/null | grep -q 'notes/smoke'
} && echo "✅ Bundle smoke passed (init/put/link/backlinks/search)" \
  || { echo "❌ Bundled runtime failed the CLI contract smoke"; exit 1; }
rm -rf "$(dirname "${SMOKE_HOME}")"

# Honest cost: ~380 MB uncompressed (bun ~95 MB, node_modules ~205 MB — the
# tree-sitter WASM grammars alone are 50 MB). The DMG compresses this
# substantially. A deliberate prune pass belongs in the teachy-gbrain fork,
# validated by the contract smoke above — not in this script by guesswork.
du -sh "${BUNDLE_DIR}" | awk '{print "   Bundle size (uncompressed): " $1}'
echo "   Next: npm run dist:mac (packaged .app must be verified on a real Mac)"
