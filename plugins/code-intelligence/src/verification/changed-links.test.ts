import { expect, it } from 'vitest'
import { z } from 'zod'
import { openContext } from '../explorer/review-context'
import { BASE_COMMIT } from '../fixtures/compared-sources'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  UNDO_FILE,
  UNDO_LINES
} from '../fixtures/mapped-workspace'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

type Files = Record<string, string>

const places = z.array(z.object({ path: z.string(), symbol: z.string().optional() }))
const page = z.looseObject({
  status: z.literal('ok'),
  changes: z.array(
    z.looseObject({
      kind: z.string(),
      path: z.string(),
      symbol: z.string().nullable(),
      was: places,
      whole: z.boolean()
    })
  )
})
const leading = z.looseObject({
  status: z.literal('ok'),
  links: z.array(z.looseObject({ scenarioId: z.string().nullable() }))
})

const { path: UNDO } = UNDO_FILE
const UNDO_ALL = 'src/main/undo/undo-all.ts'
const undoAll = (
  guard: string,
  first = ''
) => `import { undoFile, type TurnFile } from './undo-turn'
export async function undoAll(files: TurnFile[]) {
${first}  await Promise.all(
    files.map(async (file) => {
${guard}      await undoFile(file)
    })
  )
}
`
const EMPTY_PATH = `      if (file.path === '') {
        return
      }
`

/** What each change between two versions leads back to, asked as the panel asks it. */
async function ledBack(before: Files, after: Files, links: [object, object][]) {
  const workspace = mappedWorkspace({ files: before, base: before })
  const { host, index, link, trace, panel, directory, open } = workspace
  const from = await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
  await index()
  for (const [target, obligation] of links) {
    await link(target, obligation)
  }
  host.state.disk.clear()
  for (const [path, text] of Object.entries(after)) {
    host.state.disk.set(path, text)
  }
  const { resourceId } = await openContext(
    host.context(directory, 'desktop'),
    {
      kind: 'range',
      subject: 'before..after',
      index: { generationId: await index() },
      before: { generationId: from }
    },
    open
  )
  const contextId = resourceId.replace('context:', '')
  const { changes } = page.parse(await panel().ask('explorer.changes', { contextId }))
  const scenarios = async (of: object) =>
    leading.parse(await trace(of)).links.map(({ scenarioId }) => scenarioId)
  return Promise.all(
    changes.map(async ({ kind, path, symbol, was, whole }) => {
      const place = { path, ...(symbol ? { symbol } : {}) }
      return {
        change: `${kind} ${symbol}`,
        leads: await scenarios({ ...place, was, whole }),
        byPlaceAlone: await scenarios(place)
      }
    })
  )
}

it('leads from a function that moved and changed back to its link', async () => {
  const text = UNDO_WORKSPACE[UNDO]
  const [head = '', rest = ''] = text.split('export async function undoFile')
  const [body = '', turn = ''] = rest.split('export async function undoTurn')
  const edited = body.replace("  if (merged === null) {\n    return 'conflict'\n  }\n", '')
  expect(edited).not.toBe(body)
  const after = {
    ...UNDO_WORKSPACE,
    'src/main/undo/undo-file.ts': `${head}export async function undoFile${edited}`,
    [UNDO]: `import { undoFile } from './undo-file'
export type { TurnFile } from './undo-file'
export async function undoTurn${turn}`
  }
  expect(await ledBack(UNDO_WORKSPACE, after, [[UNDO_LINES, LATER_EDIT]])).toEqual([
    { change: 'guard_removed undoFile', leads: ['SC-3'], byPlaceAlone: [] },
    { change: 'target_changed registerUndo>@handle#2', leads: [], byPlaceAlone: [] },
    { change: 'function_moved undoFile', leads: ['SC-3'], byPlaceAlone: [] }
  ])
})

it('counts a changed callback for the function around it, and not the other way round', async () => {
  const before = { ...UNDO_WORKSPACE, [UNDO_ALL]: undoAll(EMPTY_PATH) }
  const around = { kind: 'range', path: UNDO_ALL, symbol: 'undoAll' }
  const inside = { kind: 'range', path: UNDO_ALL, symbol: 'undoAll>@map' }
  const links: [object, object][] = [
    [around, LATER_EDIT],
    [inside, ONE_FILE]
  ]
  const inCallback = await ledBack(before, { ...before, [UNDO_ALL]: undoAll('') }, links)
  expect(inCallback).toContainEqual(
    expect.objectContaining({
      change: 'guard_removed undoAll>@map',
      leads: expect.arrayContaining(['SC-2', 'SC-3'])
    })
  )
  const early = '  if (files.length === 0) {\n    return\n  }\n'
  const outside = await ledBack(
    before,
    { ...before, [UNDO_ALL]: undoAll(EMPTY_PATH, early) },
    links
  )
  expect(outside).toContainEqual(
    expect.objectContaining({ change: 'guard_added undoAll', leads: ['SC-3'] })
  )
  // Nothing inside a function is left once the whole of it is gone.
  expect(await ledBack(before, UNDO_WORKSPACE, links)).toContainEqual({
    change: 'function_removed undoAll',
    leads: expect.arrayContaining(['SC-2', 'SC-3']),
    byPlaceAlone: ['SC-3']
  })
})
