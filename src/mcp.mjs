import { setTimeout as delay } from 'node:timers/promises';

const DEFAULT_ENDPOINT = 'https://bujusjuj.us/mcp';
const ACCESS_URL = 'https://bujusjujus.com/api-access';
const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 90_000;

export function makeClient({
  key = process.env.BUJUS_API_KEY,
  endpoint = process.env.BUJUS_ENDPOINT || DEFAULT_ENDPOINT,
  fetchImpl = fetch,
} = {}) {
  if (!key || !key.startsWith('bjs_')) {
    throw new Error(`Set BUJUS_API_KEY to a bjs_ key (get one at ${ACCESS_URL})`);
  }

  let id = 0;

  return async function callTool(name, args = {}) {
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name, arguments: args },
    });

    for (let retries = 0; ; retries++) {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: payload,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (res.status === 429) {
        await res.text().catch(() => {});
        if (retries >= MAX_RETRIES) {
          const err = new Error(`Alerts API rate limit not cleared after ${MAX_RETRIES} retries`);
          err.status = 429;
          throw err;
        }
        const header = res.headers.get('retry-after');
        const seconds = header == null ? NaN : Number(header);
        await delay(Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 5000);
        continue;
      }

      if (!res.ok) {
        let body = null;
        try {
          body = await res.json();
        } catch {}
        const err = new Error(body?.error?.message || `HTTP ${res.status}`);
        err.status = res.status;
        err.permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
        throw err;
      }

      let body;
      try {
        body = await res.json();
      } catch {
        throw new Error('Alerts API returned a response that is not JSON');
      }

      if (body?.error) {
        const err = new Error(body.error.message || 'Alerts API returned a JSON-RPC error');
        err.status = res.status;
        err.permanent = true;
        throw err;
      }

      const text = body?.result?.content?.[0]?.text;
      if (body?.result?.isError) {
        const err = new Error(typeof text === 'string' && text ? text : `Tool ${name} returned an error`);
        err.status = res.status;
        err.permanent = true;
        throw err;
      }
      if (typeof text !== 'string' || text === '') {
        throw new Error(`Tool ${name} returned no text content`);
      }

      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`Tool ${name} returned content that is not valid JSON`);
      }
    }
  };
}
