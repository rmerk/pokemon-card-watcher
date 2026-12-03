import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseSnapshot, selectOffer } from './product.mjs';

const execFileAsync = promisify(execFile);

export async function runFetcher({ pythonPath, fetcherPath, url, timeoutMs }) {
  let result;
  try {
    result = await execFileAsync(pythonPath, [fetcherPath, url], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    let detail = err.message;
    if (typeof err.stdout === 'string' && err.stdout.trim() !== '') {
      try {
        const payload = JSON.parse(err.stdout);
        if (typeof payload?.error === 'string' && payload.error !== '') detail = payload.error;
      } catch {}
    }
    throw new Error(detail);
  }

  try {
    return JSON.parse(result.stdout);
  } catch {
    const printed = result.stdout.trim().slice(0, 200);
    throw new Error(`Fetcher printed something that is not JSON: ${printed}`);
  }
}

export function makeProductFetcher({ runFetcher, pythonPath, fetcherPath, timeoutMs, now = () => new Date() }) {
  return async function fetchProduct(entry) {
    const payload = await runFetcher({ pythonPath, fetcherPath, url: entry.url, timeoutMs });
    const snapshot = parseSnapshot(payload, { url: entry.url, now: now() });
    const offer = selectOffer(snapshot.offers, {
      seller: entry.seller,
      maxPrice: entry.maxPrice,
    });
    return {
      label: entry.label,
      name: snapshot.name,
      url: snapshot.url,
      seller: entry.seller,
      maxPrice: entry.maxPrice,
      checkedAt: snapshot.checkedAt,
      offer,
    };
  };
}
