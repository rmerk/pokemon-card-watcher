function read(env, name) {
  const raw = env[name];
  return raw === undefined ? '' : String(raw).trim();
}

function readBoolean(env, name, fallback) {
  const raw = read(env, name).toLowerCase();
  if (raw === '') return fallback;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  throw new Error(`${name} must be 0, 1, false, true, no, yes, off, or on (got "${raw}")`);
}

export function readSignalConfig(env = process.env) {
  return {
    signalsPath: read(env, 'POKE_SIGNALS_PATH') || 'signals.json',
    statePath: read(env, 'POKE_SIGNALS_STATE_PATH') || '.state/signals.json',
    macNotify: readBoolean(env, 'POKE_MAC_NOTIFY', process.platform === 'darwin'),
    imessageTo: read(env, 'POKE_IMESSAGE_TO'),
    textSignals: readBoolean(env, 'POKE_IMESSAGE_SIGNALS', true),
    discordToken: read(env, 'DISCORD_BOT_TOKEN'),
    bestBuyKey: read(env, 'BESTBUY_API_KEY'),
  };
}
