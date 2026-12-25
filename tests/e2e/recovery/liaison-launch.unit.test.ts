import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { WorkstreamRecord } from '../../../plugins/workstreams/src/domain/workstream-types'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import { callWorkstreams, LOCAL_FOLDER, LOCAL_WORKTREE, onlyWorkstream } from './plugin-work-routes'

const openHost = recoveryHosts()

async function createWorkstream(projectKey: string) {
  const host = await openHost()
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create',
    name: 'Liaison start',
    goal: 'Start one liaison',
    launchOrchestrator: false
  })
  return host
}

function panelAction(
  host: PluginRecoveryHost,
  projectKey: string,
  action: string,
  payload: Record<string, unknown>
) {
  const workstreamId = onlyWorkstream(host, projectKey).id
  return host.invoke('workstreams', 'panel.action', {
    projectKey,
    action,
    payload: { workstreamId, ...payload }
  })
}

const toggle = (host: PluginRecoveryHost, projectKey: string, enabled: boolean) =>
  panelAction(host, projectKey, 'liaison.toggle', { enabled })

function changeWorkstream(
  host: PluginRecoveryHost,
  projectKey: string,
  change: (ws: WorkstreamRecord) => void
) {
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const ws = db.getWorkstream(projectKey, onlyWorkstream(host, projectKey).id)!
  const revision = ws.revision
  change(ws)
  ws.revision += 1
  db.updateWorkstreamCas(ws, revision)
  db.close()
}

/** Stops an agent as the user does from Agent sessions, or as its own exit does. */
function endAgent(host: PluginRecoveryHost, sessionId: string) {
  host.agents.sessions.get(sessionId)!.open = false
}

const agentIds = (host: PluginRecoveryHost) => [...host.agents.sessions.keys()]

it.each([LOCAL_FOLDER, LOCAL_WORKTREE])(
  'keeps one liaison when the start reply is lost and it is turned off and on: $name',
  async ({ projectKey }) => {
    const host = await createWorkstream(projectKey)
    void host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
    await expect(toggle(host, projectKey, true)).rejects.toThrow()

    await panelAction(host, projectKey, 'rule.add', { text: 'Prefer the smaller change.' })
    await toggle(host, projectKey, false)
    await toggle(host, projectKey, true)

    expect(host.agents.sessions.size).toBe(1)
    const saved = onlyWorkstream(host, projectKey)
    expect(saved.liaisonSessionId).toBe([...host.agents.sessions.keys()][0])
    expect(saved.liaisonLaunch).toBeUndefined()
  }
)

it('repeats the same start after a rule is added, so the host accepts the retry', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  void host.boundaries.arm('agent.launchReplay requested', 'reply')
  await expect(toggle(host, projectKey, true)).rejects.toThrow()

  await panelAction(host, projectKey, 'rule.add', { text: 'Prefer the smaller change.' })
  await toggle(host, projectKey, true)

  const [prompt] = host.agents.launchPrompts.values()
  expect(prompt).toContain('No standing rules yet.')
})

it('starts a new liaison after stopping one that was turned off while starting', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const started = toggle(host, projectKey, true)
  await held.reached
  await toggle(host, projectKey, false)
  held.release()
  await started

  await toggle(host, projectKey, true)

  const { liaisonSessionId } = onlyWorkstream(host, projectKey)
  expect(host.agents.sessions.get(liaisonSessionId ?? '')?.open).toBe(true)
  expect(host.agents.sessions.size).toBe(2)
})

it('starts one new liaison when a host exit lost the start and left no agent', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'host')
  const starting = toggle(host, projectKey, true).catch(() => null)
  await lost
  host.restart()
  await starting
  const [first] = agentIds(host)
  // a chat's process ends with the host that ran it.
  endAgent(host, first!)

  expect(await toggle(host, projectKey, true)).toMatchObject({ ok: true })

  expect(agentIds(host)).toHaveLength(2)
  const saved = onlyWorkstream(host, projectKey)
  expect(saved.liaisonSessionId).toBe(agentIds(host)[1])
  expect(saved.liaisonLaunch).toBeUndefined()
})

const usersOwnAgent = (workspaceId: string) => () => ({
  sessions: [
    {
      sessionId: 'users-own',
      workspaceId,
      workspaceName: 'Liaison start',
      agent: 'claude',
      title: 'Claude',
      state: 'idle',
      unavailable: null
    }
  ]
})

const unlistable = () => () => {
  throw new Error('peer_offline')
}

it.each([
  { name: 'lists an agent this workstream never recorded', directory: usersOwnAgent },
  { name: 'cannot be checked', directory: unlistable }
])('starts nothing after a lost start while the home workspace $name', async ({ directory }) => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  void host.boundaries.arm('agent.launchReplay performed', 'reply')
  await expect(toggle(host, projectKey, true)).rejects.toThrow()
  endAgent(host, agentIds(host)[0]!)
  const home = onlyWorkstream(host, projectKey).homeWorkspaceId!
  host.intercepts.set('quirky.workstreams sessions.list', directory(home))

  expect(await toggle(host, projectKey, true)).toMatchObject({
    ok: false,
    code: 'stray_agent',
    reason: expect.stringContaining('close its terminal')
  })
  expect(agentIds(host)).toHaveLength(1)
  expect(onlyWorkstream(host, projectKey).liaisonLaunch).toBeDefined()

  host.intercepts.clear()
  expect(await toggle(host, projectKey, true)).toMatchObject({ ok: true })
  expect(onlyWorkstream(host, projectKey).liaisonSessionId).toBe(agentIds(host)[1])
})

it('replaces a liaison that ended before its saved start was repeated', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  void host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  await expect(toggle(host, projectKey, true)).rejects.toThrow()
  endAgent(host, agentIds(host)[0]!)

  await toggle(host, projectKey, true)

  expect(agentIds(host)).toHaveLength(2)
  expect(onlyWorkstream(host, projectKey).liaisonSessionId).toBe(agentIds(host)[1])
})

it('keeps a liaison that fell asleep before its saved start was repeated', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  void host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  await expect(toggle(host, projectKey, true)).rejects.toThrow()
  const [first] = agentIds(host)
  endAgent(host, first!)
  host.intercepts.set('quirky.workstreams sessions.inspect', () => ({
    found: true,
    state: 'ended',
    workspaceId: null,
    hostId: 'local',
    waitingReason: null,
    asleep: true
  }))

  expect(await toggle(host, projectKey, true)).toMatchObject({ ok: true })
  expect(agentIds(host)).toEqual([first])
  expect(onlyWorkstream(host, projectKey).liaisonSessionId).toBe(first)
})

it('starts no second liaison while the first one only looks ended', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  void host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  await expect(toggle(host, projectKey, true)).rejects.toThrow()
  host.intercepts.set('quirky.workstreams sessions.inspect', () => ({
    found: true,
    state: 'ended',
    workspaceId: null,
    hostId: 'local',
    waitingReason: null
  }))
  host.intercepts.set('quirky.workstreams sessions.stop', unlistable())

  await expect(toggle(host, projectKey, true)).rejects.toThrow()
  expect(agentIds(host)).toHaveLength(1)
  expect(onlyWorkstream(host, projectKey).liaisonLaunch).toBeDefined()

  host.intercepts.clear()
  expect(await toggle(host, projectKey, true)).toMatchObject({ ok: true })
  expect(onlyWorkstream(host, projectKey).liaisonSessionId).toBe(agentIds(host)[0])
})

it('forgets the start of a liaison stopped because a close began meanwhile', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await createWorkstream(projectKey)
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const starting = toggle(host, projectKey, true)
  await held.reached
  changeWorkstream(host, projectKey, (ws) => {
    ws.status = 'closing'
  })
  held.release()

  expect(await starting).toMatchObject({ ok: false, code: 'not_active' })
  expect(host.agents.sessions.get(agentIds(host)[0]!)?.open).toBe(false)
  expect(onlyWorkstream(host, projectKey).liaisonLaunch).toBeUndefined()
})
