#!/usr/bin/env node
// Builds the executed-evidence matrix from the downloaded qualification artifacts.
// Usage: node report.mjs <artifacts-dir> <out-dir>
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { buildMatrix, renderMatrix } from './evidence-matrix.mjs'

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

const matrix = buildMatrix({ mercury, stock, scale, trace, provenance, upstream, cleanups })
const md = renderMatrix(matrix)
writeFileSync(join(outDir, 'matrix.md'), md)
writeFileSync(
  join(outDir, 'summary.json'),
  JSON.stringify({ ...matrix, provenance, scale, stock_results: stock?.results ?? null }, null, 2)
)
console.log(md)
