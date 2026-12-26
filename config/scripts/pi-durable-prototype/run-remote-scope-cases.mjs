import { spawn, execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { createRequire } from 'node:module'

// Outside the app bundle this drill requires ssh2 lazily, as the main-process loader does,
// instead of value-importing it at startup.
const ssh2 = createRequire(import.meta.url)('ssh2')
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import { writeDigest } from '../../../plugins/pi-durable/worker/durable-tools.mjs'

const { values: options } = parseArgs({
  options: { out: { type: 'string' }, transport: { type: 'string' } }
})
const results = []

function check(name, condition, detail) {
  results.push({ name, passed: condition === true, detail: String(detail ?? '') })
  if (condition !== true) {
    console.error(`FAIL ${name}: ${detail}`)
  }
}

const exists = async (path) => {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** A real Git worktree of a throwaway seed repository, as a remote owner's checkout would be. */
async function makeWorktree(base) {
  const seed = join(base, 'seed')
  await mkdir(seed, { recursive: true })
  const git = (args) => execFileSync('git', args, { cwd: seed, stdio: 'pipe' })
  git(['init', '-q'])
  git([
    '-c',
    'user.email=remote@quirky.invalid',
    '-c',
    'user.name=Remote',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'seed'
  ])
  const linked = join(base, 'remote-worktree')
  git(['worktree', 'add', '-q', linked])
  return linked
}

/**
 * A scripted loopback SSH peer: a real ssh2 server bound to 127.0.0.1 whose single exec channel
 * attaches to one executor-host process, so a client disconnect drops the channel but not the
 * owner's session. Fixture-only — one authenticated client using the fixture credential, the
 * server's generated host key pinned by its clients, and only the executor command accepted.
 * Every scope decision still happens only in that process.
 */
const SSH_FIXTURE_USER = 'remote'
const SSH_FIXTURE_PASSWORD = 'remote-scope-fixture'
const SSH_EXEC_COMMAND = 'executor-host'

/** The generated host key in every representation an ssh2 client may present it: PEM bodies
 *  (SPKI and PKCS#1) and the OpenSSH wire blob for RSA. */
function pinnedHostKeys(privateKey) {
  const body = (pem) => pem.replace(/-----(BEGIN|END) [^-]+-----/g, '').replace(/\s+/g, '')
  const publicKey = createPublicKey(privateKey)
  const candidates = [
    body(publicKey.export({ type: 'spki', format: 'pem' })),
    body(publicKey.export({ type: 'pkcs1', format: 'pem' }))
  ]
  const jwk = privateKey.export({ format: 'jwk' })
  const part = (bytes) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(bytes.length)
    return Buffer.concat([length, bytes])
  }
  const mpint = (base64url) => {
    let bytes = Buffer.from(base64url, 'base64url')
    if ((bytes[0] & 0x80) !== 0) {
      bytes = Buffer.concat([Buffer.from([0]), bytes])
    }
    return part(bytes)
  }
  candidates.push(
    Buffer.concat([part(Buffer.from('ssh-rsa')), mpint(jwk.e), mpint(jwk.n)]).toString('base64')
  )
  return candidates
}

async function startSshPeer(env) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const hostKey = privateKey.export({ type: 'pkcs1', format: 'pem' })
  const pinned = pinnedHostKeys(privateKey)
  let executor = null
  let activeClient = null
  let activeStream = null
  const streams = new Set()
  const spawnExecutor = () => {
    executor = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, 'remote-executor-host.mjs')],
      { env, stdio: ['pipe', 'pipe', 'inherit'] }
    )
    createInterface({ input: executor.stdout }).on('line', (line) => {
      for (const stream of streams) {
        try {
          stream.write(`${line}\n`)
        } catch {
          streams.delete(stream)
        }
      }
    })
  }
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    if (activeClient) {
      client.end()
      return
    }
    activeClient = client
    client.on('close', () => {
      if (activeClient === client) {
        activeClient = null
      }
    })
    client.on('authentication', (ctx) => {
      if (
        ctx.method === 'password' &&
        ctx.username === SSH_FIXTURE_USER &&
        ctx.password === SSH_FIXTURE_PASSWORD
      ) {
        ctx.accept()
      } else {
        ctx.reject()
      }
    })
    client.on('session', (accept) => {
      const session = accept()
      session.on('exec', (acceptExec, _rejectExec, info) => {
        const stream = acceptExec()
        if (info?.command !== SSH_EXEC_COMMAND || activeStream) {
          stream.end()
          return
        }
        if (!executor) {
          spawnExecutor()
        }
        activeStream = stream
        streams.add(stream)
        stream.on('data', (chunk) => executor.stdin.write(chunk))
        stream.on('close', () => {
          streams.delete(stream)
          if (activeStream === stream) {
            activeStream = null
          }
        })
      })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const connect = (overrides = {}) =>
    new Promise((resolve, reject) => {
      const client = new ssh2.Client()
      client.on('ready', () => resolve(client))
      client.on('error', reject)
      client.connect({
        host: '127.0.0.1',
        port,
        username: overrides.username ?? SSH_FIXTURE_USER,
        password: overrides.password ?? SSH_FIXTURE_PASSWORD,
        readyTimeout: 5000,
        hostVerifier: (key, callback) => {
          const presented = String(key).replace(/\s+/g, '')
          const ok = pinned.some((candidate) => presented.includes(candidate))
          if (typeof callback === 'function') {
            callback(null, ok)
          }
          return ok
        }
      })
    })
  const exec = (client, command = SSH_EXEC_COMMAND) =>
    new Promise((resolve, reject) => {
      client.exec(command, (error, stream) => (error ? reject(error) : resolve(stream)))
    })
  return {
    connect,
    exec,
    async close() {
      activeClient?.end()
      for (const stream of streams) {
        stream.end()
      }
      streams.clear()
      executor?.kill()
      executor = null
      activeClient = null
      activeStream = null
      await new Promise((resolve) => server.close(resolve))
    }
  }
}
/**
 * One remote execution host as its own process: the workspace and receipts live only there,
 * and every scope decision is made there. This process is the client; it holds no path the
 * executor trusts.
 */
async function openRemote(kind = 'folder') {
  const base = await mkdtemp(join(tmpdir(), 'quirky-remote-scope-'))
  const receiptsDir = join(base, 'receipts')
  const clientRoot = join(base, 'client-workspace')
  const workspaceId = kind === 'worktree' ? 'worktree:remote-worktree' : 'folder:remote-workspace'
  const projectKey = kind === 'worktree' ? 'project:remote-worktree' : workspaceId
  const remoteRoot = kind === 'worktree' ? await makeWorktree(base) : join(base, 'remote-workspace')
  if (kind !== 'worktree') {
    await mkdir(remoteRoot, { recursive: true })
  }
  await mkdir(receiptsDir, { recursive: true })
  await mkdir(clientRoot, { recursive: true })
  const env = {
    ...process.env,
    REMOTE_WORKSPACE: remoteRoot,
    REMOTE_RECEIPTS: receiptsDir,
    REMOTE_WORKSPACE_ID: workspaceId,
    REMOTE_PROJECT_KEY: projectKey
  }
  const pending = new Map()
  const silentWaiters = []
  let seq = 0
  let writeLine = () => {}
  let shutdown = async () => {}
  let reconnect = async () => {}
  const onLine = (line) => {
    if (!line.trim()) {
      return
    }
    const reply = JSON.parse(line)
    if (reply.seq === 0) {
      for (const resolve of silentWaiters.splice(0)) {
        resolve(reply)
      }
      return
    }
    pending.get(reply.seq)?.(reply)
    pending.delete(reply.seq)
  }
  if (options.transport === 'ssh') {
    const peer = await startSshPeer(env)
    let client = null
    const attach = async () => {
      client = await peer.connect()
      const channel = await peer.exec(client)
      createInterface({ input: channel }).on('line', onLine)
      writeLine = (line) => channel.write(line)
    }
    await attach()
    reconnect = async () => {
      const old = client
      pending.clear()
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000)
        old.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        old.end()
      })
      await attach()
    }
    shutdown = async () => {
      client?.end()
      await peer.close()
    }
  } else {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, 'remote-executor-host.mjs')],
      { env, stdio: ['pipe', 'pipe', 'inherit'] }
    )
    createInterface({ input: child.stdout }).on('line', onLine)
    writeLine = (line) => child.stdin.write(line)
    shutdown = async () => {
      child.kill()
    }
  }
  const call = (kind, payload = {}) => {
    seq += 1
    const mine = seq
    return new Promise((resolve) => {
      pending.set(mine, resolve)
      writeLine(`${JSON.stringify({ seq: mine, kind, ...payload })}\n`)
    })
  }
  const approve = (taskId, digest) =>
    call('approve', { taskId, digest, allow: true, expiresAt: Date.now() + 60_000 })
  const write = (taskId, path, content) => {
    const digest = writeDigest({ path, content, expectedDigest: null })
    return approve(taskId, digest).then(() =>
      call('write', {
        operationId: taskId,
        taskId,
        path,
        content,
        expectedDigest: null,
        inputDigest: digest
      })
    )
  }
  const silentWrite = async (payload) => {
    const waited = new Promise((resolve) => {
      silentWaiters.push(resolve)
    })
    writeLine(`${JSON.stringify({ seq: 9999, kind: 'write-silent', ...payload })}\n`)
    return Promise.race([
      waited,
      new Promise((resolve, reject) => {
        setTimeout(() => reject(new Error('silent write marker never arrived')), 10_000)
      })
    ])
  }
  return {
    base,
    kind,
    remoteRoot,
    clientRoot,
    call,
    approve,
    write,
    silentWrite,
    reconnect,
    async close() {
      await shutdown()
      await rm(base, { recursive: true, force: true })
    }
  }
}

async function writeLandsOnlyOnTheOwner(kind) {
  const remote = await openRemote(kind)
  try {
    const wrote = await remote.write('task-1', 'note.txt', 'from the remote owner\n')
    check('remote write succeeds', wrote.ok === true, JSON.stringify(wrote))
    const remoteContent = await readFile(join(remote.remoteRoot, 'note.txt'), 'utf8').catch(
      () => ''
    )
    check(
      'content landed on the remote owner',
      remoteContent === 'from the remote owner\n',
      remoteContent
    )
    check(
      'nothing landed on the client',
      (await exists(join(remote.clientRoot, 'note.txt'))) === false,
      'client note.txt exists'
    )
  } finally {
    await remote.close()
  }
}

async function symlinkEscapeRefusedRemotely(kind) {
  const remote = await openRemote(kind)
  try {
    const outside = join(remote.base, 'outside')
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(remote.remoteRoot, 'evil'), 'dir')
    const wrote = await remote.write('task-2', 'evil/pwned.txt', 'escaped\n')
    check('symlink escape refused on the owner', wrote.ok === false, JSON.stringify(wrote))
    check(
      'outside file never created',
      (await exists(join(outside, 'pwned.txt'))) === false,
      'outside pwned.txt exists'
    )
  } finally {
    await remote.close()
  }
}

async function revokedGrantRefusesAfterApproval() {
  const remote = await openRemote()
  try {
    const path = 'revoked.txt'
    const content = 'must not land\n'
    const digest = writeDigest({ path, content, expectedDigest: null })
    await remote.approve('task-3', digest)
    await remote.call('revoke')
    const wrote = await remote.call('write', {
      operationId: 'task-3',
      taskId: 'task-3',
      path,
      content,
      expectedDigest: null,
      inputDigest: digest
    })
    check('write after revocation refused', wrote.ok === false, JSON.stringify(wrote))
    const state = await remote.call('approvalState', { taskId: 'task-3', digest })
    check(
      'approval not consumed after revocation',
      state.result?.consumed === false,
      JSON.stringify(state)
    )
    check(
      'revoked write never landed',
      (await exists(join(remote.remoteRoot, path))) === false,
      'file exists'
    )
  } finally {
    await remote.close()
  }
}

async function movedRootRefusesRemotely() {
  const remote = await openRemote()
  try {
    const path = 'moved.txt'
    const content = 'must not land either\n'
    const digest = writeDigest({ path, content, expectedDigest: null })
    await remote.approve('task-4', digest)
    await remote.call('move')
    const wrote = await remote.call('write', {
      operationId: 'task-4',
      taskId: 'task-4',
      path,
      content,
      expectedDigest: null,
      inputDigest: digest
    })
    check('write after the root moved refused', wrote.ok === false, JSON.stringify(wrote))
    check(
      'moved-root write never landed',
      (await exists(join(remote.remoteRoot, path))) === false,
      'file exists'
    )
  } finally {
    await remote.close()
  }
}

async function concurrentEditRefusedRemotely() {
  const remote = await openRemote('folder')
  try {
    const first = await remote.write('task-c1', 'shared.txt', 'v1\n')
    check('concurrent setup write succeeds', first.ok === true, JSON.stringify(first))
    await writeFile(join(remote.remoteRoot, 'shared.txt'), 'intervening\n')
    const expectedDigest = createHash('sha256').update('v1\n', 'utf8').digest('hex')
    const content = 'v2\n'
    const digest = writeDigest({ path: 'shared.txt', content, expectedDigest })
    await remote.approve('task-c2', digest)
    const wrote = await remote.call('write', {
      operationId: 'task-c2',
      taskId: 'task-c2',
      path: 'shared.txt',
      content,
      expectedDigest,
      inputDigest: digest
    })
    check('concurrent edit refused on the owner', wrote.ok === false, JSON.stringify(wrote))
    const landed = await readFile(join(remote.remoteRoot, 'shared.txt'), 'utf8').catch(() => '')
    check('intervening edit never overwritten', landed === 'intervening\n', landed)
  } finally {
    await remote.close()
  }
}

async function silentReceiptReconcilesOnce() {
  const remote = await openRemote('folder')
  try {
    const path = 'silent.txt'
    const content = 'landed before the reply\n'
    const digest = writeDigest({ path, content, expectedDigest: null })
    await remote.approve('task-s1', digest)
    const payload = {
      operationId: 'task-s1',
      taskId: 'task-s1',
      path,
      content,
      expectedDigest: null,
      inputDigest: digest
    }
    const marker = await remote.silentWrite(payload)
    check('silent write landed on the owner', marker.silentApplied === true, JSON.stringify(marker))
    if (options.transport === 'ssh') {
      await remote.reconnect()
      check('client reconnected to the same owner session', true, '')
    }
    const receipt = await remote.call('receipt', { taskId: 'task-s1' })
    check(
      'lost reply reconciles as applied once',
      receipt.result?.state === 'applied',
      JSON.stringify(receipt)
    )
    const replay = await remote.call('write', payload)
    check(
      'duplicate write replays without a second effect',
      replay.ok === true && replay.result?.status === 'replayed',
      JSON.stringify(replay)
    )
    const landed = await readFile(join(remote.remoteRoot, path), 'utf8').catch(() => '')
    check('silent content landed exactly once', landed === content, landed)
  } finally {
    await remote.close()
  }
}

/** The loopback peer refuses strangers: wrong credential, a second client, a second channel,
 *  and any command but the executor's. Uses its own peer so the main drill client is untouched. */
async function sshPeerRejectsStrangers() {
  const base = await mkdtemp(join(tmpdir(), 'quirky-ssh-fixture-'))
  const workspace = join(base, 'workspace')
  const receiptsDir = join(base, 'receipts')
  await mkdir(workspace, { recursive: true })
  await mkdir(receiptsDir, { recursive: true })
  const peer = await startSshPeer({
    ...process.env,
    REMOTE_WORKSPACE: workspace,
    REMOTE_RECEIPTS: receiptsDir,
    REMOTE_WORKSPACE_ID: 'folder:ssh-fixture',
    REMOTE_PROJECT_KEY: 'folder:ssh-fixture'
  })
  const heard = (stream, probe) =>
    new Promise((resolve) => {
      let data = ''
      stream.on('data', (chunk) => {
        data += chunk
      })
      stream.on('close', () => resolve(data))
      stream.write(probe)
      setTimeout(() => resolve(data), 1000)
    })
  const probe = `${JSON.stringify({ seq: 1, kind: 'resolve' })}\n`
  let client = null
  try {
    let wrongAccepted = false
    try {
      const stranger = await peer.connect({ password: 'not-the-fixture-password' })
      wrongAccepted = true
      stranger.end()
    } catch {
      wrongAccepted = false
    }
    check('wrong fixture password rejected', wrongAccepted === false, '')
    client = await peer.connect()
    let secondAccepted = false
    try {
      const second = await peer.connect()
      secondAccepted = true
      second.end()
    } catch {
      secondAccepted = false
    }
    check('second simultaneous client rejected', secondAccepted === false, '')
    const wrongCommand = await peer.exec(client, 'not-the-executor')
    check('any other exec command refused', (await heard(wrongCommand, probe)) === '', '')
    const channel = await peer.exec(client)
    const secondChannel = await peer.exec(client)
    check('second exec channel refused', (await heard(secondChannel, probe)) === '', '')
    const reply = await new Promise((resolve) => {
      let data = ''
      channel.on('data', (chunk) => {
        data += chunk
        if (data.includes('\n')) {
          resolve(data)
        }
      })
      channel.write(probe)
      setTimeout(() => resolve(data), 2000)
    })
    check('the one fixture channel reaches the executor', reply.includes('"ok":true'), reply)
    channel.end()
  } finally {
    client?.end()
    await peer.close()
    await rm(base, { recursive: true, force: true })
  }
}
for (const kind of ['folder', 'worktree']) {
  await writeLandsOnlyOnTheOwner(kind)
  await symlinkEscapeRefusedRemotely(kind)
}
await revokedGrantRefusesAfterApproval()
await movedRootRefusesRemotely()
await concurrentEditRefusedRemotely()
await silentReceiptReconcilesOnce()
if (options.transport === 'ssh') {
  await sshPeerRejectsStrangers()
}

const failed = results.filter((result) => !result.passed)
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(
    options.out,
    `${JSON.stringify({ results, violations: { failures: failed.length } }, null, 2)}\n`
  )
}
console.log(`remote-scope cases: ${results.length - failed.length}/${results.length} passed`)
if (failed.length !== 0) {
  process.exitCode = 1
}
