import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterAll, describe, expect, it } from 'vitest'
import { operationModuleLoader } from './operation-module-loader'

/** A temporary source tree, so these pin the loader rather than one screen's imports. */
const roots: string[] = []
function sourceTree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'rpc-loader-'))
  roots.push(root)
  for (const [name, source] of Object.entries(files)) {
    mkdirSync(join(root, 'mobile/src'), { recursive: true })
    writeFileSync(join(root, 'mobile/src', name), source)
  }
  return root
}
function loaderOver(files: Record<string, string>): ReturnType<typeof operationModuleLoader> {
  return operationModuleLoader(sourceTree(files))
}

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true })
  }
  roots.length = 0
})

describe('the mounted module loader', () => {
  it('preserves constants through a star reexport in an evaluated module', () => {
    const modules = loaderOver({
      'constants.ts': `export const CAPABILITY = 'files.mutation-ownership.v1'`,
      'protocol.ts': `export * from './constants'`,
      'operation.ts': `
        import { CAPABILITY } from './protocol'
        export const read = () => CAPABILITY
      `
    })
    const { read } = modules.load<{ read: () => string }>('mobile/src/operation.ts')
    expect(read()).toBe('files.mutation-ownership.v1')
  })

  it('follows named reexports reached through the task foundation barrel', () => {
    const modules = loaderOver({
      'mobile-tasks-legacy-foundation.tsx': `export * from './mapping'`,
      'mapping.ts': `export { run as search } from './operation'; export type { Missing } from './missing'`,
      'operation.ts': `export const run = (query: string) => 'is:pr ' + query`
    })
    const foundation = modules.load<{ search: (query: string) => string }>(
      'mobile/src/mobile-tasks-legacy-foundation.tsx'
    )
    expect(foundation.search('is:open')).toBe('is:pr is:open')
    expect(() => modules.load('mobile/src/mobile-tasks-legacy-foundation.tsx').Missing).toThrow(
      'Unmapped barrel export: Missing'
    )
  })

  it('reuses code without sharing exports, module state, mounting dependencies or effects', () => {
    const root = sourceTree({
      'state.ts': `
        import { mounted, initial } from 'scenario-device'
        mounted()
        let count = initial
        export const next = () => ++count
      `,
      'operation.ts': `export { next } from './state'`
    })
    let mounts = 0
    function scenario(initial: number) {
      return operationModuleLoader(
        root,
        undefined,
        [],
        new Map([['scenario-device', { initial, mounted: () => mounts++ }]])
      )
    }
    const firstLoader = scenario(0)
    const first = firstLoader.load<{ next: () => number }>('mobile/src/operation.ts')
    expect(first.next()).toBe(1)
    expect(first.next()).toBe(2)
    expect(firstLoader.load('mobile/src/operation.ts')).toBe(first)
    const second = scenario(10).load<{ next: () => number }>('mobile/src/operation.ts')
    expect(second).not.toBe(first)
    expect(second.next()).toBe(11)
    expect(first.next()).toBe(3)
    expect(mounts).toBe(2)
  })

  it('keeps mutations, exposure code and later source edits distinct on a warm cache', () => {
    const source = 'const value: number = 1; export const read = () => value'
    const root = sourceTree({ 'value.ts': source })
    const path = 'mobile/src/value.ts'
    const baseline = operationModuleLoader(root).load<{ read: () => number }>(path)
    const mutation = { name: 'value', file: 'value.ts', before: '= 1', after: '= 2' }
    for (let index = 0; index < 2; index++) {
      const mutated = operationModuleLoader(root, mutation, [
        ['value.ts', '\nexports.exposed = () => value + 10']
      ])
      const result = mutated.load<{ read: () => number; exposed: () => number }>(path)
      expect(result.read()).toBe(2)
      expect(result.exposed()).toBe(12)
      expect(mutated.mutationsApplied()).toBe(1)
    }
    expect(baseline.read()).toBe(1)
    const fresh = operationModuleLoader(root).load<{ read: () => number; exposed?: unknown }>(path)
    expect(fresh.read()).toBe(1)
    expect(fresh.exposed).toBeUndefined()
    writeFileSync(join(root, path), source.replace('= 1', '= 3'))
    expect(operationModuleLoader(root).load<{ read: () => number }>(path).read()).toBe(3)
    expect(() => operationModuleLoader(root, mutation).load(path)).toThrow(
      'Mutant anchor matched 0 sites'
    )
  })

  /** Product sources never import React, so a classic JSX emit would throw on first render. */
  it('compiles JSX against the automatic runtime and the React the test renderer drives', () => {
    const modules = loaderOver({
      'screen.tsx': `
        import { View } from 'react-native'
        export function Screen(props: { label: string }) {
          return <View accessibilityLabel={props.label}>{props.label}</View>
        }
      `
    })
    const { Screen } = modules.load<{ Screen: (props: { label: string }) => unknown }>(
      'mobile/src/screen.tsx'
    )
    let rendered: ReturnType<typeof create> | undefined
    act(() => {
      rendered = create(createElement(Screen, { label: 'files' }))
    })
    expect(rendered?.toJSON()).toEqual({
      type: 'View',
      props: { accessibilityLabel: 'files' },
      children: ['files']
    })
  })

  // A module touching a device package only on a press must still load.
  it.each([
    {
      title: 'lets a default import of an unlisted package load, and refuses the member it uses',
      specifier: 'react-native-not-substituted',
      source: `import Animated from 'react-native-not-substituted'
        export const read = () => Animated.createAnimatedComponent`,
      member: 'default'
    },
    {
      title: 'refuses a named import of an unlisted package on the read',
      specifier: 'expo-not-substituted',
      source: `import { thing } from 'expo-not-substituted'
        export const read = () => thing`,
      member: 'thing'
    },
    {
      title: 'lets a namespace import of an unlisted package load, and refuses the member it reads',
      specifier: 'expo-not-substituted',
      source: `import * as Haptics from 'expo-not-substituted'
        export const read = () => Haptics.selectionAsync`,
      member: 'selectionAsync'
    }
  ])('$title', ({ specifier, source, member }) => {
    const modules = loaderOver({ 'uses.ts': source })
    const { read } = modules.load<{ read: () => unknown }>('mobile/src/uses.ts')
    expect(() => read()).toThrow(`Unspecified native mounting dependency: ${specifier}.${member}`)
  })
})
