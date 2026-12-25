import { describe, expect, it } from 'vitest'
import type { TestMetadataFacts } from '../contracts/workstreams-test-metadata-v1'
import { discoverTestCommand } from './test-command-discovery'

const NOTHING: TestMetadataFacts = {
  node: null,
  python: null,
  cargo: null,
  lockfiles: [],
  unreadable: []
}
const node = (packageManager: string | null = null) => ({ hasTestScript: true, packageManager })
const pytest = { pytestConfiguredIn: ['pytest.ini'] }

describe('discoverTestCommand', () => {
  it.each<[string, Partial<TestMetadataFacts>, string]>([
    ['a lockfile', { node: node(), lockfiles: ['yarn.lock'] }, 'yarn test'],
    ['packageManager alone', { node: node('pnpm@10.0.0') }, 'pnpm test'],
    ['both bun lockfiles', { node: node(), lockfiles: ['bun.lock', 'bun.lockb'] }, 'bun run test'],
    ['a test script alone', { node: node() }, 'npm test'],
    ['pytest without a lockfile', { python: pytest }, 'pytest'],
    ['pytest under Poetry', { python: pytest, lockfiles: ['poetry.lock'] }, 'poetry run pytest'],
    ['a Cargo workspace', { cargo: { workspace: true } }, 'cargo test --workspace'],
    [
      'Rust beside a package.json without tests',
      { node: { hasTestScript: false, packageManager: 'npm@11' }, cargo: { workspace: false } },
      'cargo test'
    ]
  ])('picks one command from %s', (_name, facts, command) => {
    expect(discoverTestCommand({ ...NOTHING, ...facts })).toMatchObject({
      status: 'found',
      command
    })
  })

  it.each<[string, Partial<TestMetadataFacts>, string, string[]]>([
    ['nothing', {}, 'missing', []],
    [
      'packageManager against the lockfile',
      { node: node('pnpm@10'), lockfiles: ['package-lock.json'] },
      'ambiguous',
      ['pnpm test', 'npm test']
    ],
    [
      'two languages',
      { node: node(), python: pytest, lockfiles: ['pnpm-lock.yaml', 'uv.lock'] },
      'ambiguous',
      ['pnpm test', 'uv run pytest']
    ],
    [
      'a manifest it could not read, even beside a clear one',
      { cargo: { workspace: false }, unreadable: ['package.json'] },
      'unreadable',
      ['cargo test']
    ]
  ])('does not guess from %s', (_name, facts, status, commands) => {
    const found = discoverTestCommand({ ...NOTHING, ...facts })
    expect(found.status).toBe(status)
    expect(found.status === 'found' ? [] : found.candidates.map((c) => c.command)).toEqual(commands)
  })
})
