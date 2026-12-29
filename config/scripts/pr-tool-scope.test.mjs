import { expect, it } from 'vitest'
import { toolScope } from './pr-tool-scope.mjs'

const scope = (files, options = {}) =>
  toolScope({ files, lines: new Map(), imports: () => new Set(), ...options })

it.each([
  'mobile/app/index.tsx',
  'mobile/modules/audio/ios/Audio.swift',
  'mobile/packages/expo-two-way-audio/ios/Module.swift',
  'mobile/app.config.ts',
  'src/shared/rpc-contract/params.ts',
  'tests/fixtures/mobile-rpc/goldens/removed.json',
  'config/scripts/run-mobile-ci-tests.mjs'
])('verifies mobile-owned or device boundary changes: %s', (file) => {
  expect(scope([file]).mobile).toBe(true)
})

it('does not give ordinary host changes or test-only resolution mobile or lock jobs', () => {
  const file = 'pnpm-lock.yaml'
  expect(
    scope(['src/shared/default-global-settings.ts', file], {
      lines: new Map([[file, 'storybook@10.0.0:']])
    })
  ).toEqual({ mobile: false, cli: false, lock: false, compiler: false })
  expect(scope([file], { runtime: true }).mobile).toBe(true)
})

it('splits CLI and lock contracts unless a shared path changes', () => {
  expect(scope(['config/scripts/check-changed-code-quality.mjs'])).toMatchObject({
    cli: true,
    lock: false
  })
  expect(scope(['config/scripts/local-check-lock.node-test.mjs'])).toMatchObject({
    cli: false,
    lock: true
  })
  expect(scope(['.github/workflows/local-checks.yml'])).toMatchObject({ cli: true, lock: true })
  expect(scope(['config/vitest.config.ts'], { tooling: true }).lock).toBe(false)
})

it('follows a removed CLI input through a transitive contract import', () => {
  const imports = (paths) =>
    new Set(
      paths.flatMap(
        (file) =>
          ({
            'config/scripts/check-explicit-files.mjs': ['config/scripts/bridge.mjs'],
            'config/scripts/bridge.mjs': ['config/scripts/legacy-command.mjs'],
            'config/scripts/legacy-command.mjs': ['config/scripts/bridge.mjs']
          })[file] ?? []
      )
    )
  expect(scope(['config/scripts/legacy-command.mjs'], { imports }).cli).toBe(true)
})

it('defers full parity for probe registration but requires it for compiler flags', () => {
  const file = 'config/scripts/benchmark-preflight-compilers.mjs'
  expect(
    scope([file], {
      lines: new Map([[file, "['config/storybook/tsconfig.json', 'config/storybook']"]])
    }).compiler
  ).toBe(false)
  expect(scope([file], { lines: new Map([[file, "'--listFilesOnly'"]]) }).compiler).toBe(true)
  expect(scope(['config/scripts/tsrs-typecheck-compiler.mjs']).compiler).toBe(true)
})
