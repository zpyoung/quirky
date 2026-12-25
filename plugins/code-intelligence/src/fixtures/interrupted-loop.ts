import { readFileSync } from 'node:fs'

const read = (file: string): string =>
  readFileSync(new URL(`./interrupted-loop/${file}.json`, import.meta.url), 'utf8')

export const LOOP_STEPS = read('steps')

/** What `tests/e2e/recovery` recorded of a send that fails before or after the prompt was written. */
export const LOOP_RUNS = {
  recovered: { run: 'loop-send-before-writing', text: read('recovered') },
  failed: { run: 'loop-send-after-writing', text: read('failed') }
}

export const loopBinding = (workspaceId: string, run: string) => ({
  workspaceId,
  source: 'loop-recovery',
  environment: 'ci',
  run,
  build: { kind: 'commit', digest: 'a'.repeat(40) }
})
