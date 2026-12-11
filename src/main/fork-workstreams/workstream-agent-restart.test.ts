import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { AgentRestart, type AgentRestartDeps } from './workstream-agent-restart'
import { workstreamError } from './workstream-escalation-port'
import { setReplacementSessionStopper } from './workstream-liaison-lifecycle'
import type { LiaisonPatch } from './workstream-service-ports'

const LIAISON = 'claude_liaison_1'

function liaisonWorkstream(): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/acme-412',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'claude_orchestrator_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: [],
    liaison: {
      agent: 'claude',
      model: null,
      agentSessionId: LIAISON,
      providerSessionId: null,
      runId: 'run2',
      state: 'running',
      restarts: []
    }
  }
}

describe('AgentRestart replacement', () => {
  let record: Workstream
  let stopped: string[]
  let launched: string[]
  let prompts: string[]
  let commitOutcome: 'applies' | 'rejects' | 'lost-seat'
  let providerConversation: string | null

  beforeEach(() => {
    record = liaisonWorkstream()
    stopped = []
    launched = []
    prompts = []
    commitOutcome = 'applies'
    providerConversation = null
    setReplacementSessionStopper((sessionId) => {
      stopped.push(sessionId)
      return Promise.resolve()
    })
  })

  afterEach(() => {
    setReplacementSessionStopper(null)
  })

  function build(): AgentRestart {
    const deps: AgentRestartDeps = {
      service: {
        list: () => Promise.resolve([]),
        get: () => ({ workstream: structuredClone(record) }),
        onChanged: () => () => undefined,
        appendActivity: () => Promise.resolve(),
        updateOrchestrator: () => Promise.resolve(structuredClone(record)),
        updateLiaison: (_id: string, patch: LiaisonPatch) => {
          if (patch.state === 'running') {
            if (commitOutcome === 'rejects') {
              return Promise.reject(
                workstreamError('workstream_archived', 'This workstream is archived.')
              )
            }
            if (commitOutcome === 'lost-seat') {
              return Promise.resolve(structuredClone(record))
            }
          }
          if (record.liaison) {
            Object.assign(record.liaison, {
              ...(patch.agentSessionId === undefined
                ? {}
                : { agentSessionId: patch.agentSessionId }),
              ...(patch.state === undefined ? {} : { state: patch.state })
            })
          }
          return Promise.resolve(structuredClone(record))
        },
        noteWorktreeRemoved: () => Promise.resolve()
      },
      orchestrator: {
        deathOf: () => ({ dead: true, ownedElsewhere: false }),
        providerConversationOf: () => providerConversation,
        mintSessionId: () => `claude_replacement_${launched.length + 1}`,
        rebindCoordinator: () => undefined,
        resume: ({ sessionId }) => {
          launched.push(sessionId)
          return Promise.resolve()
        },
        launchFresh: ({ sessionId, prompt }) => {
          launched.push(sessionId)
          prompts.push(prompt)
          return Promise.resolve()
        }
      },
      now: () => Date.parse('2026-12-03T10:00:00.000Z')
    }
    return new AgentRestart(deps)
  }

  it('does not carry legacy automation into a fresh orchestrator replacement', async () => {
    record.settings.markReadyAfterQa = true
    await build().run(record, 'orchestrator')

    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Ask the owner to use “Mark ready for review”')
    expect(prompts[0]).not.toContain('gh pr ready')
  })

  it('keeps a fresh replacement once its commit is confirmed', async () => {
    await build().run(record, 'liaison')

    expect(launched).toEqual(['claude_replacement_1'])
    expect(stopped).toEqual([])
    expect(record.liaison).toMatchObject({
      agentSessionId: 'claude_replacement_1',
      state: 'running'
    })
  })

  it('closes a fresh replacement when its final commit rejects because the workstream was archived', async () => {
    commitOutcome = 'rejects'

    await expect(build().run(record, 'liaison')).rejects.toMatchObject({
      reason: 'workstream_archived'
    })

    expect(stopped).toEqual(['claude_replacement_1'])
  })

  it('closes a resumed replacement when its final commit rejects', async () => {
    providerConversation = 'provider_conversation_1'
    commitOutcome = 'rejects'

    await expect(build().run(record, 'liaison')).rejects.toMatchObject({
      reason: 'workstream_archived'
    })

    expect(stopped).toEqual(['claude_replacement_1'])
  })

  it('closes a replacement whose final commit resolves without the seat', async () => {
    commitOutcome = 'lost-seat'

    await build().run(record, 'liaison')

    expect(stopped).toEqual(['claude_replacement_1'])
  })
})
