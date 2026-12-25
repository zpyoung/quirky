import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util'
import { closeProviderTimelineRigs } from '../../../src/main/native-chat/agent-session-timeline/provider-timeline-assembler-test-support.ts'
import { PiDurableModelRequests } from '../../../src/main/pi-durable/durable-model-requests.ts'
import { AGENT, installStandInSecretStore, openApprovedModelHost } from './approved-model-host.mjs'
import { openStandInProvider } from './stand-in-provider.mjs'

const { values: options } = parseArgs({ options: { out: { type: 'string' } } })
const RATES = { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 }
const ANSWER_MICROS = 1_000 * RATES.input + 200 * RATES.output
const MODEL = { model: 'custom/fable-test', effort: 'high' }
const LONG = 'A long note. '.repeat(8_000)

/** Planted where a key really goes, and searched for everywhere it must not be. */
const canaries = []
const tokens = []
const plantKey = (name) => {
  const key = `canary-${name}-${crypto.randomUUID()}`
  canaries.push(key)
  return key
}
const strayKey = plantKey('exported-in-the-shell')
// Never this computer's own folder: a case plants a Pi sign-in there.
const home = await mkdtemp(join(tmpdir(), 'pi-durable-home-'))
process.env.HOME = home
process.env.ANTHROPIC_API_KEY = strayKey
process.env.OPENAI_API_KEY = strayKey

const run = promisify(execFile)
const ENVIRONMENT_FLAGS = process.platform === 'darwin' ? ['-E', '-ww'] : ['eww']
const roots = []
const newFolder = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pi-durable-approved-'))
  roots.push(folder)
  return folder
}
async function filesIn(folder) {
  const names = await readdir(folder, { recursive: true }).catch(() => [])
  const paths = names.map((name) => join(folder, name))
  const files = await Promise.all(
    paths.map(async (path) => ((await stat(path)).isFile() ? path : []))
  )
  return files.flat()
}

const cases = {}
const openHosts = []
const openProviders = []
const logs = []
const openHost = async (folder) => {
  const host = await openApprovedModelHost(folder ?? (await newFolder()), {
    logs,
    onToken: (token) => tokens.push(token)
  })
  openHosts.push(host)
  return host
}
const openProvider = async (answer) => {
  const provider = await openStandInProvider(answer)
  openProviders.push(provider)
  return provider
}
const custom = (provider, name, more = {}) => ({
  provider: 'custom',
  model: 'fable-test',
  protocol: 'messages',
  endpoint: provider.url,
  rates: RATES,
  apiKey: plantKey(name),
  ...more
})
const ended = async (host) => (await host.requests()).filter(({ event }) => event === 'ended')
const refusals = async (host) =>
  (await host.requests()).flatMap(({ refused }) => (refused ? [refused] : []))
const problemOf = (outcome) => (outcome.kind === 'refused' ? outcome.problem : outcome.kind)

for (const protocol of ['messages', 'chat']) {
  cases[`answered request, ${protocol}`] = async (check) => {
    const provider = await openProvider(() => ({ text: 'Done.', model: 'fable-test-20260101' }))
    const host = await openHost()
    const endpoint = protocol === 'chat' ? `${provider.url}/v1` : provider.url
    const approval = custom(provider, `answered-${protocol}`, { protocol, endpoint })
    host.approve(approval)
    const turn = await host.ask('hello', { ...MODEL, id: 'first' })
    check('the turn completed', turn.outcome, 'success')
    check('one request reached the provider', provider.requests.length, 1)
    const { headers } = provider.requests[0]
    check(
      'it was signed with the approved key',
      headers['x-api-key'] ?? headers.authorization,
      protocol === 'chat' ? `Bearer ${approval.apiKey}` : approval.apiKey
    )
    const [asked, end] = await host.requests()
    check('the selected model is recorded', asked.selected, {
      provider: 'custom',
      model: 'fable-test',
      effort: 'high'
    })
    check('the limits are recorded', asked.limits.maxOutputTokens, 4_096)
    check('the actual model is recorded', end.actual, {
      destination: provider.url,
      model: 'fable-test-20260101',
      effort: 'high',
      maxOutputTokens: 4_096
    })
    check('the price source is recorded', end.price, { source: 'your-rates' })
    check('it settled at the price of its tokens', end.spend.settledMicros, ANSWER_MICROS)
    const settled = { settledMicros: ANSWER_MICROS, projectedMicros: ANSWER_MICROS }
    check('the record counts it once', host.spent(), settled)

    const again = await host.send('hello', { ...MODEL, id: 'first' })
    check('the same message sent again is already saved', again.state, 'accepted')
    await host.close()
    await host.open()
    await host.ask('plan:', { id: 'practice' })
    check('no request follows a resend or a reopen', provider.requests.length, 1)
    check('a resend and a reopen charge nothing', host.spent(), settled)
  }
}

cases['settled receipt replayed'] = async (check) => {
  const provider = await openProvider(() => ({ text: 'Done.' }))
  const host = await openHost()
  host.approve(custom(provider, 'replayed'))
  const folder = await newFolder()
  const requests = new PiDurableModelRequests({
    access: host.access,
    agent: AGENT,
    sessionId: 'replayed',
    generation: 'one',
    directory: folder,
    onAnswered: () => {},
    onRecordFailed: (error) => logs.push(error.stack)
  })
  requests.notePersonMessage('first')
  const { allowed } = await requests.answer({
    type: 'model-request',
    call: 'one',
    provider: 'custom',
    model: 'fable-test',
    effort: 'high',
    kind: 'turn',
    requests: ['first']
  })
  const body = JSON.stringify({
    model: 'fable-test',
    max_tokens: 100,
    stream: true,
    messages: [{ role: 'user', content: 'hello' }]
  })
  const headers = { ...allowed.headers, 'content-type': 'application/json' }
  const post = async (more) => {
    const response = await fetch(allowed.url, { method: 'POST', headers, body, ...more })
    await response.text()
    return response.status
  }
  check('the first use is answered', await post(), 200)
  const settled = host.spent()
  check('it was charged', settled.settledMicros, ANSWER_MICROS)
  check('the same receipt is refused', (await post()) >= 400, true)
  check('nothing more reached the provider', provider.requests.length, 1)
  check('nothing more was charged', host.spent(), settled)
  const greedy = JSON.stringify({ ...JSON.parse(body), max_tokens: 4_097 })
  check('more output than was approved is refused', await post({ body: greedy }), 400)
  await requests.close()
  await check.rejects('the route ends with its worker', post())
  await host.close()
  const reopened = await openHost(host.stateDirectory)
  check('the total outlives the host', reopened.spent(), settled)
}

cases['revoked sign-in'] = async (check) => {
  const provider = await openProvider(({ headers }) => ({
    status: 401,
    type: 'authentication_error',
    message: `The key ${headers['x-api-key']} was revoked`
  }))
  const host = await openHost()
  host.approve(custom(provider, 'revoked'))
  const turn = await host.ask('hello', MODEL)
  check('the turn failed', turn.outcome, 'failure')
  check('it is not tried again', provider.requests.length, 1)
  check('the outcome is its own', (await ended(host))[0].outcome, 'rejected-credential')
  check.includes('a person is told', JSON.stringify(await host.rows()), 'no longer accepts the key')
  check('nothing is charged', host.spent().settledMicros, 0)

  const approval = custom(provider, 'replacement')
  provider.answer = ({ headers }) => ({
    text: headers['x-api-key'] === approval.apiKey ? 'Yes.' : 'No.'
  })
  host.approve(approval)
  check('a new key works in the same chat', (await host.ask('again', MODEL)).outcome, 'success')
  host.remove(MODEL.model)
  const refused = await host.ask('once more', MODEL)
  check('a removed approval refuses the message', refused.state, 'refused')
  check('nothing was sent for it', provider.requests.length, 2)
}

cases['provider switch'] = async (check) => {
  const first = await openProvider(() => ({ text: 'First.' }))
  const second = await openProvider(() => ({ text: 'Second.' }))
  const host = await openHost()
  const one = custom(first, 'first-provider')
  const two = {
    ...custom(second, 'second-provider', { protocol: 'chat', endpoint: `${second.url}/v1` }),
    provider: 'cliproxyapi',
    model: 'other-test'
  }
  host.approve(one)
  check('the second is approved', problemOf(host.approve(two)), 'saved')
  await host.ask('hello', MODEL)
  await host.ask('and now', { model: 'cliproxyapi/other-test', effort: 'low' })
  await host.ask('back', MODEL)
  check('each got its own requests', [first.requests.length, second.requests.length], [2, 1])
  check(
    'each got only its own key',
    [JSON.stringify(first.requests), JSON.stringify(second.requests)].map((text) =>
      [one, two].map(({ apiKey }) => text.includes(apiKey))
    ),
    [
      [true, false],
      [false, true]
    ]
  )
  check(
    'every request records its own provider',
    (await ended(host)).map(({ actual }) => [actual.destination, actual.model, actual.effort]),
    [
      [first.url, 'fable-test', 'high'],
      [second.url, 'other-test', 'low'],
      [first.url, 'fable-test', 'high']
    ]
  )
}

cases['rate limit'] = async (check) => {
  const provider = await openProvider(() => ({
    status: 429,
    type: 'rate_limit_error',
    message: 'Slow down'
  }))
  const host = await openHost()
  host.approve(custom(provider, 'limited'))
  const turn = await host.ask('hello', MODEL)
  check('the turn failed', turn.outcome, 'failure')
  const all = await host.requests()
  check('it was tried four times', provider.requests.length, 4)
  check('each try was authorized', all.filter(({ limits }) => limits).length, 4)
  check('each try has its own receipt', new Set(all.map(({ attempt }) => attempt)).size, 4)
  check('the outcome is its own', all.at(-1).outcome, 'rate-limited')
  check('nothing is charged or held', host.spent(), { settledMicros: 0, projectedMicros: 0 })
  provider.answer = () => ({ text: 'Done.' })
  check('it goes on afterwards', (await host.ask('again', MODEL)).outcome, 'success')
}

cases['network interruption'] = async (check) => {
  const provider = await openProvider((_request, count) =>
    count === 1 ? { cut: true } : { text: 'Done.' }
  )
  const host = await openHost()
  host.approve(custom(provider, 'interrupted'))
  check('a cut answer is asked for again', (await host.ask('hello', MODEL)).outcome, 'success')
  const [cut, whole] = await ended(host)
  check('the cut one is recorded', [cut.end, cut.outcome], ['cut', 'interrupted'])
  check('the whole one is charged once', whole.spend.settledMicros, ANSWER_MICROS)
  const spent = host.spent()
  check(
    'what the cut one cost stays held, not settled',
    [spent.settledMicros, spent.projectedMicros > spent.settledMicros],
    [ANSWER_MICROS, true]
  )
  await provider.close()
  const turn = await host.ask('hello again', MODEL)
  check('an unreachable provider fails the turn', turn.outcome, 'failure')
  check('and says so', (await ended(host)).at(-1).end, 'unreachable')
  check('and settles no charge', host.spent().settledMicros, spent.settledMicros)
}

cases['separate refusals'] = async (check) => {
  const provider = await openProvider(() => ({ text: 'Done.' }))
  const host = await openHost()
  const approve = (more) => problemOf(host.approve(custom(provider, 'refusals', more)))
  const endpoint = undefined
  check('subscription', approve({ provider: 'openai-codex', endpoint }), 'unsupported-subscription')
  check('price', approve({ rates: undefined }), 'missing-price')
  check(
    'credential',
    approve({ provider: 'anthropic', endpoint, apiKey: undefined }),
    'missing-credential'
  )
  check('provider', approve({ provider: 'nobody' }), 'unavailable-model')
  approve({})
  const messages = []
  for (const choice of [
    { model: 'openai-codex/fable-test' },
    { model: 'custom/another' },
    { model: MODEL.model, effort: 'max' }
  ]) {
    const refused = await host.ask('hello', choice)
    check(`${choice.model} ${choice.effort ?? ''} is refused`, refused.state, 'refused')
    messages.push(JSON.stringify(refused))
  }
  const file = join(host.stateDirectory, 'pi-durable-models', 'approved-models.json')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  const [approved] = saved.agents[AGENT]
  const rewrite = async (change) => {
    await writeFile(file, JSON.stringify({ ...saved, agents: { [AGENT]: [change(approved)] } }))
    await host.close()
    const reopened = await openHost(host.stateDirectory)
    const refused = await reopened.ask('hello', MODEL)
    check('a damaged approval is refused', refused.state, 'refused')
    messages.push(JSON.stringify(refused))
  }
  await rewrite((model) => ({
    ...model,
    connection: { ...model.connection, billing: { kind: 'token' } }
  }))
  await rewrite((model) => ({ ...model, credentialRef: '0'.repeat(32) }))
  check('every refusal reads differently', new Set(messages).size, messages.length)
  check('no refused request reached a provider', provider.requests.length, 0)
}

cases['spending is authorized first'] = async (check) => {
  const provider = await openProvider(({ prompt, hasToolResult }) =>
    prompt.startsWith('delegate') && !hasToolResult
      ? { tool: { name: 'subagent', input: { task: 'child work' } } }
      : { text: 'Done.' }
  )
  const host = await openHost()
  host.approve(custom(provider, 'authorized'))
  const unattended = await host.ask('hello', { ...MODEL, writer: 'an agent' })
  check('unattended work is refused by default', unattended.outcome, 'failure')
  check('before anything is sent', provider.requests.length, 0)
  check('with its own outcome', await refusals(host), ['unattended'])

  host.approve(custom(provider, 'authorized', { unattended: true }))
  await host.ask('hello', { ...MODEL, writer: 'an agent' })
  check('unattended work needs a limit too', provider.requests.length, 0)
  host.approve(custom(provider, 'authorized', { unattended: true, dailyLimitMicros: 10_000_000 }))
  await host.ask('hello', { ...MODEL, writer: 'an agent' })
  check('with both it is answered', provider.requests.length, 1)

  await host.ask('delegate this', MODEL)
  const kinds = (await host.requests()).filter(({ limits }) => limits).map(({ kind }) => kind)
  check('a child is authorized as itself', kinds.slice(-3), ['turn', 'delegate', 'turn'])

  const reached = provider.requests.length
  host.approve(custom(provider, 'authorized', { dailyLimitMicros: 1 }))
  const over = await host.ask('hello', MODEL)
  check('a reached limit stops the next request', over.outcome, 'failure')
  check('before it is sent', provider.requests.length, reached)
  check.includes('and says it is the limit', JSON.stringify(await ended(host)), '"spending"')
}

cases['compaction'] = async (check) => {
  const provider = await openProvider(() => ({ text: 'Done.' }))
  const host = await openHost()
  host.approve(custom(provider, 'compacted', { contextWindow: 60_000 }))
  await host.ask(LONG, MODEL)
  await host.ask(LONG, MODEL)
  await host.ask('short', MODEL)
  const asked = (await host.requests()).filter(({ limits }) => limits)
  const compactions = asked.filter(({ kind }) => kind === 'compaction')
  check('a compaction ran', compactions.length > 0, true)
  check('every request was authorized', asked.length, provider.requests.length)
  check('and settled once', host.spent().settledMicros, asked.length * ANSWER_MICROS)
}

cases['moved to another host'] = async (check) => {
  const local = await openProvider(() => ({ text: 'Local.' }))
  const remote = await openProvider(() => ({ text: 'Remote.' }))
  const piFolder = join(home, '.pi', 'agent')
  const piFile = join(piFolder, 'auth.json')
  const planted = JSON.stringify({ anthropic: { type: 'api_key', key: plantKey('pi-folder') } })
  await mkdir(piFolder, { recursive: true })
  await writeFile(piFile, planted)

  const from = await openHost()
  from.approve(custom(local, 'local'))
  check('the request is answered here', (await from.ask('do it', MODEL)).outcome, 'success')

  const to = await openHost()
  const listed = async (host) =>
    (await host.adapter.readOptions({ sessionId: 'session-timeline', fence: 1 })).models.map(
      ({ id }) => id
    )
  check('a host without a grant lists no model', await listed(to), [])
  check('and refuses it', (await to.ask('do it', MODEL)).state, 'refused')
  to.approve({
    ...custom(remote, 'remote', { provider: 'cliproxyapi', model: 'other-test' }),
    protocol: 'chat',
    endpoint: `${remote.url}/v1`,
    efforts: []
  })
  check('it lists its own', await listed(to), ['quirky/practice', 'cliproxyapi/other-test'])
  check('and still refuses the other', (await to.ask('do it', MODEL)).state, 'refused')
  check('no other model stood in', remote.requests.length, 0)
  check('the first host was not asked', local.requests.length, 1)
  const moved = await to.ask('do it', { model: 'cliproxyapi/other-test' })
  check('its own model answers when chosen', moved.outcome, 'success')
  const [end] = await ended(to)
  check('and is named', end.actual.model, 'other-test')
  check('the Pi folder is untouched', await readFile(piFile, 'utf8'), planted)
  check('the Pi folder gained nothing', (await filesIn(piFolder)).length, 1)
}

async function runCase(name, body) {
  const checks = []
  const check = (what, found, expected) =>
    checks.push({ what, passed: isDeepStrictEqual(found, expected), found, expected })
  check.includes = (what, text, part) =>
    checks.push({ what, passed: text.includes(part), found: text.slice(0, 2_000), expected: part })
  check.rejects = async (what, promise) => {
    const outcome = await promise.then(
      (value) => `answered ${value}`,
      () => 'rejected'
    )
    check(what, outcome, 'rejected')
  }
  let error = null
  try {
    await body(check)
  } catch (cause) {
    error = cause.stack
  }
  const failures = checks.filter(({ passed }) => !passed)
  return {
    name,
    passed: error === null && failures.length === 0,
    checks: checks.map(({ what }) => what),
    failures,
    error
  }
}

/** Every worker still open, by the session folder its command names. */
async function workerEnvironments() {
  const read = async (host) => {
    const { stdout: pids } = await run('pgrep', ['-f', host.folder()]).catch(() => ({ stdout: '' }))
    const ids = pids.trim().split('\n').filter(Boolean)
    const shown = await Promise.all(
      ids.map((pid) => run('ps', [...ENVIRONMENT_FLAGS, '-o', 'command=', '-p', pid]))
    )
    return shown.map(({ stdout }) => stdout)
  }
  return (await Promise.all(openHosts.map(read))).flat()
}

/** Where a key may be: sealed, or on its way to its own provider. Nowhere else. */
async function findLeaks() {
  const journals = await Promise.all(openHosts.map((host) => host.rows()))
  const environments = await workerEnvironments()
  const readable = environments.filter((text) => text.includes(`HOME=${home}`))
  const files = (await Promise.all(roots.map(filesIn))).flat()
  const contents = await Promise.all(files.map((file) => readFile(file, 'latin1')))
  const places = [
    ['journal', JSON.stringify(journals)],
    ['log', logs.join('\n')],
    ['worker environment', environments.join('\n')],
    ...contents.map((text, index) => [`file ${files[index].split('/').at(-1)}`, text])
  ]
  const leaks = places.flatMap(([place, text]) =>
    [...canaries, ...tokens].some((secret) => text.includes(secret)) ? [place] : []
  )
  return { leaks, searched: { files: files.length, workers: readable.length } }
}

installStandInSecretStore()
const results = []
try {
  for (const [name, body] of Object.entries(cases)) {
    const result = await runCase(name, body)
    results.push(result)
    console.log(`${result.passed ? 'ok  ' : 'FAIL'} ${name} (${result.checks.length} checks)`)
    for (const { what, found, expected } of result.failures) {
      console.log(`     ${what}: found ${JSON.stringify(found)}, not ${JSON.stringify(expected)}`)
    }
    if (result.error) {
      console.log(result.error)
    }
  }
  const { leaks, searched } = await findLeaks()
  // The same search does find a key where one belongs, in what a provider was sent.
  const sent = JSON.stringify(openProviders.map(({ requests }) => requests))
  const keysSent = canaries.filter((key) => sent.includes(key)).length
  const passed =
    results.every((result) => result.passed) &&
    leaks.length === 0 &&
    keysSent > 0 &&
    tokens.length > 0 &&
    // macOS may hide another process's environment, and then there is nothing to search.
    (searched.workers > 0 || process.platform === 'darwin') &&
    searched.files > 0
  const report = {
    runtime: `Node ${process.versions.node}`,
    platform: process.platform,
    passed,
    keysPlanted: canaries.length,
    keysSentToTheirProvider: keysSent,
    tokensMade: tokens.length,
    secretsFoundIn: leaks,
    searched,
    results
  }
  console.log(
    `${canaries.length} planted keys and ${tokens.length} tokens, found in: ${leaks.join(', ') || 'nothing'}`
  )
  if (options.out) {
    await mkdir(dirname(options.out), { recursive: true })
    await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
  }
  process.exitCode = passed ? 0 : 1
} finally {
  await Promise.all(openHosts.map((host) => host.close()))
  await Promise.all(openProviders.map((provider) => provider.close()))
  await closeProviderTimelineRigs()
  await Promise.all([home, ...roots].map((root) => rm(root, { recursive: true, force: true })))
}
