import { describe, expect, it } from 'vitest'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../structured-agent-session-projection'
import type { Decision } from './workstream-decision-types'
import {
  countWorkstreamQuestions,
  isDecisionWaitingOnYou,
  workstreamQuestionTotal,
  workstreamSessionAsking,
  type WorkstreamOpenAsk
} from './workstream-questions'

type QuestionSource = Parameters<typeof countWorkstreamQuestions>[0]

const paneOf = (id: string): string =>
  structuredAgentSessionPaneKey(structuredAgentSessionTabId(id), id)

function decision(overrides: Partial<Decision>): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'q',
    options: [],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    settlement: null,
    history: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    state: 'waiting-on-you',
    retired: false,
    batchId: null,
    sentAt: null,
    askId: null,
    ...overrides
  }
}

function workstream(decisions: Decision[] = [], liaisonSession?: string | null): QuestionSource {
  return {
    archivedAt: null,
    ownerHostId: 'local',
    home: { hostId: 'local', workspaceKey: 'folder:home', folderPath: '/ws/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    liaison:
      liaisonSession === undefined
        ? null
        : {
            agent: 'claude',
            model: null,
            agentSessionId: liaisonSession,
            providerSessionId: null,
            runId: 'run-1',
            state: 'running',
            restarts: []
          },
    decisions
  }
}

const ask = (askId: string, paneKey: string | null, escalation = false): WorkstreamOpenAsk => ({
  askId,
  paneKey,
  escalation
})

describe('workstream questions', () => {
  it.each([
    ['unbatched waiting', {}, true],
    ['retired', { retired: true }, false],
    ['batch not yet sent', { batchId: 'b', sentAt: null }, false],
    ['batch sent', { batchId: 'b', sentAt: '2026-01-01T00:00:00Z' }, true],
    ['settled', { state: 'settled' as const }, false],
    ['awaiting liaison', { state: 'awaiting-liaison' as const }, false]
  ])('decision %s', (_name, overrides, expected) => {
    expect(isDecisionWaitingOnYou(decision(overrides))).toBe(expected)
  })

  it('counts waiting decisions and ignores the asks that carry them', () => {
    const decisions = [
      decision({ askId: 'a-dec' }),
      decision({ state: 'settled', askId: 'a-old' }),
      decision({ retired: true })
    ]
    const counts = countWorkstreamQuestions(workstream(decisions, 'lia'), [
      ask('a-dec', paneOf('lia')),
      ask('a-old', paneOf('orch'))
    ])
    expect(counts).toEqual({ decisions: 1, liaison: 0, orchestrator: 0, escalations: 0 })
  })

  it('attributes asks by pane and escalation flag, ignoring other panes', () => {
    const counts = countWorkstreamQuestions(workstream([], 'lia'), [
      ask('1', paneOf('lia')),
      ask('2', paneOf('orch')),
      ask('3', paneOf('orch'), true),
      ask('4', paneOf('worker')),
      ask('5', null)
    ])
    expect(counts).toEqual({ decisions: 0, liaison: 1, orchestrator: 1, escalations: 1 })
  })

  it('matches no liaison ask when there is no liaison session', () => {
    for (const liaison of [undefined, null]) {
      const counts = countWorkstreamQuestions(workstream([], liaison), [ask('1', paneOf('lia'))])
      expect(counts.liaison).toBe(0)
    }
  })

  it('adds one question for each blocked home session on top of its asks', () => {
    const blocked = { liaison: true, orchestrator: true }
    expect(countWorkstreamQuestions(workstream([], 'lia'), [], blocked)).toEqual({
      decisions: 0,
      liaison: 1,
      orchestrator: 1,
      escalations: 0
    })
    expect(
      countWorkstreamQuestions(workstream([], 'lia'), [ask('1', paneOf('orch'))], {
        liaison: false,
        orchestrator: true
      })
    ).toMatchObject({ liaison: 0, orchestrator: 2 })
  })

  it('ignores a blocked flag for a session the workstream does not have', () => {
    const counts = countWorkstreamQuestions(workstream([], null), [], {
      liaison: true,
      orchestrator: false
    })
    expect(counts.liaison).toBe(0)
  })

  it('total leaves escalations out and flags follow the counts', () => {
    const counts = { decisions: 1, liaison: 2, orchestrator: 3, escalations: 4 }
    expect(workstreamQuestionTotal(5, counts)).toBe(11)
    expect(workstreamSessionAsking(counts)).toEqual({ liaison: true, orchestrator: true })
    expect(
      workstreamSessionAsking({ decisions: 2, liaison: 0, orchestrator: 0, escalations: 1 })
    ).toEqual({ liaison: false, orchestrator: true })
  })
})
