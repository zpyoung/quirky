export const GREETING_FILES = {
  greeter: 'src/shared/greeter.ts',
  desktop: 'src/main/desktop-greeter.ts',
  desktopTest: 'src/main/desktop-greeter.test.ts',
  runtime: 'src/main/runtime/runtime-greeter.ts',
  clock: 'src/shared/clock.ts',
  clockTest: 'src/shared/clock.test.ts'
}

export const NOTE_FILES = {
  window: 'src/renderer/note-list.ts',
  handler: 'src/main/ipc/notes.ts',
  store: 'src/main/notes/note-store.ts'
}

/** A type that every surface uses. Its desktop user calls it, so a new parameter breaks it there. */
export const SHARED_INTERFACE = {
  'tsconfig.json':
    '{"compilerOptions":{"strict":true,"types":[],"noEmit":true},"include":["src","mobile"]}\n',
  [GREETING_FILES.greeter]: `export interface Greeter {
  greet(name: string): string
}

function trimmed(name: string): string {
  return name.trim()
}

export function greetAll(greeter: Greeter, names: string[]): string[] {
  return names.map((name) => greeter.greet(trimmed(name)))
}
`,
  [GREETING_FILES.desktop]: `import type { Greeter } from '../shared/greeter'

export function greetWindow(greeter: Greeter): string {
  return greeter.greet('window')
}
`,
  [GREETING_FILES.runtime]: `import type { Greeter } from '../../shared/greeter'

export const runtimeGreeter: Greeter = { greet: (name) => 'Hello ' + name }
`,
  'mobile/src/phone-greeter.ts': `import { greetAll } from '../../src/shared/greeter'

export const greetPhones = () => greetAll({ greet: (name) => 'Hi ' + name }, ['phone'])
`,
  [GREETING_FILES.desktopTest]: `import { greetWindow } from './desktop-greeter'

it('greets a window', () => greetWindow({ greet: (name: string) => name }))
`,
  'mobile/src/phone-greeter.test.ts': `import { greetPhones } from './phone-greeter'

it('greets phones', () => greetPhones())
`,
  [GREETING_FILES.clock]: 'export const now = () => 1\n',
  'src/main/clock-window.ts': `import { now } from '../shared/clock'

export const showClock = () => now()
`,
  [GREETING_FILES.clockTest]: `import { now } from './clock'

it('tells the time', () => now())
`,
  'quirky.yaml': `checks:
  - id: greeter-tests
    title: Greeter tests
    kind: tests
    paths: ['src/main/**/*greeter*']
    run: sh check.sh {files}
  - id: clock-tests
    title: Clock tests
    kind: tests
    paths: ['src/**/*clock*']
    run: sh check.sh {files}
`
}

/** A window that asks the main process for its notes, which are two steps away behind a channel. */
export const TWO_HOPS = {
  [NOTE_FILES.window]: `import { ipcRenderer } from 'electron'

export async function showNotes(): Promise<string[]> {
  return ipcRenderer.invoke('notes:list')
}
`,
  [NOTE_FILES.handler]: `import { ipcMain } from 'electron'
import { listNotes } from '../notes/note-store'

export function registerNotes() {
  ipcMain.handle('notes:list', async () => listNotes())
}
`,
  [NOTE_FILES.store]: `const formats: Record<string, () => string[]> = {}

export function listNotes(): string[] {
  return formats['plain']()
}
`
}

/** Two modules pass on a function of the same name, so the import that uses it has two answers. */
export const TWO_TARGETS = {
  'tsconfig.json':
    '{"compilerOptions":{"strict":true,"types":[],"noEmit":true},"include":["src"]}\n',
  'src/disk-store.ts': `export function save(note: string): string {
  return 'disk ' + note
}
`,
  'src/cloud-store.ts': `export function save(note: string): string {
  return 'cloud ' + note
}
`,
  'src/stores.ts': `export * from './disk-store'
export * from './cloud-store'
`,
  'src/save-button.ts': `import { save } from './stores'

export function pressSave(): string {
  return save('note')
}
`
}

/** More callers than one page of an answer holds. */
export const MANY_USERS = {
  'src/count.ts': 'export const count = () => 1\n',
  ...Object.fromEntries(
    Array.from({ length: 40 }, (_, at) => [
      `src/user-${at + 1}.ts`,
      `import { count } from './count'\n\nexport const use${at + 1} = () => count()\n`
    ])
  )
}

/** A map that says who owns the code in `path`, as it was at `digest`. */
export const ownershipMap = (path, digest) => ({
  version: 1,
  id: 'greeting-owners',
  revision: 1,
  sourceRevision: 'a'.repeat(40),
  scope: { project: 'greetings', member: { key: 'greetings', host: 'local' } },
  mechanisms: [
    {
      id: 'greeting.one-greeter',
      domain: 'greetings',
      revision: 1,
      behavior: 'Greet people the same way everywhere',
      aliases: [],
      authority: { modules: [{ path, declares: ['greetAll'], digest }], provider: null },
      readers: [],
      constraints: [],
      reviewRule: {
        id: 'rule:one-greeter',
        text: 'The reviewer confirms that every surface greets through this module.'
      },
      exceptions: []
    }
  ]
})
