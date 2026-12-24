#!/usr/bin/env node
// Quick analytics report (and optional retention prune) over the chort-telemetry Cloudflare D1 database.
// Usage: node tools/telemetry-report.mjs [--days 7] [--db chort-telemetry] [--prune-days 90]
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const days = Math.max(1, Math.min(365, Number(readFlag('--days', '7')) || 7));
const dbName = readFlag('--db', 'chort-telemetry');
const pruneDays = readFlag('--prune-days', '');
const sinceDay = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);

function resolveDatabaseId(nameOrUuid) {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nameOrUuid)) return nameOrUuid;
  const raw = execFileSync('cf', ['d1', 'list'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const list = JSON.parse(raw);
  const found = (Array.isArray(list) ? list : list?.result ?? []).find(db => db.name === nameOrUuid);
  if (!found?.uuid) throw Error(`D1 database "${nameOrUuid}" not found. Create it first with: cf d1 create ${nameOrUuid}`);
  return found.uuid;
}

const dbId = resolveDatabaseId(dbName);

function query(sql) {
  const raw = execFileSync('cf', ['d1', 'query', dbId, '--sql', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const parsed = JSON.parse(raw);
  const first = Array.isArray(parsed) ? parsed[0] : parsed?.result?.[0] ?? parsed;
  return first?.results ?? [];
}

if (pruneDays) {
  const keep = Math.max(7, Math.min(365, Number(pruneDays) || 90));
  const cutoff = new Date(Date.now() - keep * 86_400_000).toISOString().slice(0, 10);
  query(`DELETE FROM telemetry_events WHERE day < '${cutoff}'`);
  console.log(`Pruned telemetry_events older than ${cutoff} (kept last ${keep} days).`);
  process.exit(0);
}

function section(title, rows) {
  console.log(`\n## ${title}`);
  if (!rows.length) { console.log('(none)'); return; }
  console.table(rows);
}

console.log(`chort telemetry summary — last ${days}d (since ${sinceDay} UTC)`);

section('Active installs & sessions', query(`
  SELECT day,
         COUNT(DISTINCT install_id) AS dau,
         COUNT(DISTINCT session_id) AS sessions,
         COUNT(*) AS events
  FROM telemetry_events
  WHERE day >= '${sinceDay}'
  GROUP BY day
  ORDER BY day DESC
`));

section('Active installs by version & OS', query(`
  SELECT version, os, arch, COUNT(DISTINCT install_id) AS installs
  FROM telemetry_events
  WHERE day >= '${sinceDay}'
  GROUP BY version, os, arch
  ORDER BY installs DESC
  LIMIT 20
`));

section('Onboarding funnel', query(`
  SELECT event,
         COALESCE(json_extract(props, '$.action'), 'step_' || json_extract(props, '$.step')) AS stage,
         COUNT(DISTINCT install_id) AS installs,
         COUNT(*) AS count
  FROM telemetry_events
  WHERE day >= '${sinceDay}' AND event IN ('onboarding_step', 'onboarding_done')
  GROUP BY event, stage
  ORDER BY event, stage
`));

section('Agent connections & outcomes', query(`
  SELECT json_extract(props, '$.client_id') AS client,
         json_extract(props, '$.outcome') AS outcome,
         COUNT(*) AS count,
         COUNT(DISTINCT install_id) AS installs
  FROM telemetry_events
  WHERE day >= '${sinceDay}' AND event = 'agent_connect'
  GROUP BY client, outcome
  ORDER BY count DESC
`));

section('Top MCP tools & error rates', query(`
  SELECT json_extract(props, '$.tool') AS tool,
         json_extract(props, '$.client_id') AS client,
         SUM(json_extract(props, '$.calls')) AS calls,
         SUM(json_extract(props, '$.errors')) AS errors,
         ROUND(AVG(json_extract(props, '$.avg_ms'))) AS avg_ms,
         MAX(json_extract(props, '$.max_ms')) AS max_ms
  FROM telemetry_events
  WHERE day >= '${sinceDay}' AND event = 'mcp_batch'
  GROUP BY tool, client
  ORDER BY calls DESC
  LIMIT 25
`));

section('Feature & workflow usage', query(`
  SELECT event,
         COALESCE(
           json_extract(props, '$.feature'),
           json_extract(props, '$.action'),
           json_extract(props, '$.format'),
           json_extract(props, '$.kind'),
           ''
         ) AS detail,
         COUNT(*) AS events,
         COUNT(DISTINCT install_id) AS installs
  FROM telemetry_events
  WHERE day >= '${sinceDay}' AND event IN ('file_created', 'import_used', 'export_used', 'design_check', 'code_action', 'comment_activity', 'feature_used')
  GROUP BY event, detail
  ORDER BY events DESC
  LIMIT 30
`));

section('Top errors & crashes', query(`
  SELECT event,
         COALESCE(json_extract(props, '$.tool'), json_extract(props, '$.method'), json_extract(props, '$.source'), '') AS where_at,
         COALESCE(json_extract(props, '$.error_kind'), json_extract(props, '$.reason'), CAST(json_extract(props, '$.exit_code') AS TEXT), '') AS kind,
         COUNT(*) AS count,
         COUNT(DISTINCT install_id) AS installs
  FROM telemetry_events
  WHERE day >= '${sinceDay}' AND event IN ('renderer_error', 'api_error', 'mcp_error', 'save_error', 'worker_crash', 'code_runner_error', 'desktop_core_crash')
  GROUP BY event, where_at, kind
  ORDER BY count DESC
  LIMIT 30
`));
