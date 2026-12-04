import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const DEFAULT_TIMEOUT_MS = 60_000;

let nextRequestId = 0;

// One long-lived Python process owns the browser. Requests are line-delimited
// JSON on stdin, replies are line-delimited JSON on stdout, logs go to stderr.
// A dead daemon is respawned on the next request rather than failing the run.
export function startDaemon({
  pythonPath,
  scriptPath,
  log = console.log,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  interpreterArgs = ['-I'],
  daemonArgs = [],
  spawnProcess = spawn,
} = {}) {
  let child = null;
  let reader = null;
  let stderrReader = null;
  let closed = false;
  let exitError = null;
  let readyResolve = null;
  let readyReject = null;
  const pending = new Map();

  function failAll(err) {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    pending.clear();
  }

  function handleLine(line) {
    const text = line.trim();
    if (text === '') return;

    let message;
    try {
      message = JSON.parse(text);
    } catch {
      log(`daemon printed a non-JSON line: ${text.slice(0, 200)}`);
      return;
    }

    if (message.type === 'ready') {
      readyResolve?.();
      readyResolve = null;
      return;
    }

    if (message.id == null) {
      log(`daemon sent an unsolicited message: ${text.slice(0, 200)}`);
      return;
    }

    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.ok === false) {
      entry.reject(new Error(message.error ?? 'daemon request failed'));
      return;
    }
    entry.resolve(message);
  }

  function launch() {
    exitError = null;
    child = spawnProcess(pythonPath, [...interpreterArgs, scriptPath, ...daemonArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });

    reader = createInterface({ input: child.stdout });
    reader.on('line', handleLine);

    stderrReader = createInterface({ input: child.stderr });
    stderrReader.on('line', (line) => {
      if (line.trim() !== '') log(`daemon: ${line}`);
    });

    child.on('error', (err) => {
      exitError = err;
      readyReject?.(err);
      readyResolve = null;
      failAll(err);
    });

    child.on('exit', (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code}`;
      exitError = new Error(`daemon exited with ${detail}`);
      readyReject?.(exitError);
      readyResolve = null;
      failAll(exitError);
      child = null;
    });

    return readyPromise;
  }

  async function ensureRunning() {
    if (closed) throw new Error('daemon client is closed');
    if (child !== null) return;
    await launch();
  }

  async function request(payload) {
    await ensureRunning();
    const id = `r${++nextRequestId}`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`daemon request ${payload.op} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ ...payload, id }) + '\n', (err) => {
        if (err) {
          pending.delete(id);
          clearTimeout(timer);
          reject(err);
        }
      });
    });
  }

  return {
    async observe(watch) {
      const reply = await request({ op: 'observe', watch });
      return reply.observation;
    },
    async leads(url) {
      const reply = await request({ op: 'leads', url });
      return reply.posts;
    },
    async search(url) {
      const reply = await request({ op: 'search', url });
      return reply.products;
    },
    async holdStart(holdId, url) {
      const reply = await request({ op: 'hold:start', holdId, url });
      return reply.signals;
    },
    async holdPoll(holdId) {
      const reply = await request({ op: 'hold:poll', holdId });
      return reply.signals;
    },
    async holdStop(holdId) {
      return request({ op: 'hold:stop', holdId });
    },
    async checkout(intent, watch) {
      const reply = await request({ op: 'checkout', intent, watch });
      return reply.result;
    },
    ping() {
      return request({ op: 'ping' });
    },
    restart() {
      return request({ op: 'restart' });
    },
    async close() {
      const proc = child;
      let quitSent = false;
      if (proc !== null) {
        try {
          await request({ op: 'quit' });
          quitSent = true;
        } catch {
          // The process may already be gone; closing stdin still ends it.
        }
        proc.stdin.end();
        if (quitSent && proc.exitCode === null && proc.signalCode === null) {
          // The daemon closes the browser after replying. Wait for it to exit,
          // because a browser that is still open holds the CloakBrowser seat.
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 15_000);
            proc.once('exit', () => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
      }
      closed = true;
      reader?.close();
      stderrReader?.close();
    },
  };
}
