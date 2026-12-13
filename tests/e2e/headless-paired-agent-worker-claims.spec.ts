/**
 * Worker claims on a real execution host: two paired desktops and the host's own CLI, real PTYs
 * from fake agents, and a serve restart. Only the device that launched a worker can claim, read
 * or stop it; the stop takes exactly that process and the sibling keeps answering. Each fake
 * reports its own start, input and exit to a ledger file, so readiness never rests on rendering.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RuntimeClient } from '../../src/cli/runtime/client'
import type { AgentLaunchResult } from '../../src/shared/agent-launch-intent'
import type { BotWorkerProbe, BotWorkerStopOutcome } from '../../src/shared/bots/bot-worker-control'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../src/shared/electron-remote-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import { decodePairingOffer } from '../../src/shared/pairing'
import type { RuntimeCapability } from '../../src/shared/protocol-version'
import {
  PAIRING_CREATE_OFFER_METHOD,
  type PairingCreateOfferResult
} from '../../src/shared/pairing-create-offer-contract'
import { sendRemoteRuntimeRequest } from '../../src/shared/remote-runtime-client'
import type { RuntimeTerminalListResult } from '../../src/shared/runtime-terminal-contracts'
import type { RuntimeWorktreePsSummary } from '../../src/shared/runtime-worktree-contracts'
import { expect, test } from './helpers/quirky-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { readFreshTerminalInventory } from './helpers/terminal-inventory-observation'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'quirky-worker-claims-'))
// a neutral name keeps the sibling a plain command; a `codex` path gets agent startup delivery
const fakeWorker = path.join(scratch, 'fake-worker')
const ledgerPath = path.join(scratch, 'workers.jsonl')
// a fake agent that reports its start, each input line and its exit to the ledger, by its tag
writeFileSync(
  fakeWorker,
  [
    '#!/usr/bin/env node',
    "const { appendFileSync } = require('node:fs')",
    "const tag = process.argv.slice(2).find((arg) => arg.startsWith('tag-')) ?? 'untagged'",
    'const note = (event, extra = {}) => appendFileSync(process.env.QUIRKY_E2E_WORKER_LEDGER,',
    '  JSON.stringify({ event, tag, pid: process.pid, paneKey: process.env.QUIRKY_PANE_KEY ?? null, ...extra }) + "\\n")',
    "note('ready')",
    "process.stdout.write('FAKE_WORKER_READY\\r\\n')",
    "process.stdin.setEncoding('utf8')",
    "let pending = ''",
    "process.stdin.on('data', (data) => {",
    '  pending += data',
    '  const lines = pending.split(/\\r\\n|\\r|\\n/)',
    "  pending = lines.pop() ?? ''",
    '  for (const line of lines) {',
    "    if (line.includes('QUIT')) { note('exit'); process.exit(0) }",
    "    note('line', { text: line })",
    '  }',
    '})',
    'process.stdin.resume()',
    'setInterval(() => {}, 60_000)'
  ].join('\n')
)
chmodSync(fakeWorker, 0o755)
symlinkSync(fakeWorker, path.join(scratch, 'claude'))

const savedPath = process.env.PATH
test.beforeAll(() => {
  // the host resolves `claude` from PATH before it applies the command override; PTYs inherit both
  process.env.PATH = `${scratch}${path.delimiter}${savedPath ?? ''}`
  process.env.QUIRKY_E2E_WORKER_LEDGER = ledgerPath
})
test.afterAll(() => {
  process.env.PATH = savedPath
  delete process.env.QUIRKY_E2E_WORKER_LEDGER
  rmSync(scratch, { recursive: true, force: true })
})

type LedgerEntry = {
  event: string
  tag: string
  pid: number
  paneKey: string | null
  text?: string
}

function ledger(): LedgerEntry[] {
  if (!existsSync(ledgerPath)) {
    return []
  }
  return readFileSync(ledgerPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line): LedgerEntry[] => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits for the tagged process to report it started; on timeout says what the ledger and pane show. */
async function started(tag: string, tail: () => Promise<string>): Promise<LedgerEntry> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const entry = ledger().find((line) => line.event === 'ready' && line.tag === tag)
    if (entry) {
      return entry
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(
    `process ${tag} never started. ledger=${JSON.stringify(ledger())} pane=${JSON.stringify(await tail().catch((error: unknown) => String(error)))}`
  )
}

type Answer<T> = { ok: true; result: T } | { ok: false; code: string; message: string }
type Call = <T>(method: string, params: unknown) => Promise<Answer<T>>

/** A paired desktop of its own, speaking a desktop's capabilities, on a fresh offer: its own device. */
async function pairDesktop(
  client: RuntimeClient
): Promise<{ deviceId: string; call: Call; bare: Call }> {
  const offer = await client.call<PairingCreateOfferResult>(PAIRING_CREATE_OFFER_METHOD, {
    scope: 'runtime'
  })
  if (!offer.result.available) {
    throw new Error('the host could not mint a runtime pairing offer')
  }
  const connection = pairedRuntimeConnectionFromOffer(decodePairingOffer(offer.result.pairingUrl))
  const speaking =
    (capabilities: readonly RuntimeCapability[]): Call =>
    async <T>(method: string, params: unknown): Promise<Answer<T>> => {
      const response = await sendRemoteRuntimeRequest<T>(
        connection,
        method,
        params,
        30_000,
        undefined,
        undefined,
        capabilities
      )
      return response.ok
        ? { ok: true, result: response.result }
        : { ok: false, code: response.error.code, message: response.error.message }
    }
  const call = speaking(ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES)
  // the host re-offers one pending device until it first signs in, so sign in before the next offer
  await must(call, 'status.get', undefined)
  return { deviceId: offer.result.deviceId, call, bare: speaking([]) }
}

async function must<T>(call: Call, method: string, params: unknown): Promise<T> {
  const response = await call<T>(method, params)
  if (!response.ok) {
    throw new Error(`${method}: ${response.code}: ${response.message}`)
  }
  return response.result
}

const cliCall =
  (client: RuntimeClient): Call =>
  async <T>(method: string, params: unknown): Promise<Answer<T>> => {
    try {
      return { ok: true, result: (await client.call<T>(method, params)).result }
    } catch (error) {
      return { ok: false, code: 'error', message: error instanceof Error ? error.message : '' }
    }
  }

async function terminals(client: RuntimeClient, worktreeId: string) {
  const listed = await readFreshTerminalInventory(
    async () =>
      (
        await client.call<RuntimeTerminalListResult>('terminal.list', {
          worktree: `id:${worktreeId}`,
          limit: 20,
          requireFreshPtyLiveness: true
        })
      ).result
  )
  return listed?.terminals.filter((terminal) => terminal.worktreeId === worktreeId) ?? null
}

async function output(client: RuntimeClient, handle: string): Promise<string> {
  const read = await client.call<{ terminal: { tail: string[] } }>('terminal.read', {
    terminal: handle,
    limit: 200
  })
  return read.result.terminal.tail.join('\n')
}

test('only the launching paired device claims, reads and stops its worker, across a restart', async ({
  testRepoPath
}) => {
  test.setTimeout(300_000)
  const host = await launchHeadlessPairedRuntimeHost({
    pinnedServePort: true,
    initialSettings: { agentCmdOverrides: { claude: fakeWorker }, disabledTuiAgents: [] }
  })
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    const { worktrees } = (
      await host.client.call<{ worktrees: RuntimeWorktreePsSummary[] }>('worktree.ps', {
        limit: 1_000
      })
    ).result
    const worktreeId = worktrees.find((row) => row.path === testRepoPath)?.worktreeId ?? ''
    expect(worktreeId, 'the host lists the repo workspace').not.toBe('')

    const lead = await pairDesktop(host.client)
    const other = await pairDesktop(host.client)
    expect(other.deviceId).not.toBe(lead.deviceId)
    const cli = cliCall(host.client)

    const launchParams = (tag: string) => ({
      agent: 'claude',
      surface: 'terminal',
      target: { kind: 'existing', worktree: `id:${worktreeId}` },
      presentation: 'background',
      agentArgs: tag
    })
    // a paired client that doesn't declare agent.launch.v2, as an older desktop, is refused
    const older = await lead.bare('agent.launch', launchParams('tag-older'))
    expect(older.ok ? 'launched' : older.message).toContain('agent_launch_unsupported')

    const launchWorker = async (tag: string): Promise<{ handle: string; pid: number }> => {
      const launched = await test.step(`setup: launch ${tag}`, () =>
        must<AgentLaunchResult>(lead.call, 'agent.launch', launchParams(tag)))
      if (launched.outcome.kind !== 'terminal') {
        throw new Error(`expected a terminal worker, got ${launched.outcome.kind}`)
      }
      const handle = launched.outcome.handle
      const ready = await test.step(`readiness: ${tag} process starts`, () =>
        started(tag, () => output(host.client, handle)))
      return { handle, pid: ready.pid }
    }
    const siblingHandle = (
      await test.step('setup: create the sibling terminal', () =>
        host.client.call<{ terminal: { handle: string } }>('terminal.create', {
          worktree: `id:${worktreeId}`,
          title: 'Sibling',
          command: `${fakeWorker} tag-sibling`
        }))
    ).result.terminal.handle
    const sibling = {
      handle: siblingHandle,
      pid: (
        await test.step('readiness: sibling process starts', () =>
          started('tag-sibling', () => output(host.client, siblingHandle)))
      ).pid
    }
    const worker = await launchWorker('tag-worker')
    expect(ledger().some((line) => line.tag === 'tag-older')).toBe(false)

    const claimParams = (handle: string, attempt = 1) => ({
      assignmentId: 'basg_e2e_fix',
      attempt,
      worker: { kind: 'terminal', launchHandle: handle }
    })
    const refusedClaim = async (call: Call, handle: string) => {
      const answer = await must<{ refused?: string }>(
        call,
        'agent.workerClaim',
        claimParams(handle)
      )
      return answer.refused ?? 'claimed'
    }
    // another paired desktop and the host's own CLI never launched it; nobody launched the sibling
    expect(await refusedClaim(other.call, worker.handle)).toBe('not-launched-by-caller')
    expect(await refusedClaim(cli, worker.handle)).toBe('not-launched-by-caller')
    expect(await refusedClaim(lead.call, sibling.handle)).toBe('not-launched-by-caller')

    const claimed = await must<{ claim: string; ptyId: string }>(
      lead.call,
      'agent.workerClaim',
      claimParams(worker.handle)
    )
    expect(claimed.claim.length).toBeGreaterThan(16)
    const control = (claim: string, attempt = 1) => ({
      assignmentId: 'basg_e2e_fix',
      attempt,
      claim
    })
    const state = (call: Call, claim: string, attempt = 1) =>
      must<BotWorkerProbe>(call, 'agent.workerState', control(claim, attempt))
    const stop = (call: Call, claim: string, attempt = 1) =>
      must<BotWorkerStopOutcome>(call, 'agent.workerStop', control(claim, attempt))

    expect(await state(lead.call, claimed.claim)).toEqual({ state: 'live', ptyId: claimed.ptyId })
    expect(await state(other.call, claimed.claim)).toEqual({
      state: 'unverifiable',
      reason: 'wrong-caller'
    })
    expect(await stop(other.call, claimed.claim)).toEqual({
      state: 'refused',
      reason: 'wrong-caller'
    })
    expect(await stop(lead.call, claimed.claim, 2)).toEqual({
      state: 'refused',
      reason: 'stale-attempt'
    })
    expect(await stop(lead.call, 'forged-forged-forged-forged')).toEqual({
      state: 'refused',
      reason: 'unknown-claim'
    })

    // a launch noted but not claimed before the restart is not claimable after it: the ledger
    // lives in memory, so a restarted host proves nothing it didn't see launched
    const unclaimed = await launchWorker('tag-unclaimed')
    const siblingPty =
      (await terminals(host.client, worktreeId))?.find(
        (terminal) => terminal.handle === sibling.handle
      )?.ptyId ?? null
    expect(siblingPty, 'the sibling has a PTY').not.toBeNull()
    await host.restartServeProcess()

    // the daemon kept every process; the claim still names the worker, for its device only
    expect([worker.pid, sibling.pid, unclaimed.pid].map(alive)).toEqual([true, true, true])
    await expect
      .poll(async () => (await state(lead.call, claimed.claim)).state, { timeout: 60_000 })
      .toBe('live')
    expect(await state(other.call, claimed.claim)).toEqual({
      state: 'unverifiable',
      reason: 'wrong-caller'
    })
    expect(['not-launched-by-caller', 'unproven']).toContain(
      await refusedClaim(lead.call, unclaimed.handle)
    )

    expect(await stop(lead.call, claimed.claim)).toEqual({ state: 'stopped' })
    // exactly the worker's process ended; the sibling and the other worker still run
    await expect.poll(() => alive(worker.pid), { timeout: 30_000 }).toBe(false)
    expect([sibling.pid, unclaimed.pid].map(alive)).toEqual([true, true])
    const livePtys = async () =>
      (await terminals(host.client, worktreeId))
        ?.filter((terminal) => terminal.connected)
        .map((terminal) => terminal.ptyId) ?? null
    await expect.poll(livePtys, { timeout: 30_000 }).not.toContain(claimed.ptyId)
    expect(await livePtys()).toContain(siblingPty)
    // handles belong to one runtime run, so after the restart the sibling is found by its PTY
    const siblingNow =
      (await terminals(host.client, worktreeId))?.find((terminal) => terminal.ptyId === siblingPty)
        ?.handle ?? ''
    expect(siblingNow, 'the sibling pane is still listed').not.toBe('')
    await host.client.call('terminal.send', {
      terminal: siblingNow,
      text: 'still-here',
      enter: true
    })
    await expect
      .poll(
        () =>
          ledger().some(
            (line) =>
              line.pid === sibling.pid && line.event === 'line' && line.text === 'still-here'
          ),
        { timeout: 30_000 }
      )
      .toBe(true)
    // the claim is spent: a replayed stop or read can never reach another process
    expect(await stop(lead.call, claimed.claim)).toEqual({ state: 'refused', reason: 'retired' })
    expect(await state(lead.call, claimed.claim)).toEqual({
      state: 'unverifiable',
      reason: 'retired'
    })

    // a worker that ends on its own is proven gone by the PTY controller, not inferred
    const finishing = await launchWorker('tag-finishing')
    const finishingClaim = await must<{ claim: string }>(lead.call, 'agent.workerClaim', {
      ...claimParams(finishing.handle),
      assignmentId: 'basg_e2e_done'
    })
    await host.client.call('terminal.send', {
      terminal: finishing.handle,
      text: 'QUIT',
      enter: true
    })
    await expect
      .poll(() => ledger().some((line) => line.pid === finishing.pid && line.event === 'exit'))
      .toBe(true)
    await expect
      .poll(
        async () =>
          await must<BotWorkerProbe>(lead.call, 'agent.workerState', {
            assignmentId: 'basg_e2e_done',
            attempt: 1,
            claim: finishingClaim.claim
          }),
        { timeout: 30_000 }
      )
      .toEqual({ state: 'exited', reason: 'agent-exited' })
    expect(alive(sibling.pid)).toBe(true)
  } finally {
    await host.dispose()
  }
})
