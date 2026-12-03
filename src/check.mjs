import { parseAlert } from './alerts.mjs';
import { readConfig } from './config.mjs';
import { makeClient } from './mcp.mjs';
import { formatAlert } from './notify.mjs';

async function main() {
  const config = readConfig();
  const callTool = makeClient();

  const args = {
    sinceHours: config.sinceHours,
    minConfidence: config.minConfidence,
    kind: config.kind,
    limit: config.limit,
  };
  if (config.retailer) args.retailer = config.retailer;

  const rows = await callTool('list_recent_drops', args);
  if (!Array.isArray(rows)) throw new Error('list_recent_drops returned an unexpected payload');

  let shown = 0;
  let skipped = 0;
  for (const row of rows) {
    const alert = parseAlert(row);
    if (!alert) {
      skipped++;
      continue;
    }
    console.log(formatAlert(alert));
    shown++;
  }

  const skippedNote = skipped > 0 ? `, ${skipped} malformed row(s) skipped` : '';
  console.log(`${shown} drop(s) in the last ${config.sinceHours}h${skippedNote}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
