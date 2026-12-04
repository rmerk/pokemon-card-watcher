import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { startDaemon } from './daemon-client.mjs';

// Opens a visible browser on the persistent profile so a sign-in survives.
// The daemon keeps that profile, so every later check and checkout reuses the
// session without handling a password.
const SIGNIN_URLS = {
  bestbuy: 'https://www.bestbuy.com/identity/signin',
  pokemoncenter: 'https://www.pokemoncenter.com/',
};

async function requireFile(label, path) {
  try {
    await access(path);
  } catch {
    throw new Error(`Cannot find ${label} at ${path}`);
  }
}

export async function main() {
  const config = readConfig();
  const retailer = process.argv[2] ?? 'pokemoncenter';
  const url = SIGNIN_URLS[retailer];
  if (url === undefined) {
    throw new Error(`Usage: npm run signin -- <${Object.keys(SIGNIN_URLS).join('|')}>`);
  }

  await requireFile('the Python interpreter', config.pythonPath);
  await requireFile('the daemon', config.daemonPath);

  const daemon = startDaemon({
    pythonPath: config.pythonPath,
    scriptPath: config.daemonPath,
    timeoutMs: config.daemonTimeoutSec * 1000,
    daemonArgs: ['--headed'],
    log: console.log,
  });

  try {
    await daemon.holdStart(`signin-${retailer}`, url);
    console.log(`Opened ${url} in a visible browser.`);
    console.log('Sign in there, then come back here and press Ctrl+C.');
    console.log('The profile keeps the session for the watcher and the checkout.');

    await new Promise((resolve) => {
      process.on('SIGINT', resolve);
      process.on('SIGTERM', resolve);
    });

    console.log('Closing. The session is saved in the profile.');
  } finally {
    await daemon.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
