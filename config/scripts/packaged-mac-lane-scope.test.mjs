import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { PACKAGED_MAC_LANES, packagedMacLanes } from './packaged-mac-lane-scope.mjs'

const entry = parse(readFileSync('.github/workflows/local-modules-package.yml', 'utf8'))

it('starts the packaging run for exactly the paths its lanes cover', () => {
  const covered = new Set(Object.values(PACKAGED_MAC_LANES).flat())
  expect(new Set(entry.on.pull_request.paths)).toEqual(covered)
  expect(entry.on.pull_request.paths).toHaveLength(covered.size)
})

it.each([
  ['src/main/hang-watchdog/watchdog.ts', true, false],
  ['tests/e2e/packaged-issues.spec.ts', true, false],
  ['pnpm-lock.yaml', true, false],
  ['src/renderer/src/components/LocalModuleCard.tsx', false, true],
  ['config/scripts/local-modules-inventory.ts', false, true],
  ['src/cli/handlers/dev.ts', false, true],
  ['src/main/local-modules/registry.ts', true, true],
  ['tests/e2e/packaged-local-modules-routes.spec.ts', true, true],
  ['.github/workflows/release-javascript.yml', true, true]
])('routes %s to startup %s and local modules %s', (file, startup, modules) => {
  expect(packagedMacLanes(['docs/unrelated.md', file])).toEqual({ startup, modules })
})

it('unions lanes across files and runs both when nothing explains the run', () => {
  expect(packagedMacLanes(['pnpm-lock.yaml', 'src/cli/specs/dev.ts'])).toEqual({
    startup: true,
    modules: true
  })
  expect(packagedMacLanes([])).toEqual({ startup: true, modules: true })
  expect(packagedMacLanes(['docs/only.md'])).toEqual({ startup: true, modules: true })
})
