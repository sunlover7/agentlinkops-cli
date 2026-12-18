import { ConfigError } from './config.js';

// parseArgs keeps only the last occurrence. A value or a repeated safety flag
// must never make a preview fall through to a real operation.
export function requireBareFlag(argv, args, key) {
  if (!Object.hasOwn(args, key)) return;
  const flag = '--' + key;
  if (args[key] !== true || argv.filter(arg => arg === flag || arg.startsWith(flag + '=')).length !== 1) {
    throw new ConfigError(`Use ${flag} once without a value.`);
  }
}

export function parseArgs(argv, multi = [], initial = {}) {
  const MULTI = new Set(multi);
  const args = { _: [], ...initial };
  const set = (key, value) => { if (MULTI.has(key)) (args[key] ??= []).push(value); else args[key] = value; };
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i];
    if (!value.startsWith('--')) { args._.push(value); continue; }
    const equals = value.indexOf('=');
    if (equals > 2) { set(value.slice(2, equals), value.slice(equals + 1)); continue; }
    const key = value.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { args[key] = true; continue; }
    set(key, next);
    i++;
  }
  return args;
}

