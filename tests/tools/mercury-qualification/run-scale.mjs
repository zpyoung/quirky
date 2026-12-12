#!/usr/bin/env node
// Measures Avatar + five active Bots + twenty dormant profiles in two layouts: lazy per-profile
// owners (one process each, dormant profiles not running) and one shared `gateway host` listener.
// Usage: node run-scale.mjs --binary <hermes-gateway> --out <dir>
import { mkdirSync, writeFileSync, copyFileSync, chmodSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  createDisposableRoot,
  removeDisposableRoot,
  writeSandboxProfile,
  startGateway,
  gatewayEnv,
  sampleIdle,
  processTree,
  duBytes,
  round
} from './gateway-process.mjs'
import { FakeProvider } from './fake-services.mjs'
import { GatewayClient, mintPrivateTicket } from './gateway-client.mjs'
import {
  makeProfile,
  launchOwner,
  nativeSocket,
  createSession,
  runTurn
} from './mercury-profiles.mjs'
import { sanitize, sanitizeResults, IdLabels, assertPublishable } from './sanitize.mjs'

const { values: opts } = parseArgs({
  options: {
    binary: { type: 'string' },
    out: { type: 'string' },
    'idle-seconds': { type: 'string', default: '30' }
  }
})
const out = join(opts.out, 'scale')
mkdirSync(out, { recursive: true })
const idleMs = Number(opts['idle-seconds']) * 1000
const ids = new IdLabels()

const root = createDisposableRoot('scale')
const binary = join(root, 'bin', 'hermes-gateway')
mkdirSync(join(root, 'bin'), { recursive: true })
copyFileSync(opts.binary, binary)
chmodSync(binary, 0o755)
const workspace = join(root, 'workspace')
mkdirSync(workspace, { recursive: true })
const provider = await new FakeProvider().listen()
const ctx = { root, binary, provider, sandboxProfile: writeSandboxProfile(root), secrets: [] }

const active = ['avatar', 'bot-1', 'bot-2', 'bot-3', 'bot-4', 'bot-5']
const dormant = Array.from({ length: 20 }, (_, i) => `dormant-${String(i + 1).padStart(2, '0')}`)
const dirs = Object.fromEntries([...active, ...dormant].map((n) => [n, makeProfile(root, n)]))
const results = {
  provider: 'deterministic fake (zero inference latency)',
  idle_seconds: idleMs / 1000,
  modes: {}
}

const median = (xs) => {
  const s = xs.filter((x) => x !== null).sort((a, b) => a - b)
  return s.length ? round(s[Math.floor(s.length / 2)]) : null
}

async function firstResponse(client, label) {
  const connectStart = performance.now()
  const s = await createSession(client, workspace, `first ${label}`)
  const createMs = performance.now() - connectStart
  const before = provider.requests.length
  const r = await runTurn(client, s.session_id, `[[mq:hello reply=HELLO-${label}]] hi`)
  const req = provider.requests.slice(before).find((x) => x.scenario === 'hello')
  return {
    session_create_ms: round(createMs),
    submit_to_provider_ms: req ? round(req.arrivedAt - r.submittedAt) : null,
    submit_to_first_delta_ms: round(r.submitToFirstDeltaMs),
    submit_to_complete_ms: round(r.submitToCompleteMs),
    ok: r.text === `HELLO-${label}`
  }
}

const progress = (stage) => {
  console.log(`[scale] ${new Date().toISOString()} ${stage}`)
  writeFileSync(
    join(out, 'partial.json'),
    JSON.stringify(sanitizeResults({ stage, ...results }, ids), null, 2)
  )
}

progress('seeding dormant profiles')
const dormantSeed = []
for (const name of dormant) {
  const h = await launchOwner(ctx, dirs[name], { label: name })
  const c = await nativeSocket(h)
  const fr = await firstResponse(c, name)
  c.close()
  await h.stop()
  dormantSeed.push({ name, cold_start_ms: round(h.readyMs), ...fr })
}

progress('lazy per-profile owners')
{
  const handles = []
  const perProfile = {}
  const t0 = performance.now()
  for (const name of active) {
    const h = await launchOwner(ctx, dirs[name], { label: name })
    handles.push(h)
    perProfile[name] = { cold_start_ms: round(h.readyMs) }
  }
  const allReadyMs = performance.now() - t0
  for (const h of handles) {
    const c = await nativeSocket(h)
    Object.assign(perProfile[h.label], await firstResponse(c, h.label))
    c.close()
  }
  await new Promise((r) => setTimeout(r, 2000))
  const idle = await sampleIdle(
    handles.map((h) => h.child.pid),
    idleMs
  )
  const perProcessRss = handles.map(
    (h) => processTree(h.child.pid).reduce((a, p) => a + p.rssKb, 0) / 1024
  )
  const lazyStart = performance.now()
  const wake = await launchOwner(ctx, dirs['dormant-01'], { label: 'dormant-01' })
  const wc = await nativeSocket(wake)
  const wakeFirst = await firstResponse(wc, 'dormant-01-wake')
  const lazyWakeMs = performance.now() - lazyStart
  wc.close()
  await wake.stop()
  for (const h of handles) {
    await h.stop()
  }
  results.modes.lazy_per_profile_owners = {
    processes_running: handles.length,
    dormant_profiles_running: 0,
    all_active_ready_sequential_ms: round(allReadyMs),
    cold_start_ms_median: median(Object.values(perProfile).map((p) => p.cold_start_ms)),
    first_delta_ms_median: median(Object.values(perProfile).map((p) => p.submit_to_first_delta_ms)),
    idle,
    rss_mib_per_process: perProcessRss.map(round),
    lazy_wake_to_first_reply_ms: round(lazyWakeMs),
    lazy_wake_first: wakeFirst,
    per_profile: perProfile
  }
}

async function hostMode(names, label) {
  const env = gatewayEnv(root, {
    HERMES_HOME: join(root, 'hermes-home'),
    HERMES_RUST_BASE_URL: provider.baseUrl,
    HERMES_RUST_MODEL: 'mq-fixture',
    HERMES_RUST_API_KEY: `mq-key-host-${label}`,
    NO_PROXY: '127.0.0.1,localhost'
  })
  const args = [
    'gateway',
    'host',
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    ...names.flatMap((n) => ['--profile', dirs[n]])
  ]
  const h = await startGateway({
    binary,
    args,
    env,
    sandboxProfile: ctx.sandboxProfile,
    expectLines: 1,
    timeoutMs: 120_000,
    logPath: join(root, 'logs', `host-${label}.log`)
  })
  const records = Array.isArray(h.startup) ? h.startup : [h.startup]
  const startupShape = sanitize(records[0], ids)
  const byHome = new Map()
  for (const r of records.flatMap((x) => (Array.isArray(x.profiles) ? x.profiles : [x]))) {
    if (r.home) {
      byHome.set(r.home, r)
    }
  }
  const perProfile = {}
  const sockets = {}
  for (const name of names.slice(0, 6)) {
    const rec = byHome.get(dirs[name])
    if (!rec?.api_base_url) {
      perProfile[name] = { error: 'no startup record', record: sanitize(rec ?? null, ids) }
      continue
    }
    const { ticket } = await mintPrivateTicket(dirs[name])
    const wsUrl =
      rec.api_base_url.replace(/^http/, 'ws').replace(/\/$/, '') +
      (rec.api_base_url.replace(/\/$/, '').endsWith('/api') ? '/ws' : '/api/ws')
    const c = await GatewayClient.open(wsUrl, ticket)
    sockets[name] = { c, rec, wsUrl }
    perProfile[name] = await firstResponse(c, `${label}-${name}`)
  }
  progress(`host ${label}: isolation`)
  const isolation = await hostIsolation(sockets)
  for (const { c } of Object.values(sockets)) {
    c.close()
  }
  await new Promise((r) => setTimeout(r, 2000))
  const idle = await sampleIdle([h.child.pid], idleMs)
  await h.stop()
  return {
    profiles_mounted: names.length,
    processes_running: 1,
    host_ready_ms: round(h.readyMs),
    startup_record_shape: startupShape,
    first_delta_ms_median: median(
      Object.values(perProfile).map((p) => p.submit_to_first_delta_ms ?? null)
    ),
    idle,
    isolation,
    per_profile: perProfile
  }
}

async function hostIsolation(sockets) {
  const names = Object.keys(sockets)
  if (names.length < 2) {
    return { checked: false }
  }
  const [a, b] = names
  const factId = `host-${a}-fact`
  provider.registerFact(factId, `MQ-FACT-HOST-${randomUUID().slice(0, 8)}`)
  const sa = await createSession(sockets[a].c, workspace, 'host memory')
  const stored = await runTurn(
    sockets[a].c,
    sa.session_id,
    `[[mq:remember fact=${factId}]] remember`
  )
  const sb = await createSession(sockets[b].c, workspace, 'host recall')
  const recallB = await runTurn(sockets[b].c, sb.session_id, '[[mq:recall]] recall')
  const sa2 = await createSession(sockets[a].c, workspace, 'host recall own')
  const recallA = await runTurn(sockets[a].c, sa2.session_id, '[[mq:recall]] recall')
  let crossTicket = 'not attempted'
  try {
    const { ticket } = await mintPrivateTicket(dirs[a])
    const crossed = await GatewayClient.open(sockets[b].wsUrl, ticket).then(
      (c) => (c.close(), 'accepted'),
      (e) => `refused: ${String(e.message).slice(0, 80)}`
    )
    crossTicket = crossed
  } catch (e) {
    crossTicket = `error: ${e.message}`
  }
  return {
    checked: true,
    stored: stored.text,
    other_profile_sees_fact: recallB.text?.includes(factId) ?? null,
    own_profile_sees_fact: recallA.text?.includes(factId) ?? null,
    cross_profile_redemption: crossTicket,
    provider_key_shared_by_all_profiles: true
  }
}

try {
  progress('shared host, 6 profiles')
  results.modes.shared_host_active = await hostMode(active, 'active')
} catch (e) {
  results.modes.shared_host_active = { error: String(e.stack ?? e).slice(0, 1500) }
}
try {
  progress('shared host, 26 profiles')
  results.modes.shared_host_all = await hostMode([...active, ...dormant], 'all')
} catch (e) {
  results.modes.shared_host_all = { error: String(e.stack ?? e).slice(0, 1500) }
}

results.disk = {
  binary_bytes: duBytes(binary),
  active_profile_bytes_median: median(active.map((n) => duBytes(dirs[n]))),
  dormant_profile_bytes_median: median(dormant.map((n) => duBytes(dirs[n]))),
  all_profiles_bytes: duBytes(join(root, 'profiles'))
}
results.dormant_seed = {
  cold_start_ms_median: median(dormantSeed.map((d) => d.cold_start_ms)),
  first_delta_ms_median: median(dormantSeed.map((d) => d.submit_to_first_delta_ms))
}

await provider.close()
const text = JSON.stringify(sanitizeResults(results, ids), null, 2)
const problems = assertPublishable(text, ctx.secrets)
writeFileSync(join(out, 'results.json'), text)
removeDisposableRoot(root)
writeFileSync(
  join(out, 'cleanup.json'),
  JSON.stringify({ disposable_root_removed: !existsSync(root) }, null, 2)
)
console.log(text)
if (problems.length) {
  console.error('sanitization check failed:', problems)
  process.exitCode = 2
}

// open keep-alive sockets from finished gateways would otherwise hold the event loop past completion
process.exit(process.exitCode ?? 0)
