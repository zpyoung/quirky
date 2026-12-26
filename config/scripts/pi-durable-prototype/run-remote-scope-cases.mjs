import { spawn, execFileSync } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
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
 * owner's session. Fixture-only — one authenticated client using an ephemeral generated
 * credential, the server's generated host key pinned by its clients, and only the executor
 * command accepted.
 * Every scope decision still happens only in that process.
 */
const SSH_FIXTURE_USER = 'remote'
const SSH_EXEC_COMMAND = 'executor-host'

async function startSshPeer(env) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const hostKey = privateKey.export({ type: 'pkcs1', format: 'pem' })
  const parsedHostKey = ssh2.utils.parseKey(hostKey)
  if (parsedHostKey instanceof Error) {
    throw parsedHostKey
  }
  const pinnedHostKey = parsedHostKey.getPublicSSH()
  if (!Buffer.isBuffer(pinnedHostKey)) {
    throw new Error('ssh fixture host key has no public SSH form')
  }
  const fixturePassword = randomBytes(18).toString('base64url')
  let executor = null
  let activeClient = null
  let activeStream = null
  const streams = new Set()
  let releaseWaiters = []
  const releaseAdmission = () => {
    if (activeClient || activeStream) {
      return
    }
    for (const resolve of releaseWaiters.splice(0)) {
      resolve()
    }
  }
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
    executor.on('exit', () => {
      for (const stream of streams) {
        stream.end()
      }
      streams.clear()
    })
  }
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (
        ctx.method === 'password' &&
        ctx.username === SSH_FIXTURE_USER &&
        ctx.password === fixturePassword &&
        !activeClient
      ) {
        ctx.accept()
      } else {
        ctx.reject()
      }
    })
    client.on('ready', () => {
      if (activeClient) {
        client.end()
        return
      }
      activeClient = client
      client.on('close', () => {
        if (activeClient === client) {
          activeClient = null
        }
        releaseAdmission()
      })
    })
    client.on('session', (accept) => {
      const session = accept()
      session.on('exec', (acceptExec, rejectExec, info) => {
        if (info?.command !== SSH_EXEC_COMMAND || activeStream) {
          rejectExec()
          return
        }
        const stream = acceptExec()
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
          releaseAdmission()
        })
      })
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const connect = (overrides = {}) =>
    new Promise((resolve, reject) => {
      const client = new ssh2.Client()
      const fail = (error) => {
        client.end()
        reject(error)
      }
      client.on('ready', () => resolve(client))
      client.on('error', fail)
      client.on('close', () => fail(new Error('SSH fixture closed before ready')))
      client.connect({
        host: '127.0.0.1',
        port,
        username: overrides.username ?? SSH_FIXTURE_USER,
        password: overrides.password ?? fixturePassword,
        readyTimeout: 5000,
        hostVerifier: (key) => Buffer.isBuffer(key) && key.equals(pinnedHostKey)
      })
    })
  const exec = (client, command = SSH_EXEC_COMMAND) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSH fixture exec timed out')), 10_000)
      client.once('close', () => {
        clearTimeout(timer)
        reject(new Error('SSH fixture client closed during exec'))
      })
      client.exec(command, (error, stream) => {
        clearTimeout(timer)
        if (error) {
          reject(error)
        } else {
          resolve(stream)
        }
      })
    })
  return {
    connect,
    exec,
    waitForRelease: () =>
      new Promise((resolve, reject) => {
        if (!activeClient && !activeStream) {
          resolve()
          return
        }
        const timer = setTimeout(() => {
          releaseWaiters = releaseWaiters.filter((waiter) => waiter !== onRelease)
          reject(new Error('SSH fixture admission not released'))
        }, 10_000)
        const onRelease = () => {
          clearTimeout(timer)
          resolve()
        }
        releaseWaiters.push(onRelease)
      }),
    async close() {
      activeClient?.end()
      for (const stream of streams) {
        stream.end()
      }
      streams.clear()
      executor?.stdin.end()
      executor?.kill()
      executor = null
      activeClient = null
      activeStream = null
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('SSH fixture server close timed out')),
          10_000
        )
        server.close(() => {
          clearTimeout(timer)
          resolve()
        })
      })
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
  let generation = 0
  let writeLine = () => {}
  let shutdown = async () => {}
  let reconnect = async () => {}
  const transportError = (code, message) => {
    const error = new Error(message)
    error.code = code
    return error
  }
  const failGeneration = (gen) => {
    for (const [seqId, entry] of pending) {
      if (entry.generation === gen) {
        clearTimeout(entry.timer)
        entry.reject(transportError('channel-closed', 'SSH channel closed'))
        pending.delete(seqId)
      }
    }
    for (let index = silentWaiters.length - 1; index >= 0; index -= 1) {
      if (silentWaiters[index].generation === gen) {
        silentWaiters[index].reject(transportError('channel-closed', 'SSH channel closed'))
        silentWaiters.splice(index, 1)
      }
    }
  }
  const makeOnLine = (gen) => (line) => {
    if (!line.trim()) {
      return
    }
    const reply = JSON.parse(line)
    if (reply.seq === 0) {
      for (let index = silentWaiters.length - 1; index >= 0; index -= 1) {
        if (silentWaiters[index].generation === gen) {
          silentWaiters[index].resolve(reply)
          silentWaiters.splice(index, 1)
        }
      }
      return
    }
    const entry = pending.get(reply.seq)
    if (entry) {
      clearTimeout(entry.timer)
      entry.resolve(reply)
      pending.delete(reply.seq)
    }
  }
  if (options.transport === 'ssh') {
    const peer = await startSshPeer(env)
    let client = null
    let channel = null
    const attach = async () => {
      try {
        client = await peer.connect()
        channel = await peer.exec(client)
      } catch (error) {
        client?.end()
        client = null
        channel = null
        throw error
      }
      generation += 1
      const gen = generation
      createInterface({ input: channel }).on('line', makeOnLine(gen))
      channel.on('close', () => failGeneration(gen))
      writeLine = (line) => channel.write(line)
    }
    try {
      await attach()
    } catch (error) {
      await peer.close().catch(() => {})
      throw error
    }
    reconnect = async () => {
      const oldChannel = channel
      const old = client
      oldChannel?.end()
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000)
        old.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
        old.end()
      })
      await peer.waitForRelease()
      await attach()
    }
    shutdown = async () => {
      channel?.end()
      client?.end()
      await peer.close()
    }
  } else {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, 'remote-executor-host.mjs')],
      { env, stdio: ['pipe', 'pipe', 'inherit'] }
    )
    createInterface({ input: child.stdout }).on('line', makeOnLine(0))
    writeLine = (line) => child.stdin.write(line)
    shutdown = async () => {
      child.kill()
    }
  }
  const call = (kind, payload = {}) => {
    seq += 1
    const mine = seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(mine)
        reject(transportError('call-timeout', 'executor call timed out'))
      }, 10_000)
      pending.set(mine, { resolve, reject, generation, timer })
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
    const waited = new Promise((resolve, reject) => {
      silentWaiters.push({ resolve, reject, generation })
    })
    writeLine(`${JSON.stringify({ seq: 9999, kind: 'write-silent', ...payload })}\n`)
    let timer = null
    const timedOut = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('silent write marker never arrived')), 10_000)
    })
    try {
      return await Promise.race([waited, timedOut])
    } finally {
      clearTimeout(timer)
    }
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
    check(
      'symlink escape refused on the owner',
      wrote.ok === false && wrote.code === 'symlink',
      JSON.stringify(wrote)
    )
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
    check(
      'write after revocation refused',
      wrote.ok === false && wrote.code === 'scope-unavailable',
      JSON.stringify(wrote)
    )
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
    const movedRoot = `${remote.remoteRoot}-moved`
    await mkdir(movedRoot, { recursive: true })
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
    check(
      'write after the root moved refused',
      wrote.ok === false && wrote.code === 'moved-root',
      JSON.stringify(wrote)
    )
    check(
      'moved-root write never landed on either path',
      (await exists(join(remote.remoteRoot, path))) === false &&
        (await exists(join(movedRoot, path))) === false,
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
    check(
      'concurrent edit refused on the owner',
      wrote.ok === false && wrote.code === 'preimage-mismatch',
      JSON.stringify(wrote)
    )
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
  const probe = `${JSON.stringify({ seq: 1, kind: 'resolve' })}\n`
  const isAuthDenial = (error) => error instanceof Error && error.level === 'client-authentication'
  const isExecRefusal = (error) => error instanceof Error && error.message === 'Unable to exec'
  let client = null
  try {
    let wrongPasswordDenial = false
    try {
      const stranger = await peer.connect({ password: 'not-the-fixture-password' })
      stranger.end()
    } catch (error) {
      wrongPasswordDenial = isAuthDenial(error)
    }
    check('wrong fixture password rejected as auth denial', wrongPasswordDenial, '')
    client = await peer.connect()
    let secondDenial = false
    try {
      const second = await peer.connect()
      second.end()
    } catch (error) {
      secondDenial = isAuthDenial(error)
    }
    check('second simultaneous client rejected as auth denial', secondDenial, '')
    let wrongCommandRefused = false
    try {
      const wrongCommand = await peer.exec(client, 'not-the-executor')
      wrongCommand.end()
    } catch (error) {
      wrongCommandRefused = isExecRefusal(error)
    }
    check('any other exec command refused', wrongCommandRefused, '')
    const channel = await peer.exec(client)
    let secondChannelRefused = false
    try {
      const secondChannel = await peer.exec(client)
      secondChannel.end()
    } catch (error) {
      secondChannelRefused = isExecRefusal(error)
    }
    check('second exec channel refused', secondChannelRefused, '')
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
