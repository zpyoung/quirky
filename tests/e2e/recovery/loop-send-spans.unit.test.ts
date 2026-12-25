import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { LOOP, runLoopWithFailedSend, type SendFailure } from './loop-send-failure'
import { INTERRUPTED_LOOP, LoopSpanRecorder, type RecordSpan } from './loop-span-recorder'

const SANITIZED_BUILD = 'a'.repeat(40)

/** Keeps the spans CI replays against the commit it tested. A run without the variable keeps none. */
function keepRecorded(name: string, exportOf: (build: string) => object): void {
  const directory = process.env.QUIRKY_RECOVERY_SPANS
  if (directory) {
    const build = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, `${name}.json`), JSON.stringify(exportOf(build)))
  }
}

/** A send that may have been written pauses the loop, so its owner resumes it. */
async function runToItsEnd(failure: SendFailure, record?: RecordSpan) {
  const { resume, ...sent } = await runLoopWithFailedSend(failure, record)
  return failure === 'after writing' ? resume() : sent
}

it.each<[SendFailure, string, string, string[]]>([
  ['before writing', 'recovered', 'loop-send-before-writing', []],
  // Left out on purpose, so that a replay has a hole it must not read as "didn't run".
  ['after writing', 'failed', 'loop-send-after-writing', ['loop.launch-agent']]
])('records a send that fails %s as %s.json', async (failure, name, run, withheld) => {
  const recorder = new LoopSpanRecorder(run, `${LOOP}:1`)
  const recorded = await runToItsEnd(failure, recorder.record)

  expect(recorded).toEqual(await runToItsEnd(failure))
  expect(recorder.export(SANITIZED_BUILD, withheld)).toEqual(
    JSON.parse(readFileSync(join(INTERRUPTED_LOOP, `${name}.json`), 'utf8'))
  )
  keepRecorded(name, (build) => recorder.export(build, withheld))
})
