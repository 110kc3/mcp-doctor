import { countBySeverity } from './findings.mjs';
import { escapeMarkdown } from './text.mjs';

const STATUS_TEXT = {
  working: 'Working MCP server',
  protected: 'Protected MCP server or URL',
  page: 'Web page or document, not an MCP server',
  redirect: 'Redirect',
  unreachable: 'No answer',
  'unsupported-transport': 'Deprecated transport',
  broken: 'Not a working MCP server',
  'check-failed': 'The check failed',
};

function facts(report) {
  return [
    ['URL', report.url],
    ['Result', STATUS_TEXT[report.status]],
    ['Server', report.server],
    ['MCP revisions', report.protocolVersions.join(', ')],
    ['Tools', report.toolCount],
  ].filter(([, value]) => value !== undefined && value !== '');
}

export function renderText(report) {
  const lines = facts(report).map(([label, value]) => `${label}: ${value}`);
  for (const finding of report.findings) {
    lines.push('', `[${finding.severity}] ${finding.id}: ${finding.message}`);
    if (finding.detail) lines.push(`  Detail: ${finding.detail}`);
    lines.push(`  Fix: ${finding.remedy}`);
  }
  const counts = countBySeverity(report.findings);
  lines.push('', `${counts.error} error(s), ${counts.warning} warning(s), ${counts.info} note(s)`);
  return lines.join('\n');
}

export function renderMarkdown(report) {
  const rows = facts(report).map(([label, value]) => `| ${label} | ${escapeMarkdown(value)} |`);
  const findings = report.findings.map((finding) =>
    `| ${finding.severity} | \`${finding.id}\` | ${escapeMarkdown(finding.message)}${finding.detail ? ` ${escapeMarkdown(finding.detail)}` : ''} | ${escapeMarkdown(finding.remedy)} |`);
  return ['## MCP Doctor', '', '| Fact | Value |', '|---|---|', ...rows, '',
    ...(findings.length ? ['| Severity | Finding | What | Fix |', '|---|---|---|---|', ...findings, ''] : ['No findings.', '']),
  ].join('\n');
}

export function renderJson(report) {
  return JSON.stringify({ ...report, counts: countBySeverity(report.findings) }, null, 2);
}
