#!/bin/bash
set -euo pipefail

# =============================================================================
# publish-tool.sh — Ship tool catalog pages to the public teachy-releases repo
#
# Same clone-commit-push loop as publish-course.sh, for tools/*.md. Each page
# is one tool (frontmatter + prose knowledge brief); publishing regenerates
# tools/index.json (sha256 per file — what catalogSync.cjs verifies) and the
# bundled offline fallback desktop/src/data/stackRegistry.json, so the
# compiled-in copy always equals the last published state.
#
# Usage:
#   ./scripts/publish-tool.sh releases-staging/tools/vapi.md   # one page
#   ./scripts/publish-tool.sh --all                            # all staged pages
#   ./scripts/publish-tool.sh --regen-only                     # only rebuild the bundled registry from staging
# =============================================================================

RELEASES_REPO="VedSoni-dev/teachy-releases"
RAW_BASE="https://raw.githubusercontent.com/${RELEASES_REPO}/main"

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGING_DIR="${REPO_ROOT}/releases-staging/tools"
BUNDLED_REGISTRY="${REPO_ROOT}/desktop/src/data/stackRegistry.json"
BUILD_HELPER="${REPO_ROOT}/scripts/toolCatalogBuild.cjs"

MODE="${1:-}"
if [ -z "${MODE}" ]; then
    echo "Usage: ./scripts/publish-tool.sh <page.md> | --all | --regen-only"
    exit 1
fi

if [ "${MODE}" = "--regen-only" ]; then
    node "${BUILD_HELPER}" registry "${STAGING_DIR}" "${BUNDLED_REGISTRY}"
    exit 0
fi

# Collect the pages to publish and validate them BEFORE touching the repo.
PAGES=()
if [ "${MODE}" = "--all" ]; then
    while IFS= read -r page; do PAGES+=("$page"); done < <(find "${STAGING_DIR}" -name '*.md' | sort)
else
    [ -f "${MODE}" ] || { echo "No such page: ${MODE}"; exit 1; }
    PAGES+=("$(cd "$(dirname "${MODE}")" && pwd)/$(basename "${MODE}")")
fi
node "${BUILD_HELPER}" validate "${PAGES[@]}"

echo "🔧 Publishing ${#PAGES[@]} tool page(s) to ${RELEASES_REPO}…"

WORK_DIR=$(mktemp -d)
trap 'rm -rf "${WORK_DIR}"' EXIT
git clone --quiet --depth 1 "https://github.com/${RELEASES_REPO}.git" "${WORK_DIR}/repo"
cd "${WORK_DIR}/repo"

mkdir -p tools
for page in "${PAGES[@]}"; do
    cp "${page}" "tools/$(basename "${page}")"
done

# The index is regenerated over the WHOLE published tools/ dir, not just the
# pages shipped now — one authoritative manifest, hash per file.
node "${BUILD_HELPER}" index "tools" > tools/index.json

git add tools/
if git diff --cached --quiet; then
    echo "✅ Nothing changed — catalog already published at this exact content."
else
    git -c user.name="Teachy Publisher" -c user.email="nilayrsoni@gmail.com" \
        commit --quiet -m "Publish tool catalog: $(for p in "${PAGES[@]}"; do basename "$p" .md; done | paste -sd', ' -)"
    git push --quiet origin main
    echo "✅ Catalog live at ${RAW_BASE}/tools/index.json"
fi

# Bundled fallback = published state. Regenerate from the repo we just pushed.
node "${BUILD_HELPER}" registry "tools" "${BUNDLED_REGISTRY}"
echo "   Regenerated bundled fallback: desktop/src/data/stackRegistry.json (commit it in teachy-app)"
