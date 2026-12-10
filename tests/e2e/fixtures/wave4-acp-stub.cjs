const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')

const [, , agent, ...args] = process.argv
const kimi = agent === 'kimi'
if (args.includes('--version')) {
  console.log(kimi ? 'Kimi Code 2.5.0' : 'GitHub Copilot CLI 1.0.119.')
  process.exit(0)
}
if (!args.includes(kimi ? 'acp' : '--acp')) {
  process.exit(1)
}

const permissionId = kimi ? 'permission_mode' : 'allow_all'
const ask = kimi ? 'default' : 'off'
let permission = kimi ? 'auto' : 'on'
const select = (id, name, category, currentValue, values) => ({
  id,
  name,
  category,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value }))
})
const configOptions = () => [
  select(permissionId, 'Permission', kimi ? 'mode' : 'permissions', permission, [
    ask,
    ...(kimi ? ['yolo', 'auto'] : ['auto', 'on'])
  ]),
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
      if (params.configId === permissionId) {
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
