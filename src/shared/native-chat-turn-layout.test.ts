import { describe, expect, it } from 'vitest'
import type { AgentTurnOutcome } from './agent-turn-outcome'
import {
  describeNativeChatTurnFooter,
  formatNativeChatTurnClock,
  nativeChatTurnLayout,
  nativeChatTurnLifecycle,
  type NativeChatTurnEnding,
  type NativeChatTurnLifecycle,
  type NativeChatTurnPlace,
  type NativeChatTurnRowKind
} from './native-chat-turn-layout'

type Row = { kind: NativeChatTurnRowKind }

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

describe('nativeChatTurnLayout ending', () => {
  const cases: {
    name: string
    kinds: NativeChatTurnRowKind[]
    lifecycle: NativeChatTurnLifecycle
    ending: NativeChatTurnEnding
  }[] = [
    {
      name: 'completed with a trailing answer ends on it',
      kinds: ['prose', 'work', 'prose'],
      lifecycle: 'completed',
      ending: 'answer'
    },
    {
      name: 'completed with an answer and no rail ends on it',
      kinds: ['prose'],
      lifecycle: 'completed',
      ending: 'answer'
    },
    {
      name: 'completed with a card before the answer ends on the answer',
      kinds: ['card', 'prose'],
      lifecycle: 'completed',
      ending: 'answer'
    },
    {
      name: 'completed with work only has no reply',
      kinds: ['reasoning', 'work'],
      lifecycle: 'completed',
      ending: 'no-reply'
    },
    {
      name: 'completed with interim prose only has no reply',
      kinds: ['prose', 'work'],
      lifecycle: 'completed',
      ending: 'no-reply'
    },
    {
      name: 'completed with only a card has no reply',
      kinds: ['card'],
      lifecycle: 'completed',
      ending: 'no-reply'
    },
    {
      name: 'an empty completed turn has no reply',
      kinds: [],
      lifecycle: 'completed',
      ending: 'no-reply'
    },
    {
      name: 'running with work is running',
      kinds: ['work', 'prose'],
      lifecycle: 'running',
      ending: 'running'
    },
    {
      name: 'running with a pending ask is waiting',
      kinds: ['work', 'pending-ask'],
      lifecycle: 'running',
      ending: 'waiting'
    },
    {
      name: 'a pending ask anywhere in a running turn is waiting',
      kinds: ['pending-ask', 'work'],
      lifecycle: 'running',
      ending: 'waiting'
    },
    {
      name: 'an empty running turn is running',
      kinds: [],
      lifecycle: 'running',
      ending: 'running'
    },
    {
      name: 'stopped stays stopped, answer or not',
      kinds: ['work', 'prose'],
      lifecycle: 'stopped',
      ending: 'stopped'
    },
    {
      name: 'failed stays failed',
      kinds: ['work', 'prose'],
      lifecycle: 'failed',
      ending: 'failed'
    },
    {
      name: 'interrupted stays interrupted',
      kinds: ['work', 'prose'],
      lifecycle: 'interrupted',
      ending: 'interrupted'
    },
    {
      name: 'a pending ask in a completed turn does not make it wait',
      kinds: ['work', 'pending-ask', 'prose'],
      lifecycle: 'completed',
      ending: 'answer'
    }
  ]

  it.each(cases)('$name', ({ kinds, lifecycle, ending }) => {
    const layout = layoutOf(kinds, lifecycle)
    expect(layout.ending).toBe(ending)
  })

  it('is deterministic for equal input', () => {
    const rows: Row[] = [{ kind: 'work' }, { kind: 'prose' }]
    expect(nativeChatTurnLayout({ rows, lifecycle: 'completed' })).toEqual(
      nativeChatTurnLayout({ rows, lifecycle: 'completed' })
    )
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
