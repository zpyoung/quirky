import { expect, it } from 'vitest'
import { z } from 'zod'
import { comparedCommits } from '../fixtures/compared-sources'
import { explorerCaller } from '../fixtures/explorer-caller'
import { GOLDEN_EDITS, PLUGIN_PANELS, pluginPanels } from '../fixtures/golden-edits'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import { openContext } from './review-context'

const citation = z.object({
  path: z.string(),
  contentDigest: z.string(),
  range: z.array(z.number()),
  generationId: z.string()
})
const side = z.looseObject({ citations: z.array(citation) }).nullable()
const page = z.object({
  status: z.literal('ok'),
  changes: z.array(
    z.looseObject({
      id: z.string(),
      kind: z.string(),
      before: side,
      after: side,
      unknowns: z.array(z.object({ side: z.string(), reason: z.string() })),
      unknownsOmitted: z.number()
    })
  ),
  total: z.number(),
  omitted: z.number(),
  partial: z.boolean(),
  cursor: z.string().nullable()
})
/** Fills a page before the comparison ends. */
const LONG_PATH = 'src/a-module-with-a-long-name/in-a-deep-folder/steps.ts'
const GONE = { status: 'unavailable', reason: 'context_unavailable' }

type Workspace = ReturnType<typeof indexedWorkspace>
type Ids = { before: string; after: string }

async function contextOf(workspace: Workspace, { before, after }: Ids) {
  const { resourceId } = await openContext(
    workspace.host.context(workspace.directory, 'desktop'),
    {
      kind: 'range',
      subject: `${before}..${after}`,
      index: { generationId: after },
      before: { generationId: before }
    },
    workspace.open
  )
  return resourceId.replace('context:', '')
}

async function compared(before: Record<string, string>, after: Record<string, string>) {
  const { workspace, ids, result } = await comparedCommits(before, after)
  const contextId = await contextOf(workspace, ids)
  const paired = explorerCaller(workspace, 'paired-device')
  return { workspace, ids, result, contextId, desktop: explorerCaller(workspace), paired }
}

const sourceOf = ({ path, contentDigest, range, generationId }: z.infer<typeof citation>) => ({
  generationId,
  path,
  contentDigest,
  startLine: range[0],
  endLine: range[2]
})

it.each(Object.entries(GOLDEN_EDITS))(
  'tells a paired device the same of %s as a window',
  async (_name, { before, after }) => {
    const { contextId, desktop, paired, result } = await compared(before, after)
    const shown = page.parse(await desktop.ask('explorer.changes', { contextId }))
    expect(shown.changes.map(({ id, kind }) => [id, kind])).toEqual(
      result.changes.map(({ id, kind }) => [id, kind])
    )
    expect(
      shown.changes.map(({ unknowns, unknownsOmitted }) => unknowns.length + unknownsOmitted)
    ).toEqual(
      result.changes.map(({ unknowns, unknownsOmitted = 0 }) => unknowns.length + unknownsOmitted)
    )
    expect(await paired.ask('explorer.changes', { contextId })).toEqual(
      await desktop.ask('explorer.changes', { contextId })
    )
  }
)

it('says what both versions say, and lets a paired device read the lines of each', async () => {
  const { contextId, ids, paired } = await compared(pluginPanels('before'), pluginPanels('after'))
  expect(await paired.ask('explorer.context', { contextId })).toMatchObject({
    status: 'ok',
    compares: true,
    index: { generationId: ids.after }
  })
  const { changes } = page.parse(await paired.ask('explorer.changes', { contextId }))
  const limit = changes.find(({ kind }) => kind === 'retry_limit_changed')!
  expect(limit).toMatchObject({
    path: PLUGIN_PANELS,
    symbol: 'schedulePluginListRetry',
    start: { path: PLUGIN_PANELS, symbol: 'schedulePluginListRetry' },
    before: { limit: { value: 2, label: 'PLUGIN_LIST_MAX_RETRIES' } },
    after: { limit: null },
    risks: ['sustained_polling']
  })
  expect(changes.find(({ kind }) => kind === 'retry_delay_changed')).toMatchObject({
    after: { delay: { kind: 'capped', ms: 5000 } }
  })
  for (const version of ['before', 'after'] as const) {
    const [cited] = limit[version]!.citations
    expect(cited!.generationId).toBe(ids[version])
    const text = pluginPanels(version)[PLUGIN_PANELS]!.split('\n')
    const answer = z
      .object({ excerpt: z.object({ firstLine: z.number(), lines: z.array(z.string()) }) })
      .parse(await paired.ask('explorer.source', sourceOf(cited!)))
    const { firstLine, lines } = answer.excerpt
    expect(lines).toEqual(text.slice(firstLine - 1, firstLine - 1 + lines.length))
    expect(cited!.range[0]).toBeGreaterThanOrEqual(firstLine)
  }
})

it.each([
  ['if (user.ready) send(user)', 'if (!user.ready) send(user)', 'user.ready', '!user.ready'],
  [
    'if (user.count < 3) send(user)',
    'if (user.count >= 3) send(user)',
    'user.count < 3',
    'user.count >= 3'
  ]
])('writes the condition of %s as it holds', async (before, after, first, second) => {
  const save = (body: string) => ({
    'src/a.ts': `import { send } from 'net-kit'\nexport function save(user) {\n  ${body}\n}`
  })
  const { contextId, desktop } = await compared(save(before), save(after))
  const { changes } = page.parse(await desktop.ask('explorer.changes', { contextId }))
  expect(changes[0]).toMatchObject({
    before: { conditions: [first] },
    after: { conditions: [second] }
  })
})

it('writes the condition of an early return as what lets the step run', async () => {
  const save = (body: string) => ({
    'src/a.ts': `import { send } from 'net-kit'\nexport function save(user) {\n${body}  send(user)\n}`
  })
  const { contextId, desktop } = await compared(save(''), save('  if (user.draft) return\n'))
  const { changes } = page.parse(await desktop.ask('explorer.changes', { contextId }))
  expect(changes[0]).toMatchObject({
    before: { conditions: [] },
    after: { conditions: ['!user.draft'] }
  })
})

it('counts the steps it leaves out, and calls no comparison partial for a file no index reads', async () => {
  const calls = Array.from({ length: 20 }, () => '  send(user)\n').join('')
  const save = (body: string) => ({
    'notes.md': '# Notes',
    'src/a.ts': `import { send } from 'net-kit'\nexport function save(user) {\n${body}${calls}}`
  })
  const { contextId, desktop, result } = await compared(
    save(''),
    save('  if (user.draft) return\n')
  )
  const [change] = result.changes
  expect(change?.outcomesOmitted).toBeGreaterThan(0)
  expect(result.gaps.map(({ reason }) => reason)).toContain('unsupported_files')
  const shown = page.parse(await desktop.ask('explorer.changes', { contextId }))
  expect(shown.changes[0]).toMatchObject({ outcomesOmitted: change?.outcomesOmitted })
  expect([result.status, shown.partial]).toEqual(['ok', false])
})

it('pages a large comparison, and refuses a cursor of another one', async () => {
  const text = (call: string) =>
    `import { lock, send } from 'net-kit'\n${Array.from(
      { length: 80 },
      (_, at) => `export function step${at}(user) {\n  ${call}(user)\n}`
    ).join('\n')}`
  const { contextId, paired, workspace, ids } = await compared(
    { [LONG_PATH]: text('lock') },
    { [LONG_PATH]: text('send') }
  )
  const seen: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    const answer: unknown = await paired.ask('explorer.changes', {
      contextId,
      ...(cursor ? { cursor } : {})
    })
    expect(JSON.stringify(answer).length).toBeLessThan(64 * 1024)
    const read = page.parse(answer)
    seen.push(...read.changes.map(({ id }) => id))
    expect(read.total).toBe(read.omitted + 60)
    cursor = read.cursor
    pages += 1
  } while (cursor)
  expect(new Set(seen).size).toBe(60)
  expect(pages).toBeGreaterThan(1)

  const other = await contextOf(workspace, { before: ids.after, after: ids.before })
  const stale = `${'a'.repeat(32)}.${'b'.repeat(32)}`
  expect(await paired.ask('explorer.changes', { contextId: other, cursor: stale })).toEqual({
    status: 'stale',
    reason: 'cursor_of_another_question'
  })
})

it('ends with either of its versions, and shows neither in its place', async () => {
  const { before, after } = GOLDEN_EDITS['an inverted guard']!
  const { contextId, ids, paired, workspace } = await compared(before, after)
  workspace.host.state.disk.set('src/later.ts', 'export const later = 1\n')
  await workspace.refresh()
  expect(await paired.ask('explorer.changes', { contextId })).toEqual(GONE)
  expect(await paired.ask('explorer.context', { contextId })).toEqual(GONE)
  expect(await paired.ask('explorer.indexes', { generationId: ids.after })).toMatchObject({
    kept: false
  })
  expect(await paired.ask('explorer.indexes', { generationId: ids.before })).toMatchObject({
    kept: true
  })
})

it('stops a read when the grant ends halfway, and keeps nothing for the next one', async () => {
  const { before, after } = GOLDEN_EDITS['an inverted guard']!
  const { contextId, paired, workspace } = await compared(before, after)
  const { changes } = page.parse(await paired.ask('explorer.changes', { contextId }))
  const { state } = workspace.host
  state.beforeRead = () => {
    state.granted = false
  }
  const cited = changes[0]!.after!.citations[0]!
  await expect(paired.ask('explorer.source', sourceOf(cited))).rejects.toThrow('scope_denied')
  await expect(paired.ask('explorer.changes', { contextId })).rejects.toThrow('scope_denied')
  state.beforeRead = null
  state.granted = true
  expect(await paired.ask('explorer.changes', { contextId })).toEqual(GONE)
})

it('leaves the index of a folder to explore when there is no version before', async () => {
  const files = pluginPanels('after')
  const workspace = indexedWorkspace(files, undefined, { kind: 'folder' })
  const after = await workspace.refresh()
  const contextId = await contextOf(workspace, { before: 'e'.repeat(32), after })
  const paired = explorerCaller(workspace, 'paired-device')
  expect(await paired.ask('explorer.context', { contextId })).toEqual(GONE)
  expect(await paired.ask('explorer.changes', { contextId })).toEqual(GONE)
  expect(await paired.ask('explorer.indexes')).toMatchObject({
    workspaces: ['folder:f1'],
    indexes: [{ generationId: after, tree: 'working' }]
  })
})
