/**
 * Worker claims on a real execution host: two paired desktops and the host's own CLI, real PTYs
 * from fake agents, and a serve restart. Only the device that launched a worker can claim, read
 * or stop it; the stop takes exactly that PTY and the sibling terminal keeps working.
 *
 * Run (CI): dispatch e2e.yml with this spec in test_files.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RuntimeClient } from '../../src/cli/runtime/client'
import type { AgentLaunchResult } from '../../src/shared/agent-launch-intent'
import type { BotWorkerProbe, BotWorkerStopOutcome } from '../../src/shared/bots/bot-worker-control'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../src/shared/electron-remote-runtime-client-capabilities'
import { pairedRuntimeConnectionFromOffer } from '../../src/shared/paired-runtime-connection'
import { decodePairingOffer } from '../../src/shared/pairing'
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
const fakeCodex = path.join(scratch, 'codex')
// a fake agent that echoes each line and exits on QUIT, so a test can end it like a real worker
writeFileSync(
  fakeCodex,
  [
    '#!/usr/bin/env node',
    "process.stdout.write('FAKE_WORKER_READY\\r\\n')",
    "process.stdin.setEncoding('utf8')",
    "let pending = ''",
    "process.stdin.on('data', (data) => {",
    '  pending += data',
    '  const lines = pending.split(/\\r\\n|\\r|\\n/)',
    "  pending = lines.pop() ?? ''",
    '  for (const line of lines) {',
    "    if (line.includes('QUIT')) process.exit(0)",
    '    process.stdout.write(`ECHO:${line}\\r\\n`)',
    '  }',
    '})',
    'process.stdin.resume()',
    'setInterval(() => {}, 60_000)'
  ].join('\n')
)
chmodSync(fakeCodex, 0o755)

const savedPath = process.env.PATH
test.beforeAll(() => {
  // the host resolves `codex` from PATH before it applies the command override
  process.env.PATH = `${scratch}${path.delimiter}${savedPath ?? ''}`
})
test.afterAll(() => {
  process.env.PATH = savedPath
  rmSync(scratch, { recursive: true, force: true })
})

type Answer<T> = { ok: true; result: T } | { ok: false; code: string; message: string }
type Call = <T>(method: string, params: unknown) => Promise<Answer<T>>

/** A paired desktop of its own, speaking a desktop's capabilities, on a fresh offer: its own device. */
async function pairDesktop(client: RuntimeClient): Promise<{ deviceId: string; call: Call }> {
  const offer = await client.call<PairingCreateOfferResult>(PAIRING_CREATE_OFFER_METHOD, {
    scope: 'runtime'
  })
  if (!offer.result.available) {
    throw new Error('the host could not mint a runtime pairing offer')
  }
  const connection = pairedRuntimeConnectionFromOffer(decodePairingOffer(offer.result.pairingUrl))
  const call = async <T>(method: string, params: unknown): Promise<Answer<T>> => {
    const response = await sendRemoteRuntimeRequest<T>(
      connection,
      method,
      params,
      30_000,
      undefined,
      undefined,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
    return response.ok
      ? { ok: true, result: response.result }
      : { ok: false, code: response.error.code, message: response.error.message }
  }
  // the host re-offers one pending device until it first signs in, so sign in before the next offer
  await must(call, 'status.get', undefined)
  return { deviceId: offer.result.deviceId, call }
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
    initialSettings: {
      agentCmdOverrides: { codex: fakeCodex },
      disabledTuiAgents: [],
      // workers run in background tabs, which a parked view would never let start drawing
      terminalHiddenViewParking: false
    }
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

    const launchWorker = async (): Promise<string> => {
      const launched = await must<AgentLaunchResult>(lead.call, 'agent.launch', {
        agent: 'codex',
        surface: 'terminal',
        target: { kind: 'existing', worktree: `id:${worktreeId}` },
        presentation: 'background'
      })
      if (launched.outcome.kind !== 'terminal') {
        throw new Error(`expected a terminal worker, got ${launched.outcome.kind}`)
      }
      const handle = launched.outcome.handle
      await expect
        .poll(() => output(host.client, handle), { timeout: 60_000 })
        .toContain('FAKE_WORKER_READY')
      return handle
    }
    const sibling = (
      await host.client.call<{ terminal: { handle: string } }>('terminal.create', {
        worktree: `id:${worktreeId}`,
        title: 'Sibling',
        command: `${fakeCodex}`
      })
    ).result.terminal.handle
    await expect
      .poll(() => output(host.client, sibling), { timeout: 30_000 })
      .toContain('FAKE_WORKER_READY')
    const worker = await launchWorker()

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
    expect(await refusedClaim(other.call, worker)).toBe('not-launched-by-caller')
    expect(await refusedClaim(cli, worker)).toBe('not-launched-by-caller')
    expect(await refusedClaim(lead.call, sibling)).toBe('not-launched-by-caller')

    const claimed = await must<{ claim: string; ptyId: string }>(
      lead.call,
      'agent.workerClaim',
      claimParams(worker)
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
    const unclaimed = await launchWorker()
    const ptyOf = async (handle: string) =>
      (await terminals(host.client, worktreeId))?.find((terminal) => terminal.handle === handle)
        ?.ptyId ?? null
    const siblingPty = await ptyOf(sibling)
    expect(siblingPty).not.toBeNull()
    await host.restartServeProcess()

    await expect
      .poll(async () => (await state(lead.call, claimed.claim)).state, { timeout: 60_000 })
      .toBe('live')
    expect(await state(other.call, claimed.claim)).toEqual({
      state: 'unverifiable',
      reason: 'wrong-caller'
    })
    expect(['not-launched-by-caller', 'unproven']).toContain(
      await refusedClaim(lead.call, unclaimed)
    )

    expect(await stop(lead.call, claimed.claim)).toEqual({ state: 'stopped' })
    // handles belong to one runtime run, so after the restart terminals are found by PTY
    const livePtys = async () =>
      (await terminals(host.client, worktreeId))
        ?.filter((terminal) => terminal.connected)
        .map((terminal) => terminal.ptyId) ?? null
    await expect.poll(livePtys, { timeout: 30_000 }).not.toContain(claimed.ptyId)
    expect(await livePtys()).toContain(siblingPty)
    const siblingNow =
      (await terminals(host.client, worktreeId))?.find((terminal) => terminal.ptyId === siblingPty)
        ?.handle ?? ''
    // the sibling is still the same process and still answers
    await host.client.call('terminal.send', {
      terminal: siblingNow,
      text: 'still-here',
      enter: true
    })
    await expect
      .poll(() => output(host.client, siblingNow), { timeout: 30_000 })
      .toContain('ECHO:still-here')
    // the claim is spent: a replayed stop or read can never reach another process
    expect(await stop(lead.call, claimed.claim)).toEqual({ state: 'refused', reason: 'retired' })
    expect(await state(lead.call, claimed.claim)).toEqual({
      state: 'unverifiable',
      reason: 'retired'
    })

    // a worker that ends on its own is proven gone by the PTY controller, not inferred
    const finishing = await launchWorker()
    const finishingClaim = await must<{ claim: string }>(lead.call, 'agent.workerClaim', {
      ...claimParams(finishing),
      assignmentId: 'basg_e2e_done'
    })
    await host.client.call('terminal.send', { terminal: finishing, text: 'QUIT', enter: true })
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
      .toEqual({ state: 'exited', reason: 'pty-exited' })
    expect(await livePtys()).toContain(siblingPty)
  } finally {
    await host.dispose()
  }
})
