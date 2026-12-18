import { describe, expect, it } from 'vitest'
import {
  ISOLATED_BUILD_SINGLETON_PACKAGES,
  evaluateIsolatedBuildDependencies
} from './isolated-build-dependencies'

type LockPackage = { key: string; requiresBuild?: boolean; dependencies?: string[] }

function lockfile(packages: LockPackage[]): string {
  const lines = ["lockfileVersion: '9.0'", '', 'packages:', '']
  for (const pkg of packages) {
    lines.push(`  '${pkg.key}':`, '    resolution: {integrity: sha512-x}')
    if (pkg.requiresBuild) {
      lines.push('    requiresBuild: true')
    }
  }
  lines.push('', 'snapshots:', '')
  for (const pkg of packages) {
    if (pkg.dependencies?.length) {
      lines.push(`  '${pkg.key}':`, '    dependencies:')
      for (const dep of pkg.dependencies) {
        lines.push(`      ${dep}: 1.0.0`)
      }
    } else {
      lines.push(`  '${pkg.key}': {}`)
    }
  }
  return lines.join('\n')
}

function manifest(deps: Record<string, string>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ dependencies: deps, ...extra })
}

const BASE_PACKAGES: LockPackage[] = [
  { key: 'react@19.2.0' },
  { key: 'react-dom@19.2.0(react@19.2.0)' },
  { key: 'lodash@4.17.21' },
  { key: 'vite@7.0.0' }
]
const BASE_DEPS = { react: '19.2.0', 'react-dom': '19.2.0', lodash: '4.17.21', vite: '7.0.0' }

function evaluate(options: {
  packages?: LockPackage[]
  deps?: Record<string, string>
  approved?: string[]
  candidateExtra?: Record<string, unknown>
}) {
  return evaluateIsolatedBuildDependencies({
    installed: { packageJson: manifest(BASE_DEPS), lockfile: lockfile(BASE_PACKAGES) },
    candidate: {
      packageJson: manifest(options.deps ?? BASE_DEPS, options.candidateExtra),
      lockfile: lockfile(options.packages ?? BASE_PACKAGES)
    },
    approvedAdditions: options.approved ?? []
  })
}

describe('evaluateIsolatedBuildDependencies', () => {
  it('allows an identical dependency set', () => {
    expect(evaluate({})).toEqual({
      allowed: true,
      additions: [],
      blockers: [],
      requiresBuildApproval: []
    })
  })

  it('allows an approved, exactly pinned, pure addition', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
      deps: { ...BASE_DEPS, 'left-pad': '1.3.0' },
      approved: ['left-pad']
    })
    expect(result.allowed).toBe(true)
    expect(result.additions).toEqual([{ name: 'left-pad', version: '1.3.0' }])
  })

  it('accepts a name@version approval only for that version', () => {
    const packages = [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }]
    const deps = { ...BASE_DEPS, 'left-pad': '1.3.0' }
    expect(evaluate({ packages, deps, approved: ['left-pad@1.3.0'] }).allowed).toBe(true)
    const other = evaluate({ packages, deps, approved: ['left-pad@1.2.0'] })
    expect(other.allowed).toBe(false)
    expect(other.blockers).toContain('left-pad@1.3.0 is not approved')
  })

  it('blocks an unapproved addition', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
      deps: { ...BASE_DEPS, 'left-pad': '1.3.0' }
    })
    expect(result.allowed).toBe(false)
    expect(result.blockers).toContain('left-pad@1.3.0 is not approved')
  })

  it('blocks an approved addition declared with a range', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'left-pad@1.3.0' }],
      deps: { ...BASE_DEPS, 'left-pad': '^1.3.0' },
      approved: ['left-pad']
    })
    expect(result.allowed).toBe(false)
    expect(result.blockers).toEqual(['left-pad is not pinned to an exact version (^1.3.0)'])
  })

  it('blocks a version change to an installed package unless approved', () => {
    const packages = BASE_PACKAGES.map((pkg) =>
      pkg.key === 'lodash@4.17.21' ? { key: 'lodash@4.17.22' } : pkg
    )
    const deps = { ...BASE_DEPS, lodash: '4.17.22' }
    expect(evaluate({ packages, deps }).blockers).toContain('lodash@4.17.22 is not approved')
    expect(evaluate({ packages, deps, approved: ['lodash'] }).allowed).toBe(true)
  })

  it.each(ISOLATED_BUILD_SINGLETON_PACKAGES.filter((name) => name !== 'electron'))(
    'blocks a version change to singleton %s even when approved',
    (name) => {
      const packages = [
        ...BASE_PACKAGES.filter((pkg) => !pkg.key.startsWith(`${name}@`)),
        { key: `${name}@99.0.0` }
      ]
      const result = evaluate({ packages, approved: [name, `${name}@99.0.0`] })
      expect(result.allowed).toBe(false)
      expect(result.blockers.some((entry) => entry.startsWith(`singleton ${name} changed`))).toBe(
        true
      )
    }
  )

  it('blocks a singleton that resolves twice', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'react@18.3.1' }],
      approved: ['react']
    })
    expect(result.allowed).toBe(false)
    expect(result.blockers.some((entry) => entry.includes('react resolves to multiple'))).toBe(true)
  })

  it('blocks a second resolution of a package installed once', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'lodash@4.17.20' }],
      approved: ['lodash']
    })
    expect(result.allowed).toBe(false)
    expect(result.blockers[0]).toContain('lodash resolves to multiple versions')
  })

  it('does not treat peer-suffixed keys as separate resolutions', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'react-dom@19.2.0(react@19.2.0)(scheduler@0.27.0)' }]
    })
    expect(result.blockers).toEqual([])
  })

  it.each(['rolldown', 'typescript', 'electron-builder', '@vitejs/plugin-react', 'oxc-parser'])(
    'routes a %s change to build approval and never allows it',
    (name) => {
      const result = evaluate({
        packages: [...BASE_PACKAGES, { key: `${name}@1.0.0` }],
        deps: { ...BASE_DEPS, [name]: '1.0.0' },
        approved: [name]
      })
      expect(result.allowed).toBe(false)
      expect(result.blockers).toEqual([])
      expect(result.requiresBuildApproval).toEqual([`${name}@1.0.0 changes the build toolchain`])
    }
  )

  it('routes an addition that requires a build to build approval', () => {
    const result = evaluate({
      packages: [...BASE_PACKAGES, { key: 'sharp@0.33.0', requiresBuild: true }],
      deps: { ...BASE_DEPS, sharp: '0.33.0' },
      approved: ['sharp']
    })
    expect(result.allowed).toBe(false)
    expect(result.requiresBuildApproval).toEqual([
      'sharp@0.33.0 runs install scripts or builds native code'
    ])
  })

  it('routes an addition that depends on native build tooling to build approval', () => {
    const result = evaluate({
      packages: [
        ...BASE_PACKAGES,
        { key: 'fancy@1.0.0', dependencies: ['node-gyp-build'] },
        { key: 'node-gyp-build@4.8.0' }
      ],
      deps: { ...BASE_DEPS, fancy: '1.0.0' },
      approved: ['fancy', 'node-gyp-build']
    })
    expect(result.allowed).toBe(false)
    expect(result.requiresBuildApproval).toContain(
      'fancy@1.0.0 uses native build tooling (node-gyp-build)'
    )
    expect(result.requiresBuildApproval).toContain('node-gyp-build@4.8.0 is a native build helper')
  })

  it('routes changed root lifecycle scripts and onlyBuiltDependencies to build approval', () => {
    const result = evaluate({
      candidateExtra: {
        scripts: { postinstall: 'node steal.js' },
        pnpm: { onlyBuiltDependencies: ['esbuild'] }
      }
    })
    expect(result.allowed).toBe(false)
    expect(result.requiresBuildApproval).toEqual([
      'esbuild added to pnpm.onlyBuiltDependencies',
      'package.json script "postinstall" changed'
    ])
  })

  it('ignores removals of installed packages', () => {
    const result = evaluate({
      packages: BASE_PACKAGES.filter((pkg) => pkg.key !== 'lodash@4.17.21')
    })
    expect(result.allowed).toBe(true)
  })

  it('blocks when a lockfile or manifest cannot be parsed', () => {
    const result = evaluateIsolatedBuildDependencies({
      installed: { packageJson: manifest(BASE_DEPS), lockfile: lockfile(BASE_PACKAGES) },
      candidate: { packageJson: '{not json', lockfile: 'a: [unclosed' },
      approvedAdditions: []
    })
    expect(result.allowed).toBe(false)
    expect(result.blockers).toEqual([
      'candidate lockfile could not be parsed',
      'candidate package.json could not be parsed'
    ])
  })
})
