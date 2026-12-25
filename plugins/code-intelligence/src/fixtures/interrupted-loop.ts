import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Vite rewrites a `new URL` with `import.meta.url` in DOM tests, and it no longer names the file.
const read = (file: string, folder = 'interrupted-loop'): string =>
  readFileSync(join(import.meta.dirname, folder, `${file}.json`), 'utf8')

export const LOOP_STEPS = read('steps')

/** What `tests/e2e/recovery` recorded of a send that fails before or after the prompt was written. */
export const LOOP_RUNS = {
  recovered: { run: 'loop-send-before-writing', text: read('recovered') },
  failed: { run: 'loop-send-after-writing', text: read('failed') }
}

/** The recovered run with a second operation that completed twice. Its README says what was added. */
export const DUPLICATED_RUN = {
  run: 'loop-recovered-and-duplicated',
  text: read('recovered-and-duplicated', 'prompt-once')
}

export const loopBinding = (workspaceId: string, run: string) => ({
  workspaceId,
  source: 'loop-recovery',
  environment: 'ci',
  run,
  build: { kind: 'commit', digest: 'a'.repeat(40) }
})
