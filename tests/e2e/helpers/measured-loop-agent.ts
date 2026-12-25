import { createFakeLoopAgent, type FakeLoopAgent } from './idle-loop-agent'

/**
 * A stand-in for `claude` that writes `results[n - 1]` into its workspace in iteration `n`, then
 * reports a finished turn through the agent hooks. Each result maps a file name to its content. As
 * a race worker, which is told no iteration, it writes the approach that its hint names.
 */
export function createMeasuredLoopAgent(
  results: readonly Record<string, string>[],
  approaches: Readonly<Record<string, Record<string, string>>> = {}
): FakeLoopAgent {
  return createFakeLoopAgent(`
const { writeFileSync } = require('node:fs')
const results = ${JSON.stringify(results)}
const approaches = ${JSON.stringify(approaches)}
let received = ''
let finished = 0
let pending = null

async function report(hook_event_name, prompt) {
  const { env } = process
  const response = await fetch('http://127.0.0.1:' + env.QUIRKY_AGENT_HOOK_PORT + '/hook/claude', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quirky-Agent-Hook-Token': env.QUIRKY_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: env.QUIRKY_PANE_KEY,
      tabId: env.QUIRKY_TAB_ID,
      worktreeId: env.QUIRKY_WORKTREE_ID,
      env: env.QUIRKY_AGENT_HOOK_ENV,
      version: env.QUIRKY_AGENT_HOOK_VERSION,
      payload: { hook_event_name, prompt, session_id: 'e2e-measured-loop' }
    })
  })
  if (response.status !== 204) throw new Error('Hook rejected: ' + response.status)
}

async function work() {
  const approach = received.match(/Approach to take: (\\w+)/)?.[1]
  const n = Number(
    [...received.matchAll(/This is iteration (\\d+)/g)].at(-1)?.[1] ?? (approach ? 1 : 0)
  )
  if (n <= finished) return
  finished = n
  await report('UserPromptSubmit', approach ?? 'iteration ' + n)
  const files = approach ? approaches[approach] : results[n - 1]
  for (const [file, content] of Object.entries(files ?? {})) writeFileSync(file, content)
  await report('Stop')
}

process.stdin.setRawMode?.(true)
process.stdin.on('data', (chunk) => {
  received += chunk
  // the paste and its submit key arrive apart, and a turn may only start after both
  clearTimeout(pending)
  pending = setTimeout(work, 1_500)
})
// Claude's composer, without which the host waits two minutes for one before it sends a prompt
process.stdout.write('\\x1b[?2004h\\x1b[?2031h❯\\u00a0')
setInterval(() => {}, 60_000)
`)
}
