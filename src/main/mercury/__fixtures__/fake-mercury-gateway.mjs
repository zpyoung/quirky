// A stand-in for `hermes-gateway gateway run --require-execution-policy --host-key-stdin`, close
// enough to the pinned fork's control socket, startup record and native socket for Quirky's owner
// supervision tests. Its behaviour comes from `<data-dir>/fake-mode`, since the owner's environment
// is sanitized; what it observed is written to `<data-dir>/fake-observed.json`.
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'

const args = process.argv.slice(2)
const dataDir = realpathSync(args[args.indexOf('--data-dir') + 1])
const mode = existsSync(join(dataDir, 'fake-mode'))
  ? readFileSync(join(dataDir, 'fake-mode'), 'utf8').trim()
  : 'ok'
const observed = { argv: args, envNames: Object.keys(process.env).sort(), verbs: [] }
const record = () => writeFileSync(join(dataDir, 'fake-observed.json'), JSON.stringify(observed))
const instanceId = randomBytes(8).toString('hex')
const authorityEpoch = 1 + (existsSync(join(dataDir, 'fake-epoch')) ? 1 : 0)
writeFileSync(join(dataDir, 'fake-epoch'), String(authorityEpoch))
const tickets = new Set()
let state = 'ready'

// raw reads, as the fork's buffered Stdin does: the first line is the key, then EOF is the
// launcher going away
let stdinBuffer = ''
let stdinEnded = false
const stdinEnd = new Set()
process.stdin.setEncoding('utf8')
const hostKey = await new Promise((resolve) => {
  process.stdin.on('data', (chunk) => {
    stdinBuffer += chunk
    const newline = stdinBuffer.indexOf('\n')
    if (newline !== -1) {
      resolve(stdinBuffer.slice(0, newline).replace(/\r$/, ''))
    }
  })
  process.stdin.on('end', () => {
    stdinEnded = true
    resolve('')
    stdinEnd.forEach((listener) => listener())
  })
})
const parentLifetime = args.includes('--parent-lifetime-stdin')
if (parentLifetime && !args.includes('--host-key-stdin')) {
  process.exit(2)
}
if (parentLifetime && hostKey.length === 0) {
  // the launcher died before the key: fail before binding anything
  process.exit(4)
}
observed.parentLifetime = parentLifetime
observed.hostKeyLength = hostKey.length
observed.hostKeyInArgv = args.some((arg) => hostKey.length > 0 && arg.includes(hostKey))
observed.hostKeyInEnv = Object.values(process.env).some(
  (v) => hostKey.length > 0 && v?.includes(hostKey)
)
record()

if (mode === 'crash') {
  process.stderr.write(`fatal: address already in use ${hostKey}\n`)
  process.exit(3)
}
if (mode === 'hang') {
  setInterval(() => {}, 1000)
} else {
  const http = createServer((_, response) => response.writeHead(404).end())
  const wss = new WebSocketServer({ noServer: true, handleProtocols: () => 'hermes-gateway-v1' })
  http.on('upgrade', (request, socket, head) => {
    const offered = String(request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim())
    const ticket = offered.find((p) => p.startsWith('hermes-gateway-ticket.'))?.slice(22)
    if (!ticket || !tickets.delete(ticket)) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const profileId = mode === 'wrong-profile' ? '/elsewhere' : dataDir
      ws.send(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'event',
          params: {
            type: 'gateway.ready',
            payload: {
              instance_id: instanceId,
              authority_epoch: authorityEpoch,
              profile_id: profileId
            }
          }
        })
      )
      ws.on('message', (data) => {
        const call = JSON.parse(String(data))
        if (call.method === 'runtime.describe') {
          ws.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id: call.id,
              result: {
                instance_id: instanceId,
                profile_id: profileId,
                authority_epoch: authorityEpoch,
                // the combined fork's list, plus a name no Quirky knows
                capabilities: [
                  'session-authority-v1',
                  'execution-policy-v1',
                  'mcp-session-binding-v1',
                  'skill-transfer-v1',
                  'memory-notes-v1',
                  'quirky-spend-grant-v1',
                  'future-extension-v9'
                ],
                authorization: {
                  contract: 'execution-policy-v1',
                  supported_versions: [1],
                  required: mode !== 'optional-policy',
                  methods: ['session.policy.bind']
                },
                mcp_session_binding: {
                  contract: 'mcp-session-binding-v1',
                  versions: [1],
                  headers: ['Quirky-Session-Id']
                },
                budget: { contract: 'quirky-spend-grant-v1', mode: 'off', supported_versions: [1] }
              }
            })
          )
        }
      })
    })
  })
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address()
  const origin = `http://127.0.0.1:${port}`
  // like the fork: a home too long for sun_path binds in a short private folder behind a pointer
  const directSocket = join(dataDir, 'gateway.sock')
  const pointer = join(dataDir, 'gateway.sock.path')
  const socketPath =
    Buffer.byteLength(directSocket) >= 100
      ? join(mkdtempSync('/tmp/qmf-'), 'control.sock')
      : directSocket
  rmSync(directSocket, { force: true })
  rmSync(pointer, { force: true })
  const control = createNetServer((connection) => {
    let buffer = ''
    connection.setEncoding('utf8')
    connection.on('data', (chunk) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline === -1) {
        return
      }
      const request = JSON.parse(buffer.slice(0, newline))
      const { host_key: presented, ...params } = request.params ?? {}
      observed.verbs.push({ verb: request.verb, keyed: presented === hostKey })
      record()
      const reply = (result, error) =>
        connection.end(
          `${JSON.stringify({ protocol: 1, id: request.id, ok: !error, ...(error ? { error } : { result }) })}\n`
        )
      const needsKey = ['session-ticket', 'rust.local-token', 'rust.drain', 'rust.stop'].includes(
        request.verb
      )
      if (needsKey && mode !== 'ignore-key' && presented !== hostKey) {
        reply(null, 'host_key_required')
        return
      }
      if (request.verb === 'identify') {
        reply({
          runtime_protocol: 1,
          state,
          instance_id: instanceId,
          authority_epoch: authorityEpoch,
          api_origin: origin,
          pid: mode === 'misleading-pid' ? process.ppid : process.pid,
          hermes_home: dataDir,
          capabilities: ['execution-policy-v1']
        })
      } else if (request.verb === 'session-ticket') {
        const ticket = randomBytes(16).toString('hex')
        tickets.add(ticket)
        reply({
          ticket,
          profile_id: dataDir,
          instance_id: instanceId,
          authority_epoch: authorityEpoch,
          runtime_protocol: 1,
          expires_in_seconds: 30
        })
      } else if (request.verb === 'rust.drain') {
        state = 'draining'
        reply({ state: 'draining', remaining_ms: Math.min(params.grace_ms ?? 0, 50) })
        const exit = () => setTimeout(() => process.exit(0), mode === 'slow-drain' ? 60_000 : 30)
        // as the real owner does, a settled drain still waits for the launcher's stdin to close
        if (parentLifetime && !stdinEnded) {
          stdinEnd.add(exit)
        } else {
          exit()
        }
      } else if (request.verb === 'rust.stop') {
        reply({ stopping: true })
        setTimeout(() => process.exit(0), 10)
      } else {
        reply(null, 'unknown_verb')
      }
    })
  })
  await new Promise((resolve) => control.listen(socketPath, resolve))
  chmodSync(socketPath, 0o600)
  if (socketPath !== directSocket) {
    writeFileSync(pointer, socketPath, { mode: 0o600 })
  }
  const host = mode === 'non-loopback' ? '0.0.0.0' : '127.0.0.1'
  process.stdout.write(
    `${JSON.stringify({
      implementation: 'hermes-rust',
      http_url: `http://${host}:${port}`,
      websocket_url: `ws://${host}:${port}/api/ws`,
      token_file: join(dataDir, 'gateway.token'),
      protocol: 'hermes-gateway-v1',
      scope: 'documented subset'
    })}\n`
  )
  if (parentLifetime) {
    // the same drain rust.drain starts: fence intake, settle, exit 0 and remove the endpoint
    const drainOnEnd = () => {
      state = 'draining'
      process.stderr.write(
        'The launcher closed standard input; draining for up to 15s before exit\n'
      )
      setTimeout(() => {
        rmSync(socketPath, { force: true })
        process.exit(0)
      }, 30)
    }
    if (stdinEnded) {
      drainOnEnd()
    } else {
      stdinEnd.add(drainOnEnd)
    }
  }
  process.on('SIGTERM', () => {
    rmSync(socketPath, { force: true })
    process.exit(0)
  })
}
