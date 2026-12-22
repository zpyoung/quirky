import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { runProcessSync } from '@quirky/process-host'
import { expect, it, onTestFinished } from 'vitest'

const STOCK = 'stock-javascript / bundle'
const COMPANION = 'companion-javascript / bundle'

const running = (...names) => names.map((name) => ({ name, status: 'in_progress' }))

/** Run the gate against one API answer per poll; `null` is a failed request, the last one repeats. */
function awaitRunners(answers) {
  const bin = mkdtempSync(join(tmpdir(), 'await-job-runners-'))
  onTestFinished(() => rmSync(bin, { recursive: true, force: true }))
  answers.forEach((jobs, index) => {
    if (jobs) {
      writeFileSync(join(bin, `answer-${index + 1}`), JSON.stringify({ jobs }))
    }
  })
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  // applies the script's own filter, so a job that is still queued really has to be excluded
  stub(
    'gh',
    `echo poll >> "${bin}/polls"
n=$(wc -l < "${bin}/polls")
[ "$n" -le ${answers.length} ] || n=${answers.length}
[ "$3" = --jq ] && jq -r "$4" "${bin}/answer-$((n))"`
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
  const queued = { name: COMPANION, status: 'queued' }
  const direct = awaitRunners([
    [{ name: STOCK, status: 'queued' }, queued],
    [{ name: STOCK, status: 'completed' }, queued],
    running(STOCK, COMPANION)
  ])
  expect(direct).toMatchObject({ code: 0, polls: 3 })
  expect(direct.stdout).toContain('Every bundle has a runner')
  expect(awaitRunners([running(`qualify / ${STOCK}`, `qualify / ${COMPANION}`)]).polls).toBe(1)
})

it('does not mistake another job for a bundle', () => {
  const result = awaitRunners([running(STOCK, `other-${COMPANION}`), running(STOCK, COMPANION)])
  expect(result).toMatchObject({ code: 0, polls: 2 })
})

it.each([
  ['job states cannot be read', null, 3],
  ['the bundles stay queued', [{ name: STOCK, status: 'queued' }], 30]
])('lets macOS start when %s', (_case, answer, polls) => {
  const result = awaitRunners([answer])
  expect(result).toMatchObject({ code: 0, polls })
  expect(result.stdout).toContain('::warning::')
})
