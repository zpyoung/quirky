export const UNDO_FILE = 'src/main/undo/undo-turn.ts'
export const NOTES_FILE = 'src/main/notes/note-drafts.ts'

/**
 * A model of undo for one file and for a later edit in it. Undo Turn itself has no code yet, only its
 * scenarios, so this shows how they could be carried out and nothing about how Quirky does it.
 */
export const UNDO_WORKSPACE = {
  [UNDO_FILE]: `import { readFile, writeFile } from 'node:fs/promises'
import { keepLaterEdit } from './later-edit'
export type TurnFile = { path: string; before: string; after: string }
export async function undoFile(file: TurnFile) {
  const now = await readFile(file.path, 'utf8')
  if (now === file.after) {
    await writeFile(file.path, file.before)
    return 'undone'
  }
  const merged = keepLaterEdit(file, now)
  if (merged === null) {
    return 'conflict'
  }
  await writeFile(file.path, merged)
  return 'kept_later_edit'
}
export async function undoTurn(files: TurnFile[]) {
  for (const file of files) {
    await undoFile(file)
  }
}
`,
  'src/main/undo/later-edit.ts': `import type { TurnFile } from './undo-turn'
export function keepLaterEdit(file: TurnFile, now: string) {
  const at = now.indexOf(file.after)
  if (at === -1) {
    return null
  }
  return now.slice(0, at) + file.before + now.slice(at + file.after.length)
}
`,
  'src/main/undo/undo-handlers.ts': `import { ipcMain } from 'electron'
import { undoFile, undoTurn, type TurnFile } from './undo-turn'
export function registerUndo() {
  ipcMain.handle('undo:turn', (_event, files: TurnFile[]) => undoTurn(files))
  ipcMain.handle('undo:file', (_event, file: TurnFile) => undoFile(file))
}
`,
  'src/main/undo/undo-turn.test.ts': `import { describe, expect, it } from 'vitest'
import { undoFile } from './undo-turn'
describe('undo', () => {
  it('undoes one file', async () => {
    expect(await undoFile({ path: 'a.ts', before: '1', after: '2' })).toBe('undone')
  })
})
`,
  // Two functions that do the same and share no channel, so only a person can tell which is meant.
  [NOTES_FILE]: `export function restoreDraft(drafts: Map<string, string>, id: string) {
  const draft = drafts.get(id)
  if (!draft) {
    return null
  }
  drafts.delete(id)
  return draft
}
`,
  'src/main/tasks/task-drafts.ts': `export function restoreDraft(drafts: Map<string, string>, id: string) {
  const draft = drafts.get(id)
  if (!draft) {
    return null
  }
  drafts.delete(id)
  return draft
}
`
}
