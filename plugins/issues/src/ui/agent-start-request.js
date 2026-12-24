const definitive = new Set(['conflict', 'not_found', 'invalid_argument', 'ambiguous'])
const CHECK_EVERY_MS = 3000
const CHECKS = 60

/** Replays one start operation until the host settles it or its dialog closes. */
export async function settleAgentStart(call, request, waiting, connected) {
  const attempt = async () => {
    try {
      return await call('agent.start', request)
    } catch (error) {
      return definitive.has(error.code)
        ? { status: 'refused', reason: error.message, code: error.code }
        : { status: 'uncertain', reason: error.message, running: /timed out/.test(error.message) }
    }
  }
  let result = await attempt()
  for (let check = 0; result.running && check < CHECKS; check++) {
    waiting()
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS))
    if (!connected()) {
      return null
    }
    result = await attempt()
  }
  return result
}
