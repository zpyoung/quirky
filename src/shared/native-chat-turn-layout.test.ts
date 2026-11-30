import { describe, expect, it } from 'vitest'
import type { AgentTurnOutcome } from './agent-turn-outcome'
import {
  describeNativeChatTurnFooter,
  formatNativeChatTurnClock,
  nativeChatTurnFolded,
  nativeChatTurnLayout,
  nativeChatTurnLifecycle,
  nativeChatTurnStubLabel,
  type NativeChatTurnEnding,
  type NativeChatTurnLifecycle,
  type NativeChatTurnPlace,
  type NativeChatTurnRowKind
} from './native-chat-turn-layout'

type Row = { kind: NativeChatTurnRowKind; durationMs?: number }

function layoutOf(kinds: readonly NativeChatTurnRowKind[], lifecycle: NativeChatTurnLifecycle) {
  return nativeChatTurnLayout({ rows: kinds.map((kind) => ({ kind })), lifecycle })
}

describe('nativeChatTurnLayout places', () => {
  const cases: {
    name: string
    kinds: NativeChatTurnRowKind[]
    places: NativeChatTurnPlace[]
  }[] = [
    {
      name: 'prose before the last work row is demoted, prose after it is the answer',
      kinds: ['prose', 'work', 'prose'],
      places: ['rail', 'rail', 'answer']
    },
    {
      name: 'reasoning and work always sit on the rail',
      kinds: ['reasoning', 'work', 'reasoning', 'prose'],
      places: ['rail', 'rail', 'rail', 'answer']
    },
    {
      name: 'prose between tool runs is interim',
      kinds: ['work', 'prose', 'work', 'prose'],
      places: ['rail', 'rail', 'rail', 'answer']
    },
    {
      name: 'consecutive trailing prose all reads as the answer',
      kinds: ['work', 'prose', 'prose', 'prose'],
      places: ['rail', 'answer', 'answer', 'answer']
    },
    {
      name: 'a card between tool runs stays a card and demotes nothing around it',
      kinds: ['work', 'card', 'work', 'prose'],
      places: ['rail', 'card', 'rail', 'answer']
    },
    {
      name: 'a card after the last work row does not demote the prose before it',
      kinds: ['work', 'prose', 'card'],
      places: ['rail', 'answer', 'card']
    },
    {
      name: 'a card after the answer leaves the answer in place',
      kinds: ['work', 'prose', 'card', 'prose'],
      places: ['rail', 'answer', 'card', 'answer']
    },
    {
      name: 'a pending ask is a card',
      kinds: ['work', 'pending-ask'],
      places: ['rail', 'card']
    },
    {
      name: 'prose with no work or reasoning is the answer',
      kinds: ['prose'],
      places: ['answer']
    },
    {
      name: 'prose before reasoning is demoted',
      kinds: ['prose', 'reasoning'],
      places: ['rail', 'rail']
    },
    {
      name: 'an empty turn has no places',
      kinds: [],
      places: []
    }
  ]

  it.each(cases)('$name', ({ kinds, places }) => {
    expect(layoutOf(kinds, 'completed').places).toEqual(places)
  })

  it('places rows identically whatever the lifecycle', () => {
    const kinds: NativeChatTurnRowKind[] = ['prose', 'work', 'prose']
    const lifecycles: NativeChatTurnLifecycle[] = [
      'running',
      'completed',
      'stopped',
      'failed',
      'interrupted'
    ]
    for (const lifecycle of lifecycles) {
      expect(layoutOf(kinds, lifecycle).places).toEqual(['rail', 'rail', 'answer'])
    }
  })
})

describe('nativeChatTurnLayout ending and foldable', () => {
  const cases: {
    name: string
    kinds: NativeChatTurnRowKind[]
    lifecycle: NativeChatTurnLifecycle
    ending: NativeChatTurnEnding
    foldable: boolean
  }[] = [
    {
      name: 'completed with a trailing answer folds its work',
      kinds: ['prose', 'work', 'prose'],
      lifecycle: 'completed',
      ending: 'answer',
      foldable: true
    },
    {
      name: 'completed with an answer and no rail is not foldable',
      kinds: ['prose'],
      lifecycle: 'completed',
      ending: 'answer',
      foldable: false
    },
    {
      name: 'completed with a card before the answer and no rail is not foldable',
      kinds: ['card', 'prose'],
      lifecycle: 'completed',
      ending: 'answer',
      foldable: false
    },
    {
      name: 'completed with work only has no reply and does not fold',
      kinds: ['reasoning', 'work'],
      lifecycle: 'completed',
      ending: 'no-reply',
      foldable: false
    },
    {
      name: 'completed with interim prose only has no reply',
      kinds: ['prose', 'work'],
      lifecycle: 'completed',
      ending: 'no-reply',
      foldable: false
    },
    {
      name: 'completed with only a card has no reply',
      kinds: ['card'],
      lifecycle: 'completed',
      ending: 'no-reply',
      foldable: false
    },
    {
      name: 'an empty completed turn has no reply',
      kinds: [],
      lifecycle: 'completed',
      ending: 'no-reply',
      foldable: false
    },
    {
      name: 'running with work is running',
      kinds: ['work', 'prose'],
      lifecycle: 'running',
      ending: 'running',
      foldable: false
    },
    {
      name: 'running with a pending ask is waiting',
      kinds: ['work', 'pending-ask'],
      lifecycle: 'running',
      ending: 'waiting',
      foldable: false
    },
    {
      name: 'a pending ask anywhere in a running turn is waiting',
      kinds: ['pending-ask', 'work'],
      lifecycle: 'running',
      ending: 'waiting',
      foldable: false
    },
    {
      name: 'an empty running turn is running',
      kinds: [],
      lifecycle: 'running',
      ending: 'running',
      foldable: false
    },
    {
      name: 'stopped never folds, answer or not',
      kinds: ['work', 'prose'],
      lifecycle: 'stopped',
      ending: 'stopped',
      foldable: false
    },
    {
      name: 'failed never folds',
      kinds: ['work', 'prose'],
      lifecycle: 'failed',
      ending: 'failed',
      foldable: false
    },
    {
      name: 'interrupted never folds',
      kinds: ['work', 'prose'],
      lifecycle: 'interrupted',
      ending: 'interrupted',
      foldable: false
    },
    {
      name: 'a pending ask in a completed turn does not make it wait',
      kinds: ['work', 'pending-ask', 'prose'],
      lifecycle: 'completed',
      ending: 'answer',
      foldable: true
    }
  ]

  it.each(cases)('$name', ({ kinds, lifecycle, ending, foldable }) => {
    const layout = layoutOf(kinds, lifecycle)
    expect(layout.ending).toBe(ending)
    expect(layout.foldable).toBe(foldable)
  })

  it('is deterministic for equal input', () => {
    const rows: Row[] = [{ kind: 'work' }, { kind: 'prose' }]
    expect(nativeChatTurnLayout({ rows, lifecycle: 'completed' })).toEqual(
      nativeChatTurnLayout({ rows, lifecycle: 'completed' })
    )
  })
})

describe('nativeChatTurnLayout stub counts', () => {
  const cases: { name: string; rows: Row[]; stub: ReturnType<typeof layoutOf>['stub'] }[] = [
    {
      name: 'counts rail prose, summed reasoning time and work rows',
      rows: [
        { kind: 'prose' },
        { kind: 'reasoning', durationMs: 3000 },
        { kind: 'work' },
        { kind: 'prose' },
        { kind: 'reasoning', durationMs: 5000 },
        { kind: 'work' },
        { kind: 'work' },
        { kind: 'prose' }
      ],
      stub: { notes: 2, reasoningMs: 8000, toolRuns: 3 }
    },
    {
      name: 'does not count answer prose as a note',
      rows: [{ kind: 'work' }, { kind: 'prose' }, { kind: 'prose' }],
      stub: { notes: 0, reasoningMs: 0, toolRuns: 1 }
    },
    {
      name: 'ignores reasoning rows without a duration',
      rows: [{ kind: 'reasoning' }, { kind: 'reasoning', durationMs: 2000 }],
      stub: { notes: 0, reasoningMs: 2000, toolRuns: 0 }
    },
    {
      name: 'does not count cards',
      rows: [{ kind: 'card' }, { kind: 'pending-ask' }],
      stub: { notes: 0, reasoningMs: 0, toolRuns: 0 }
    },
    {
      name: 'is all zero for an empty turn',
      rows: [],
      stub: { notes: 0, reasoningMs: 0, toolRuns: 0 }
    }
  ]

  it.each(cases)('$name', ({ rows, stub }) => {
    expect(nativeChatTurnLayout({ rows, lifecycle: 'completed' }).stub).toEqual(stub)
  })
})

describe('nativeChatTurnFolded', () => {
  const foldable = layoutOf(['prose', 'work', 'prose'], 'completed')
  const notFoldable = layoutOf(['reasoning', 'work'], 'completed')

  const cases = [
    {
      name: 'folds an older foldable turn',
      layout: foldable,
      isLatest: false,
      expanded: false,
      folded: true
    },
    {
      name: 'never folds the latest turn',
      layout: foldable,
      isLatest: true,
      expanded: false,
      folded: false
    },
    {
      name: 'stays open once expanded',
      layout: foldable,
      isLatest: false,
      expanded: true,
      folded: false
    },
    {
      name: 'never folds a turn with no answer',
      layout: notFoldable,
      isLatest: false,
      expanded: false,
      folded: false
    }
  ]

  it.each(cases)('$name', ({ layout, isLatest, expanded, folded }) => {
    expect(nativeChatTurnFolded({ layout, isLatest, expanded })).toBe(folded)
  })
})

describe('nativeChatTurnStubLabel', () => {
  const cases = [
    {
      name: 'joins every part in notes, thought, tool runs order',
      stub: { notes: 3, reasoningMs: 8000, toolRuns: 3 },
      label: '3 notes · thought 8s · 3 tool runs'
    },
    {
      name: 'uses singular forms',
      stub: { notes: 1, reasoningMs: 0, toolRuns: 1 },
      label: '1 note · 1 tool run'
    },
    {
      name: 'omits zero parts',
      stub: { notes: 0, reasoningMs: 0, toolRuns: 2 },
      label: '2 tool runs'
    },
    {
      name: 'shows thought alone',
      stub: { notes: 0, reasoningMs: 65_000, toolRuns: 0 },
      label: 'thought 1m 05s'
    },
    {
      name: 'rounds a sub-second thought up to one second rather than printing zero',
      stub: { notes: 0, reasoningMs: 300, toolRuns: 1 },
      label: 'thought 1s · 1 tool run'
    },
    {
      name: 'is empty when nothing counts',
      stub: { notes: 0, reasoningMs: 0, toolRuns: 0 },
      label: ''
    }
  ]

  it.each(cases)('$name', ({ stub, label }) => {
    expect(nativeChatTurnStubLabel(stub)).toBe(label)
  })
})

describe('nativeChatTurnLifecycle', () => {
  const settled = (verdict: AgentTurnOutcome | null) => ({ state: 'settled' as const, verdict })

  const verdicts: [AgentTurnOutcome | null, NativeChatTurnLifecycle][] = [
    ['success', 'completed'],
    [null, 'completed'],
    ['failure', 'failed'],
    ['cancellation', 'stopped'],
    ['superseded', 'stopped'],
    ['interruption', 'interrupted'],
    ['unconfirmed', 'interrupted']
  ]

  it.each(verdicts)('maps settled verdict %s to %s', (verdict, lifecycle) => {
    expect(
      nativeChatTurnLifecycle({ record: settled(verdict), isLatest: false, sessionWorking: false })
    ).toBe(lifecycle)
  })

  it('reads a settled record the same whether or not the session is working', () => {
    expect(
      nativeChatTurnLifecycle({ record: settled('failure'), isLatest: true, sessionWorking: true })
    ).toBe('failed')
  })

  it('maps a running record to running regardless of position', () => {
    expect(
      nativeChatTurnLifecycle({
        record: { state: 'running' },
        isLatest: false,
        sessionWorking: false
      })
    ).toBe('running')
  })

  const noRecord = [
    {
      name: 'latest and working is running',
      isLatest: true,
      sessionWorking: true,
      lifecycle: 'running'
    },
    {
      name: 'latest and idle is completed',
      isLatest: true,
      sessionWorking: false,
      lifecycle: 'completed'
    },
    {
      name: 'older and working is completed',
      isLatest: false,
      sessionWorking: true,
      lifecycle: 'completed'
    },
    {
      name: 'older and idle is completed',
      isLatest: false,
      sessionWorking: false,
      lifecycle: 'completed'
    }
  ] as const

  it.each(noRecord)('with no record, $name', ({ isLatest, sessionWorking, lifecycle }) => {
    expect(nativeChatTurnLifecycle({ record: null, isLatest, sessionWorking })).toBe(lifecycle)
  })
})

describe('formatNativeChatTurnClock', () => {
  const cases: [number, string][] = [
    [0, '0s'],
    [12, '12s'],
    [59, '59s'],
    [60, '1m 00s'],
    [65, '1m 05s'],
    [125, '2m 05s'],
    [3599, '59m 59s'],
    [3600, '1h 00m 00s'],
    [3725, '1h 02m 05s'],
    [12.9, '12s'],
    [-4, '0s'],
    [Number.NaN, '0s']
  ]

  it.each(cases)('formats %s seconds as %s', (seconds, expected) => {
    expect(formatNativeChatTurnClock(seconds)).toBe(expected)
  })
})

describe('describeNativeChatTurnFooter', () => {
  const timed: {
    ending: NativeChatTurnEnding
    key: string
    tone: 'muted' | 'live' | 'failure'
  }[] = [
    { ending: 'running', key: 'footerWorking', tone: 'live' },
    { ending: 'waiting', key: 'footerWaiting', tone: 'live' },
    { ending: 'answer', key: 'footerWorked', tone: 'muted' },
    { ending: 'no-reply', key: 'footerNoReply', tone: 'muted' },
    { ending: 'stopped', key: 'footerStopped', tone: 'muted' },
    { ending: 'failed', key: 'footerFailed', tone: 'failure' },
    { ending: 'interrupted', key: 'footerInterrupted', tone: 'muted' }
  ]

  it.each(timed)('describes a timed $ending ending', ({ ending, key, tone }) => {
    expect(describeNativeChatTurnFooter({ ending, seconds: 65 })).toEqual({
      key,
      duration: '1m 05s',
      tone
    })
  })

  const untimed: {
    ending: NativeChatTurnEnding
    key: string
    tone: 'muted' | 'live' | 'failure'
  }[] = [
    { ending: 'answer', key: 'footerDone', tone: 'muted' },
    { ending: 'no-reply', key: 'footerNoReplyNoTime', tone: 'muted' },
    { ending: 'stopped', key: 'footerStoppedNoTime', tone: 'muted' },
    { ending: 'failed', key: 'footerFailedNoTime', tone: 'failure' },
    { ending: 'interrupted', key: 'footerInterruptedNoTime', tone: 'muted' }
  ]

  it.each(untimed)(
    'uses the no-time variant for $ending when seconds is null',
    ({ ending, key, tone }) => {
      expect(describeNativeChatTurnFooter({ ending, seconds: null })).toEqual({
        key,
        duration: null,
        tone
      })
    }
  )
})
