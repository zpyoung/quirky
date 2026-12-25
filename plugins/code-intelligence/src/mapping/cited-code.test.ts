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
import { readCheckScenarios } from '../ui/check-scenarios.js'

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

const suggested = z.object({
  proposals: z.tuple([z.looseObject({})], z.looseObject({})),
  generation: z.looseObject({})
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
    // Only the linked call: no other call beside it, and not what it leads to.
    'SC-3': ['confirmed', 'keepLaterEdit(file, now)']
  })
  expect(await scenariosOf([[NOTES, 'drafts.get(id)']])).toEqual({})
})

it('finds the links again after the code moved', async () => {
  const { scenariosOf, host, index } = await linked()
  const { [UNDO_FILE.path]: undo, ...rest } = UNDO_WORKSPACE
  const moved = 'src/main/undo/undo-files.ts'
  const files = {
    ...Object.fromEntries(
      Object.entries(rest).map(([path, text]) => [
        path,
        text.replace('./undo-turn', './undo-files')
      ])
    ),
    [moved]: undo
  }
  host.state.disk.delete(UNDO_FILE.path)
  for (const [path, text] of Object.entries(files)) {
    host.state.disk.set(path, text)
  }
  await index()
  const call = 'keepLaterEdit(file, now)'
  expect(await scenariosOf([[moved, call]], files)).toEqual({
    'SC-2': ['confirmed', call],
    'SC-3': ['confirmed', call]
  })
})

it('says when a link no longer holds for the cited lines', async () => {
  const { scenariosOf, host, index } = await linked()
  const edited = UNDO_WORKSPACE[UNDO_FILE.path].replace("return 'undone'", "return 'done'")
  host.state.disk.set(UNDO_FILE.path, edited)
  await index()
  const call = 'keepLaterEdit(file, now)'
  expect(
    await scenariosOf([[UNDO_FILE.path, call]], { ...UNDO_WORKSPACE, [UNDO_FILE.path]: edited })
  ).toEqual({ 'SC-2': ['stale', call], 'SC-3': ['stale', call] })
})

it('names no scenario under a failure in a flow that nobody linked', async () => {
  const saving = 'src/main/files/save-text.ts'
  const putBack = { path: 'src/main/undo/put-back.ts', symbol: 'putBack' }
  const saveInvoice = { path: 'src/main/billing/save-invoice.ts', symbol: 'saveInvoice' }
  const caller = (name: string) => `import { saveText } from '../files/save-text'
export async function ${name}(path: string, text: string) {
  await saveText(path, text)
}
`
  const files = {
    [saving]: `import { writeFile } from 'node:fs/promises'
export async function saveText(path: string, text: string) {
  await writeFile(path, text)
}
`,
    [putBack.path]: caller('putBack'),
    [saveInvoice.path]: caller('saveInvoice')
  }
  const { index, link, stepTo, panel } = mappedWorkspace({ files })
  const generationId = await index()
  await link(await stepTo(putBack, 'saveText'), LATER_EDIT)
  const { ask } = panel()
  const scenariosUnder = async (start: object, target: object) => {
    const question = { generationId, start, target, fault: 'rejection', depth: 4 }
    const checks = suggested.parse(await ask('explorer.checks', question))
    const read = (command: string, input: object) => ask(command, { generationId, ...input })
    return Object.values(await readCheckScenarios(read, checks))
  }
  const theCall = { path: saving, symbol: 'saveText' }
  expect(await scenariosUnder(putBack, theCall)).toMatchObject([[{ scenarioId: 'SC-3' }]])
  expect(await scenariosUnder(saveInvoice, theCall)).toEqual([])
  // Both flows get here, and the link is about only one of them.
  const write = cited(files, saving, 'writeFile(path, text)')
  expect(await scenariosUnder(saveInvoice, write)).toEqual([])
})
