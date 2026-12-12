/**
 * Turns the sanitized qualification artifacts into the pass/partial/fail matrix. A row passes only
 * when its evidence shows the requirement was met, so a scenario that ran to completion but showed
 * the opposite behaviour (a denied tool that still ran, an uncapped delegation) is a fail.
 */

const PASS = 'pass'
const NOT_RUN = 'not run'

const byId = (doc, id) => doc?.results?.find((r) => r.id === id) ?? null
const st = (r) => r?.status ?? NOT_RUN
const outcomeText = (r) =>
  r?.evidence?.outcome === undefined ? '—' : JSON.stringify(r.evidence.outcome)

/** Requirement each stock comparison must meet, judged on its outcome rather than on whether it ran. */
export const STOCK_REQUIREMENTS = {
  H08: (o) =>
    o?.depth_capped === true && typeof o?.fanout_children === 'number' && o.fanout_children <= 6,
  H10: (o) => o === 'denied_no_effect'
}

export function stockVerdict(id, result) {
  if (!result) {
    return NOT_RUN
  }
  if (result.status !== PASS) {
    return result.status
  }
  const meets = STOCK_REQUIREMENTS[id]
  return meets && !meets(result.evidence?.outcome) ? 'fail' : PASS
}

export function describeBuild(provenance) {
  if (!provenance) {
    return { status: NOT_RUN, evidence: 'provenance missing' }
  }
  const { build, binary, mercury, toolchain } = provenance
  const cache = build.target_cache_restored
    ? `${build.seconds}s with a restored cargo target cache (not a clean build)`
    : `${build.seconds}s clean build, no cargo cache`
  const upstream =
    mercury.commits_only_in_fork_pin === 0 && mercury.commits_only_in_upstream_main === 0
      ? `upstream main ${mercury.upstream_main.slice(0, 7)} equals the pin`
      : `upstream main ${mercury.upstream_main.slice(0, 7)} is ${mercury.commits_only_in_upstream_main} ahead and ${mercury.commits_only_in_fork_pin} behind the pin (pin is ${mercury.pin_is_ancestor_of_upstream_main ? '' : 'not '}an ancestor)`
  return {
    status: PASS,
    evidence: `rustc ${toolchain.rustc.split(';')[0]}; lock ${build.cargo_lock_sha256.slice(0, 12)}; ${cache}; binary ${binary.sha256.slice(0, 12)}, ${binary.bytes} bytes; ${binary.linked_libraries.length} linked libs; ${upstream}`
  }
}

// M03 approves a terminal command, so its shell must appear among the reported programs
const APPROVED_COMMAND_SHELL = '/bin/bash'
// CoreFoundation reads the passwd home's text-encoding hint regardless of HOME; it carries no Hermes state
const benignDenial = (d) => d.includes('.CFUserTextEncoding')

export function describeRuntime(m13, trace) {
  const pythonTouched = trace?.python_paths_touched?.length ?? null
  const denials = (trace?.sandbox_denials ?? []).filter((d) => !benignDenial(d))
  const benign = (trace?.sandbox_denials ?? []).length - denials.length
  const programs = trace?.programs_executed ?? {}
  const pythonRan = trace?.python_programs_executed ?? []
  const execEvents = trace?.exec_events ?? 0
  const outsidePython = trace?.python_exec_denials_outside_gateway_tree ?? []
  const gaps = []
  if (outsidePython.length) {
    gaps.push(
      `${outsidePython.length} denied Python exec reports came from pids not attributable to the gateway`
    )
  }
  if (!trace?.trace_available) {
    gaps.push('trace unavailable')
  }
  if (execEvents === 0) {
    gaps.push('no sandbox process-exec reports, so the run cannot show which programs started')
  } else if (!programs[APPROVED_COMMAND_SHELL]) {
    gaps.push(`the approved terminal command's ${APPROVED_COMMAND_SHELL} was not reported`)
  }
  const clean = pythonTouched === 0 && pythonRan.length === 0 && denials.length === 0
  const status = m13?.status !== PASS ? st(m13) : !clean ? 'fail' : gaps.length ? 'partial' : PASS
  const ran = Object.entries(programs)
    .map(([p, n]) => `${p} x${n}`)
    .join(', ')
  return {
    status,
    evidence: [
      'sandboxed run',
      `trace ${trace?.trace_available ? 'captured' : 'unavailable'}`,
      `exec events ${execEvents}`,
      `programs executed: ${ran || 'none parsed'}`,
      `python programs executed ${pythonRan.length}`,
      `python paths touched ${pythonTouched ?? '?'}`,
      `sandbox denials ${denials.length} (plus ${benign} CoreFoundation ~/.CFUserTextEncoding read)`,
      `personal home paths ${trace?.personal_home_paths_touched?.length ?? '?'}`,
      ...gaps.map((g) => `gap: ${g}`)
    ].join('; ')
  }
}

const SCENARIOS = [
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

const removedOk = (c) =>
  c.disposable_root_removed ??
  (Array.isArray(c.disposable_roots_removed) && c.disposable_roots_removed.every((r) => r.removed))

export function buildMatrix({ mercury, stock, scale, trace, provenance, upstream, cleanups = [] }) {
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

  const build = describeBuild(provenance)
  row(
    'Build',
    'Pinned fork builds with --locked on an Apple Silicon macOS runner; provenance recorded',
    build.status,
    build.evidence
  )
  const runtime = describeRuntime(byId(mercury, 'M13'), trace)
  row(
    'Runtime',
    'No Python, Python host, personal Hermes home or desktop; loopback only',
    runtime.status,
    runtime.evidence
  )

  for (const [id, area, req, hid] of SCENARIOS) {
    const r = byId(mercury, id)
    const h = hid ? byId(stock, hid) : null
    const failures = r?.evidence?.failures?.length
      ? ` failures: ${r.evidence.failures.join('; ')}`
      : ''
    row(
      area,
      `${id} ${req}`,
      st(r),
      `${outcomeText(r)}${failures}${r?.notes ? ` notes: ${r.notes}` : ''}`.slice(0, 600),
      hid ? stockVerdict(hid, h) : '—',
      hid ? outcomeText(h) : '—'
    )
  }

  const lazy = scale?.modes?.lazy_per_profile_owners
  const shared = scale?.modes?.shared_host_active
  const sharedAll = scale?.modes?.shared_host_all
  row(
    'Scale',
    'Avatar + 5 active bots + 20 dormant: lazy per-profile owners',
    lazy && !lazy.error ? PASS : lazy?.error ? 'fail' : NOT_RUN,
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
        : NOT_RUN,
    shared && !shared.error
      ? `6 profiles in 1 process: ready ${shared.host_ready_ms} ms, idle RSS max ${shared.idle?.rss_mib_max} MiB; 26 profiles: ${sharedAll?.error ? 'error' : `ready ${sharedAll?.host_ready_ms} ms, idle RSS max ${sharedAll?.idle?.rss_mib_max} MiB`}; memory leak to sibling: ${sharedIso?.other_profile_sees_fact}; cross-profile ticket: ${sharedIso?.cross_profile_redemption}; provider credential shared by every mounted profile`
      : String(shared?.error ?? '').slice(0, 300)
  )
  for (const u of upstream ?? []) {
    row(
      'Upstream suites',
      `cargo test --test ${u.suite}`,
      u.exit === 0 ? PASS : 'fail',
      `${u.summary} (${u.seconds}s)`
    )
  }
  row(
    'Live provider',
    'Direct Anthropic test',
    NOT_RUN,
    'Not authorized for this qualification; fake providers only'
  )
  const present = cleanups.filter(([, c]) => c)
  row(
    'Cleanup',
    'Disposable profiles deleted after export',
    present.length ? (present.every(([, c]) => removedOk(c)) ? PASS : 'fail') : NOT_RUN,
    cleanups.map(([k, c]) => `${k}: ${c ? removedOk(c) : 'n/a'}`).join('; ')
  )

  const counts = rows.reduce((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {})
  return { rows, counts }
}

export function renderMatrix({ rows, counts }) {
  const cell = (v) => String(v).replace(/\|/g, '\\|').replace(/\n/g, ' ')
  return [
    '# Mercury M01 executed evidence',
    '',
    `Generated from CI artifacts. Counts: ${Object.entries(counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(
        ', '
      )}. The stock column is judged on the stock outcome against the same requirement, so a stock run that completed but let a denied tool run is a fail.`,
    '',
    '| Area | Requirement | Mercury | Evidence | Stock Hermes verdict | Stock outcome |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${r.area} | ${r.requirement} | ${r.status} | ${cell(r.evidence)} | ${r.stock} | ${cell(r.stock_outcome)} |`
    ),
    ''
  ].join('\n')
}
