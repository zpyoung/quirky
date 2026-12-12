#!/usr/bin/env node
// Builds the executed-evidence matrix from the downloaded qualification artifacts.
// Usage: node report.mjs <artifacts-dir> <out-dir>
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const [inDir, outDir] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })

function find(name) {
  const stack = [inDir]
  while (stack.length) {
    const dir = stack.pop()
    for (const e of readdirSync(dir)) {
      const p = join(dir, e)
      if (statSync(p).isDirectory()) {
        stack.push(p)
      } else if (p.endsWith(name)) {
        return p
      }
    }
  }
  return null
}
const load = (name) => {
  const p = find(name)
  if (!p) {
    return null
  }
  const text = readFileSync(p, 'utf8')
  return name.endsWith('.jsonl')
    ? text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : JSON.parse(text)
}

const mercury = load('mercury/results.json')
const stock = load('stock-hermes/results.json')
const scale = load('scale/results.json')
const trace = load('runtime/trace-summary.json')
const provenance = load('runtime/provenance.json') ?? load('provenance.json')
const upstream = load('summary.jsonl')
const cleanups = ['mercury/cleanup.json', 'scale/cleanup.json', 'stock-hermes/cleanup.json'].map(
  (n) => [n.split('/')[0], load(n)]
)

const byId = (doc, id) => doc?.results?.find((r) => r.id === id) ?? null
const st = (r) => r?.status ?? 'not run'

const rows = []
const row = (area, requirement, status, evidence, stockStatus = '—', stockOutcome = '—') =>
  rows.push({
    area,
    requirement,
    status,
    evidence,
    stock: stockStatus,
    stock_outcome: stockOutcome
  })
const outcome = (r) =>
  r?.evidence?.outcome === undefined ? '—' : JSON.stringify(r.evidence.outcome)

row(
  'Build',
  'Pinned fork builds with --locked on clean Apple Silicon macOS; provenance recorded',
  provenance ? 'pass' : 'not run',
  provenance
    ? `rustc ${provenance.toolchain.rustc.split(';')[0]}; lock ${provenance.build.cargo_lock_sha256.slice(0, 12)}; ${provenance.build.seconds}s; ${provenance.binary.bytes} bytes; ${provenance.binary.linked_libraries.length} linked libs; fork pin == upstream main: ${provenance.mercury.commits_only_in_fork_pin === 0 && provenance.mercury.commits_only_in_upstream_main === 0}`
    : 'provenance missing'
)
const m13 = byId(mercury, 'M13')
const pythonTouched = trace?.python_paths_touched?.length ?? null
// CoreFoundation reads the passwd home's text-encoding hint regardless of HOME; it carries no Hermes state
const benignDenial = (d) => d.includes('.CFUserTextEncoding')
const denials = (trace?.sandbox_denials ?? []).filter((d) => !benignDenial(d))
const runtimeStatus =
  m13?.status === 'pass' && trace?.trace_available && pythonTouched === 0 && denials.length === 0
    ? 'pass'
    : m13?.status === 'pass'
      ? 'partial'
      : st(m13)
row(
  'Runtime',
  'No Python, Python host, personal Hermes home or desktop; loopback only',
  runtimeStatus,
  `sandboxed run; trace ${trace?.trace_available ? 'captured' : 'unavailable'}; python paths touched ${pythonTouched ?? '?'}; sandbox denials ${denials.length} (plus ${(trace?.sandbox_denials ?? []).length - denials.length} CoreFoundation ~/.CFUserTextEncoding read); personal home paths ${trace?.personal_home_paths_touched?.length ?? '?'}`
)
const ids = [
  [
    'M01',
    'Protocol',
    'Port 0 startup, gateway.ready, runtime.describe, rpc.discover captured',
    null
  ],
  ['M02', 'Protocol', 'Unsupported creation parameters and upstream-only methods recorded', null],
  [
    'M03',
    'Lifecycle',
    'create, attach, stream, approve, deny, cancel, interrupt, reconnect, retry',
    'H03'
  ],
  ['M04', 'Authority', 'Unauthorized mutation rejected with no state change', null],
  ['M05', 'Memory', 'Persistent recall and resumed session across restart', 'H05'],
  ['M06', 'Memory', 'Two bots keep isolated memories', null],
  ['M07', 'Skills', 'Reviewed skill revision', 'H07'],
  ['M08', 'Delegation', 'Bounded delegation', 'H08'],
  ['M09', 'MCP', 'Quirky MCP pipeline proposal', 'H09'],
  ['M10', 'Policy', 'Tool denial', 'H10'],
  ['M11', 'Scheduling', 'Scheduled wake, idempotent trigger', 'H11'],
  ['M12', 'Recovery', 'Crash mid-turn: no replay, unknown held until resolved', null],
  ['M13', 'Runtime', 'Idle process tree, open files and sockets', null]
]
for (const [id, area, req, hid] of ids) {
  const r = byId(mercury, id)
  const h = hid ? byId(stock, hid) : null
  const failures = r?.evidence?.failures?.length
    ? ` failures: ${r.evidence.failures.join('; ')}`
    : ''
  row(
    area,
    `${id} ${req}`,
    st(r),
    `${outcome(r)}${failures}${r?.notes ? ` notes: ${r.notes}` : ''}`.slice(0, 600),
    hid ? st(h) : '—',
    hid ? outcome(h) : '—'
  )
}
const lazy = scale?.modes?.lazy_per_profile_owners
const shared = scale?.modes?.shared_host_active
const sharedAll = scale?.modes?.shared_host_all
row(
  'Scale',
  'Avatar + 5 active bots + 20 dormant: lazy per-profile owners',
  lazy && !lazy.error ? 'pass' : lazy?.error ? 'fail' : 'not run',
  lazy
    ? `cold start median ${lazy.cold_start_ms_median} ms; first delta median ${lazy.first_delta_ms_median} ms; idle RSS max ${lazy.idle?.rss_mib_max} MiB over ${lazy.processes_running} processes; idle CPU ${lazy.idle?.cpu_percent_of_one_core}% of a core; lazy wake ${lazy.lazy_wake_to_first_reply_ms} ms`
    : ''
)
const sharedIso = shared?.isolation
row(
  'Scale',
  'Shared gateway host as an isolation mode',
  shared?.error
    ? 'fail'
    : sharedIso?.checked
      ? sharedIso.other_profile_sees_fact === false
        ? 'partial'
        : 'fail'
      : 'not run',
  shared && !shared.error
    ? `6 profiles in 1 process: ready ${shared.host_ready_ms} ms, idle RSS max ${shared.idle?.rss_mib_max} MiB; 26 profiles: ${sharedAll?.error ? 'error' : `ready ${sharedAll?.host_ready_ms} ms, idle RSS max ${sharedAll?.idle?.rss_mib_max} MiB`}; memory leak to sibling: ${sharedIso?.other_profile_sees_fact}; cross-profile ticket: ${sharedIso?.cross_profile_redemption}; provider credential shared by every mounted profile`
    : String(shared?.error ?? '').slice(0, 300)
)
for (const u of upstream ?? []) {
  row(
    'Upstream suites',
    `cargo test --test ${u.suite}`,
    u.exit === 0 ? 'pass' : 'fail',
    `${u.summary} (${u.seconds}s)`
  )
}
row(
  'Live provider',
  'Direct Anthropic test',
  'not run',
  'Not authorized for this qualification; fake providers only'
)
const removedOk = (c) =>
  c.disposable_root_removed ??
  (Array.isArray(c.disposable_roots_removed) && c.disposable_roots_removed.every((r) => r.removed))
const cleaned = cleanups.filter(([, c]) => c).every(([, c]) => removedOk(c))
row(
  'Cleanup',
  'Disposable profiles deleted after export',
  cleanups.some(([, c]) => c) ? (cleaned ? 'pass' : 'fail') : 'not run',
  cleanups.map(([k, c]) => `${k}: ${c ? removedOk(c) : 'n/a'}`).join('; ')
)

const counts = rows.reduce((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {})
const md = [
  '# Mercury M01 executed evidence',
  '',
  `Generated from CI artifacts. Counts: ${Object.entries(counts)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}.`,
  '',
  '| Area | Requirement | Mercury | Evidence | Stock Hermes, same checks | Stock outcome |',
  '| --- | --- | --- | --- | --- | --- |',
  ...rows.map(
    (r) =>
      `| ${r.area} | ${r.requirement} | ${r.status} | ${String(r.evidence).replace(/\|/g, '\\|').replace(/\n/g, ' ')} | ${r.stock} | ${String(r.stock_outcome).replace(/\|/g, '\\|')} |`
  ),
  ''
]
writeFileSync(join(outDir, 'matrix.md'), md.join('\n'))
writeFileSync(
  join(outDir, 'summary.json'),
  JSON.stringify(
    { counts, rows, provenance, scale, stock_results: stock?.results ?? null },
    null,
    2
  )
)
console.log(md.join('\n'))
