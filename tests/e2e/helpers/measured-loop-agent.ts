import { createFakeLoopAgent, type FakeLoopAgent } from './idle-loop-agent'

/**
 * A stand-in for `claude` that writes `results[n - 1]` into its workspace in iteration `n`, then
 * reports a finished turn through the agent hooks. Each result maps a file name to its content.
 */
export function createMeasuredLoopAgent(results: readonly Record<string, string>[]): FakeLoopAgent {
  return createFakeLoopAgent(`
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const results = ${JSON.stringify(results)}
let received = ''
let finished = 0
let pending = null

// the agent outlives a restart of the app, which then listens elsewhere and says where in this file
function hookEnvironment() {
  const { env } = process
  const file = env.QUIRKY_AGENT_HOOK_ENDPOINT
  const published = file && existsSync(file) ? readFileSync(file, 'utf8') : ''
  const entries = [...published.matchAll(/^(\\w+)=(.+)$/gm)].map(([, name, value]) => [name, value])
  return { ...env, ...Object.fromEntries(entries) }
}

async function report(hook_event_name, prompt) {
  const env = hookEnvironment()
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
  const n = Number([...received.matchAll(/This is iteration (\\d+)/g)].at(-1)?.[1] ?? 0)
  if (n <= finished) return
  finished = n
  await report('UserPromptSubmit', 'iteration ' + n)
  for (const [file, content] of Object.entries(results[n - 1] ?? {})) writeFileSync(file, content)
  await report('Stop')
}

process.stdin.setRawMode?.(true)
process.stdin.on('data', (chunk) => {
  received += chunk
  // the paste and its submit key arrive apart, and a turn may only start after both
  clearTimeout(pending)
  pending = setTimeout(work, 1_500)
})
setInterval(() => {}, 60_000)
`)
}
