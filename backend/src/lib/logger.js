/**
 * Minimal structured logger. Callers pass only the fields they choose; request bodies, tokens, keys,
 * passwords and customer details are never logged.
 */
export function createLogger({ json = false, silent = false } = {}) {
  const write = (level, message, fields = {}) => {
    if (silent) return
    const line = json ? JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }) : `${level.toUpperCase().padEnd(5)} ${message}${Object.keys(fields).length ? ` ${JSON.stringify(fields)}` : ''}`
    if (level === 'error') console.error(line)
    else if (level === 'warn') console.warn(line)
    else console.log(line)
  }
  return {
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  }
}
