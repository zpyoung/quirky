const { randomUUID } = require('node:crypto')
const { lstatSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')

const [, , agent, ...args] = process.argv
const specs = {
  kimi: {
    version: 'Kimi Code 2.5.0',
    key: 'permission_mode',
    initial: 'auto',
    choices: ['default', 'yolo', 'auto']
  },
  copilot: {
    version: 'GitHub Copilot CLI 1.0.119.',
    key: 'allow_all',
    initial: 'on',
    choices: ['off', 'auto', 'on']
  },
  cursor: { version: '2026.10.22-build', initial: 'ask' },
  hermes: {
    version: '0.23.0',
    key: 'edit_policy',
    initial: 'session',
    choices: ['ask', 'workspace_session', 'session']
  },
  antigravity: {
    version: 'agy 1.5.5',
    key: 'mode',
    initial: 'accept-edits',
    choices: ['default', 'accept-edits']
  }
}
const spec = specs[agent]
if (args.includes('--version')) {
  console.log(spec.version)
  process.exit(0)
}
if (!args.includes(agent === 'copilot' ? '--acp' : 'acp') || args.includes('--force')) {
  process.exit(1)
}
if (agent === 'antigravity') {
  const home = process.env.GEMINI_HOME
  const appData = home && join(home, 'antigravity-acp')
  if (
    args.includes('--dangerously-skip-permissions') ||
    !appData ||
    process.env.TMPDIR !== home ||
    !lstatSync(join(appData, 'conversations')).isSymbolicLink() ||
    readFileSync(join(appData, 'antigravity-oauth-token'), 'utf8') !== 'scripted-e2e-login'
  ) {
    process.exit(1)
  }
}

let permission = spec.initial
const select = (id, name, category, currentValue, values) => ({
  id,
  name,
  category,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value }))
})
const configOptions = () => [
  ...(spec.key
    ? [
        select(
          spec.key,
          'Permission',
          agent === 'copilot' ? 'permissions' : 'mode',
          permission,
          spec.choices
        )
      ]
    : []),
  select('model', 'Model', 'model', 'stub-model', ['stub-model'])
]
const write = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) {
    return
  }
  const reply = (result) => write({ id, result })
  switch (method) {
    case 'initialize':
      reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { delete: {} } }
      })
      break
    case 'cursor/list_available_models':
      reply({ models: [{ value: 'default', name: 'Auto' }] })
      break
    case 'session/new':
      reply({ sessionId: randomUUID(), configOptions: configOptions() })
      break
    case 'session/load':
      reply({ configOptions: configOptions() })
      break
    case 'session/delete':
      reply({})
      break
    case 'session/set_config_option':
      if (params.configId === spec.key) {
        permission = params.value
      }
      reply({ configOptions: configOptions() })
      break
    case 'session/prompt':
      write({
        method: 'session/update',
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `${agent} replied with permission ${permission}.` }
          }
        }
      })
      reply({ stopReason: 'end_turn' })
      break
    default:
      write({ id, error: { code: -32601, message: 'Method not found' } })
  }
})
