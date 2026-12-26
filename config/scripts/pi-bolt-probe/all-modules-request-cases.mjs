// One request that uses every module at once: code questions, live cards, a proposal and a
// correction, then a stop, a reload, and what the person allows changing while a card is live.

import assert from 'node:assert/strict'
import {
  ALL_MODULES,
  CHECK,
  correctionsIn,
  FINDER,
  DELEGATE,
  KNOWLEDGE,
  INSPECT_TOOLS,
  LOGGED_FILES,
  PI_TOOLS,
  playsSteps,
  proposing,
  RECALL,
  resultsIn,
  toolsIn,
  write
} from './all-modules-cases.mjs'
import { details, IMPACT, open } from './change-impact-chat.mjs'
import { currentRow } from './check-plan-cases.mjs'
import { kept, standing } from './edit-versions-cases.mjs'
import { benchmark, delegated, PROGRESS } from './evidence-card-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'
import { LANGUAGE_TOOLS } from './language-tools-cases.mjs'
import { views } from './present-report-checks.mjs'
import { withLanguageServers } from './shared-language-servers.mjs'
import { call } from './told-tool-calls.mjs'

const FILES = {
  ...LOGGED_FILES,
  'src/wait.js': 'export function wait() {}\n',
  'src/start.js': "import { wait } from './wait.js'\nwait()\n"
}
const DEFINITION = call('quirky_definition', { path: 'src/start.js', line: 2, symbol: 'wait' })
const DEFINED = /^1 definition for src\/start\.js:2:1 .*src\/wait\.js/s
const progress = (title) => call('present', { ...PROGRESS, title })
const measured = (value) => call('present', benchmark(value))
const { title: BENCHMARK } = benchmark()
const lesson = (text) =>
  proposing({ kind: 'failure-mode', text, paths: ['src/**'], check_id: 'retry-tests' })
const SHOWN = 'A retry that never waits floods the importer.'
const UNSHOWN = 'A retry without a limit never ends.'

const cardsOf = async (chat, title) =>
  views(await chat.rows()).filter((view) => view.title === title)
/** The only card with this title, once it says all of `words`. */
const cardSays = (chat, title, ...words) =>
  eventually(`a card “${title}” saying ${words.join(', ')}`, async () => {
    const [view, ...others] = await cardsOf(chat, title)
    assert.deepEqual(others, [])
    return view && words.every((word) => view.spec.head.includes(word)) && view
  })
const correctionEnds = (chat, outcome) =>
  eventually(`a correction that ended as ${outcome}`, async () => {
    const row = await currentRow(chat)
    return row?.checklist.correction?.outcome === outcome
  })
const does = (chat, ...steps) => chat.send(JSON.stringify(steps))
const allow = (chat, modules, allowUntested = true) =>
  chat.decide('extension', { modules, allowUntested })
const lastTools = (chat) => toolsIn(chat.requests().at(-1))
const entry = async (chat, text) =>
  (await chat.knowledge()).entries.find((each) => each.text === text)
const helperIs = (chat, id, state, more) => chat.append(id, delegated(id, state, more))

const CORRECTS = [
  [DEFINITION, measured(120)],
  [write('fixed')],
  [CHECK],
  [call('bash', { command: 'true' })]
]
const WAITS = [[call('bash', { command: 'sleep 30' })]]

export const allModulesRequestCases = [
  {
    title:
      'code questions, live cards, a proposal and a correction share one request, and a stop ends only that',
    run: (_chat, { host, openAnother }) =>
      withLanguageServers(host, async (servers) => {
        let repair = CORRECTS
        const chat = await servers.open(openAnother, {
          files: FILES,
          reply: playsSteps(() => repair)
        })
        await allow(chat, ALL_MODULES)
        await chat.start()
        await chat.send('Hello')
        await chat.send('/quirky-tools explore', async () =>
          /Tools for: explore/.test((await chat.agentData('notice:latest'))?.head)
        )

        const steps = [[DEFINITION], [progress('First'), measured()], [write('broken')], [CHECK]]
        await does(chat, ...steps, [lesson(SHOWN)])
        await correctionEnds(chat, 'passed')
        assert.equal(correctionsIn(chat).length, 1)
        assert.deepEqual(standing(await kept(chat)), { 'src/retry.js': 'proven' })
        const answers = resultsIn(chat.requests().at(-1)).filter((text) => DEFINED.test(text))
        assert.equal(answers.length, 2, 'the code tool answered before and during the correction')
        await cardSays(chat, BENCHMARK, '120 ms', 'passed for the files at')
        const first = await cardSays(chat, 'First', 'The agent finished', 'Checks: 1 of 2 passed')
        await eventually('the check to show the lesson', async () => {
          return (await entry(chat, SHOWN)).basis === 'verified'
        })

        repair = WAITS
        const again = JSON.stringify([
          [progress('Second')],
          [write('broken again')],
          [CHECK],
          [lesson(UNSHOWN)]
        ])
        await chat.send(again, async () => correctionsIn(chat).length === 2)
        await eventually('the correction to use a tool', async () =>
          (await chat.rows()).some(
            ({ body }) => body.kind === 'tool-call' && /sleep 30/.test(JSON.stringify(body.input))
          )
        )
        assert.equal((await chat.cancel()).cancelled, true)
        await correctionEnds(chat, 'stopped')
        await cardSays(chat, 'Second', 'The agent was stopped', '1 failed')
        const [ended] = await cardsOf(chat, 'First')
        assert.equal(ended.viewId, first.viewId)
        assert.match(ended.spec.head, /ended when you sent another message/)

        // Neither command asks the agent for anything, so the card goes on.
        const { length: requests } = chat.requests()
        await helperIs(chat, 'helper', 'working')
        await cardSays(chat, 'Second', '1 running')
        await chat.send('/quirky-tools')
        await chat.send('/load-again')
        await eventually('the reload', () =>
          chat.log.some((line) => line.includes('loaded the harness extension again'))
        )
        await allow(
          chat,
          ALL_MODULES.filter((id) => id !== 'language-tools')
        )
        await helperIs(chat, 'helper', 'completed', { settledAt: 2 })
        const second = await cardSays(chat, 'Second', 'Delegated work: 1 of 1 finished')
        assert.match(second.spec.head, /The agent was stopped/)
        assert.match(second.spec.head, /kept current until your next message/)
        assert.equal(chat.requests().length, requests)

        await does(chat, [progress('Third')])
        // The task chosen before the reload still holds back what it did.
        assert.deepEqual(
          lastTools(chat),
          ['read', 'grep', 'find', ...INSPECT_TOOLS, RECALL, FINDER, DELEGATE, KNOWLEDGE].toSorted()
        )
        await helperIs(chat, 'another', 'working')
        const third = await cardSays(chat, 'Third', '1 running')
        await allow(chat, ALL_MODULES)
        await helperIs(chat, 'another', 'completed', { settledAt: 2 })
        assert.equal((await cardSays(chat, 'Third', '1 of 1 finished')).viewId, third.viewId)
        await does(chat, [DEFINITION])
        assert.match(resultsIn(chat.requests().at(-1)).at(-1), DEFINED)
        assert.equal((await entry(chat, UNSHOWN)).status, 'provisional')
        assert.equal((await entry(chat, SHOWN)).basis, 'verified')
      })
  },
  {
    title:
      'taking back “allow untested” stops every module in a running chat until it is given again',
    reportedVersion: '1.99.0',
    chat: { files: FILES, reply: playsSteps(() => []) },
    async run(chat, { host }) {
      const lines = async () =>
        (
          await Promise.all(
            ALL_MODULES.map(async (id) =>
              (await chat.agentData(`status:quirky:${id}`)) ? [id] : []
            )
          )
        ).flat()
      let notes = 0
      const modulesAre = async (standings, shown) => {
        await does(chat, [call('write', { path: 'notes.txt', content: `${++notes} noted\n` })])
        const historyOn = standings[ALL_MODULES.indexOf('trajectory-history')] === 'on'
        assert.deepEqual(
          lastTools(chat),
          [...PI_TOOLS, ...(historyOn ? INSPECT_TOOLS : [])].toSorted()
        )
        const isOn = standings[ALL_MODULES.indexOf('edit-versions')] === 'on'
        assert.deepEqual(standing(await kept(chat)), isOn ? { 'notes.txt': 'proven' } : {})
        await eventually(`only ${shown.join(' and ')} in the strip`, async () => {
          return (await lines()).join() === shown.join()
        })
        const [said, ...others] = await chat.statusRows()
        assert.deepEqual(others, [])
        assert.deepEqual(
          [...said.matchAll(/ is (on|off)\b/g)].map(([, standing]) => standing),
          standings
        )
        assert.equal(said.split('hasn’t tested Pi-Bolt 1.99.0').length - 1, ALL_MODULES.length)
      }
      const runs = async () => (await chat.agentData('status:quirky:run-summary')).head
      // The others depend on what a tested build does, so nobody can allow them here.
      const allowed = host.HARNESS_MODULE_CONTRACTS.map(({ access }) =>
        access === 'read' ? 'on' : 'off'
      )
      assert.deepEqual(
        host.HARNESS_MODULE_CONTRACTS.map(({ id }) => id),
        ALL_MODULES
      )
      const shown = ['run-summary', 'check-plan', 'trajectory']
      await allow(chat, ALL_MODULES)
      await chat.start()
      await modulesAre(allowed, shown)
      assert.equal(await runs(), '1 run · 1 tool call')
      await allow(chat, ALL_MODULES, false)
      await modulesAre(
        ALL_MODULES.map(() => 'off'),
        []
      )
      await allow(chat, ALL_MODULES)
      await modulesAre(allowed, shown)
      await eventually('a summary without the run nobody counted', async () => {
        return (await runs()) === '2 runs · 2 tool calls'
      })
      assert.equal(chat.launches().length, 1)
    }
  }
]

const RETRY = 'src/retry.js'
const retrying = (word) => write(`export const retry = () => '${word}'`)
const IMPACT_ANSWER = call(IMPACT, { path: RETRY, symbol: 'retry', repeat: true })
const COMPILES = call('quirky_diagnostics', { paths: [RETRY] })

/** For a host with the Code Intelligence plugin, whose tools the cases above don't have. */
export const allModulesPluginCases = [
  {
    title: 'an impact answer and a clean compile leave a proposal waiting, and its check shows it',
    async run(rig) {
      // The correction asks about its fix and never runs the check.
      const asks = [[retrying('fixed')], [IMPACT_ANSWER], [COMPILES]]
      const chat = await open(
        rig,
        {
          ...LOGGED_FILES,
          [RETRY]: "export const retry = () => 'start'\n",
          'src/start.js': "import { retry } from './retry.js'\nexport const start = () => retry()\n"
        },
        { modules: ALL_MODULES, reply: playsSteps(() => asks) }
      )
      await does(chat, [retrying('broken')], [CHECK], [lesson(SHOWN)])
      await eventually('the end of the correction', async () => {
        const { correction } = (await currentRow(chat)).checklist
        return correction?.outcome && correction.outcome !== 'passed'
      })
      assert.equal(correctionsIn(chat).length, 1)
      await does(chat, [IMPACT_ANSWER], [COMPILES])
      const [impact, compiled] = resultsIn(chat.requests().at(-1)).slice(-2)
      assert.match(impact, /retry-tests: Retry tests; can run here/)
      assert.match(impact, /none of them run/)
      assert.match(compiled, /: no problems\./)
      assert.equal(details(chat, IMPACT).length, 2)
      const tools = lastTools(chat)
      for (const name of ['present', RECALL, KNOWLEDGE, IMPACT, ...LANGUAGE_TOOLS]) {
        assert.ok(tools.includes(name), name)
      }
      assert.equal((await entry(chat, SHOWN)).status, 'provisional')

      await does(chat, [CHECK])
      await eventually('the check to show the lesson', async () => {
        return (await entry(chat, SHOWN)).basis === 'verified'
      })
    }
  }
]
