import { pathToFileURL } from 'node:url';
import { matchesQuery, parseAlert, withinMarkup } from './alerts.mjs';
import { readConfig } from './config.mjs';
import { makeClient } from './mcp.mjs';
import { formatAlert } from './notify.mjs';

export async function runCheck({ callTool, config, log = console.log }) {
  const args = {
    sinceHours: config.sinceHours,
    minConfidence: config.minConfidence,
    kind: config.kind,
    limit: config.limit,
  };
  if (config.retailer) args.retailer = config.retailer;

  const rows = await callTool('list_recent_drops', args);
  if (!Array.isArray(rows)) throw new Error('list_recent_drops returned an unexpected payload');

  const seen = new Set();
  let shown = 0;
  let skipped = 0;
  for (const row of rows) {
    const alert = parseAlert(row);
    if (!alert) {
      skipped++;
      continue;
    }
    if (!matchesQuery(alert, config.query)) continue;
    if (!withinMarkup(alert, config.maxMarkupPct)) continue;
    if (seen.has(alert.id)) continue;
    seen.add(alert.id);
    log(formatAlert(alert));
    shown++;
  }

  const capped = rows.length === config.limit;
  const limitNote = capped ? ` (limit ${config.limit})` : '';
  const skippedNote = skipped > 0 ? `, ${skipped} malformed row(s) skipped` : '';
  log(`${shown} drop(s) shown${limitNote} in the last ${config.sinceHours}h${skippedNote}`);
  return { shown, skipped, capped };
}

async function main() {
  const config = readConfig();
  const callTool = makeClient();
  await runCheck({ callTool, config });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
