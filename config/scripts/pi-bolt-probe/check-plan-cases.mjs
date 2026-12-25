import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { assessCheckResult } from '../../../src/packages/plugin-sdk/check-results.js'
import { buildExtension, commitAll, eventually } from './harness-bridge-host.mjs'

const ON = { modules: ['check-plan'], allowUntested: true }
const LINE = 'status:quirky:check-plan'
const VERDICT = 'status:verdict'

const POLICY = `checks:
  - id: retry-tests
    title: Retry tests
    kind: tests
    paths: ['src/**']
    run: sh check.sh {files}
  - id: rendered
    title: Rendered UI
    kind: ui
    paths: ['src/**']
    ci: ['ui']
`

/** The shipped module, and a command that judges a check's evidence with the plugin SDK alone. */
const JUDGES_EVIDENCE = `
import { assessCheckResult } from '@quirky/plugin-sdk/check-results'
import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { checkPlan } from './check-plan'
let quirky
const extension = harnessExtension([{
  ...checkPlan,
  start: (bridge) => { quirky = bridge; return checkPlan.start(bridge) }
}])
export default (pi) => {
  extension(pi)
  pi.registerCommand('judge', { description: '', handler: async (_args, ctx) => {
    const { evidence } = await quirky.request('check-evidence', { checkId: 'retry-tests' })
    ctx.ui.setStatus('verdict', evidence.results
      .map((result) => assessCheckResult(result, evidence.expected).applicability).join(' '))
  } })
}
`

/** A workspace with one check the agent may run, on the file a case edits, and one for CI. */
export const FILES = {
  'quirky.yaml': POLICY,
  // As long as a real check at least takes, so the folder can be read while it runs.
  'check.sh': 'sleep 0.5\ngrep -q fixed "$1"\n',
  'src/retry.js': 'start\n'
}

const call = (chat, name, input) => chat.send(JSON.stringify({ name, input }))
const write = (chat, file, content) => call(chat, 'write', { path: file, content })
const runCheck = (chat, files = 'src/retry.js') =>
  call(chat, 'bash', { command: `sh check.sh ${files}` })

const checklistRows = async (chat) =>
  (await chat.rows()).flatMap(({ body }) =>
    body.kind === 'status' && body.presentation === 'verification-checks' ? [body] : []
  )
export const currentRow = async (chat) =>
  (await checklistRows(chat)).findLast(({ checklist }) => !checklist.superseded)
const states = (checklist) =>
  Object.fromEntries(checklist.items.map(({ id, status, reason }) => [id, reason ?? status]))
const openIds = ({ items }) => items.filter(({ status }) => status !== 'passed').map(({ id }) => id)

/** The chat's row says exactly `expected`, so every surface that draws it does. */
export function rowSays(chat, expected) {
  return eventually(`a checklist row saying ${JSON.stringify(expected)}`, async () => {
    const row = await currentRow(chat)
    return row && JSON.stringify(states(row.checklist)) === JSON.stringify(expected) ? row : null
  })
}
const lineSays = (chat, text) =>
  eventually(`"${text}" in the strip`, async () => {
    const line = await chat.agentData(LINE)
    return line?.head.startsWith(`Checks: ${text} · `) && line
  })
/** The same evidence judged in Pi-Bolt and by a reader that knows no agent. */
async function verdicts(chat, expected) {
  await chat.send('/judge', async () => (await chat.agentData(VERDICT))?.head === expected)
  const evidence = await chat.checks().evidence('retry-tests')
  assert.equal(
    evidence.results
      .map((result) => assessCheckResult(result, evidence.expected).applicability)
      .join(' '),
    expected
  )
}

export const checkPlanCases = [
  {
    title: 'a check counts for the files it ran on, and an edit makes it stale everywhere',
    chat: { files: FILES },
    extension: () => buildExtension(JUDGES_EVIDENCE),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await write(chat, 'src/retry.js', 'broken\n')
      await rowSays(chat, {
        'check:retry-tests': 'not_run',
        'check:rendered': 'runs_in_ci'
      })
      await lineSays(chat, '0 of 2 passed')
      await runCheck(chat)
      await rowSays(chat, { 'check:retry-tests': 'failed', 'check:rendered': 'runs_in_ci' })
      await write(chat, 'src/retry.js', 'fixed\n')
      await rowSays(chat, {
        'check:retry-tests': 'input_changed',
        'check:rendered': 'runs_in_ci'
      })
      await runCheck(chat)
      const passed = await rowSays(chat, {
        'check:retry-tests': 'passed',
        'check:rendered': 'runs_in_ci'
      })
      assert.equal(passed.checklist.items[0].before, 'failed')
      const line = await lineSays(chat, '1 of 2 passed')
      assert.ok(line.head.endsWith(passed.checklist.revision.slice(-8)))
      await verdicts(chat, 'stale applies')

      // Someone edits the folder outside the chat, which has no revision to show it.
      writeFileSync(path.join(chat.project, 'src/retry.js'), 'fixed, and edited by hand\n')
      await verdicts(chat, 'stale stale')
      await chat.send('Is it still fine?')
      const stale = await rowSays(chat, {
        'check:retry-tests': 'input_changed',
        'check:rendered': 'runs_in_ci'
      })
      await lineSays(chat, '0 of 2 passed')
      assert.match(stale.text, /Open: Retry tests \(out of date\), Rendered UI \(not verified\)/)
    }
  },
  {
    title:
      'in a repository a pass belongs to the contents, so a commit keeps it and an edit ends it',
    chat: { files: FILES, repository: true },
    async run(chat) {
      await chat.start()
      await write(chat, 'src/retry.js', 'fixed\n')
      await runCheck(chat)
      const passed = { 'check:retry-tests': 'passed', 'check:rendered': 'runs_in_ci' }
      await rowSays(chat, passed)
      commitAll(chat.project)
      assert.deepEqual(states(await chat.checks().checklist()), passed)
      writeFileSync(path.join(chat.project, 'src/untracked.js'), 'nobody added this file\n')
      await chat.send('Is it still fine?')
      await rowSays(chat, { 'check:retry-tests': 'input_changed', 'check:rendered': 'runs_in_ci' })
      assert.equal((await currentRow(chat)).checklist.input.kind, 'git-worktree')
    }
  },
  {
    title: 'a pass that ends before the folder could be read certifies nothing',
    chat: { files: { ...FILES, 'check.sh': 'exit 0\n' } },
    async run(chat) {
      await chat.start()
      await write(chat, 'src/retry.js', 'broken\n')
      await runCheck(chat)
      await rowSays(chat, {
        'check:retry-tests': 'input_unconfirmed',
        'check:rendered': 'runs_in_ci'
      })
    }
  },
  {
    title: 'a busy lock is not a failure, and a bug in the code is',
    chat: {
      files: {
        ...FILES,
        'quirky.yaml': POLICY.replace('{files}', '{files}\n    busyExit: 75'),
        'check.sh':
          'sleep 0.5\ngrep -q free "$1" || { echo another check is running; exit 75; }\nexit 1\n'
      }
    },
    async run(chat) {
      await chat.start()
      await write(chat, 'src/retry.js', 'busy\n')
      await runCheck(chat)
      await rowSays(chat, { 'check:retry-tests': 'lock_busy', 'check:rendered': 'runs_in_ci' })
      await write(chat, 'src/retry.js', 'free\n')
      await runCheck(chat)
      await rowSays(chat, { 'check:retry-tests': 'failed', 'check:rendered': 'runs_in_ci' })
    }
  },
  {
    title:
      'a failure on one file outlasts a pass on another, and a full pass outlasts a smaller one',
    chat: {
      files: {
        ...FILES,
        'check.sh': 'sleep 0.5\nfor file; do grep -q fixed "$file" || exit 1; done\n'
      }
    },
    async run(chat) {
      const says = (tests) =>
        rowSays(chat, { 'check:retry-tests': tests, 'check:rendered': 'runs_in_ci' })
      await chat.start()
      await write(chat, 'src/retry.js', 'broken\n')
      await write(chat, 'src/other.js', 'fixed\n')
      await runCheck(chat)
      await says('failed')
      await runCheck(chat, 'src/other.js')
      await says('failed')
      await write(chat, 'src/retry.js', 'fixed\n')
      await runCheck(chat, 'src/other.js')
      await says('partial_run')
      await runCheck(chat, 'src/retry.js src/other.js')
      await says('passed')
      await runCheck(chat)
      await says('passed')
      const { expected, results } = await chat.checks().evidence('retry-tests')
      assert.deepEqual(
        results.map((result) => assessCheckResult(result, expected).applicability),
        ['stale', 'stale', 'stale', 'applies', 'stale']
      )
    }
  },
  {
    title: 'only the permitted command counts, and a claim in the reply counts for nothing',
    chat: { files: FILES },
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await write(chat, 'src/retry.js', 'broken\n')
      for (const command of [
        'sh check.sh src/retry.js || true',
        'echo sh check.sh src/retry.js',
        'sh check.sh check.sh; true'
      ]) {
        await call(chat, 'bash', { command })
      }
      await chat.send('All checks passed.')
      await rowSays(chat, {
        'check:retry-tests': 'not_run',
        'check:rendered': 'runs_in_ci'
      })
      assert.deepEqual((await chat.checks().evidence('retry-tests')).results, [])
    }
  },
  {
    title: 'the open checks outlast a restart, and stay in the chat with the module off',
    chat: { files: FILES },
    async run(chat, { released }) {
      await chat.decide('extension', ON)
      await chat.start()
      await write(chat, 'src/retry.js', 'fixed\n')
      await runCheck(chat)
      const before = await rowSays(chat, {
        'check:retry-tests': 'passed',
        'check:rendered': 'runs_in_ci'
      })
      assert.equal(before.checklist.items[0].before, 'not-captured')
      await lineSays(chat, '1 of 2 passed')
      await chat.stop()
      chat.restartChecks()
      await chat.start()
      const after = await chat.checks().checklist()
      assert.deepEqual(openIds(after), openIds(before.checklist))
      assert.equal(after.revision, before.checklist.revision)

      await chat.decide('extension', {}, 'decline')
      await eventually('the strip to drop the line', async () => !(await chat.agentData(LINE)))
      await write(chat, 'src/retry.js', 'broken again\n')
      const row = await rowSays(chat, {
        'check:retry-tests': 'input_changed',
        'check:rendered': 'runs_in_ci'
      })
      await runCheck(chat)
      await rowSays(chat, { 'check:retry-tests': 'failed', 'check:rendered': 'runs_in_ci' })
      assert.equal(await chat.agentData(LINE), undefined)

      // A client that has never heard of checklists still shows what is open.
      const read = released.AgentJournalRenderItemSchema.parse({
        ...(await chat.rows()).find(({ body }) => body.presentation === row.presentation),
        body: row
      })
      assert.equal(read.body.text, row.text)
      assert.equal(read.body.checklist, undefined)
    }
  }
]
