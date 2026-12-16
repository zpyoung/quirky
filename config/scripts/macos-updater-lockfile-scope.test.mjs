import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { stringify } from 'yaml'

const selector = fileURLToPath(new URL('./macos-updater-lockfile-scope.rb', import.meta.url))
const bootstrap = {
  lockfileVersion: '9.0',
  importers: {
    '.': { packageManagerDependencies: { pnpm: { specifier: '12.14.0', version: '12.14.0' } } }
  },
  packages: { 'pnpm@12.14.0': { resolution: { integrity: 'sha512-manager' } } },
  snapshots: { 'pnpm@12.14.0': {} }
}

function lock({
  linux = '1.0.0',
  mac = '1.0.0',
  tool = '1.0.0',
  optional = true,
  policy = 'original'
} = {}) {
  const project = {
    lockfileVersion: '9.0',
    pnpmfileChecksum: policy,
    importers: { '.': { devDependencies: { esbuild: { specifier: '^1.0.0', version: tool } } } },
    packages: {
      [`esbuild@${tool}`]: { resolution: { integrity: `sha512-${tool}` } },
      [`@esbuild/linux-x64@${linux}`]: {
        os: ['linux'],
        cpu: ['x64'],
        resolution: { integrity: `sha512-${linux}` }
      },
      [`@esbuild/darwin-arm64@${mac}`]: {
        os: ['darwin'],
        cpu: ['arm64'],
        resolution: { integrity: `sha512-${mac}` }
      }
    },
    snapshots: {
      [`esbuild@${tool}`]: {
        optionalDependencies: {
          '@esbuild/darwin-arm64': mac,
          ...(optional ? { '@esbuild/linux-x64': linux } : {})
        },
        ...(optional ? {} : { dependencies: { '@esbuild/linux-x64': linux } })
      },
      [`@esbuild/linux-x64@${linux}`]: { optional },
      [`@esbuild/darwin-arm64@${mac}`]: { optional: true }
    }
  }
  return `---\n${stringify(bootstrap)}---\n${stringify(project)}`
}

function scope(base, current) {
  const temp = mkdtempSync(join(tmpdir(), 'updater-lockfile-scope-'))
  try {
    const before = join(temp, 'before.yaml')
    const after = join(temp, 'after.yaml')
    writeFileSync(before, base)
    writeFileSync(after, current)
    const result = spawnSync('ruby', [selector, before, after], { encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    return result.status
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

it('skips a foreign optional native package version change and its optional edge', () => {
  expect(scope(lock(), lock({ linux: '1.0.1' }))).toBe(0)
})

it.each([
  lock({ mac: '1.0.1' }),
  lock({ tool: '1.0.1' }),
  lock({ linux: '1.0.1', optional: false }),
  lock({ policy: 'changed' }),
  `${lock()}pnpmfileChecksum: duplicate\n`,
  'not a known lockfile'
])('retains native coverage when the Mac install, policy, or evidence changes', (changed) => {
  expect(scope(lock(), changed)).toBe(1)
})

it('does not let YAML 1.1 coercion equate different pnpm settings', () => {
  const withPolicy = (value) =>
    lock().replace(/^pnpmfileChecksum: .+$/m, `pnpmfileChecksum: ${value}`)
  expect(scope(withPolicy('off'), withPolicy('false'))).toBe(1)
})
