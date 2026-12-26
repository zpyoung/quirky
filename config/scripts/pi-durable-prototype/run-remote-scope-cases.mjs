import { spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import { writeDigest } from '../../../plugins/pi-durable/worker/durable-tools.mjs'

const { values: options } = parseArgs({ options: { out: { type: 'string' } } })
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

/**
 * One remote execution host as its own process: the workspace and receipts live only there,
 * and every scope decision is made there. This process is the client; it holds no path the
 * executor trusts.
 */
async function openRemote() {
  const base = await mkdtemp(join(tmpdir(), 'quirky-remote-scope-'))
  const remoteRoot = join(base, 'remote-workspace')
  const receiptsDir = join(base, 'receipts')
  const clientRoot = join(base, 'client-workspace')
  await mkdir(remoteRoot, { recursive: true })
  await mkdir(receiptsDir, { recursive: true })
  await mkdir(clientRoot, { recursive: true })
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(import.meta.dirname, 'remote-executor-host.mjs')],
    {
      env: { ...process.env, REMOTE_WORKSPACE: remoteRoot, REMOTE_RECEIPTS: receiptsDir },
      stdio: ['pipe', 'pipe', 'inherit']
    }
  )
  const pending = new Map()
  let seq = 0
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.trim()) {
      return
    }
    const reply = JSON.parse(line)
    pending.get(reply.seq)?.(reply)
    pending.delete(reply.seq)
  })
  const call = (kind, payload = {}) => {
    seq += 1
    const mine = seq
    return new Promise((resolve) => {
      pending.set(mine, resolve)
      child.stdin.write(`${JSON.stringify({ seq: mine, kind, ...payload })}\n`)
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
  return {
    base,
    remoteRoot,
    clientRoot,
    call,
    approve,
    write,
    async close() {
      child.kill()
      await rm(base, { recursive: true, force: true })
    }
  }
}

async function writeLandsOnlyOnTheOwner() {
  const remote = await openRemote()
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

async function symlinkEscapeRefusedRemotely() {
  const remote = await openRemote()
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

await writeLandsOnlyOnTheOwner()
await symlinkEscapeRefusedRemotely()
await revokedGrantRefusesAfterApproval()
await movedRootRefusesRemotely()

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
