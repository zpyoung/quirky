import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { expect, it, onTestFinished } from 'vitest'

const STOCK = 'stock-javascript / bundle'
const COMPANION = 'companion-javascript / bundle'

/** Run the gate against one API answer per poll; `null` is a failed request, the last one repeats. */
function awaitRunners(answers) {
  const bin = mkdtempSync(join(tmpdir(), 'await-job-runners-'))
  onTestFinished(() => rmSync(bin, { recursive: true, force: true }))
  answers.forEach((names, index) =>
    writeFileSync(join(bin, `answer-${index + 1}`), names === null ? 'fail' : names.join('\n'))
  )
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  stub(
    'gh',
    `echo poll >> "${bin}/polls"
n=$(wc -l < "${bin}/polls")
[ "$n" -le ${answers.length} ] || n=${answers.length}
answer="${bin}/answer-$((n))"
[ "$(cat "$answer")" != fail ] && cat "$answer"`
  )
  stub('sleep', 'exit 0')
  const result = runProcessSync({
    program: 'bash',
    args: [resolve('.github/scripts/await-job-runners.sh'), STOCK, COMPANION],
    env: {
      ...process.env,
      PATH: bin + delimiter + process.env.PATH,
      GITHUB_REPOSITORY: 'zpyoung/quirky',
      GITHUB_RUN_ID: '1',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_STEP_SUMMARY: join(bin, 'summary')
    }
  })
  return {
    code: result.code,
    stdout: result.stdout,
    polls: readFileSync(join(bin, 'polls'), 'utf8').trim().split('\n').length
  }
}

it('waits until both bundles have runners, under either calling workflow', () => {
  const direct = awaitRunners([[], [STOCK], [STOCK, COMPANION]])
  expect(direct).toMatchObject({ code: 0, polls: 3 })
  expect(direct.stdout).toContain('Every bundle has a runner')
  expect(awaitRunners([[`qualify / ${STOCK}`, `qualify / ${COMPANION}`]]).polls).toBe(1)
})

it('does not mistake another job for a bundle', () => {
  const result = awaitRunners([
    [STOCK, `other-${COMPANION}`],
    [STOCK, COMPANION]
  ])
  expect(result).toMatchObject({ code: 0, polls: 2 })
})

it('lets macOS start when job states cannot be read', () => {
  const result = awaitRunners([null])
  expect(result).toMatchObject({ code: 0, polls: 3 })
  expect(result.stdout).toContain('::warning::')
})
