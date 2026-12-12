#!/usr/bin/env node
// Usage: node trace-summary.mjs <fs_usage.txt> <sandbox-log.txt> <out.json>
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { summarizeTrace } from './fs-usage-trace.mjs'

const [tracePath, sandboxPath, outPath] = process.argv.slice(2)
const read = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : '')
const summary = summarizeTrace(read(tracePath), read(sandboxPath))
writeFileSync(outPath, JSON.stringify(summary, null, 2))
console.log(
  JSON.stringify(
    {
      ...summary,
      paths_outside_disposable_roots: `${summary.paths_outside_disposable_roots.length} paths`
    },
    null,
    2
  )
)
