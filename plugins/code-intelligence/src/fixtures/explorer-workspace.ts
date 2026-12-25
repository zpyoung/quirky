/** Two channels of the same name, and one that a constant in another file names. */
export const TWIN_WORKSPACE = {
  'src/main/ipc/notes.ts': `import { ipcMain } from 'electron'
export function registerNotes() {
  ipcMain.handle('items:save', () => saveNote())
}
function saveNote() {}
`,
  'src/main/ipc/tasks.ts': `import { ipcMain } from 'electron'
import { TASKS } from '../../shared/channels'
export function registerTasks() {
  ipcMain.handle('items:save', () => saveTask())
  ipcMain.handle(TASKS.read, () => null)
}
function saveTask() {}
`,
  'src/shared/channels.ts': `export const TASKS = { read: 'tasks:read' } as const
`,
  'src/preload/items.ts': `import { ipcRenderer } from 'electron'
export const saveItem = () => ipcRenderer.invoke('items:save')
export const readTasks = () => ipcRenderer.invoke('tasks:read')
`
}

/** A ring of functions that all call one hub, which calls the ring again. Each answers a channel. */
export function cyclicWorkspace(size: number): Record<string, string> {
  const folder = (at: number) => `src/main/area-${String(Math.floor(at / 50)).padStart(2, '0')}`
  const files: Record<string, string> = {
    'src/shared/hub.ts': `import { step0 } from '../main/area-00/step-0'
export function hub(): void {
  step0()
}
`
  }
  for (let at = 0; at < size; at += 1) {
    const next = (at + 1) % size
    files[`${folder(at)}/step-${at}.ts`] = `import { ipcMain } from 'electron'
import { hub } from '../../shared/hub'
import { step${next} } from '../../../${folder(next)}/step-${next}'
export function step${at}(): void {
  step${next}()
  hub()
}
export function register${at}(): void {
  ipcMain.handle('ring:step-${at}', () => step${at}())
}
`
  }
  return files
}
