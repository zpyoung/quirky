/**
 * Writes the local-source coverage inventory for a built module graph and fails when the coverage
 * gate does. Run with: pnpm exec tsx config/scripts/local-modules-inventory.ts --graph <graph.json>
 * --out <dir> [--previous <inventory.json>] [--exceptions <file>]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  buildCoverageInventory,
  collectCoverageSources,
  CoverageExceptionsFileSchema,
  evaluateCoverageGate,
  type CoverageFinding,
  type CoverageInventory
} from '../../src/main/local-modules/coverage-inventory'
import { LocalModuleGraphSchema } from '../../src/shared/local-modules/artifacts'

const root = resolve(import.meta.dirname, '../..')
const DEFAULT_EXCEPTIONS = join(root, 'config/local-modules-coverage-exceptions.json')

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function trackedFiles(): string[] {
  const listing = execFileSync('git', ['ls-files', '-z', '--', 'src', 'mobile', 'native'], {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024
  })
  return listing.toString('utf8').split('\0').filter(Boolean)
}

function table(headers: string[], rows: string[][]): string {
  const line = (cells: string[]): string => `| ${cells.join(' | ')} |`
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n')
}

function countRows(counts: Record<string, number>): string[][] {
  return Object.entries(counts).map(([name, count]) => [name, String(count)])
}

function renderMarkdown(inventory: CoverageInventory, findings: CoverageFinding[]): string {
  const kinds = Object.keys(inventory.routes.byKind)
  const routes = Object.keys(inventory.routes.byRoute)
  const sections = [
    '# Local source coverage inventory',
    `Modules: ${inventory.totals.modules}. Indirectly blocked helpers: ${inventory.indirectlyBlocked.count}.`,
    '## Modules by kind and route',
    table(
      ['kind', ...routes, 'total'],
      kinds.map((kind) => [
        kind,
        ...routes.map((route) => String(inventory.routes.byKind[kind]?.[route] ?? 0)),
        String(inventory.totals.byKind[kind] ?? 0)
      ])
    ),
    '## Non-graph sources by kind',
    table(['kind', 'count'], countRows(inventory.sources.byKind)),
    '## Non-graph sources by route',
    table(['route', 'count'], countRows(inventory.sources.byRoute)),
    '## Excluded files',
    table(['category', 'count'], countRows(inventory.exclusions)),
    `## Protected renderer TSX (${inventory.protectedTsx.length})`,
    table(
      ['module', 'route', 'reason'],
      inventory.protectedTsx.map(({ id, route, reason, line }) => [
        `\`${id}\``,
        route,
        line === undefined ? reason : `${reason} (line ${line})`
      ])
    )
  ]
  if (findings.length > 0) {
    sections.push(
      '## Gate findings',
      table(
        ['rule', 'module', 'message'],
        findings.map(({ rule, id, message }) => [rule, `\`${id}\``, message])
      )
    )
  }
  return `${sections.join('\n\n')}\n`
}

function main(): number {
  const { values } = parseArgs({
    options: {
      graph: { type: 'string' },
      out: { type: 'string' },
      previous: { type: 'string' },
      exceptions: { type: 'string' }
    }
  })
  if (!values.graph || !values.out) {
    console.error(
      'usage: local-modules-inventory.ts --graph <graph.json> --out <dir> [--previous <inventory.json>]'
    )
    return 2
  }
  const graph = LocalModuleGraphSchema.parse(readJson(resolve(values.graph)))
  const { exceptions } = CoverageExceptionsFileSchema.parse(
    readJson(values.exceptions ? resolve(values.exceptions) : DEFAULT_EXCEPTIONS)
  )
  const sources = collectCoverageSources(
    trackedFiles().map((path) => ({
      path,
      read: () => readFileSync(join(root, path), 'utf8')
    }))
  )
  const inventory = buildCoverageInventory({ graph, exceptions, sources })
  // SAFETY: the previous inventory was written by this script, and the gate reads only its sources.
  const previous = values.previous
    ? (readJson(resolve(values.previous)) as CoverageInventory)
    : undefined
  const { failures, warnings } = evaluateCoverageGate({ inventory, exceptions, previous })
  const out = resolve(values.out)
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'inventory.json'), `${JSON.stringify(inventory, null, 1)}\n`)
  writeFileSync(join(out, 'inventory.md'), renderMarkdown(inventory, [...failures, ...warnings]))
  for (const { rule, message } of warnings) {
    console.warn(`warning [${rule}] ${message}`)
  }
  for (const { rule, message } of failures) {
    console.error(`error [${rule}] ${message}`)
  }
  if (failures.length > 0) {
    console.error(`Local module coverage gate failed with ${failures.length} finding(s).`)
    return 1
  }
  console.log(`Local module coverage gate passed: ${inventory.totals.modules} modules inventoried.`)
  return 0
}

process.exitCode = main()
