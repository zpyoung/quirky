import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AvatarRpcCallError, type AvatarRpcPort } from '../avatar/avatar-rpc-port'
import { BotAssignments } from './bot-assignment-outcomes'
import type { BotAssignmentWorkerLink } from './bot-assignment-store'
import { assignmentWorkerControl } from './bot-assignment-worker-stop'
import { BotDatabase } from './bot-database'
import { BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const OWNER = { kind: 'owner' } as const
const HOST = 'runtime:studio'

let root: string
let now: number
let database: BotDatabase
let assignments: BotAssignments
let reachable: boolean
let methods: string[]

/** The transport to the paired host, which fails as the real dispatch does while it is offline. */
const rpc: AvatarRpcPort = {
  call: async (_hostId, method) => {
    if (!reachable) {
      throw new AvatarRpcCallError('host_unreachable', 'socket closed', { unreachable: true })
    }
    methods.push(method)
    switch (method) {
      case 'agent.workerClaim':
        return { claim: 'claim-token', ptyId: null }
      case 'agent.workerState':
        return { state: 'live', ptyId: null }
      case 'agent.workerStop':
        return { state: 'stopped' }
      default:
        throw new Error(`unexpected ${method}`)
    }
  },
  isPairedHost: (hostId) => hostId === HOST,
  pairedHostIds: () => [HOST]
}

function launchWorker(): void {
  assignments.open({
    assignmentId: 'basg_lead',
    botId: 'lead',
    title: 'Triage the login loop',
    workstreamId: null,
    parentAssignmentId: null,
    acceptance: []
  })
  const fix = assignments.delegate({ kind: 'bot', botId: 'lead' }, 'basg_lead', {
    assignmentId: 'basg_fix',
    botId: 'lead',
    title: 'Fix the login loop',
    acceptance: [],
    kind: 'implement',
    executor: { kind: 'worker', agent: 'claude' }
  })
  assignments.linkWorker(
    {
      botId: 'lead',
      chatId: 'chat-lead',
      itemId: fix.itemId,
      hostId: HOST,
      worktreeId: 'wt-fix',
      agent: 'claude',
      origin: 'owner',
      createdAt: now,
      paneKey: 'pane-fix',
      sessionId: 'session-fix'
    },
    { launchHandle: null, launcherSessionId: 'bot-session-lead', launchProof: 'proof' }
  )
}

function link(): BotAssignmentWorkerLink | undefined {
  return assignments.rows.workers('basg_fix')[0]
}

async function passes(count: number): Promise<void> {
  for (let pass = 0; pass < count; pass += 1) {
    await assignments.reconcile()
    now += 60_000
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-worker-claims-'))
  now = Date.parse('2026-12-12T10:00:00Z')
  reachable = false
  methods = []
  database = new BotDatabase(root)
  const bots = new BotStore(database, () => now)
  bots.saveBot({
    id: 'lead',
    name: 'lead',
    instructions: 'Fixture bot; no model runs.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  })
  assignments = new BotAssignments({
    database,
    bots,
    deliveries: new BotDeliveryStore(database, () => now),
    now: () => now,
    workers: assignmentWorkerControl(rpc)
  })
  launchWorker()
})

afterEach(async () => {
  database.close()
  await rm(root, { recursive: true, force: true })
})

describe('claiming a worker on a host that cannot be reached', () => {
  it('claims it once the host is back, so a much later cancel still stops it', async () => {
    await passes(1)
    reachable = true
    await passes(1)
    expect(link()).toMatchObject({ state: 'live', claimToken: 'claim-token' })
    now += 60 * 60_000
    await assignments.cancelAssignment(OWNER, 'basg_fix', 'Not needed')
    await passes(1)
    expect(methods).toContain('agent.workerStop')
    expect(link()?.state).toBe('stopped')
  })

  it('stops asking once the host’s claim window has closed', async () => {
    await passes(11)
    expect(link()).toMatchObject({ state: 'unverifiable', reason: 'claim-host-unreachable' })
    reachable = true
    await passes(1)
    expect(methods).toEqual([])
  })

  it('stops a canceled worker when the host is back within five passes', async () => {
    await assignments.cancelAssignment(OWNER, 'basg_fix', 'Not needed')
    await passes(4)
    expect(link()).toMatchObject({ state: 'stopping', stopAttempts: 4 })
    reachable = true
    await passes(1)
    expect(link()?.state).toBe('stopped')
  })

  it('asks you to stop a canceled worker after five unreachable passes', async () => {
    await assignments.cancelAssignment(OWNER, 'basg_fix', 'Not needed')
    await passes(5)
    expect(link()).toMatchObject({ state: 'stop-failed', reason: 'claim-host-unreachable' })
    expect(assignments.view(assignments.require('basg_fix')).blockers).toEqual([
      'worker-stop-needed'
    ])
  })
})
