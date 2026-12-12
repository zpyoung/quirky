/**
 * Reduces an `fs_usage -w hermes-gateway` trace and the unified Sandbox log to what the
 * qualification claims rest on: paths the gateway touched outside its disposable roots, programs
 * started anywhere in its sandboxed process tree, and sandbox denials. Every string it returns is
 * sanitized for publication.
 *
 * Programs come only from Seatbelt `process-exec` reports attributed to the gateway: from a
 * hermes-gateway process or a pid the gateway profile reported an allowed exec for. Other reports
 * are counted, and denied Python execs among them are kept verbatim, but never credited to it. fs_usage names an
 * exec event after the new image, so a process filter on hermes-gateway never sees its children
 * start; a `stat64` of /bin/bash in that trace is a lookup, not an exec.
 */
const PROCESS = 'hermes-gateway'
const SAMPLE = 20
const PYTHON_PROGRAM = /(^|\/)(python[\d.]*|pip[\d.]*|uv|hermes-python-host)$/i
const SANDBOX_REPORT = /([\w.+-]+)\((\d+)\)\s+(allow|deny)(?:\(\d+\))?\s+(\S+)\s+(.*)$/

export function normalizeTracePath(p) {
  return p
    .replace(/\/private\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/private\/var\/folders\/[^/]+\/[^/]+/g, '<DARWIN_USER_DIR>')
}

/** Parses one Sandbox log line such as `bash(4321) allow process-exec* /bin/ls`, or returns null. */
export function parseSandboxReport(line) {
  const m = line.match(SANDBOX_REPORT)
  if (!m) {
    return null
  }
  const [, process, pid, decision, operation, target] = m
  return {
    process,
    pid: Number(pid),
    decision,
    operation,
    target: normalizeTracePath(target.trim()),
    report: normalizeTracePath(m[0]).slice(0, 300)
  }
}

export function summarizeTrace(trace, sandbox) {
  const paths = new Map()
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const line of trace.split('\n')) {
    if (!line.includes(PROCESS)) {
      continue
    }
    for (const m of line.matchAll(/(\/[^\s"]+)/g)) {
      const p = normalizeTracePath(m[1])
      if (p.startsWith('<DISPOSABLE_ROOT>')) {
        continue
      }
      bump(paths, p.replace(/\/[^/]+\.(sqlite3?|db|wal|shm|json|lock|token)$/, '/*.$1'))
    }
  }

  const sandboxLines = sandbox.split('\n').filter((l) => l.trim())
  const reports = sandboxLines.map(parseSandboxReport).filter(Boolean)
  const isExec = (r) => r.operation.startsWith('process-exec')
  // only the gateway profile reports allowed execs, so those pids ran under it
  const lineage = new Set(
    reports.filter((r) => r.decision === 'allow' && isExec(r)).map((r) => r.pid)
  )
  const attributed = (r) => r.process === PROCESS || lineage.has(r.pid)
  const executed = new Map()
  const execReports = []
  const denials = []
  const unattributedPythonDenials = []
  let unattributed = 0
  for (const r of reports) {
    if (!attributed(r)) {
      unattributed += 1
      if (r.decision === 'deny' && isExec(r) && PYTHON_PROGRAM.test(r.target)) {
        unattributedPythonDenials.push(r.report.replace(/\((\d+)\)/, '(<PID>)'))
      }
      continue
    }
    if (r.decision === 'deny') {
      denials.push(r.report.slice(r.report.indexOf('deny')))
    }
    if (!isExec(r)) {
      continue
    }
    if (execReports.length < SAMPLE) {
      execReports.push(r.report.replace(/\((\d+)\)/, '(<PID>)'))
    }
    if (r.decision === 'allow') {
      bump(executed, r.target)
    }
  }

  const outside = [...paths.keys()].sort()
  const programs = Object.fromEntries([...executed].sort())
  return {
    trace_available: trace.length > 0,
    trace_lines: trace ? trace.split('\n').length : 0,
    paths_outside_disposable_roots: outside,
    python_paths_touched: outside.filter((p) => /python|\.hermes\b|hermes-python-host/i.test(p)),
    personal_home_paths_touched: outside.filter((p) => p.startsWith('/Users/')),
    exec_events: [...executed.values()].reduce((a, n) => a + n, 0),
    programs_executed: programs,
    python_programs_executed: Object.keys(programs).filter((p) => PYTHON_PROGRAM.test(p)),
    exec_reports_sample: execReports,
    sandbox_reports_outside_gateway_tree: unattributed,
    python_exec_denials_outside_gateway_tree: [...new Set(unattributedPythonDenials)].slice(
      0,
      SAMPLE
    ),
    sandbox_lines_unparsed: sandboxLines.length - reports.length,
    exec_reporting_processes: [
      ...new Set(reports.filter((r) => attributed(r) && isExec(r)).map((r) => r.process))
    ].sort(),
    sandbox_denials: [...new Set(denials)].slice(0, 200)
  }
}
