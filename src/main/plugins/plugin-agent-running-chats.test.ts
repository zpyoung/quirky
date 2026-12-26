import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { PluginApprovalDecision } from '../../shared/plugins/plugin-approval'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS, setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { structuredAgentRoster } from '../runtime/structured-agent-roster'
import { testPluginRegistration } from '../runtime/structured-agent-roster.test-support'
import {
  decidePluginApproval,
  refuseWhilePluginAgentRuns,
  runningPluginAgentChats
} from './plugin-agent-running-chats'
import type { PluginService } from './plugin-service'

const BOLT = pluginAgentId('acme.bolt', 'pi-bolt')
const HELPER = pluginAgentId('acme.bolt', 'helper')
const OTHER = pluginAgentId('lab.other', 'other')

const chats = [
  { id: 'running', agent: BOLT, status: 'working', conversationName: 'Fix the parser' },
  { id: 'asking', agent: HELPER, status: 'attention', conversationName: undefined },
  {
    id: 'specialist',
    agent: BOLT,
    status: 'working',
    conversationName: undefined,
    peerName: 'Investigate: Read a file'
  },
  { id: 'resting', agent: BOLT, status: 'idle', conversationName: 'Done' },
  { id: 'elsewhere', agent: OTHER, status: 'working', conversationName: 'Theirs' },
  { id: 'built-in', agent: 'claude', status: 'working', conversationName: 'Claude’s' }
]

beforeAll(() => {
  for (const [agent, key, displayName] of [
    [BOLT, 'acme.bolt', 'Pi-Bolt'],
    [HELPER, 'acme.bolt', 'Helper'],
    [OTHER, 'lab.other', 'Other']
  ]) {
    structuredAgentRoster.add(
      testPluginRegistration(agent, { displayName, plugin: { key, name: key } })
    )
  }
})

function hostChats(): void {
  const chat = (sessionId: string) => chats.find((entry) => entry.id === sessionId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these four members.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: (sessionId: string) => {
          const name = chat(sessionId)?.peerName
          return name ? { peerOf: { peer: { name } } } : null
        }
      }
    },
    loadedSessionIds: () => chats.map((entry) => entry.id),
    sessionAgent: (sessionId: string) => chat(sessionId)?.agent ?? null,
    readStatusSummary: (sessionId: string) => ({
      status: chat(sessionId)?.status,
      conversationName: chat(sessionId)?.conversationName,
      latestPrompt: 'Explain this\nplease'
    })
  } as never)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  setPluginServiceForRpc(null)
})
afterAll(async () => {
  await Promise.all([BOLT, HELPER, OTHER].map((agent) => structuredAgentRoster.remove(agent)))
})

describe('the chats a plugin change would cut off', () => {
  it('are the targeted plugin’s with a turn running or waiting on an answer', () => {
    hostChats()

    expect(runningPluginAgentChats({ pluginKey: 'acme.bolt' })).toEqual([
      { sessionId: 'running', agentName: 'Pi-Bolt', title: 'Fix the parser' },
      { sessionId: 'asking', agentName: 'Helper', title: 'Explain this' },
      { sessionId: 'specialist', agentName: 'Pi-Bolt', title: 'Investigate: Read a file' }
    ])
    expect(runningPluginAgentChats({ pluginKey: 'acme.bolt', agentId: 'helper' })).toHaveLength(1)
    expect(runningPluginAgentChats({}).map(({ sessionId }) => sessionId)).toEqual([
      'running',
      'asking',
      'specialist',
      'elsewhere'
    ])
    expect(() => refuseWhilePluginAgentRuns({ pluginKey: 'acme.bolt' })).toThrow(
      'plugin_agent_busy: a turn is running in "Fix the parser" (Pi-Bolt)'
    )
    expect(() => refuseWhilePluginAgentRuns({ pluginKey: 'acme.bolt' }, true)).not.toThrow()
    expect(() => refuseWhilePluginAgentRuns({ pluginKey: 'lab.none' })).not.toThrow()
  })

  it('keep an approval from being withdrawn until the caller agrees to stop them', async () => {
    hostChats()
    const rows = async () => [
      { pluginKey: 'acme.bolt', subject: { kind: 'agent', id: 'pi-bolt' }, fingerprint: 'current' }
    ]
    const decide = vi.fn(async (_decision: PluginApprovalDecision) => ({}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the decision reads only the rows' identity and fingerprint.
    const approvals = { rows, decide } as unknown as Parameters<typeof decidePluginApproval>[0]
    const decision = {
      pluginKey: 'acme.bolt',
      subject: { kind: 'agent' as const, id: 'pi-bolt' },
      reviewedFingerprint: 'current',
      decision: 'decline' as const
    }

    await expect(decidePluginApproval(approvals, decision)).rejects.toMatchObject({
      code: 'plugin_agent_busy'
    })
    expect(decide).not.toHaveBeenCalled()
    await decidePluginApproval(approvals, { ...decision, stopRunning: true })
    expect(decide).toHaveBeenLastCalledWith(decision)
    // A review that is stale stores nothing, and an approval stops nothing.
    await decidePluginApproval(approvals, { ...decision, reviewedFingerprint: 'unreviewed' })
    await decidePluginApproval(approvals, { ...decision, decision: 'approve' })
    expect(decide).toHaveBeenCalledTimes(3)
  })

  it('make the RPC refuse to turn off, unlink or keep disabled without stopRunning', async () => {
    hostChats()
    const applyEnablement = vi.fn(async () => {})
    const applyConsent = vi.fn(async () => {})
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these routes read only what the list they answer with needs.
    const service = {
      whenReady: async () => {},
      getDiscovered: () => [],
      options: {
        userDataPath: '/nonexistent-profile',
        getDisabledPlugins: () => [],
        getPluginConsents: () => ({})
      }
    } as unknown as PluginService
    setPluginServiceForRpc(service, { applyEnablement, applyConsent })
    const call = (name: string, params: unknown) => {
      const method = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
      if (!method || 'stream' in method) {
        throw new Error(`missing ${name}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these routes call nothing on the runtime.
      return method.handler(method.params?.parse(params), { runtime: {} } as RpcContext)
    }
    const pluginKey = 'acme.bolt'
    const off = { pluginKey, enabled: false }
    const keepDisabled = { pluginKey, reviewedFingerprint: 'x', decision: 'keep-disabled' }

    await expect(call('plugins.setEnabled', off)).rejects.toMatchObject({
      code: 'plugin_agent_busy'
    })
    await expect(call('plugins.consent', keepDisabled)).rejects.toMatchObject({
      code: 'plugin_agent_busy'
    })
    await expect(
      call('plugins.manage', { action: 'unlink', pluginKey, expectedGeneration: null })
    ).rejects.toMatchObject({ code: 'plugin_agent_busy' })
    expect(applyEnablement).not.toHaveBeenCalled()
    expect(applyConsent).not.toHaveBeenCalled()

    await call('plugins.setEnabled', { ...off, stopRunning: true })
    expect(applyEnablement).toHaveBeenCalledWith(pluginKey, false)
    await call('plugins.consent', { ...keepDisabled, stopRunning: true })
    expect(applyConsent).toHaveBeenCalledWith(keepDisabled)
  })
})
