/**
 * Worker claims on a real execution host: two paired desktops and the host's own CLI, real PTYs
 * from fake agents, and a serve restart. Only the device that launched a worker, holding the proof
 * that launch was bound to, can claim, read or stop it, so two bots behind one desktop stay apart;
 * the stop takes exactly that process and the sibling keeps answering. An older host that drops
 * the binding gets no claim at all. Each fake reports its own start, input and exit to a ledger
 * file, so readiness never rests on rendering.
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
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import type { RuntimeClient } from '../../src/cli/runtime/client'
import { assignmentWorkerControl } from '../../src/main/bots/bot-assignment-worker-stop'
import type { BotAssignmentWorkerLink } from '../../src/main/bots/bot-assignment-worker-rows'
import {
  boundBotWorkerLaunchProof,
  mintBotWorkerLaunchBinding,
  type BotWorkerLaunchBinding
} from '../../src/main/bots/bot-worker-launch-proof'
import type { AvatarRpcPort } from '../../src/main/avatar/avatar-rpc-port'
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
import {
  launchHeadlessPairedRuntimeHost,
  type HeadlessPairedRuntimeHost
} from './helpers/headless-paired-runtime-host'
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

async function claimRefusal(call: Call, params: unknown): Promise<string> {
  const answer = await must<{ refused?: string }>(call, 'agent.workerClaim', params)
  return answer.refused ?? 'claimed'
}

type BoundWorker = { handle: string; pid: number; proof: string; binding: BotWorkerLaunchBinding }

/** Launches a worker as one bot would: bound to a fresh secret, which the host must echo. */
async function launchBoundWorker(
  host: HeadlessPairedRuntimeHost,
  call: Call,
  params: Record<string, unknown>,
  tag: string,
  binding = mintBotWorkerLaunchBinding()
): Promise<BoundWorker> {
  const launched = await test.step(`setup: launch ${tag}`, () =>
    must<AgentLaunchResult>(call, 'agent.launch', { ...params, workerOrigin: binding.origin }))
  if (launched.outcome.kind !== 'terminal') {
    throw new Error(`expected a terminal worker, got ${launched.outcome.kind}`)
  }
  const handle = launched.outcome.handle
  const ready = await test.step(`readiness: ${tag} process starts`, () =>
    started(tag, () => output(host.client, handle)))
  return {
    handle,
    pid: ready.pid,
    proof: boundBotWorkerLaunchProof(binding, launched) ?? '',
    binding
  }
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

    const launchWorker = (tag: string) => launchBoundWorker(host, lead.call, launchParams(tag), tag)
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
    expect(worker.proof, 'the host echoed the bound launch origin').not.toBe('')
    expect(ledger().some((line) => line.tag === 'tag-older')).toBe(false)

    const claimParams = (handle: string, launchProof: string | null, attempt = 1) => ({
      assignmentId: 'basg_e2e_fix',
      attempt,
      ...(launchProof === null ? {} : { launchProof }),
      worker: { kind: 'terminal', launchHandle: handle }
    })
    const refusedClaim = (call: Call, handle: string, launchProof: string | null) =>
      claimRefusal(call, claimParams(handle, launchProof))
    // another paired desktop and the host's own CLI never launched it; nobody launched the sibling
    // even holding the launch's proof
    expect(await refusedClaim(other.call, worker.handle, worker.proof)).toBe(
      'not-launched-by-caller'
    )
    expect(await refusedClaim(cli, worker.handle, worker.proof)).toBe('not-launched-by-caller')
    expect(await refusedClaim(lead.call, sibling.handle, worker.proof)).toBe(
      'not-launched-by-caller'
    )

    const claimed = await must<{ claim: string; ptyId: string }>(
      lead.call,
      'agent.workerClaim',
      claimParams(worker.handle, worker.proof)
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
      await refusedClaim(lead.call, unclaimed.handle, unclaimed.proof)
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
      ...claimParams(finishing.handle, finishing.proof),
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

const PAIRED_HOST = 'runtime:e2e-paired-host'
const HOST_SETTINGS = { agentCmdOverrides: { claude: fakeWorker }, disabledTuiAgents: [] }

async function hostWorkspace(host: HeadlessPairedRuntimeHost, repoPath: string): Promise<string> {
  await host.client.call('repo.add', { path: repoPath, kind: 'git' })
  const { worktrees } = (
    await host.client.call<{ worktrees: RuntimeWorktreePsSummary[] }>('worktree.ps', {
      limit: 1_000
    })
  ).result
  const worktreeId = worktrees.find((row) => row.path === repoPath)?.worktreeId ?? ''
  expect(worktreeId, 'the host lists the repo workspace').not.toBe('')
  return worktreeId
}

const terminalLaunch = (worktreeId: string, tag: string) => ({
  agent: 'claude',
  surface: 'terminal',
  target: { kind: 'existing', worktree: `id:${worktreeId}` },
  presentation: 'background',
  agentArgs: tag
})

const claimOf = (handle: string, launchProof: string | null, assignmentId = 'basg_e2e_a') => ({
  assignmentId,
  attempt: 1,
  ...(launchProof === null ? {} : { launchProof }),
  worker: { kind: 'terminal', launchHandle: handle }
})

/** The desktop's real worker control, over one paired connection, counting what it asks. */
function desktopControl(call: Call) {
  const asked: string[] = []
  const rpc: AvatarRpcPort = {
    call: async (_hostId, method, params) => {
      asked.push(method)
      const answer = await call(method, params)
      if (!answer.ok) {
        throw new Error(`${answer.code}: ${answer.message}`)
      }
      return answer.result
    },
    isPairedHost: () => true,
    pairedHostIds: () => [PAIRED_HOST]
  }
  return { control: assignmentWorkerControl(rpc), asked }
}

/** An assignment's link to a worker as the desktop stores it, on the paired host. */
function linkTo(
  worker: { handle: string; proof: string },
  assignmentId: string,
  worktreeId: string,
  launcherSessionId: string
): BotAssignmentWorkerLink {
  return {
    assignmentId,
    attempt: 1,
    hostId: PAIRED_HOST,
    paneKey: `pane-${assignmentId}`,
    kind: 'terminal',
    sessionId: null,
    worktreeId,
    launchHandle: worker.handle,
    launcherSessionId,
    launchProof: worker.proof === '' ? null : worker.proof,
    claimToken: null,
    ptyId: null,
    agent: 'claude',
    state: 'live',
    reason: null,
    stopAttempts: 0,
    linkedAt: Date.now()
  }
}

test('two bots behind one paired desktop each claim, read and stop only their own worker', async ({
  testRepoPath
}) => {
  test.setTimeout(300_000)
  const host = await launchHeadlessPairedRuntimeHost({
    pinnedServePort: true,
    initialSettings: HOST_SETTINGS
  })
  try {
    const worktreeId = await hostWorkspace(host, testRepoPath)
    const desktop = await pairDesktop(host.client)
    const launch = (tag: string) => terminalLaunch(worktreeId, tag)
    const botA = await launchBoundWorker(host, desktop.call, launch('tag-bot-a'), 'tag-bot-a')
    const botB = await launchBoundWorker(host, desktop.call, launch('tag-bot-b'), 'tag-bot-b')
    expect([botA.proof, botB.proof].map(Boolean)).toEqual([true, true])

    // before any claim: bot B's proof, the device's word alone, or a guess get nothing of A's
    for (const proof of [botB.proof, null, randomBytes(32).toString('base64url')]) {
      expect(await claimRefusal(desktop.call, claimOf(botA.handle, proof))).toBe(
        'launch-proof-mismatch'
      )
    }

    // a person's own launch from the desktop still runs, and no bot can claim it from there
    const user = await must<AgentLaunchResult>(desktop.call, 'agent.launch', launch('tag-user'))
    expect(user.workerOrigin).toBeUndefined()
    const userHandle = user.outcome.kind === 'terminal' ? user.outcome.handle : ''
    const userPid = (await started('tag-user', () => output(host.client, userHandle))).pid
    for (const proof of [botA.proof, null]) {
      expect(await claimRefusal(desktop.call, claimOf(userHandle, proof))).toBe('launch-unbound')
    }

    // a replay of a bound launch answers the first launch; under another proof it is refused
    const operationId = `${Date.now()}-${randomBytes(16).toString('hex')}`
    const replayParams = { ...launch('tag-replayed'), operationId }
    const replayed = await launchBoundWorker(host, desktop.call, replayParams, 'tag-replayed')
    const rebind = await desktop.call('agent.launch', {
      ...replayParams,
      workerOrigin: mintBotWorkerLaunchBinding().origin
    })
    expect(rebind.ok, 'a replay naming another proof is not this launch').toBe(false)
    const again = await must<AgentLaunchResult>(desktop.call, 'agent.launch', {
      ...replayParams,
      workerOrigin: replayed.binding.origin
    })
    expect(boundBotWorkerLaunchProof(replayed.binding, again)).toBe(replayed.proof)
    expect(
      ledger().filter((line) => line.tag === 'tag-replayed' && line.event === 'ready')
    ).toHaveLength(1)

    // the desktop's own control: B's record pointed at A's launch is refused before any claim
    const { control } = desktopControl(desktop.call)
    const linkA = linkTo(botA, 'basg_e2e_a', worktreeId, 'bot-session-a')
    const linkB = linkTo(botB, 'basg_e2e_b', worktreeId, 'bot-session-b')
    expect(await control.claim({ ...linkB, launchHandle: botA.handle })).toEqual({
      refused: 'launch-proof-mismatch'
    })
    const claimA = await control.claim(linkA)
    const claimB = await control.claim(linkB)
    if (!('claim' in claimA) || !('claim' in claimB)) {
      throw new Error(`each bot claims its own worker: ${JSON.stringify([claimA, claimB])}`)
    }
    // a replayed claim never mints a second one
    expect(await control.claim(linkA)).toEqual({ refused: 'not-launched-by-caller' })
    const heldA = { ...linkA, claimToken: claimA.claim }
    const heldB = { ...linkB, claimToken: claimB.claim }
    expect(await control.probe(heldA)).toEqual({ state: 'live', ptyId: claimA.ptyId })
    // B's claim names B's assignment, so it can neither read nor stop A's worker
    expect(await control.probe({ ...heldA, claimToken: claimB.claim })).toEqual({
      state: 'unverifiable',
      reason: 'stale-attempt'
    })
    expect(await control.stop({ ...heldA, claimToken: claimB.claim })).toEqual({
      state: 'refused',
      reason: 'stale-attempt'
    })

    // a serve restart drops every connection; each claim still names its own worker after it
    await host.restartServeProcess()
    await expect
      .poll(async () => (await control.probe(heldB)).state, { timeout: 60_000 })
      .toBe('live')
    expect(await control.stop(heldA)).toEqual({ state: 'stopped' })
    await expect.poll(() => alive(botA.pid), { timeout: 30_000 }).toBe(false)
    expect([botB.pid, userPid, replayed.pid].map(alive)).toEqual([true, true, true])
    expect(await control.probe(heldB)).toEqual({ state: 'live', ptyId: claimB.ptyId })
  } finally {
    await host.dispose()
  }
})

test('an older paired host that drops the launch binding gets no claim from the desktop', async ({
  testRepoPath
}) => {
  test.setTimeout(240_000)
  // the serve process copies this env at launch; nothing after the launch reads it
  process.env.QUIRKY_E2E_OLDER_WORKER_LAUNCH_HOST = '1'
  let host: HeadlessPairedRuntimeHost
  try {
    host = await launchHeadlessPairedRuntimeHost({ initialSettings: HOST_SETTINGS })
  } finally {
    delete process.env.QUIRKY_E2E_OLDER_WORKER_LAUNCH_HOST
  }
  try {
    const worktreeId = await hostWorkspace(host, testRepoPath)
    const desktop = await pairDesktop(host.client)
    const older = await launchBoundWorker(
      host,
      desktop.call,
      terminalLaunch(worktreeId, 'tag-older-host'),
      'tag-older-host'
    )
    expect(older.proof, 'an older host echoes no launch origin').toBe('')

    const { control, asked } = desktopControl(desktop.call)
    expect(await control.claim(linkTo(older, 'basg_e2e_older', worktreeId, 'bot-a'))).toEqual({
      refused: 'launch-unbound'
    })
    expect(asked, 'the desktop never asks an unbound host for a claim').toEqual([])
    // and the device's word alone gets nothing from the host either
    expect(await claimRefusal(desktop.call, claimOf(older.handle, null, 'basg_e2e_older'))).toBe(
      'launch-unbound'
    )
    expect(alive(older.pid)).toBe(true)
  } finally {
    await host.dispose()
  }
})
