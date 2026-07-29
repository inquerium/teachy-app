/**
 * The tool-page format: one markdown file per tool in teachy-releases/tools/,
 * frontmatter + prose knowledge brief. The file IS the brain page (decision
 * 0021) — the same bytes are synced into ~/.teachy/catalog/, upserted into the
 * consumer brain as a `catalog-tool` page, and flattened into the StackTool
 * registry entries the companion prompt is built from.
 *
 * The frontmatter dialect is deliberately the SUBSET gbrain's mini-YAML parser
 * is known to round-trip (verified live against v0.42.67.0): plain scalars,
 * "quoted" scalars, and [flow, arrays]. Block scalars (| >) and nested maps are
 * rejected here so a page that would silently lose data in the brain never
 * reaches publication in the first place.
 */

/** Fields every tool page must carry to be publishable. */
const REQUIRED_FIELDS = ['tool_id', 'display_name', 'url', 'category', 'trigger_keywords', 'why'];

/** Fields allowed in tool-page frontmatter. Anything else fails validation. */
const KNOWN_FIELDS = new Set([
  ...REQUIRED_FIELDS,
  'platforms',
  'free_tier',
  'detect_apps',
  'detect_bundle_ids',
  'detect_clis',
  'recommends_for',
]);

/**
 * Parses `---\nkey: value\n---\n\nbody` into { frontmatter, body }.
 * Throws with a line-numbered message on anything outside the safe dialect.
 */
function parseToolPage(markdownText) {
  const lines = String(markdownText).replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '---') {
    throw new Error('tool page must start with a --- frontmatter block');
  }
  const closingLine = lines.indexOf('---', 1);
  if (closingLine === -1) {
    throw new Error('tool page frontmatter block is never closed');
  }

  const frontmatterLines = lines.slice(1, closingLine);
  const frontmatter = {};
  for (let index = 0; index < frontmatterLines.length; index++) {
    const line = frontmatterLines[index];
    if (line.trim().length === 0 || line.trim().startsWith('#')) {
      continue;
    }
    if (/^\s/.test(line)) {
      throw new Error(`frontmatter line ${index + 1}: indented lines (nested maps / block arrays) are not in the safe dialect`);
    }
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) {
      throw new Error(`frontmatter line ${index + 1}: expected "key: value"`);
    }
    const key = line.slice(0, separatorIndex).trim();
    const rawValue = line.slice(separatorIndex + 1).trim();
    if (rawValue === '|' || rawValue === '>' || rawValue.startsWith('|') || rawValue.startsWith('>')) {
      throw new Error(`frontmatter line ${index + 1}: block scalars are not mini-YAML-safe — put prose in the body`);
    }
    frontmatter[key] = parseScalarOrFlowArray(rawValue, index + 1);
  }

  const body = lines.slice(closingLine + 1).join('\n').trim();
  return { frontmatter, body };
}

function parseScalarOrFlowArray(rawValue, lineNumber) {
  if (rawValue.startsWith('[')) {
    if (!rawValue.endsWith(']')) {
      throw new Error(`frontmatter line ${lineNumber}: flow array is never closed`);
    }
    const inner = rawValue.slice(1, -1).trim();
    if (inner.length === 0) {
      return [];
    }
    return splitFlowArrayItems(inner, lineNumber).map((item) => parseScalar(item));
  }
  return parseScalar(rawValue);
}

/** Splits flow-array items on commas that are not inside quotes. */
function splitFlowArrayItems(inner, lineNumber) {
  const items = [];
  let current = '';
  let quote = null;
  for (const character of inner) {
    if (quote) {
      current += character;
      if (character === quote) {
        quote = null;
      }
    } else if (character === '"' || character === "'") {
      quote = character;
      current += character;
    } else if (character === ',') {
      items.push(current.trim());
      current = '';
    } else if (character === '[' || character === '{') {
      throw new Error(`frontmatter line ${lineNumber}: nested collections are not in the safe dialect`);
    } else {
      current += character;
    }
  }
  if (quote) {
    throw new Error(`frontmatter line ${lineNumber}: unterminated quote in flow array`);
  }
  if (current.trim().length > 0) {
    items.push(current.trim());
  }
  return items;
}

function parseScalar(rawValue) {
  if (
    (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'") && rawValue.length >= 2)
  ) {
    return rawValue.slice(1, -1);
  }
  if (rawValue === 'true') return true;
  if (rawValue === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(rawValue)) return Number(rawValue);
  return rawValue;
}

/** Returns a list of human-readable problems; empty means publishable. */
function validateToolPage(page, expectedToolId = null) {
  const problems = [];
  const { frontmatter, body } = page;

  for (const field of REQUIRED_FIELDS) {
    if (frontmatter[field] == null || frontmatter[field] === '' ) {
      problems.push(`missing required field "${field}"`);
    }
  }
  for (const key of Object.keys(frontmatter)) {
    if (!KNOWN_FIELDS.has(key)) {
      problems.push(`unknown field "${key}" (typo, or extend KNOWN_FIELDS deliberately)`);
    }
  }
  if (frontmatter.trigger_keywords != null && (!Array.isArray(frontmatter.trigger_keywords) || frontmatter.trigger_keywords.length === 0)) {
    problems.push('trigger_keywords must be a non-empty flow array');
  }
  for (const arrayField of ['platforms', 'detect_apps', 'detect_bundle_ids', 'detect_clis', 'recommends_for']) {
    if (frontmatter[arrayField] != null && !Array.isArray(frontmatter[arrayField])) {
      problems.push(`${arrayField} must be a flow array`);
    }
  }
  if (typeof frontmatter.tool_id === 'string' && !/^[a-z0-9][a-z0-9-]*$/.test(frontmatter.tool_id)) {
    problems.push('tool_id must be lowercase kebab-case (it becomes the slug catalog/<tool_id>)');
  }
  if (expectedToolId && frontmatter.tool_id !== expectedToolId) {
    problems.push(`tool_id "${frontmatter.tool_id}" does not match the file name "${expectedToolId}.md"`);
  }
  if (!body || body.length < 40) {
    problems.push('body (the knowledge brief) is missing or too thin — it is what search indexes and prompts inject');
  }
  return problems;
}

/**
 * Flattens a parsed tool page into the StackTool shape the renderer registry
 * uses. The body becomes knowledgeBrief with any leading heading dropped.
 */
function toStackRegistryEntry(page) {
  const { frontmatter, body } = page;
  const brief = body.replace(/^#[^\n]*\n+/, '').replace(/\s+/g, ' ').trim();
  return {
    id: String(frontmatter.tool_id),
    displayName: String(frontmatter.display_name),
    url: String(frontmatter.url),
    triggerKeywords: (frontmatter.trigger_keywords ?? []).map(String),
    whyWePickThis: String(frontmatter.why),
    knowledgeBrief: brief,
  };
}

module.exports = {
  parseToolPage,
  validateToolPage,
  toStackRegistryEntry,
  REQUIRED_FIELDS,
  KNOWN_FIELDS,
};
