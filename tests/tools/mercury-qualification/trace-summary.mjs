#!/usr/bin/env node
// Reduces an `fs_usage -w -f filesys,exec` trace of hermes-gateway and the unified Sandbox log to
// the paths it touched outside its disposable roots, the programs it executed, and any denials.
// Usage: node trace-summary.mjs <fs_usage.txt> <sandbox-log.txt> <out.json>
import { readFileSync, writeFileSync, existsSync } from 'node:fs'

const [tracePath, sandboxPath, outPath] = process.argv.slice(2)
const read = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : '')
const trace = read(tracePath)
const sandbox = read(sandboxPath)

const normalize = (p) =>
  p
    .replace(/\/private\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/tmp\/mq-[A-Za-z0-9._-]+/g, '<DISPOSABLE_ROOT>')
    .replace(/\/private\/var\/folders\/[^/]+\/[^/]+/g, '<DARWIN_USER_DIR>')

const paths = new Map()
const execs = new Map()
for (const line of trace.split('\n')) {
  if (!line.includes('hermes-gateway')) {
    continue
  }
  const op = line.trim().split(/\s+/)[1] ?? ''
  for (const m of line.matchAll(/(\/[^\s"]+)/g)) {
    const p = normalize(m[1])
    if (p.startsWith('<DISPOSABLE_ROOT>')) {
      continue
    }
    const key = p.replace(/\/[^/]+\.(sqlite3?|db|wal|shm|json|lock|token)$/, '/*.$1')
    paths.set(key, (paths.get(key) ?? 0) + 1)
  }
  if (/exec/i.test(op)) {
    const target = line.match(/(\/[^\s]+)/)?.[1]
    if (target) {
      execs.set(normalize(target), (execs.get(normalize(target)) ?? 0) + 1)
    }
  }
}

const denials = sandbox
  .split('\n')
  .filter((l) => /deny/i.test(l) && /hermes-gateway/.test(l))
  .map((l) => normalize(l.replace(/^.*?(deny)/i, '$1')).slice(0, 300))

const outside = [...paths.keys()].sort()
const summary = {
  trace_available: trace.length > 0,
  trace_lines: trace ? trace.split('\n').length : 0,
  paths_outside_disposable_roots: outside,
  python_paths_touched: outside.filter((p) => /python|\.hermes\b|hermes-python-host/i.test(p)),
  personal_home_paths_touched: outside.filter((p) => p.startsWith('/Users/')),
  programs_executed: Object.fromEntries(execs),
  sandbox_denials: [...new Set(denials)].slice(0, 200)
}
writeFileSync(outPath, JSON.stringify(summary, null, 2))
console.log(
  JSON.stringify({ ...summary, paths_outside_disposable_roots: `${outside.length} paths` }, null, 2)
)
