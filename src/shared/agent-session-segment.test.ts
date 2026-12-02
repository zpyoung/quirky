import { describe, expect, it } from 'vitest'
import { claudeProviderHandle, codexProviderHandle } from './agent-session-provider-handle-encoding'
import type { AgentSessionProviderHandleLink } from './agent-session-provider-handle'
import { isPersistedAgentSessionRecord, type AgentSessionRecord } from './agent-session-record'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from './agent-session-record-stored-form'
import { agentSessionRecordFixture } from './agent-session-record.test-fixture'
import {
  decodePersistedAgentSessionDormantSegment,
  encodeAgentSessionDormantSegment,
  isAgentSessionDormantSegment,
  isAgentSessionPendingHandoff,
  MAX_AGENT_SESSION_DORMANT_SEGMENTS,
  type AgentSessionDormantSegment,
  type AgentSessionPendingHandoff
} from './agent-session-segment'

function codexLink(
  linkId: string,
  fence: number,
  origin: AgentSessionProviderHandleLink['origin'] = 'created'
): AgentSessionProviderHandleLink {
  return {
    linkId,
    handle: codexProviderHandle('thread-1'),
    origin,
    mintedAtFence: fence,
    observedAt: fence * 1_000
  }
}

function dormantCodexSegment(
  overrides: Partial<AgentSessionDormantSegment> = {}
): AgentSessionDormantSegment {
  return {
    segmentId: 'seg_codex-1',
    provider: 'codex',
    providerHandleChain: [codexLink('codex-link-1', 3)],
    accountHome: { variable: 'CODEX_HOME', path: '/home/user/.codex' },
    endedAtFence: 5,
    endedAfterItemId: 'item-9',
    ...overrides
  }
}

function pendingHandoff(
  overrides: Partial<AgentSessionPendingHandoff> = {}
): AgentSessionPendingHandoff {
  return {
    switchItemId: 'item-10',
    kind: 'full',
    sinceItemId: null,
    untilItemId: null,
    carriedPrompts: [],
    planDraft: null,
    ...overrides
  }
}

function switchedRecord(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    ...agentSessionRecordFixture(),
    liveSegmentId: 'seg_claude-2',
    dormantSegments: [dormantCodexSegment()],
    ...overrides
  }
}

describe('a dormant segment', () => {
  it('accepts a segment with a one-link chain and only required fields', () => {
    expect(isAgentSessionDormantSegment(dormantCodexSegment())).toBe(true)
  })

  it('accepts a segment that made no items and never started its agent', () => {
    expect(
      isAgentSessionDormantSegment(
        dormantCodexSegment({ providerHandleChain: [], endedAfterItemId: null })
      )
    ).toBe(true)
  })

  it('accepts the optional fields a switch moves with the segment', () => {
    expect(
      isAgentSessionDormantSegment(
        dormantCodexSegment({
          providerContextBoundary: { operationId: 'clear-1', afterFence: 2, clearedAt: 1_500 },
          options: { model: 'gpt-5' },
          permissionMode: 'auto',
          launchArgs: ['--search']
        })
      )
    ).toBe(true)
  })

  it('reads a Claude segment whose handle carries a resume cursor', () => {
    expect(
      isAgentSessionDormantSegment(
        dormantCodexSegment({
          provider: 'claude',
          providerHandleChain: [
            {
              linkId: 'claude-link-1',
              handle: claudeProviderHandle('sess-1', 'leaf-1'),
              origin: 'created',
              mintedAtFence: 1,
              observedAt: 1_000
            }
          ],
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/user/.claude' }
        })
      )
    ).toBe(true)
  })

  it('allows exactly 256 links and refuses 257', () => {
    const chain = (count: number) =>
      Array.from({ length: count }, (_unused, index) =>
        codexLink(`link-${index}`, index, index === 0 ? 'created' : 'resumed')
      )
    expect(
      isAgentSessionDormantSegment(dormantCodexSegment({ providerHandleChain: chain(256) }))
    ).toBe(true)
    expect(
      isAgentSessionDormantSegment(dormantCodexSegment({ providerHandleChain: chain(257) }))
    ).toBe(false)
  })

  it('refuses a chain whose agent is not the segment provider', () => {
    expect(isAgentSessionDormantSegment(dormantCodexSegment({ provider: 'claude' }))).toBe(false)
  })

  it('refuses a chain that mixes namespaces', () => {
    const mixed = [
      codexLink('codex-link-1', 1),
      {
        linkId: 'claude-link-2',
        handle: claudeProviderHandle('sess-1', null),
        origin: 'created' as const,
        mintedAtFence: 2,
        observedAt: 2_000
      }
    ]
    expect(isAgentSessionDormantSegment(dormantCodexSegment({ providerHandleChain: mixed }))).toBe(
      false
    )
  })

  it('refuses a chain whose fences go backwards', () => {
    expect(
      isAgentSessionDormantSegment(
        dormantCodexSegment({
          providerHandleChain: [codexLink('link-1', 4), codexLink('link-2', 3, 'resumed')]
        })
      )
    ).toBe(false)
  })

  it('refuses a chain that names a link twice', () => {
    expect(
      isAgentSessionDormantSegment(
        dormantCodexSegment({
          providerHandleChain: [codexLink('link-1', 1), codexLink('link-1', 2, 'resumed')]
        })
      )
    ).toBe(false)
  })

  it.each([
    ['a segment id with a space', { segmentId: 'seg 1' }],
    ['an empty segment id', { segmentId: '' }],
    ['an agent id that is not a slug', { provider: 'not a slug' }],
    ['an account home with no variable or kind', { accountHome: { path: '/x' } }],
    ['a negative end fence', { endedAtFence: -1 }],
    ['a fractional end fence', { endedAtFence: 1.5 }],
    ['an options value that is not a string', { options: { model: 3 } }],
    ['a launch argument with a NUL', { launchArgs: ['a\0b'] }],
    ['an empty permission mode', { permissionMode: '' }],
    ['a context boundary with no fence', { providerContextBoundary: { operationId: 'x' } }],
    ['an end item id that is not null or a string', { endedAfterItemId: 4 }]
  ])('refuses %s', (_name, overrides) => {
    expect(isAgentSessionDormantSegment({ ...dormantCodexSegment(), ...overrides })).toBe(false)
  })

  it('refuses a segment missing its end item id, which must be null rather than absent', () => {
    const { endedAfterItemId: _omitted, ...rest } = dormantCodexSegment()
    expect(isAgentSessionDormantSegment(rest)).toBe(false)
  })

  it.each([null, undefined, 'seg_1', 7, []])('refuses %j', (value) => {
    expect(isAgentSessionDormantSegment(value)).toBe(false)
  })

  it('stores Claude and Codex handles in the typed form and reads them back', () => {
    const segment = dormantCodexSegment()
    const stored = JSON.parse(JSON.stringify(encodeAgentSessionDormantSegment(segment)))
    expect(stored.providerHandleChain[0].handle).toEqual({
      provider: 'codex',
      threadId: 'thread-1'
    })
    expect(decodePersistedAgentSessionDormantSegment(stored)).toEqual(segment)
  })

  it('refuses a stored segment whose handle is not a stored form', () => {
    const stored = JSON.parse(
      JSON.stringify(encodeAgentSessionDormantSegment(dormantCodexSegment()))
    )
    stored.providerHandleChain[0].handle = { provider: 'codex' }
    expect(decodePersistedAgentSessionDormantSegment(stored)).toBeNull()
    expect(
      decodePersistedAgentSessionDormantSegment({ ...stored, providerHandleChain: 'x' })
    ).toBeNull()
  })
})

describe('a pending handoff', () => {
  it('accepts each kind with its bounds set or null', () => {
    expect(isAgentSessionPendingHandoff(pendingHandoff())).toBe(true)
    expect(
      isAgentSessionPendingHandoff(
        pendingHandoff({ kind: 'catch-up', sinceItemId: 'item-4', untilItemId: 'item-8' })
      )
    ).toBe(true)
  })

  it('accepts carried prompts and a plan draft', () => {
    expect(
      isAgentSessionPendingHandoff(
        pendingHandoff({
          carriedPrompts: [
            { kind: 'approval', fromAgent: 'claude', text: 'Run the migration?' },
            { kind: 'question', fromAgent: 'codex', text: 'Which branch?' }
          ],
          planDraft: { text: 'Step 1' }
        })
      )
    ).toBe(true)
  })

  it.each([
    ['an unknown kind', { kind: 'partial' }],
    ['a missing switch item id', { switchItemId: '' }],
    ['an undefined since id', { sinceItemId: undefined }],
    ['a numeric until id', { untilItemId: 3 }],
    ['carried prompts that are not a list', { carriedPrompts: null }],
    [
      'a prompt of an unknown kind',
      { carriedPrompts: [{ kind: 'note', fromAgent: 'claude', text: 'x' }] }
    ],
    [
      'a prompt from a bad agent id',
      { carriedPrompts: [{ kind: 'approval', fromAgent: '', text: 'x' }] }
    ],
    ['a prompt with no text', { carriedPrompts: [{ kind: 'approval', fromAgent: 'claude' }] }],
    ['a plan draft that is not an object', { planDraft: 'plan' }],
    ['a plan draft with no text', { planDraft: {} }],
    ['an absent plan draft', { planDraft: undefined }]
  ])('refuses %s', (_name, overrides) => {
    expect(isAgentSessionPendingHandoff({ ...pendingHandoff(), ...overrides })).toBe(false)
  })

  it.each([null, 'x', 1])('refuses %j', (value) => {
    expect(isAgentSessionPendingHandoff(value)).toBe(false)
  })
})

describe('a record with segments', () => {
  const stored = (record: AgentSessionRecord) =>
    JSON.parse(JSON.stringify(encodeAgentSessionRecord(record)))

  it('is valid with all three fields, and without any of them', () => {
    expect(isPersistedAgentSessionRecord(stored(agentSessionRecordFixture()))).toBe(true)
    expect(
      isPersistedAgentSessionRecord(stored(switchedRecord({ pendingHandoff: pendingHandoff() })))
    ).toBe(true)
  })

  it('is valid with an empty dormant list and with a live id alone', () => {
    expect(isPersistedAgentSessionRecord(stored(switchedRecord({ dormantSegments: [] })))).toBe(
      true
    )
    expect(
      isPersistedAgentSessionRecord(
        stored(switchedRecord({ dormantSegments: undefined, liveSegmentId: 'seg_only' }))
      )
    ).toBe(true)
  })

  it('refuses a dormant list that holds the live segment', () => {
    const record = switchedRecord({ liveSegmentId: 'seg_codex-1' })
    expect(isPersistedAgentSessionRecord(stored(record))).toBe(false)
  })

  it('refuses a dormant segment that is itself invalid', () => {
    const row = stored(switchedRecord())
    row.dormantSegments[0].provider = 'claude'
    expect(isPersistedAgentSessionRecord(row)).toBe(false)
  })

  it('refuses a dormant segment whose stored handle is not readable', () => {
    const row = stored(switchedRecord())
    row.dormantSegments[0].providerHandleChain[0].handle = { provider: 'codex' }
    expect(isPersistedAgentSessionRecord(row)).toBe(false)
  })

  it('allows 32 dormant segments and refuses 33', () => {
    const segments = (count: number) =>
      Array.from({ length: count }, (_unused, index) =>
        dormantCodexSegment({ segmentId: `seg_dormant-${index}` })
      )
    expect(MAX_AGENT_SESSION_DORMANT_SEGMENTS).toBe(32)
    expect(
      isPersistedAgentSessionRecord(stored(switchedRecord({ dormantSegments: segments(32) })))
    ).toBe(true)
    expect(
      isPersistedAgentSessionRecord(stored(switchedRecord({ dormantSegments: segments(33) })))
    ).toBe(false)
  })

  it('refuses a bad live segment id, dormant list or pending handoff', () => {
    for (const overrides of [
      { liveSegmentId: 'seg with space' },
      { dormantSegments: 'none' },
      { pendingHandoff: { switchItemId: 'item-1' } }
    ]) {
      expect(isPersistedAgentSessionRecord({ ...stored(switchedRecord()), ...overrides })).toBe(
        false
      )
    }
  })

  it('keeps every top-level check: the live provider must still own the top-level chain', () => {
    const row = stored(switchedRecord())
    row.provider = 'codex'
    expect(isPersistedAgentSessionRecord(row)).toBe(false)
  })

  it('keeps the schema version older builds read', () => {
    expect(switchedRecord().schemaVersion).toBe(2)
    expect(stored(switchedRecord()).schemaVersion).toBe(2)
  })

  it('round-trips through the stored form, keeping dormant handles in the typed form', () => {
    const record = switchedRecord({
      pendingHandoff: pendingHandoff({ kind: 'catch-up', sinceItemId: 'item-4' })
    })
    const row = stored(record)
    expect(row.dormantSegments[0].providerHandleChain[0].handle).toEqual({
      provider: 'codex',
      threadId: 'thread-1'
    })
    expect(isPersistedAgentSessionRecord(row)).toBe(true)
    if (!isPersistedAgentSessionRecord(row)) {
      return
    }
    expect(decodePersistedAgentSessionRecord(row)).toEqual({ record, normalized: false })
  })
})
