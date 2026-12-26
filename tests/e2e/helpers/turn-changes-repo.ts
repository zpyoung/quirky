// A Git repository of its own for the turn changes spec, holding the files that the Pi-Bolt
// stand-in's prompts change.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 24 lines of `export const <name>NN = N`; the `raised` ones hold N times 100, as the stand-in
 *  leaves a line it edited. */
export function numberedLines(name: string, ...raised: number[]): string {
  return Array.from({ length: 24 }, (_, index) => {
    const number = index + 1
    const value = raised.includes(number) ? number * 100 : number
    return `export const ${name}${String(number).padStart(2, '0')} = ${value}\n`
  }).join('')
}

export const SEEDED_LOCKFILE = "lockfileVersion: '9.0'\nretry@4.1.0\n"

/** The stand-in's `remove the retry limit` takes the line with the `if` out. */
const RECONNECT = `const MAX_ATTEMPTS = 3
let attempts = 0

export function reconnect(): void {
  if (attempts >= MAX_ATTEMPTS) return
  attempts += 1
  setTimeout(reconnect, 1000)
}
`

const SEEDED_FILES: Record<string, string> = {
  'pnpm-lock.yaml': SEEDED_LOCKFILE,
  'src/retry.ts': numberedLines('retry'),
  'src/retry.test.ts': numberedLines('expected'),
  'src/queue.ts': numberedLines('queue'),
  'src/client/api.ts': numberedLines('api'),
  'src/client/errors.ts': numberedLines('errors'),
  'src/client/index.ts': numberedLines('index'),
  'src/client/pages.ts': numberedLines('pages'),
  'src/legacy.ts': numberedLines('legacy'),
  'src/old-name.ts': numberedLines('old'),
  'src/notes.ts': numberedLines('note'),
  'src/reconnect.ts': RECONNECT
}

export type TurnChangesRepo = {
  path: string
  /** The file's content, or a line that says it is missing: a revert moves the old file aside first. */
  read(file: string): string
  write(file: string, content: string): void
  exists(file: string): boolean
  dispose(): void
}

export function createTurnChangesRepo(): TurnChangesRepo {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-e2e-turn-changes-')))
  const write = (file: string, content: string): void => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), content)
  }
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  }
  git('init', '-b', 'main')
  for (const [file, content] of Object.entries(SEEDED_FILES)) {
    write(file, content)
  }
  git('add', '-A')
  git('-c', 'user.name=E2E', '-c', 'user.email=e2e@test.local', 'commit', '-m', 'init')
  return {
    path: root,
    read: (file) => {
      try {
        return readFileSync(path.join(root, file), 'utf8')
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return `<${file} is missing>`
        }
        throw error
      }
    },
    write,
    exists: (file) => existsSync(path.join(root, file)),
    dispose: () => rmSync(root, { recursive: true, force: true })
  }
}
