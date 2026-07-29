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
rm -rf "${BUNDLE_DIR}"
mkdir -p "${BUNDLE_DIR}"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "${WORK_DIR}"' EXIT
git clone --quiet "${GBRAIN_REPO}" "${WORK_DIR}/gbrain"
git -C "${WORK_DIR}/gbrain" checkout --quiet "${GBRAIN_PIN}"

(cd "${WORK_DIR}/gbrain" && bun install --frozen-lockfile --production 2>&1 | tail -1)

# Prune what the CLI never loads at runtime. Source stays — bun runs cli.ts.
rm -rf "${WORK_DIR}/gbrain/.git" \
       "${WORK_DIR}/gbrain/test" "${WORK_DIR}/gbrain/tests" \
       "${WORK_DIR}/gbrain/evals" "${WORK_DIR}/gbrain/docs" \
       "${WORK_DIR}/gbrain/examples" "${WORK_DIR}/gbrain/recipes" \
       "${WORK_DIR}/gbrain/skills" "${WORK_DIR}/gbrain/admin" \
       "${WORK_DIR}/gbrain/tools" "${WORK_DIR}/gbrain/templates"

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

# Smoke: the bundled pair must be able to print its own version.
"${BUNDLE_DIR}/bun" run "${BUNDLE_DIR}/gbrain/src/cli.ts" --help >/dev/null 2>&1 \
    && echo "✅ Bundle smoke passed" \
    || { echo "❌ Bundled runtime cannot run gbrain --help"; exit 1; }

du -sh "${BUNDLE_DIR}" | awk '{print "   Bundle size: " $1}'
echo "   Next: npm run dist:mac (packaged .app must be verified on a real Mac)"
