import assert from 'node:assert/strict'
import { branchBack, BRANCHES_BACK, buildExtension, eventually } from './harness-bridge-host.mjs'
import { toolResults } from './local-edit-checks.mjs'

const ON = { modules: ['present'], allowUntested: true }
const REPORT = {
  title: 'Bundle size',
  summary: 'The bundle grew by 38 KB, mostly from one new dependency.',
  sections: [
    { metrics: [{ label: 'Total', value: '412 KB', delta: '+38 KB', tone: 'bad' }] },
    { title: 'By package', table: { columns: ['Package', 'Size'], rows: [['zxcvbn', '14 KB']] } },
    {
      comparison: { columns: ['Keep', 'Drop'], rows: [{ label: 'Size', cells: ['+38', '0'] }] }
    },
    { code: { text: '<script>alert(1)</script>', language: 'html' } },
    { status: [{ label: 'Build', state: 'ok' }] },
    { files: [{ path: 'package.json', status: 'modified' }] }
  ]
}
const OTHER_REPORT = { ...REPORT, title: 'Another report', summary: 'Something else.' }
export const INERT_NODES = [
  'callout',
  'kv',
  'stack',
  'columns',
  'section',
  'stat',
  'table',
  'matrix',
  'code',
  'status-list',
  'file-map'
]

/** Calls `present` as each message says, then answers `answered: <the message>`. */
export function presenting(script) {
  return ({ body }) => {
    const said = body.messages.flatMap(({ role, content }) =>
      role === 'user'
        ? typeof content === 'string'
          ? [{ type: 'text', text: content }]
          : content
        : []
    )
    const { text } = said.findLast(({ type }) => type === 'text')
    const calls = said.at(-1).type === 'tool_result' ? undefined : script[text]
    return calls
      ? { toolCalls: calls.map(([id, input]) => ({ id, name: 'present', input })) }
      : { text: `answered: ${text}` }
  }
}

/** `REPORT` as a model could write it, for Pi to change until it fits the tool's schema. */
const LOOSE_REPORT = {
  title: 2024,
  summary: OTHER_REPORT.summary,
  template: null,
  sections: {
    title: null,
    metrics: { label: true, value: 412, delta: null, tone: 'bad' }
  }
}

/** Loses what Quirky answers a report with, once or for as long as the marker file is there, or
 *  ends Pi at that moment. */
const LOSES_ANSWERS = `
import { existsSync, rmSync } from 'node:fs'
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { on } = Socket.prototype
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) => {
    const marker = (name) => process.env.PI_CODING_AGENT_DIR + '/' + name
    if (String(chunk).includes('"status":"shown"')) {
      if (existsSync(marker('end-on-answer'))) {
        rmSync(marker('end-on-answer'))
        process.kill(process.pid, 'SIGKILL')
      }
      if (existsSync(marker('lose-one-answer'))) {
        rmSync(marker('lose-one-answer'))
        return
      }
      if (existsSync(marker('lose-answers'))) {
        return
      }
    }
    listener(chunk)
  })
}
export default extension
`
const usersOwnPresent = (register) => `
const tool = {
  name: 'present', label: 'Mine', description: 'My own tool.',
  parameters: { type: 'object', properties: {} },
  async execute() { return { content: [{ type: 'text', text: 'my own tool ran' }], details: {} } }
}
export default (pi) => {
  ${register}
}
`
const AT_THE_START = usersOwnPresent(`pi.registerTool(tool)
  pi.on('session_start', (_event, ctx) => ctx.ui.setStatus('theirs', 'added'))`)
const BEFORE_A_MESSAGE = usersOwnPresent(`pi.on('session_start', (_event, ctx) => {
    setTimeout(() => {
      pi.registerTool(tool)
      ctx.ui.setStatus('theirs', 'added')
    }, 1000)
  })`)
const AS_A_RUN_STARTS = usersOwnPresent(`let added = false
  pi.on('before_agent_start', () => {
    if (!added) pi.registerTool(tool)
    added = true
  })`)

const offered = (body) => body.tools.some(({ name }) => name === 'present')
export const texts = (rows, role) =>
  rows.flatMap(({ body }) =>
    body.kind === 'message' && body.role === role
      ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
export const views = (rows) => rows.flatMap(({ body }) => (body.kind === 'visual' ? [body] : []))
export const nodeTypes = ({ type, children = [] }) => [type, ...children.flatMap(nodeTypes)]
/** What the model was told about the call `id`. */
export const told = (chat, id) => {
  const result = toolResults({ body: chat.requests().at(-1) }).findLast(
    (each) => each.tool_use_id === id
  )
  const text = typeof result.content === 'string' ? result.content : result.content[0].text
  return { text, isError: result.is_error === true }
}
export const receiptIn = ({ text }) => JSON.parse(text.slice(text.indexOf('{')))

async function showsOnce(chat, reports) {
  const rows = await chat.rows()
  assert.deepEqual(
    views(rows).map(({ title }) => title),
    reports.map(({ title }) => title)
  )
  const said = texts(rows, 'assistant')
  for (const { summary } of reports) {
    assert.equal(said.filter((text) => text === summary).length, 1)
  }
  return rows
}
export async function leftNothing(chat) {
  assert.deepEqual(views(await chat.rows()), [])
  assert.ok(chat.projectUnchanged())
  assert.ok(chat.ownFilesUnchanged())
}
export async function answers(chat, text = 'still there?') {
  await chat.send(text)
  assert.equal(await chat.reply(), `answered: ${text}`)
}

const oneReport = (worktree) => ({
  title: `a report is one summary and one view of its chat, in a ${worktree ? 'worktree' : 'folder'}`,
  worktree,
  reply: presenting({ show: [['call-1', REPORT]] }),
  async run(chat, { host, released }) {
    await chat.decide('extension', ON)
    await chat.start()
    await answers(chat, 'show')
    const rows = await showsOnce(chat, [REPORT])
    const [view] = views(rows)
    assert.deepEqual(receiptIn(told(chat, 'call-1')), {
      v: 1,
      session: chat.sessionId,
      viewId: view.viewId,
      version: 1,
      template: 'report.v1'
    })
    assert.ok(
      nodeTypes(JSON.parse(view.spec.head).root).every((type) => INERT_NODES.includes(type))
    )
    assert.ok(!texts(rows, 'assistant').some((text) => text.includes('zxcvbn')))
    // The timeline of the built-in view, then of a plugin's own.
    for (const pluginView of [undefined, { unlisted: () => false }]) {
      const turns = host.projectChatTurns(rows, { sessionAgent: 'pi-bolt', view: pluginView })
      const blocks = turns.flatMap((turn) => turn.blocks)
      assert.deepEqual(
        blocks.map((block) => (block.type === 'prose' ? block.text : block.type)),
        ['activity', REPORT.summary, 'visual', 'answered: show']
      )
    }
    const onPhone = JSON.stringify(host.projectStructuredItemsToNativeChat(rows))
    assert.ok(onPhone.includes(REPORT.summary))
    assert.ok(onPhone.includes(`Visual: ${REPORT.title}. Open on desktop.`))
    rows.forEach((row) => released.AgentJournalRenderItemSchema.parse(row))
    assert.ok(chat.projectUnchanged())
    assert.ok(chat.ownFilesUnchanged())
  }
})

/** Pi ends between Quirky showing a report and Pi saving the call's result. */
const cutOff = (how, report) => ({
  title: `a report cut off as it was shown is found again, ${how}`,
  extension: () => buildExtension(LOSES_ANSWERS),
  reply: presenting({ show: [['call-1', report]], 'show it again': [['call-2', report]] }),
  async run(chat) {
    await chat.decide('extension', ON)
    await chat.start()
    chat.writeAgentFile('end-on-answer')
    await chat.send('show', async () => views(await chat.rows()).length > 0)
    await chat.stop()
    await chat.start()
    await answers(chat, 'show it again')
    const drawn = views(await chat.rows())
    assert.equal(drawn.length, 1)
    const again = told(chat, 'call-2')
    assert.match(again.text, /earlier report did reach the user/)
    assert.equal(receiptIn(again).viewId, drawn[0].viewId)
  }
})

const keepsTheirName = (when, ownExtension) => ({
  title: `a tool of the user’s own that is named present keeps the name, added ${when}`,
  ownExtension,
  reply: presenting({ show: [['call-1', {}]] }),
  async run(chat) {
    await chat.decide('extension', ON)
    await chat.start()
    await eventually('their tool', () => chat.agentData('status:theirs'))
    await answers(chat, 'show')
    assert.equal(told(chat, 'call-1').text, 'my own tool ran')
    await eventually('the strip to say so', async () =>
      /another tool here is already named present/.test(
        (await chat.agentData('status:quirky:present'))?.head
      )
    )
    await chat.decide('extension', {}, 'decline')
    await answers(chat)
    assert.ok(offered(chat.requests().at(-1)))
    await leftNothing(chat)
  }
})

/** The `present` cases. They need a build Quirky has a report for, as the module itself does. */
export const presentReportCases = [
  oneReport(false),
  oneReport(true),
  {
    title: 'a report whose answer is lost is sent again, and shown once',
    extension: () => buildExtension(LOSES_ANSWERS),
    reply: presenting({ show: [['call-1', REPORT]] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      chat.writeAgentFile('lose-one-answer')
      await answers(chat, 'show')
      const [view] = views(await showsOnce(chat, [REPORT]))
      assert.equal(receiptIn(told(chat, 'call-1')).viewId, view.viewId)
    }
  },
  {
    title: 'an unconfirmed report is looked for before another opens, after a restart too',
    extension: () => buildExtension(LOSES_ANSWERS),
    reply: presenting({
      show: [['call-1', REPORT]],
      'show it again': [['call-2', REPORT]],
      'show another': [['call-3', OTHER_REPORT]]
    }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      chat.writeAgentFile('lose-answers')
      await answers(chat, 'show')
      assert.match(told(chat, 'call-1').text, /didn’t confirm the report.*ordinary text/)
      await chat.stop()
      chat.removeAgentFile('lose-answers')
      await chat.start()
      await answers(chat, 'show it again')
      const [view] = views(await showsOnce(chat, [REPORT]))
      const again = told(chat, 'call-2')
      assert.match(again.text, /earlier report did reach the user/)
      assert.equal(receiptIn(again).viewId, view.viewId)
      await answers(chat, 'show another')
      await showsOnce(chat, [REPORT, OTHER_REPORT])
    }
  },
  cutOff('as it was written', REPORT),
  cutOff('with arguments Pi had to change', LOOSE_REPORT),
  {
    title: 'a second chat can’t reuse a receipt, even for the same call and report',
    reply: presenting({ show: [['call-1', REPORT]] }),
    async run(chat, { openAnother }) {
      const other = await openAnother({ worktree: true, sessionId: 'another-session' })
      for (const each of [chat, other]) {
        await each.decide('extension', ON)
        await each.start()
        await answers(each, 'show')
        await showsOnce(each, [REPORT])
      }
      const receipts = [chat, other].map((each) => receiptIn(told(each, 'call-1')))
      assert.deepEqual(
        receipts.map(({ session }) => session),
        [chat.sessionId, 'another-session']
      )
      assert.notEqual(receipts[0].viewId, receipts[1].viewId)
      assert.equal(await chat.views().version(receipts[0].viewId), 1)
      assert.equal(await other.views().version(receipts[0].viewId), null)
    }
  },
  {
    title: 'a bad report shows nothing and names its fields',
    reply: presenting({
      show: [
        ['no-title', { summary: 'x', sections: [{ status: [{ label: 'a', state: 'ok' }] }] }],
        ['html', { ...REPORT, sections: [{ html: '<b>x</b>' }] }],
        ['two-kinds', { ...REPORT, sections: [{ code: { text: 'a' }, ...REPORT.sections[0] }] }],
        ['ragged', { ...REPORT, sections: [{ table: { columns: ['a', 'b'], rows: [['1']] } }] }],
        ['script', { ...REPORT, summary: 'Look <script>alert(1)</script>' }],
        ['link', { ...REPORT, summary: 'See https://example.com/report' }],
        ['template', { ...REPORT, template: 'report.v9' }],
        ['too-large', { ...REPORT, sections: [{ code: { text: 'y'.repeat(60_000) } }] }],
        ['action', { ...REPORT, action: 'approve' }]
      ]
    }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'show')
      const problems = {
        'no-title': /title/,
        html: /sections\W0\W+html/,
        'two-kinds': /sections\[0\]: needs exactly one of/,
        ragged: /sections\[0\]\.table\.rows\[0\]: row has 1 cells/,
        script: /summary: must not contain HTML/,
        link: /summary: must not contain links/,
        template: /template/,
        'too-large': /report: is \d+ bytes; the limit is 49152/,
        action: /action/
      }
      for (const [id, problem] of Object.entries(problems)) {
        const { text, isError } = told(chat, id)
        assert.ok(isError, id)
        assert.match(text, problem)
        assert.ok(text.length < 1500, id)
      }
      await leftNothing(chat)
    }
  },
  keepsTheirName('as Pi loads it', AT_THE_START),
  keepsTheirName('later but before a message', BEFORE_A_MESSAGE),
  {
    title: 'a tool named present that comes later waits until Quirky’s is not loaded',
    ownExtension: AS_A_RUN_STARTS,
    reply: presenting({ show: [['call-1', REPORT]], 'use mine': [['call-2', {}]] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'show')
      await showsOnce(chat, [REPORT])
      await chat.stop()
      await chat.decide('extension', {}, 'decline')
      await chat.start()
      await answers(chat, 'use mine')
      assert.equal(told(chat, 'call-2').text, 'my own tool ran')
    }
  },
  {
    title: 'the tool goes and comes back with its module, in a running chat',
    reply: presenting({ show: [['call-1', REPORT]] }),
    async run(chat) {
      await chat.start()
      await answers(chat)
      assert.ok(!offered(chat.requests().at(-1)))
      await chat.stop()
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat)
      assert.ok(offered(chat.requests().at(-1)))
      await chat.decide('extension', {}, 'decline')
      await eventually('the tool to go', async () => {
        await answers(chat)
        return !offered(chat.requests().at(-1))
      })
      await leftNothing(chat)
      await chat.decide('extension', ON)
      await eventually('the tool to come back', async () => {
        await answers(chat)
        return offered(chat.requests().at(-1))
      })
      await answers(chat, 'show')
      await showsOnce(chat, [REPORT])
    }
  },
  {
    title: 'going back to an earlier point of the chat leaves the tool as its module is',
    ownExtension: BRANCHES_BACK,
    reply: presenting({}),
    async run(chat) {
      const goBack = async () => {
        await branchBack(chat)
        await answers(chat)
      }
      await chat.start()
      await answers(chat)
      await chat.stop()
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat)
      await goBack()
      assert.ok(offered(chat.requests().at(-1)))
      await chat.stop()
      await chat.start()
      await answers(chat)
      assert.ok(offered(chat.requests().at(-1)))
      await goBack()
      assert.ok(offered(chat.requests().at(-1)))
      await chat.decide('extension', {}, 'decline')
      await eventually('the tool to go', async () => {
        await answers(chat)
        return !offered(chat.requests().at(-1))
      })
      await goBack()
      assert.ok(!offered(chat.requests().at(-1)))
    }
  },
  {
    title: 'a version nobody tested never gets the tool, whatever is allowed',
    reportedVersion: '1.99.0',
    reply: presenting({}),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await eventually('a note about it', async () =>
        (await chat.statusRows()).some((row) => /Reports is off because/.test(row))
      )
      await answers(chat)
      assert.ok(chat.requests().length > 0 && !chat.requests().some(offered))
      await leftNothing(chat)
    }
  },
  {
    title: 'a host that can’t show views gets the answer as text',
    showsViews: false,
    reply: presenting({ show: [['call-1', REPORT]] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'show')
      const { text, isError } = told(chat, 'call-1')
      assert.match(text, /can’t show reports.*ordinary text/)
      assert.ok(!isError)
      await leftNothing(chat)
    }
  }
]
