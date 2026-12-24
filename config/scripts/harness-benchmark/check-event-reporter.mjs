const MESSAGE_LIMIT = 4000
const REPORTED = { 'test:pass': true, 'test:fail': false }

/** A `node --test` reporter that writes one JSON line for each finished test. */
export default async function* reportCheckEvents(source) {
  let printed = ''
  for await (const { type, data } of source) {
    if (type === 'test:stderr') {
      printed += data.message
    }
    if (type in REPORTED && data.details?.type !== 'suite') {
      const error = data.details?.error
      // A file that does not load says why only on stderr. The rest of that text names this folder.
      const loadError = error?.exitCode ? /^\w*Error\b.*$/m.exec(printed)?.[0] : undefined
      const message = loadError ?? error?.cause?.message ?? error?.message
      yield `${JSON.stringify({
        name: data.name,
        passed: REPORTED[type],
        message: message?.slice(0, MESSAGE_LIMIT)
      })}\n`
    }
  }
}
