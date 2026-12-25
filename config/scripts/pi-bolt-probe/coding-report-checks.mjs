import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { FILES } from './check-plan-cases.mjs'
import { buildExtension } from './harness-bridge-host.mjs'
import {
  answers,
  INERT_NODES,
  leftNothing,
  nodeTypes,
  presenting,
  receiptIn,
  texts,
  told,
  views
} from './present-report-checks.mjs'

const ON = { modules: ['check-plan', 'present'], allowUntested: true }
/** One report per coding template, as a model would write it. */
const REPORTS = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      '../../../src/shared/harness-bridge/report-templates/coding-report-fixtures.json'
    ),
    'utf8'
  )
)
const { review } = REPORTS
const claiming = (label) => ({
  ...review,
  title: label,
  data: { ...review.data, checks: [{ id: 'retry-tests', claim: 'passed' }] }
})

/** What an older Quirky answers a template it lacks, by asking this one for a template it lacks. */
const ASKS_AN_OLDER_QUIRKY = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { write } = Socket.prototype
Socket.prototype.write = function (chunk, ...rest) {
  return write.call(this, String(chunk).replaceAll('"plan.v1"', '"plan.v9"'), ...rest)
}
export default extension
`

const nodesOf = (node) => [node, ...(node.children ?? []).flatMap(nodesOf)]
const drawn = (view) => nodesOf(JSON.parse(view.spec.head).root)
/** What each row of a view says, starting with its id. */
const rowsOf = (view) =>
  drawn(view).flatMap(({ type, props, children }) =>
    type === 'section'
      ? [`${props.title} ${JSON.stringify(children)}`]
      : (props?.rows ?? []).map((row) => (row.cells ? [row.label, ...row.cells] : row).join(' '))
  )

/** Calls the tools a message names one after another, each once the one before it has ended. */
export function inTurn(script) {
  return ({ body }) => {
    const at = body.messages.findLastIndex(
      ({ role, content }) =>
        role === 'user' &&
        (typeof content === 'string' || content.some(({ type }) => type === 'text'))
    )
    const { content } = body.messages[at]
    const said = typeof content === 'string' ? content : content.findLast(({ text }) => text).text
    const done = body.messages.slice(at + 1).filter(({ role }) => role === 'assistant').length
    const next = script[said]?.[done]
    return next ? { toolCalls: [next] } : { text: `answered: ${said}` }
  }
}

const everyTemplate = (worktree) => ({
  title: `each coding template shows its report and says the same in text, in a ${worktree ? 'worktree' : 'folder'}`,
  worktree,
  reply: presenting({ show: Object.entries(REPORTS) }),
  async run(chat, { host, released }) {
    await chat.decide('extension', ON)
    await chat.start()
    await answers(chat, 'show')
    const rows = await chat.rows()
    const said = texts(rows, 'assistant')
    const onPhone = JSON.stringify(host.projectStructuredItemsToNativeChat(rows))
    assert.equal(views(rows).length, Object.keys(REPORTS).length)
    for (const [id, { template, title, data }] of Object.entries(REPORTS)) {
      const view = views(rows).find((each) => each.title === title)
      const { template: shownAs, viewId } = receiptIn(told(chat, id))
      assert.deepEqual([shownAs, viewId], [template, view.viewId])
      assert.ok(
        nodeTypes(JSON.parse(view.spec.head).root).every((type) => INERT_NODES.includes(type))
      )
      const summary = said.find((text) =>
        data.items.every((item) => text.includes(`\n- ${item.id} · `))
      )
      const inText = summary.replaceAll('`', '').split('\n- ')
      for (const { id: row, label, trigger } of data.items) {
        for (const rows of [rowsOf(view), inText]) {
          const own = rows.filter((each) => each.startsWith(`${row} · `))
          assert.equal(own.length, 1, `${id}: ${row}`)
          assert.ok(own[0].includes(label ?? trigger), own[0])
        }
      }
      assert.ok(summary.includes('Reported by: the agent'))
      assert.doesNotMatch(summary, /^- \[[ x]\]/m)
      assert.ok(onPhone.includes(`Visual: ${title}. Open on desktop.`))
    }
    // An unknown the model wrote as null stays unknown once Pi has checked the arguments.
    const metrics = drawn(views(rows).find(({ title }) => title === REPORTS.benchmark.title)).find(
      ({ id }) => id === 'metrics'
    )
    assert.deepEqual(metrics.props.rows.at(-1).slice(1), ['unknown', 'unknown', 'unknown'])
    rows.forEach((row) => released.AgentJournalRenderItemSchema.parse(row))
    assert.ok(chat.projectUnchanged())
    assert.ok(chat.ownFilesUnchanged())
  }
})

const bash = { name: 'bash', input: { command: 'sh check.sh src/retry.js' } }
const writes = (content) => ({ name: 'write', input: { path: 'src/retry.js', content } })
const shows = (label) => ({ name: 'present', input: claiming(label) })

const claimedPass = (worktree) => ({
  title: `a report calls a check passed only when Quirky recorded it for these files, in a ${worktree ? 'worktree' : 'folder'}`,
  worktree,
  chat: { files: FILES },
  reply: inTurn({
    claim: [writes('broken\n'), shows('Before a run')],
    'run it': [bash, shows('After it failed')],
    'fix it': [writes('fixed\n'), bash, shows('After it passed')],
    'show it again': [shows('After someone edited')]
  }),
  async run(chat) {
    await chat.decide('extension', ON)
    await chat.start()
    const rowOf = async (title) => {
      const view = views(await chat.rows()).find((each) => each.title === title)
      return drawn(view).find(({ type }) => type === 'status-list').props.items[0]
    }
    await answers(chat, 'claim')
    const before = await rowOf('Before a run')
    assert.equal(before.state, 'warn')
    assert.match(before.detail, /the agent says it passed$/)
    await answers(chat, 'run it')
    assert.equal((await rowOf('After it failed')).state, 'bad')
    await answers(chat, 'fix it')
    const passed = await rowOf('After it passed')
    assert.equal(passed.state, 'ok')
    assert.match(passed.detail, /^passed for the files at \w+, recorded by Quirky$/)
    writeFileSync(path.join(chat.project, 'src/retry.js'), 'fixed, and edited by hand\n')
    await answers(chat, 'show it again')
    const stale = await rowOf('After someone edited')
    assert.equal(stale.state, 'warn')
    assert.match(stale.detail, /recorded by Quirky; the agent says it passed$/)
  }
})

/** The coding templates of `present`. They need a build Quirky has a report for, as it does. */
export const codingReportCases = [
  everyTemplate(false),
  everyTemplate(true),
  claimedPass(false),
  claimedPass(true),
  {
    title: 'a bad coding report shows nothing and names its fields',
    reply: presenting({
      show: [
        ['twice', { ...review, data: { items: [review.data.items[0], review.data.items[0]] } }],
        [
          'cycle',
          {
            ...REPORTS.plan,
            data: {
              items: [
                { id: 'a', label: 'A', needs: ['b'] },
                { id: 'b', label: 'B', needs: ['a'] }
              ]
            }
          }
        ],
        ['approved', { ...review, data: { ...review.data, approved: true } }],
        ['outside', { ...review, data: { items: [{ id: 'a', label: 'A', file: '/etc/passwd' }] } }],
        ['summary', { ...review, summary: 'All tests passed.' }]
      ]
    }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'show')
      const problems = {
        twice: /data\.items\[1\]\.id: 'r-3' is already/,
        cycle: /data\.items\[0\]\.needs: these steps wait for each other/,
        approved: /data: Unrecognized key: "approved"/,
        outside: /data\.items\[0\]\.file: must be a path inside the workspace/,
        summary: /summary: is written by this template/
      }
      for (const [id, problem] of Object.entries(problems)) {
        const { text, isError } = told(chat, id)
        assert.ok(isError, id)
        assert.match(text, problem)
      }
      await leftNothing(chat)
    }
  },
  {
    title: 'a Quirky that lacks a template has the model fall back to one it knows',
    extension: () => buildExtension(ASKS_AN_OLDER_QUIRKY),
    reply: presenting({ show: [['call-1', REPORTS.plan]] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'show')
      assert.match(told(chat, 'call-1').text, /Quirky is older.*Use report\.v1/)
      await leftNothing(chat)
    }
  }
]
