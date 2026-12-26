import assert from 'node:assert/strict'
import { currentRow, FILES } from './check-plan-cases.mjs'
import { kept, standing, versionsOf } from './edit-versions-cases.mjs'
import { BRANCHES_BACK, branchBack, buildExtension, eventually } from './harness-bridge-host.mjs'
import { LANGUAGE_TOOLS } from './language-tools-cases.mjs'
import { received } from './pinned-context-checks.mjs'
import { views } from './present-report-checks.mjs'
import { withLanguageServers } from './shared-language-servers.mjs'
import { blocks, call } from './told-tool-calls.mjs'

/** In the order the manifest, the host and the extension have them. */
export const ALL_MODULES = [
  'run-summary',
  'check-plan',
  'check-correction',
  'shorter-output',
  'pinned-context',
  'trajectory',
  'trajectory-history',
  'tool-selection',
  'present',
  'language-tools',
  'edit-versions',
  'change-impact',
  'delegation',
  'ownership',
  'project-knowledge'
]
export const RECALL = 'quirky_recall_output'
export const FINDER = 'quirky_find_tools'
export const KNOWLEDGE = 'project_knowledge'
export const INSPECT_TOOLS = [
  'compare_runs',
  'find_recoveries',
  'find_similar_runs',
  'inspect_cohort',
  'inspect_cost',
  'inspect_progress',
  'inspect_timeline'
]
export const DELEGATE = 'delegate'
export const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']
const NARROWED = ['read', 'grep', 'find', FINDER]
/** What is left of the language tools for exploring. */
const NAVIGATION = LANGUAGE_TOOLS.filter((name) => name !== 'quirky_diagnostics')
const CORRECTION = 'Quirky read the checks this change needs'
const PIN = 'pin: retryImport works with others'
/** Reads like the log below, so anything that shortened knowledge as it does a log would show. */
const APPROVED = [
  'retryImport prints this log when it loops:',
  ...Array.from({ length: 24 }, (_, at) => `module ${at + 1} of 600 ran in ${at} ms`),
  'Command exited with code 1'
].join('\n')
const VERIFIED = 'retryImport has to write fixed, or the importer loops.'
const REPORT = {
  title: 'Retries',
  summary: 'Retries now stop.',
  sections: [{ status: [{ label: 'Retry', state: 'ok' }] }]
}
const EDITED = 'src/retry.js'

/** The end of what the check below prints about a failure. A shorter log leaves these lines out. */
const LEFT_OUT = '  attempt 7 waited 70 ms\n  attempt 8 waited 80 ms'
/** The checklist's workspace with a check whose log is long enough to be sent shorter. */
export const LOGGED_FILES = {
  'quirky.yaml': FILES['quirky.yaml'].replace('sh check.sh', 'bin/vitest'),
  [EDITED]: FILES[EDITED],
  'bin/vitest': `#!${process.execPath}
const fails = !require('node:fs').readFileSync(process.argv[2], 'utf8').includes('fixed')
for (let step = 1; step <= 600; step += 1) {
  console.log('module ' + step + ' of 600 ran in ' + (step % 90) + ' ms')
  if (fails && step === 300) {
    console.log('✖ retries twice')
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      console.log('  attempt ' + attempt + ' waited ' + attempt * 10 + ' ms')
    }
    console.log('  at ${EDITED}:7:3')
  }
}
setTimeout(() => process.exit(fails ? 1 : 0), 500)
`
}

export const write = (content) => call('write', { path: EDITED, content: `${content}\n` })
export const CHECK = call('bash', { command: `bin/vitest ${EDITED}` })
const reviewing = (title) =>
  call('present', {
    template: 'review.v1',
    title,
    data: {
      items: [{ id: 'r-1', severity: 'low', label: 'Retry stops', file: EDITED }],
      checks: [{ id: 'retry-tests', claim: 'passed' }]
    }
  })

const saidIn = (body) => blocks(body).flatMap(({ type, text }) => (type === 'text' ? [text] : []))
export const resultsIn = (body) =>
  blocks(body).flatMap(({ type, content }) =>
    type === 'tool_result' ? [Array.isArray(content) ? content[0].text : content] : []
  )
export const proposing = (more) =>
  call(KNOWLEDGE, { action: 'propose', confidence: 'high', ...more })
const isShortened = (text) => text.startsWith('[Shortened: ')
const holds = ({ content }, type) =>
  typeof content === 'string' ? type === 'text' : content.some((block) => block.type === type)
/** Whether this request is the first to carry a correction, or that one sent again. */
const carriesCorrection = (body) =>
  saidIn(body).at(-1).startsWith(CORRECTION) && !holds(body.messages.at(-1), 'tool_result')
export const correctionsIn = (chat) => chat.requests().filter(carriesCorrection)
export const toolsIn = ({ tools }) => tools.map(({ name }) => name).toSorted()
const holdsShortened = (body) => resultsIn(body).some(isShortened)

/** Plays the steps a message spells out, one reply each, and those of `correct` for a correction.
 *  A message that spells out nothing gets one bare call. */
export function playsSteps(correct) {
  return ({ body }) => {
    const { messages } = body
    const said = saidIn(body).at(-1)
    const at = messages.findLastIndex(
      (message) => message.role === 'user' && holds(message, 'text')
    )
    const done = messages.slice(at + 1).filter(({ role }) => role === 'assistant').length
    const steps = said.startsWith(CORRECTION)
      ? correct(body)
      : said.startsWith('[')
        ? JSON.parse(said)
        : [[call('bash', { command: 'true' })]]
    return steps[done] ? { toolCalls: steps[done] } : { text: `answered: ${said}` }
  }
}

const repair = (body) => {
  const log = resultsIn(body).findLast(isShortened)
  const recall = call(RECALL, { operation: /operation "([a-f0-9]{16})"/.exec(log)?.[1], from: 306 })
  return [[...(log ? [recall] : []), write('fixed')], [CHECK], [reviewing('During the correction')]]
}
const LINES = {
  'check-plan': 'Checks: ',
  trajectory: 'Activity trace: Quirky isn’t collecting',
  'tool-selection': 'Tools for: explore',
  // This host has no plugin that could answer, so its tools are never there. It has no owners either:
  // run-ownership-checks.mjs runs every module beside them.
  'change-impact': 'Change impact is off: it needs the Code Intelligence plugin',
  'project-knowledge': 'Knowledge: 1 waiting for your review'
}
const linesOf = (modules) =>
  Object.fromEntries(Object.entries(LINES).filter(([id]) => modules.includes(id)))

/** Plays along, but refuses the next shorter request with a correction once `once` is called. */
function refusesCorrection() {
  let refuses = false
  const plays = playsSteps(repair)
  return {
    once: () => (refuses = true),
    reply(request) {
      if (refuses && carriesCorrection(request.body) && holdsShortened(request.body)) {
        refuses = false
        return { status: 400, message: 'tool_result: invalid content' }
      }
      return plays(request)
    }
  }
}

const everyModuleTogether = (title, options) => {
  const { once: refuseOnce, reply } = refusesCorrection()
  return {
    ...options,
    title,
    run: (_chat, { host, openAnother }) =>
      withLanguageServers(host, async (servers) => {
        const chat = await servers.open(openAnother, {
          files: LOGGED_FILES,
          reply,
          ownExtension: BRANCHES_BACK
        })
        await everyModuleWorks(chat, refuseOnce, options)
      })
  }
}

async function everyModuleWorks(chat, refuseOnce, options) {
  const strip = async () =>
    Object.fromEntries(
      await Promise.all(
        ALL_MODULES.map(async (id) => [id, (await chat.agentData(`status:quirky:${id}`))?.head])
      )
    )
  let on = []
  const totals = { runs: 0, calls: 0 }
  const callRows = async () =>
    (await chat.rows()).filter(({ body }) => body.kind === 'tool-call').length
  /** Sends one message, and adds it to what the run summary has to say. */
  const says = async (text) => {
    const before = await callRows()
    await chat.send(text)
    if (on.includes('run-summary')) {
      totals.runs += 1
      totals.calls += (await callRows()) - before
    }
  }
  const summary = () => ({
    'run-summary': `${totals.runs} runs · ${totals.calls} tool calls`
  })
  const stripShows = (what, expected) =>
    eventually(`the strip to show ${what}`, async () => {
      const lines = await strip()
      return ALL_MODULES.every((id) =>
        expected[id] ? lines[id]?.startsWith(expected[id]) : lines[id] === undefined
      )
    })
  const does = (...steps) => says(JSON.stringify(steps))
  const edit = (content) => does([write(content)])
  /** What the edits of the last turn made of the file, one after the other. */
  const keeps = async (...contents) => {
    const files = await kept(chat)
    assert.deepEqual(standing(files), { [EDITED]: 'proven' })
    const lines = contents.map((content) => `${content}\n`)
    assert.deepEqual(
      versionsOf(files[EDITED]),
      lines.slice(1).map((after, index) => [lines[index], after])
    )
  }
  const last = () => chat.requests().at(-1)
  const pinsIn = (body) => JSON.stringify(body).split(PIN).length - 1
  /** The project's entries a request holds, each whole and once, in the one text with the pins. */
  const knownIn = (body) => {
    const text = received(body) ?? ''
    const known = [APPROVED, VERIFIED].filter((entry) => text.includes(entry))
    assert.equal(text.split('<quirky-entry id="kn_').length - 1, known.length)
    return known
  }
  let learned = [APPROVED]
  const sends = async (tools, pins, known = learned) => {
    await says('Is the chat still working?')
    assert.equal(await chat.reply(), 'answered: Is the chat still working?')
    assert.deepEqual(toolsIn(last()), tools.toSorted())
    assert.equal(pinsIn(last()), pins)
    assert.deepEqual(knownIn(last()), known)
  }
  const entries = async () =>
    Object.fromEntries((await chat.knowledge()).entries.map((entry) => [entry.text, entry]))
  const chooses = (args, answer) =>
    chat.send(`/quirky-tools ${args}`, async () =>
      answer.test((await chat.agentData('notice:latest'))?.head ?? '')
    )
  const reports = async () => views(await chat.rows()).map((view) => view.title)
  const correction = () =>
    eventually('the end of a correction', async () => {
      const row = await currentRow(chat)
      return row?.checklist.correction
    })
  const corrections = () => correctionsIn(chat)
  /** What a report shows of the check that is corrected. */
  const checkIn = async (title) => {
    const view = views(await chat.rows()).findLast((each) => each.title === title)
    return JSON.stringify(JSON.parse(view.spec.head).root)
  }
  const turnOn = (modules) => {
    on = modules
    return chat.decide('extension', { modules, allowUntested: true })
  }

  await turnOn(ALL_MODULES)
  await chat.start()
  const pin = { kind: 'pin', id: 'pin-1', text: PIN, scope: 'chat' }
  const pinned = await chat.change({ ...pin, section: 'working', required: false })
  assert.equal(pinned.ok, true)
  const added = await chat.changeKnowledge({
    kind: 'add',
    id: 'kn_from-a-person',
    entry: {
      kind: 'failure-mode',
      text: APPROVED,
      confidence: 'high',
      scope: { paths: [], symbols: ['retryImport'] }
    }
  })
  assert.equal(added.ok, true)
  await sends(
    [...PI_TOOLS, 'present', RECALL, ...LANGUAGE_TOOLS, DELEGATE, KNOWLEDGE, ...INSPECT_TOOLS],
    1
  )
  await does([call('inspect_progress', {}), call('inspect_cost', {})])
  const inspected = resultsIn(last()).join('\n')
  assert.match(inspected, /Live progress \(read-only\)|Progress is unavailable/)
  assert.match(inspected, /Estimated spend|Cost is unavailable/)
  await chooses(
    'explore',
    /Tools for: explore\. Held back: bash, edit, write, quirky_diagnostics, present\./
  )
  await chooses(`pin ${RECALL}`, /quirky_recall_output is one of Quirky’s own tools/)
  await chooses(`pin ${KNOWLEDGE}`, /project_knowledge is one of Quirky’s own tools/)
  const presenting = call('present', REPORT)
  const waiting = 'Prefer short retries.'
  await does([write('one'), presenting, proposing({ kind: 'preference', text: waiting })])
  await stripShows('a line for each module that has one', {
    ...LINES,
    'check-plan': 'Checks: 0 of 2 passed',
    'run-summary': summary()['run-summary']
  })
  assert.deepEqual(await reports(), ['Retries'])
  await keeps('start', 'one')
  const own = [...NARROWED, RECALL, ...NAVIGATION, DELEGATE, KNOWLEDGE, ...INSPECT_TOOLS]
  await sends(own, 1)
  await does([call(FINDER, { query: 'edit a file' })])
  await sends([...own, 'edit'], 1)

  // The log goes out shorter, but the correction quotes what the check itself printed.
  const lesson = { kind: 'failure-mode', text: VERIFIED, paths: ['src/**'] }
  const proposal = proposing({ ...lesson, check_id: 'retry-tests' })
  const broken = JSON.stringify([[write('broken')], [CHECK], [proposal]])
  await says(broken)
  assert.equal((await correction()).outcome, 'passed')
  await keeps('one', 'broken', 'fixed')
  const [asked, ...again] = corrections()
  assert.deepEqual(again, [])
  const log = resultsIn(asked).findLast(isShortened)
  assert.ok(log.includes('✖ retries twice') && !log.includes('attempt 8'))
  assert.ok(saidIn(asked).at(-1).includes(LEFT_OUT.replaceAll('\n', '\n  > ')))
  assert.ok(saidIn(asked).includes(broken), 'the user’s words are whole')
  assert.equal(pinsIn(asked), 1)
  assert.deepEqual(knownIn(asked), learned)
  assert.deepEqual(toolsIn(asked), [...own, 'edit'].toSorted())
  const recalled = resultsIn(last()).findLast((text) => text.startsWith('Lines 306-'))
  assert.ok(recalled.includes(LEFT_OUT))
  const during = await checkIn('During the correction')
  assert.match(during, /being corrected, so it has no final result yet; the agent says it passed/)
  assert.ok(!during.includes('"state":"ok"'))
  await eventually('the check to show the lesson', async () => {
    return (await entries())[VERIFIED].basis === 'verified'
  })
  learned = [APPROVED, VERIFIED]
  await does([reviewing('After the correction')])
  assert.deepEqual(knownIn(last()), learned)
  assert.match(await checkIn('After the correction'), /passed for the files at/)

  // Refused once, the correction goes out again with everything whole, and counts as one.
  refuseOnce()
  await does([write('broken again')], [CHECK])
  assert.equal((await correction()).outcome, 'passed')
  const [refused, repeated, ...rest] = corrections().slice(1)
  assert.deepEqual(rest, [])
  assert.ok(holdsShortened(refused) && !holdsShortened(repeated))
  assert.ok(resultsIn(repeated).at(-1).includes(LEFT_OUT))
  assert.deepEqual(saidIn(repeated), saidIn(refused))
  assert.deepEqual(toolsIn(repeated), toolsIn(refused))
  assert.equal(pinsIn(repeated), 1)
  // Its check fails here, and a pass during the correction doesn't bring the lesson back yet.
  for (const body of [refused, repeated, last()]) {
    assert.equal(received(body), received(refused))
    assert.deepEqual(knownIn(body), [APPROVED])
  }
  const { 'shorter-output': shorterOutput } = await strip()
  assert.match(shorterOutput, /^Shorter output is off: the provider refused/)

  // Every other module goes on when the person changes when reports are shown.
  const showReports = (cards) =>
    chat.decide('extension', { modules: ALL_MODULES, allowUntested: true, cards })
  const searches = call(FINDER, { query: 'show a report as a card' })
  await showReports('automatic')
  await sends([...own, 'edit', 'present'], 1)
  await showReports('text')
  await does([searches])
  assert.doesNotMatch(resultsIn(last()).at(-1), /present/)
  assert.doesNotMatch(JSON.stringify([last().system, last().tools]), /\bpresent\b/)
  await sends([...own, 'edit'], 1)
  await showReports('on-request')
  await does([searches])
  await sends([...own, 'edit', 'present'], 1)

  const shown = await reports()
  await chat.stop()
  await chat.start()
  await sends(own, 1)
  await does([presenting])
  assert.deepEqual(await reports(), [...shown, 'Retries'])

  await branchBack(chat)
  await does([CHECK])
  await sends(own, 1)
  assert.ok(isShortened(resultsIn(last()).at(-2)))
  for (const off of ALL_MODULES) {
    await turnOn(ALL_MODULES.filter((id) => id !== off))
    const has = (id) => id !== off
    await sends(
      [
        ...(has('tool-selection') ? NARROWED : [...PI_TOOLS, 'present']),
        ...(has('shorter-output') ? [RECALL] : []),
        ...(has('language-tools') ? (has('tool-selection') ? NAVIGATION : LANGUAGE_TOOLS) : []),
        ...(has('delegation') ? [DELEGATE] : []),
        ...(has('project-knowledge') ? [KNOWLEDGE] : []),
        ...(has('trajectory-history') ? INSPECT_TOOLS : [])
      ],
      has('pinned-context') ? 1 : 0,
      has('pinned-context') && has('project-knowledge') ? learned : []
    )
    assert.equal(holdsShortened(last()), has('shorter-output'))
    await stripShows(`every module but ${off}`, {
      ...linesOf(on),
      ...(has('run-summary') ? summary() : {})
    })
    if (off === 'check-correction') {
      await does([write('broken once more')], [CHECK])
      assert.equal((await currentRow(chat)).checklist.correction, undefined)
      await does([write('fixed')], [CHECK])
    }
    if (off === 'edit-versions') {
      await edit('fixedWithoutVersion')
      assert.deepEqual(await kept(chat), {})
    }
    await turnOn(ALL_MODULES)
  }
  assert.equal(corrections().length, 3)

  await turnOn(['run-summary', 'pinned-context', 'present'])
  await edit('two')
  await stripShows('only the modules that are on', summary())
  await sends([...PI_TOOLS, 'present'], 1, [])

  await turnOn(['check-plan', 'trajectory', 'tool-selection', 'change-impact'])
  await edit('three')
  await stripShows('the modules that came back', linesOf(on))
  await sends(NARROWED, 0, [])

  await chat.decide('extension', {}, 'decline')
  await edit('four')
  await stripShows('nothing', {})
  await sends(PI_TOOLS, 0, [])
  await branchBack(chat)
  await sends(PI_TOOLS, 0, [])
  const known = await entries()
  assert.deepEqual(Object.keys(known).toSorted(), [waiting, ...learned].toSorted())
  assert.equal(known[waiting].status, 'provisional')
  if (options) {
    const sentAgain = new Set(chat.readAgentFile('sent-again').trim().split(' '))
    // Delegation says nothing until its tool runs; its own checks double that.
    const speaking = ALL_MODULES.filter((id) => id !== 'delegation')
    assert.deepEqual([...sentAgain].toSorted(), speaking.toSorted())
  }
}

/** What a lost answer leads to: the same message at once, and again after Quirky answered it. */
export const SENDS_AGAIN = `
import { appendFileSync } from 'node:fs'
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { write } = Socket.prototype
Socket.prototype.write = function (chunk, ...rest) {
  const [, module] = /^{"type":"(?:request|event)".*?"module":"([^"]+)"/.exec(String(chunk)) ?? []
  if (module) {
    write.call(this, chunk)
    setTimeout(() => this.writable && write.call(this, chunk), 200)
    appendFileSync(process.env.PI_CODING_AGENT_DIR + '/sent-again', module + ' ')
  }
  return write.call(this, chunk, ...rest)
}
export default extension
`

/** Hears Quirky's answers only once a message has started, and notes how long Pi held it for them. */
const HEARS_ANSWERS_LATE = `
import { appendFileSync } from 'node:fs'
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { on } = Socket.prototype
let late = []
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) => {
    if (late && String(chunk).includes('"type":"reply"')) {
      late.push(() => listener(chunk))
    } else {
      listener(chunk)
    }
  })
}
export default (pi) => {
  let since
  pi.on('before_agent_start', () => {
    since = Date.now()
    late ??= []
  })
  extension(pi)
  pi.on('before_agent_start', () => {
    appendFileSync(process.env.PI_CODING_AGENT_DIR + '/held', Date.now() - since + ' ')
    const answers = late
    late = null
    answers.forEach((hear) => hear())
  })
}
`

export const allModulesCases = [
  everyModuleTogether(
    'every module works in one chat, and turning some off leaves the others as they were'
  ),
  everyModuleTogether('no module does a thing twice when each message arrives again', {
    extension: () => buildExtension(SENDS_AGAIN)
  }),
  {
    title: 'all modules together hold a message for three seconds, not for three seconds each',
    extension: () => buildExtension(HEARS_ANSWERS_LATE),
    async run(chat) {
      await chat.decide('extension', { modules: ALL_MODULES, allowUntested: true })
      await chat.start()
      await chat.send('one')
      await chat.send('two')
      const held = chat.readAgentFile('held').trim().split(' ').map(Number)
      assert.equal(held.length, 2)
      assert.ok(
        held.every((ms) => ms >= 2900 && ms < 3500),
        `held for ${held} ms`
      )
      assert.equal(await chat.reply(), 'answered: two')
    }
  }
]

/** For a host that collects the activity trace. */
export const allModulesTraceCases = [
  {
    title: 'counts a correction once that was refused as shortened and sent again whole',
    chat() {
      const { once, reply } = refusesCorrection()
      once()
      return {
        modules: ALL_MODULES,
        files: LOGGED_FILES,
        reply,
        // Seven calls leave some of the five dollars a request may cost, and eight would not.
        model: { cost: { input: 800_000, output: 0, cacheRead: 0, cacheWrite: 0 } }
      }
    },
    async run(chat) {
      await chat.start()
      await chat.command(JSON.stringify([[write('broken')], [CHECK]]))
      const { outcome } = await eventually(
        'the end of the correction',
        async () => (await currentRow(chat))?.checklist.correction
      )
      assert.equal(outcome, 'passed')
      assert.equal(correctionsIn(chat).length, 2)
      await chat.settled(1)

      const requests = (await chat.events()).filter(({ type }) => type === 'usage')
      assert.equal(requests.length, 8)
      assert.equal(new Set(requests.map(({ inference }) => inference)).size, 8)
      const [again, ...others] = requests.filter(({ retryOf }) => retryOf !== null)
      assert.deepEqual(others, [])
      const priced = requests.filter(({ cost }) => cost.micros !== undefined)
      assert.deepEqual(
        requests.filter((each) => !priced.includes(each)).map(({ inference }) => inference),
        [again.retryOf]
      )
      const paid = priced.reduce((sum, { cost }) => sum + Number(cost.micros), 0)
      assert.equal(paid, 7 * 800_000)
      const settlements = (await chat.events()).filter(({ type }) => type === 'settlement')
      assert.deepEqual(
        settlements.map((each) => each.outcome),
        ['success']
      )

      const asked = (name) =>
        chat.frames().flatMap((frame) => (frame.name === name ? [frame.params] : []))
      assert.deepEqual(
        asked('decide').map(({ calls }) => calls.reduce((sum, call) => sum + call.costMicros, 0)),
        [3 * 800_000, 7 * 800_000]
      )
      const reported = asked('plan').flatMap(({ tools }) => tools.map(({ name }) => name))
      assert.ok(reported.includes('bash') && !reported.includes(RECALL))
      // A task can do without it while reports are only shown on request.
      assert.ok(reported.includes('present'))
    }
  }
]
