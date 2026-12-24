import { createFinding } from './findings.mjs';
import { cleanText } from './text.mjs';

export const LARGE_DEFINITIONS_BYTES = 100_000;
const MAJORITY_SHARE = 0.5;
const BYTES_PER_TOKEN_ESTIMATE = 4;
const MAX_LARGEST_TOOLS = 3;

const kilobytes = (bytes) => `${(bytes / 1000).toFixed(1)} KB`;
const toolLabel = (tool, index) => cleanText(tool?.name || `tool ${index + 1}`, 50);

function inspectSize(tools) {
  const sizes = tools.map((tool, index) => ({ label: toolLabel(tool, index), bytes: Buffer.byteLength(JSON.stringify(tool)) }));
  const total = sizes.reduce((sum, { bytes }) => sum + bytes, 0);
  const largest = [...sizes].sort((a, b) => b.bytes - a.bytes).slice(0, MAX_LARGEST_TOOLS)
    .map(({ label, bytes }) => `${label} ${kilobytes(bytes)}`).join(', ');
  const roughTokens = Math.round(total / BYTES_PER_TOKEN_ESTIMATE);
  return createFinding(total > LARGE_DEFINITIONS_BYTES ? 'tools-size-large' : 'tools-size',
    `${total} bytes, rough estimate ${roughTokens} tokens. Largest: ${largest}`);
}

function isDescribed(schema) {
  if (typeof schema?.$ref === 'string') return true;
  return typeof schema?.description === 'string' && schema.description.trim().length > 0;
}

function inspectParameters(tools) {
  const parameters = tools.flatMap((tool, index) =>
    Object.entries(tool?.inputSchema?.properties ?? {}).map(([name, schema]) =>
      ({ label: `${toolLabel(tool, index)}.${cleanText(name, 40)}`, described: isDescribed(schema) })));
  const undescribed = parameters.filter(({ described }) => !described);
  if (undescribed.length === 0) return [];
  const id = undescribed.length / parameters.length > MAJORITY_SHARE ? 'parameters-undescribed-most' : 'parameters-undescribed-some';
  const examples = undescribed.slice(0, 3).map(({ label }) => label).join(', ');
  return [createFinding(id, `${undescribed.length} of ${parameters.length} parameters. Examples: ${examples}`)];
}

export function inspectUsability(tools) {
  return [inspectSize(tools), ...inspectParameters(tools)];
}
