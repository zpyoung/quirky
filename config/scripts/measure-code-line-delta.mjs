#!/usr/bin/env node

/**
 * Net TypeScript/JavaScript code lines between two commits, split into source and test.
 * Comments and blank lines are not counted, so deleting them never reads as a saving, and a
 * moved file nets to zero. Generated files are reported on their own.
 *
 * Usage: node config/scripts/measure-code-line-delta.mjs <base> [<head>]
 */

import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import { isTestPath } from '../../.github/scripts/pr-test-loc-table.mjs'

const CODE_FILE = /\.[cm]?[jt]sx?$/
const GENERATED_FILE = /\.generated\.[cm]?[jt]sx?$/
const TEST_SUPPORT_FILE = /(?:\.test-fixture|\.test-support|-test-setup)\.[cm]?[jt]sx?$/

/** Lines holding at least one token that is not a comment. */
export function countCodeLines(path, text) {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, kind)
  const lines = new Set()
  const visit = (node) => {
    const children = node.getChildren(source)
    if (children.length > 0) {
      children.forEach(visit)
      return
    }
    const start = node.getStart(source)
    if (node.end <= start || node.kind === ts.SyntaxKind.EndOfFileToken) {
      return
    }
    const first = source.getLineAndCharacterOfPosition(start).line
    const last = source.getLineAndCharacterOfPosition(node.end).line
    for (let line = first; line <= last; line += 1) {
      lines.add(line)
    }
  }
  visit(source)
  return lines.size
}

export function lineBucket(path) {
  if (GENERATED_FILE.test(path)) {
    return 'generated'
  }
  return isTestPath(path) || TEST_SUPPORT_FILE.test(path) ? 'test' : 'source'
}

function git(args, input) {
  return execFileSync('git', args, { input, maxBuffer: 2 * 1024 * 1024 * 1024 })
}

/** Every named blob's text, in order, from one git process. */
function readBlobs(names) {
  if (names.length === 0) {
    return []
  }
  const output = git(['cat-file', '--batch'], `${names.join('\n')}\n`)
  let offset = 0
  return names.map((name) => {
    const headerEnd = output.indexOf(10, offset)
    const size = Number(output.toString('utf8', offset, headerEnd).split(' ')[2])
    if (!Number.isInteger(size)) {
      throw new Error(`git has no blob ${name}`)
    }
    const text = output.toString('utf8', headerEnd + 1, headerEnd + 1 + size)
    offset = headerEnd + size + 2
    return text
  })
}

export function measureDelta(base, head) {
  const totals = {
    source: { before: 0, after: 0 },
    test: { before: 0, after: 0 },
    generated: { before: 0, after: 0 }
  }
  const fields = git(['diff', '--name-status', '--no-renames', '-z', base, head])
    .toString('utf8')
    .split('\0')
  const sides = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [status, path] = [fields[index], fields[index + 1]]
    if (!CODE_FILE.test(path)) {
      continue
    }
    if (status !== 'A') {
      sides.push({ path, ref: base, side: 'before' })
    }
    if (status !== 'D') {
      sides.push({ path, ref: head, side: 'after' })
    }
  }
  const texts = readBlobs(sides.map(({ ref, path }) => `${ref}:${path}`))
  sides.forEach(({ path, side }, index) => {
    totals[lineBucket(path)][side] += countCodeLines(path, texts[index])
  })
  return totals
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head = 'HEAD'] = process.argv.slice(2)
  if (!base) {
    console.error('Usage: measure-code-line-delta.mjs <base> [<head>]')
    process.exit(2)
  }
  for (const [name, { before, after }] of Object.entries(measureDelta(base, head))) {
    const net = after - before
    console.log(`${name}: ${net > 0 ? '+' : ''}${net} (${before} -> ${after} in changed files)`)
  }
}
