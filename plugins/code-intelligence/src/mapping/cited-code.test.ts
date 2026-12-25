import { expect, it } from 'vitest'
import { z } from 'zod'
import {
  LATER_EDIT,
  mappedWorkspace,
  ONE_FILE,
  UNDO_FILE,
  UNDO_LINES
} from '../fixtures/mapped-workspace'
import { UNDO_WORKSPACE } from '../fixtures/undo-turn-workspace'

const LATER_FILE = 'src/main/undo/later-edit.ts'
const HANDLERS = 'src/main/undo/undo-handlers.ts'
const NOTES = 'src/main/notes/note-drafts.ts'

const answered = z.object({
  status: z.literal('ok'),
  links: z.array(
    z.object({
      scenarioId: z.string(),
      cited: z.array(z.number()),
      link: z.object({ status: z.string() })
    })
  )
})

/** Some text of a file as an answer would cite it. */
function cited(files: Record<string, string>, path: string, text: string) {
  const [before = ''] = files[path]!.split(text)
  const lines = before.split('\n')
  const [line, column] = [lines.length, lines.at(-1)!.length]
  return { path, range: [line, column, line, column + text.length] }
}

async function linked() {
  const workspace = mappedWorkspace()
  await workspace.index()
  await workspace.link(await workspace.stepTo(UNDO_FILE, 'keepLaterEdit'), LATER_EDIT)
  await workspace.link(UNDO_LINES, ONE_FILE)
  return {
    ...workspace,
    /** The cited texts that each scenario is linked to, and whether that link still holds. */
    async scenariosOf(
      places: [path: string, text: string][],
      files: Record<string, string> = UNDO_WORKSPACE
    ) {
      const citations = places.map(([path, text]) => cited(files, path, text))
      const { links } = answered.parse(await workspace.trace({ citations }))
      return Object.fromEntries(
        links.map(({ scenarioId, cited: at, link }) => [
          scenarioId,
          [link.status, ...at.map((one) => places[one]![1])]
        ])
      )
    }
  }
}

it('tells which cited lines are under a linked function or a linked step', async () => {
  const { scenariosOf } = await linked()
  expect(
    await scenariosOf([
      [UNDO_FILE.path, 'keepLaterEdit(file, now)'],
      [UNDO_FILE.path, 'writeFile(file.path, merged)'],
      [UNDO_FILE.path, "return 'conflict'"],
      // In another function, which only calls the linked one.
      [UNDO_FILE.path, 'undoFile(file)'],
      [HANDLERS, 'undoFile(file)'],
      [HANDLERS, 'undoTurn(files)'],
      [LATER_FILE, 'now.indexOf(file.after)'],
      [NOTES, 'drafts.get(id)'],
      [UNDO_FILE.path, "import { keepLaterEdit } from './later-edit'"]
    ])
  ).toEqual({
    'SC-2': [
      'confirmed',
      'keepLaterEdit(file, now)',
      'writeFile(file.path, merged)',
      "return 'conflict'",
      'undoFile(file)',
      'undoFile(file)'
    ],
    // Only the linked call and what it leads to, and no other call of the same function.
    'SC-3': ['confirmed', 'keepLaterEdit(file, now)', 'now.indexOf(file.after)']
  })
  expect(await scenariosOf([[NOTES, 'drafts.get(id)']])).toEqual({})
})

it('finds the links again after the code moved, and says when one no longer holds', async () => {
  const { scenariosOf, host, index } = await linked()
  const { [LATER_FILE]: later, ...rest } = UNDO_WORKSPACE
  const moved = 'src/main/undo/kept-edit.ts'
  const files = {
    ...rest,
    [moved]: later,
    [UNDO_FILE.path]: UNDO_WORKSPACE[UNDO_FILE.path].replace('./later-edit', './kept-edit')
  }
  host.state.disk.delete(LATER_FILE)
  for (const [path, text] of Object.entries(files)) {
    host.state.disk.set(path, text)
  }
  await index()
  expect(await scenariosOf([[moved, 'now.indexOf(file.after)']], files)).toEqual({
    'SC-3': ['confirmed', 'now.indexOf(file.after)']
  })

  const edited = {
    ...files,
    [UNDO_FILE.path]: files[UNDO_FILE.path].replace("return 'undone'", "return 'done'")
  }
  host.state.disk.set(UNDO_FILE.path, edited[UNDO_FILE.path])
  await index()
  expect(await scenariosOf([[UNDO_FILE.path, 'keepLaterEdit(file, now)']], edited)).toEqual({
    'SC-2': ['stale', 'keepLaterEdit(file, now)'],
    'SC-3': ['stale', 'keepLaterEdit(file, now)']
  })
})
