import { expect, it } from 'vitest'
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
