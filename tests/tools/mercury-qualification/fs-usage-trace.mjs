/**
 * Reduces an `fs_usage -w` trace of hermes-gateway and the unified Sandbox log to what the
 * qualification claims rest on: paths touched outside the disposable roots, programs the gateway
 * started (from `execve` and `posix_spawn` events, not from path lookups), and sandbox denials.
 * Every string it returns is sanitized for publication.
 */
const PROCESS = 'hermes-gateway'
const EXEC_CALLS = /^(execve|posix_spawn|__mac_execve|mac_execve|exec)$/
const EXEC_LINE_SAMPLE = 20
const PYTHON_PROGRAM = /(^|\/)(python[\d.]*|pip[\d.]*|uv|hermes-python-host)$/i

export function normalizeTracePath(p) {
  return p
    .replace(/\/private\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/private\/var\/folders\/[^/]+\/[^/]+/g, '<DARWIN_USER_DIR>')
}

function sanitizeTraceLine(line) {
  return normalizeTracePath(line.trim())
    .replace(/^\d{2}:\d{2}:\d{2}(\.\d+)?/, '<TIME>')
    .replace(new RegExp(`(${PROCESS})\\.\\d+\\s*$`), '$1.<TID>')
}

/**
 * Parses one fs_usage line as an exec or spawn event. Returns null for every other call, so a
 * `stat64` or `open` of a program path never counts as running it.
 */
export function parseExecEvent(line) {
  const tokens = line.trim().split(/\s+/)
  const call = tokens[1] ?? ''
  if (!EXEC_CALLS.test(call)) {
    return null
  }
  const rest = line.slice(line.indexOf(call) + call.length)
  const errno = rest.match(/^\s*\[\s*(\d+)\s*\]/)?.[1]
  const program = rest.match(/(\/[^\s"]+)/)?.[1] ?? null
  return {
    call,
    program: program && normalizeTracePath(program),
    errno: errno === undefined ? null : Number(errno)
  }
}

export function summarizeTrace(trace, sandbox) {
  const paths = new Map()
  const executed = new Map()
  const failed = new Map()
  const execLines = []
  const bashLines = []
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
    if (/exec|spawn/i.test(line) && execLines.length < EXEC_LINE_SAMPLE) {
      execLines.push(sanitizeTraceLine(line))
    }
    if (line.includes('/bin/bash') && bashLines.length < EXEC_LINE_SAMPLE) {
      bashLines.push(sanitizeTraceLine(line))
    }
    const exec = parseExecEvent(line)
    if (!exec) {
      continue
    }
    const program = exec.program ?? '<no path>'
    bump(exec.errno === null ? executed : failed, program)
  }

  const denials = sandbox
    .split('\n')
    .filter((l) => /deny/i.test(l) && l.includes(PROCESS))
    .map((l) => normalizeTracePath(l.replace(/^.*?(deny)/i, '$1')).slice(0, 300))

  const outside = [...paths.keys()].sort()
  const programs = Object.fromEntries([...executed].sort())
  return {
    trace_available: trace.length > 0,
    trace_lines: trace ? trace.split('\n').length : 0,
    paths_outside_disposable_roots: outside,
    python_paths_touched: outside.filter((p) => /python|\.hermes\b|hermes-python-host/i.test(p)),
    personal_home_paths_touched: outside.filter((p) => p.startsWith('/Users/')),
    exec_events: [...executed.values(), ...failed.values()].reduce((a, n) => a + n, 0),
    programs_executed: programs,
    python_programs_executed: Object.keys(programs).filter((p) => PYTHON_PROGRAM.test(p)),
    exec_attempts_failed: Object.fromEntries([...failed].sort()),
    exec_lines_sample: execLines,
    diagnostic_bin_bash_lines: bashLines,
    sandbox_denials: [...new Set(denials)].slice(0, 200)
  }
}
