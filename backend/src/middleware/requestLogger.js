/** One line per request: method, path (no query string), status and duration. Never bodies or headers. */
export const requestLogger = (logger) => (req, res, next) => {
  const started = process.hrtime.bigint()
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6
    logger.info(`${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(0)}ms`)
  })
  next()
}
