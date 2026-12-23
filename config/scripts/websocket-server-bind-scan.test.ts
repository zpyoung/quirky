import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanWebSocketServerBinds } from './websocket-server-bind-scan'

// keep the fixture's construction out of the repository-wide source scan.
const WILDCARD_SOURCE = [
  "import { WebSocketServer } from 'ws'",
  ['new', 'WebSocketServer({ port: 0 })'].join(' ')
].join('\n')

describe('WebSocketServer bind scan fixture isolation', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'quirky-bind-scan-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function writeSource(file: string): void {
    const full = join(root, file)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, WILDCARD_SOURCE)
  }

  it.each([
    'config/scripts/.anti-slop-scope-VDV6U6',
    'config/casting-lint-test-aB1234',
    'mobile/casting-lint-test-aB1234',
    'config/anti-slop-directive-test-aB1234',
    'mobile/.max-lines-test-aB1234',
    'mobile/.tmp/browser-pane-render-aB1234'
  ])('does not enumerate transient sources in %s', (directory) => {
    writeSource('src/server.ts')
    writeSource(`${directory}/nested/fixture.tsx`)

    const scan = scanWebSocketServerBinds(root)
    expect(scan.filesScanned).toBe(1)
    expect(scan.constructions).toBe(1)
    expect(scan.wildcardBound).toEqual([{ path: 'src/server.ts', line: 2 }])

    rmSync(join(root, directory), { recursive: true, force: true })
    expect(scanWebSocketServerBinds(root)).toEqual(scan)
  })

  it('still reports unsafe sources in every root and similarly named directories', () => {
    const files = [
      'src/server.ts',
      'mobile/server.tsx',
      'config/server.mts',
      'tests/server.cts',
      'src/.hidden/server.ts',
      'config/.tmp/server.ts',
      'mobile/.tmp-source/server.ts',
      'config/.anti-slop-scope-VDV6U6/server.ts',
      'config/scripts/.anti-slop-scope-VDV6U/server.ts',
      'config/scripts/.anti-slop-scope-VDV6U67/server.ts',
      'config/scripts/.anti-slop-scope-VDV6U6-extra/server.ts',
      'src/casting-lint-test-aB1234/server.ts',
      'config/nested/casting-lint-test-aB1234/server.ts',
      'mobile/casting-lint-test-aB12345/server.ts',
      'mobile/anti-slop-directive-test-aB1234/server.ts',
      'config/anti-slop-directive-test-aB12345/server.ts',
      'config/.max-lines-test-aB1234/server.ts',
      'mobile/.max-lines-test-aB12345/server.ts'
    ]
    for (const file of files) {
      writeSource(file)
    }

    const scan = scanWebSocketServerBinds(root)
    expect(scan.filesScanned).toBe(files.length)
    expect(scan.constructions).toBe(files.length)
    expect(scan.wildcardBound.map((site) => site.path).sort()).toEqual([...files].sort())
    expect(scan.opaque).toEqual([])
  })
})
