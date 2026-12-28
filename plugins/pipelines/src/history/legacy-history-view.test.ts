import { describe, expect, it, vi } from 'vitest'
import {
  createLegacyHistory,
  formatLegacyCost,
  legacyRunKey,
  MAX_LEGACY_PART_BYTES,
  shortId
} from '../ui/legacy-history.js'

type FakeNode = {
  tag: string
  attrs: Record<string, unknown>
  children: (FakeNode | string | null)[]
  replaceChildren: (...kids: (FakeNode | string | null)[]) => void
}

function fakeEl(
  tag: string,
  attrs: Record<string, unknown> = {},
  children: (FakeNode | string | null)[] = []
): FakeNode {
  const node: FakeNode = {
    tag,
    attrs,
    children: [...children],
    replaceChildren(...kids: (FakeNode | string | null)[]) {
      node.children = [...kids]
    }
  }
  return node
}

function mustNode(node: FakeNode | undefined): FakeNode {
  if (!node) {
    throw new Error('expected panel node')
  }
  return node
}
function walk(node: FakeNode | string | null, out: FakeNode[] = []): FakeNode[] {
  if (!node || typeof node === 'string') {
    return out
  }
  out.push(node)
  for (const child of node.children) {
    walk(child, out)
  }
  return out
}
function allText(node: FakeNode): string {
  const parts: string[] = []
  const visit = (n: FakeNode | string | null) => {
    if (!n) {
      return
    }
    if (typeof n === 'string') {
      parts.push(n)
      return
    }
    if (typeof n.attrs.text === 'string') {
      parts.push(n.attrs.text)
    }
    for (const child of n.children) {
      visit(child)
    }
  }
  visit(node)
  return parts.join('\n')
}
async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const RUN = {
  source: 'legacy-import',
  runKey: JSON.stringify(['host-1', 'ws-1', 'r1']),
  ownerHostId: 'host-1',
  workstreamId: 'ws-1',
  runId: 'r1',
  status: 'completed',
  startedAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  finishedAt: '2024-01-01T00:00:00.000Z',
  archivedAt: null,
  coverage: 'complete',
  revision: 1,
  definitionId: 'a'.repeat(64),
  stageCount: 1,
  cost: { currency: 'USD', micros: '250000', quality: 'reported' },
  importedAt: '2024-02-01T00:00:00.000Z',
  sourceDigest: 'c'.repeat(64),
  sequence: 1
}
const DETAIL = {
  source: 'legacy-import',
  readOnly: true,
  canResume: false,
  stream: {
    ownerHostId: 'host-1',
    workstreamId: 'ws-1',
    sequence: 1,
    importedAt: '2024-02-01T00:00:00.000Z',
    importedBy: 'user-1'
  },
  sourceDigest: 'c'.repeat(64),
  run: RUN,
  stages: [
    {
      stageId: 'build',
      status: 'completed',
      attempts: 1,
      round: 0,
      openedAt: '2024-01-01T00:00:00.000Z',
      finishedAt: '2024-01-01T00:00:00.000Z',
      cost: { currency: 'USD', micros: '250000', quality: 'reported' },
      sessions: [
        {
          attempt: 1,
          sessionId: 'sess…1234',
          memberId: null,
          role: 'work',
          round: 0,
          agent: 'codex',
          model: null,
          startedAt: '2024-01-01T00:00:00.000Z',
          endedAt: '2024-01-01T00:00:00.000Z',
          outcome: 'pass',
          cost: { currency: 'USD', micros: '250000', quality: 'reported' }
        }
      ],
      decisions: [],
      checks: [
        {
          memberId: 'b'.repeat(8),
          outcome: 'pass',
          diagnostic: 'all good',
          attempt: 1,
          round: 0,
          at: '2024-01-01T00:00:00.000Z'
        }
      ]
    }
  ],
  totalStages: 1,
  nextStageCursor: null
}

function fakeInvoke(summary = { ledgersAccepted: 1, ledgersUnchanged: 0, ledgersSkipped: 0 }) {
  return vi.fn(async (command: string, input: { view?: string }) => {
    if (command === 'panel.read' && input.view === 'legacy-runs') {
      return { runs: [RUN], nextCursor: null, degraded: false, digest: 'd'.repeat(64) }
    }
    if (command === 'panel.read' && input.view === 'legacy-run') {
      return DETAIL
    }
    if (command === 'panel.action') {
      return summary
    }
    throw new Error('unexpected invoke')
  })
}

describe('legacy history panel module', () => {
  it('formats helpers without trusting id contents', () => {
    expect(shortId('short')).toBe('short')
    expect(shortId('0123456789abcdef0123')).toBe('01234567…0123')
    expect(legacyRunKey(RUN)).toBe(RUN.runKey)
    expect(legacyRunKey({ ...RUN, ownerHostId: 'a/b', workstreamId: 'c' })).not.toBe(
      legacyRunKey({ ...RUN, ownerHostId: 'a', workstreamId: 'b/c' })
    )
    expect(formatLegacyCost({ currency: 'EUR', micros: '1500000', quality: 'estimated' })).toBe(
      'EUR 1.5000 (estimated)'
    )
    expect(formatLegacyCost(null)).toBe('cost unavailable')
    expect(MAX_LEGACY_PART_BYTES).toBe(32 * 1024)
  })

  it('is collapsed by default and loads only when expanded', async () => {
    const invoke = fakeInvoke()
    const history = createLegacyHistory({ el: fakeEl, invoke })
    const root = history.render('project:p1', false)
    expect(invoke).not.toHaveBeenCalled()
    expect(allText(root)).toContain('Legacy history — imported')
    expect(allText(root)).not.toContain('read-only records from the old native store')

    const toggle = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('Legacy history')
    )
    expect(toggle).toBeDefined()
    ;(mustNode(toggle).attrs.onClick as () => void)()
    await flush()
    expect(invoke).toHaveBeenCalledWith(
      'panel.read',
      expect.objectContaining({ view: 'legacy-runs', projectKey: 'project:p1' })
    )
    const text = allText(root)
    expect(text).toContain('not live runs and cannot be resumed')
    expect(text).toContain('USD 0.2500 (reported)')
    expect(text).not.toContain('Stop pipeline')
    expect(text).not.toContain('Resume')
  })

  it('opens read-only detail with attribution and no run controls', async () => {
    const invoke = fakeInvoke()
    const history = createLegacyHistory({ el: fakeEl, invoke })
    const root = history.render('project:p1', false)
    const toggle = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('Legacy history')
    )
    ;(mustNode(toggle).attrs.onClick as () => void)()
    await flush()
    const runButton = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('completed')
    )
    ;(mustNode(runButton).attrs.onClick as () => void | Promise<void>)()
    await flush()
    expect(invoke).toHaveBeenCalledWith(
      'panel.read',
      expect.objectContaining({ view: 'legacy-run', legacyDigest: 'c'.repeat(64) })
    )
    const text = allText(root)
    expect(text).toContain('Source: legacy import')
    expect(text).toContain('Back to imported runs')
    expect(text).toContain('all good')
    expect(text).not.toContain('Stop pipeline')
    expect(text).not.toContain('Advance')
  })

  it('hides import controls for paired devices', async () => {
    const invoke = fakeInvoke()
    const history = createLegacyHistory({ el: fakeEl, invoke })
    const root = history.render('project:p1', true)
    const toggle = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('Legacy history')
    )
    ;(mustNode(toggle).attrs.onClick as () => void)()
    await flush()
    expect(allText(root)).toContain('USD 0.2500 (reported)')
    expect(allText(root)).not.toContain('Import legacy history parts')
    expect(walk(root).some((n) => n.tag === 'input' && n.attrs.type === 'file')).toBe(false)
  })

  it('requires the labelled confirmation before sending any part, and refuses oversized files', async () => {
    const invoke = fakeInvoke()
    const history = createLegacyHistory({ el: fakeEl, invoke })
    const root = history.render('project:p1', false)
    const toggle = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('Legacy history')
    )
    ;(mustNode(toggle).attrs.onClick as () => void)()
    await flush()

    const fileInput = walk(root).find((n) => n.tag === 'input' && n.attrs.type === 'file')
    expect(fileInput).toBeDefined()
    const part = { name: 'legacy-history.part-001.json', size: 128, text: async () => '{"part":1}' }
    await (mustNode(fileInput).attrs.onChange as (e: unknown) => Promise<void>)({
      target: { files: [part] }
    })
    await flush()
    expect(allText(root)).toContain('I understand: importing only adds read-only history records')
    const importButton = () =>
      walk(root).find(
        (n) => n.tag === 'button' && String(n.attrs.text).includes('Import legacy history')
      )
    expect(mustNode(importButton()).attrs.disabled).toBeTruthy()
    expect(invoke.mock.calls.some(([command]) => command === 'panel.action')).toBe(false)

    const checkbox = walk(root).find((n) => n.tag === 'input' && n.attrs.type === 'checkbox')
    ;(mustNode(checkbox).attrs.onChange as (e: unknown) => void)({ target: { checked: true } })
    await flush()
    expect(mustNode(importButton()).attrs.disabled).toBeFalsy()
    await (mustNode(importButton()).attrs.onClick as () => Promise<void>)()
    await flush()
    expect(invoke).toHaveBeenCalledWith('panel.action', {
      projectKey: 'project:p1',
      action: 'legacyHistory.import',
      payload: { exportText: '{"part":1}', confirmed: true }
    })
    expect(allText(root)).toContain('Imported 1 ledger(s)')

    const oversized = {
      name: 'huge.json',
      size: MAX_LEGACY_PART_BYTES + 1,
      text: async () => 'x'
    }
    const fileInput2 = walk(root).find((n) => n.tag === 'input' && n.attrs.type === 'file')
    await (mustNode(fileInput2).attrs.onChange as (e: unknown) => Promise<void>)({
      target: { files: [oversized] }
    })
    await flush()
    expect(allText(root)).toContain('parts must be at most')
  })

  it('resets state and stays collapsed when the project changes', async () => {
    const invoke = fakeInvoke()
    const history = createLegacyHistory({ el: fakeEl, invoke })
    const root = history.render('project:p1', false)
    const toggle = walk(root).find(
      (n) => n.tag === 'button' && String(n.attrs.text).includes('Legacy history')
    )
    ;(mustNode(toggle).attrs.onClick as () => void)()
    await flush()
    invoke.mockClear()
    history.render('project:p2', false)
    expect(invoke).not.toHaveBeenCalled()
    expect(allText(root)).not.toContain('USD 0.2500 (reported)')
  })
})
