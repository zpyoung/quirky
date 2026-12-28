import { describe, expect, it, vi } from 'vitest'
import { pickLocale } from './locales.js'
import { groupStageRounds, renderRunStage } from './run-detail-view.js'

type FakeClickEvent = {
  currentTarget: FakeNode
}

type FakeHandler = (event: FakeClickEvent) => void | Promise<void>

type FakeNode = {
  tag: string
  textContent: string | undefined
  className: string | undefined
  children: (FakeNode | string)[]
  listeners: Record<string, FakeHandler[]>
  value: string
  disabled: boolean
  removed: boolean
  remove(): void
  addEventListener(name: string, handler: FakeHandler): void
}

function isHandler(value: unknown): value is FakeHandler {
  return typeof value === 'function'
}

function isNodeOrText(child: FakeNode | string | null | undefined): child is FakeNode | string {
  return child !== null && child !== undefined
}

function fakeEl(
  tag: string,
  attrs: Record<string, unknown> = {},
  children: (FakeNode | string | null | undefined)[] = []
): FakeNode {
  const node: FakeNode = {
    tag,
    textContent: undefined,
    className: undefined,
    children: children.filter(isNodeOrText),
    listeners: {},
    value: '',
    disabled: false,
    removed: false,
    remove() {
      node.removed = true
    },
    addEventListener(name: string, handler: FakeHandler) {
      const handlers = node.listeners[name] ?? []
      handlers.push(handler)
      node.listeners[name] = handlers
    }
  }
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text' && typeof value === 'string') {
      node.textContent = value
    } else if (key === 'className' && typeof value === 'string') {
      node.className = value
    } else if (key === 'disabled') {
      node.disabled = value === true
    } else if (key.startsWith('on') && isHandler(value)) {
      node.addEventListener(key.slice(2).toLowerCase(), value)
    }
  }
  return node
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing fixture value')
  }
  return value
}

function allText(node: FakeNode | string): string {
  if (typeof node === 'string') {
    return node
  }
  return [node.textContent ?? '', ...node.children.map(allText)].join(' ')
}

function findAll(node: FakeNode, tag: string): FakeNode[] {
  return [
    ...(node.tag === tag ? [node] : []),
    ...node.children.flatMap((child) => (typeof child === 'string' ? [] : findAll(child, tag)))
  ]
}

function buttonWithText(node: FakeNode, text: string): FakeNode {
  return must(findAll(node, 'button').find((candidate) => candidate.textContent === text))
}

async function click(button: FakeNode): Promise<void> {
  await must(button.listeners['click']?.[0])({ currentTarget: button })
}

const t = pickLocale('en')

function stage(overrides: Record<string, unknown> = {}) {
  return {
    stageId: 'build',
    name: 'Build',
    status: 'passed',
    attempts: 2,
    round: 1,
    openedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T01:00:00.000Z',
    cost: { currency: 'USD', micros: 500000, quality: 'reported' },
    sessions: [
      {
        sessionId: 'sess_1',
        attempt: 1,
        round: 1,
        agent: 'claude',
        model: 'm',
        memberKey: 'api',
        endedAt: null
      }
    ],
    checks: [],
    decisions: [],
    handoffNote: 'Done. See docs/logic.md',
    previousHandoff: { stageName: 'Discover', note: 'Plan ready' },
    verdicts: [
      { memberKey: 'api', status: 'pass', round: 1, summary: 'Looks good', findingCount: 0 }
    ],
    declaredOutputs: [{ key: 'design', path: 'docs/logic.md' }],
    ...overrides
  }
}

describe('groupStageRounds', () => {
  it('groups sessions, checks and verdicts by round, oldest first', () => {
    const groups = groupStageRounds(
      stage({
        sessions: [
          { sessionId: 'a', round: 2 },
          { sessionId: 'b', round: 1 }
        ],
        checks: [{ round: 2 }],
        verdicts: [{ round: 1 }]
      })
    )
    expect(groups.map((group: { round: number }) => group.round)).toEqual([1, 2])
    expect(groups[0]?.sessions.map((session: { sessionId: string }) => session.sessionId)).toEqual([
      'b'
    ])
    expect(groups[1]?.checks).toHaveLength(1)
  })
})

describe('renderRunStage', () => {
  it('shows the handoff notes, verdict, outputs and gate', () => {
    const node = renderRunStage(
      { el: fakeEl, t, stages: [], rechecks: [], outputs: [], saveButton: () => null },
      stage({ gateLabel: 'evidence · tests-pass', roundsMode: 'single-agent', roundsMax: 3 })
    )
    const text = allText(node)
    expect(text).toContain('Done. See docs/logic.md')
    expect(text).toContain('Plan ready')
    expect(text).toContain('Looks good')
    expect(text).toContain('design: docs/logic.md')
    expect(text).toContain('tests-pass')
    expect(text).toContain('Round 1')
  })

  it('says there is no handoff note for a reached stage without one', () => {
    const node = renderRunStage(
      { el: fakeEl, t, stages: [], rechecks: [], outputs: [], saveButton: () => null },
      stage({ handoffNote: undefined, previousHandoff: undefined })
    )
    expect(allText(node)).toContain('No handoff note.')
  })

  it('forwards the advance note for the current stage only', async () => {
    const onAdvance = vi.fn(async (stageId: string, note?: string) => {
      void stageId
      void note
    })
    const node = renderRunStage(
      {
        el: fakeEl,
        t,
        stages: [],
        rechecks: [],
        outputs: [],
        saveButton: () => null,
        advance: { stageId: 'build', expectedRevision: 7 },
        onAdvance
      },
      stage()
    )
    const textarea = must(findAll(node, 'textarea')[0])
    textarea.value = '  ready to hand over  '
    await click(buttonWithText(node, 'Advance stage'))
    expect(onAdvance).toHaveBeenCalledWith('build', 'ready to hand over')
  })

  it('falls back to the session ID with instructions when a session cannot open', async () => {
    const node = renderRunStage(
      {
        el: fakeEl,
        t,
        stages: [],
        rechecks: [],
        outputs: [],
        saveButton: () => null,
        openSession: async () => false
      },
      stage()
    )
    await click(buttonWithText(node, 'Open session'))
    const text = allText(node)
    expect(text).toContain('sess_1')
    expect(text).toContain("couldn't be opened")
  })

  it('opens the session through the injected opener when it can', async () => {
    const openSession = vi.fn(async (sessionId: string) => {
      void sessionId
      return true
    })
    const node = renderRunStage(
      { el: fakeEl, t, stages: [], rechecks: [], outputs: [], saveButton: () => null, openSession },
      stage()
    )
    await click(buttonWithText(node, 'Open session'))
    expect(openSession).toHaveBeenCalledWith('sess_1')
  })

  it('offers no session button for a session that already ended', () => {
    const node = renderRunStage(
      {
        el: fakeEl,
        t,
        stages: [],
        rechecks: [],
        outputs: [],
        saveButton: () => null,
        openSession: async () => true
      },
      stage({
        sessions: [
          {
            sessionId: 'sess_old',
            attempt: 1,
            round: 1,
            agent: 'claude',
            model: 'm',
            memberKey: 'api',
            endedAt: '2026-01-01T01:00:00.000Z'
          }
        ]
      })
    )
    const labels = findAll(node, 'button').map((button) => button.textContent)
    expect(labels).not.toContain('Open session')
    expect(allText(node)).toContain('sess_old')
  })
})
