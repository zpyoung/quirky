import { describe, expect, it } from 'vitest'
import type { LocalModuleBuild, LocalModuleBuildInput } from '../../shared/local-modules/artifacts'
import {
  bindingConflicts,
  createBinding,
  grantSelection,
  sameScannedFiles,
  sameVersion,
  validateBuild,
  type BindingVersion
} from './binding-state'
import type { LocalModuleSelection } from './selection'

const ID = 'src/shared/example.ts'
const HASH = '1'.repeat(64)
const FILE = { id: ID, bytes: 32, identity: { dev: '1', ino: '3' }, stamp: '100:101' }
const SCAN: LocalModuleSelection = {
  root: '/checkout',
  rootIdentity: { dev: '1', ino: '2' },
  patterns: [{ kind: 'directory', value: 'src/shared' }],
  files: [FILE]
}
const INPUT: LocalModuleBuildInput = {
  bindingId: 'binding',
  epoch: 4,
  sequence: 7,
  baseRevision: 3,
  sources: { [ID]: 'export const value = 1;' }
}

const BUILD: LocalModuleBuild = {
  bindingId: INPUT.bindingId,
  epoch: INPUT.epoch,
  sequence: INPUT.sequence,
  baseRevision: INPUT.baseRevision,
  modules: [
    {
      id: ID,
      kind: 'helper',
      hash: HASH,
      digest: HASH,
      body: 'export const value = 1;',
      imports: [],
      exports: ['value']
    }
  ]
}

function version(build = BUILD): BindingVersion {
  return { build, grant: grantSelection(SCAN), ids: [ID] }
}

describe('local module binding state', () => {
  it('reserves the in-use module until a proposed deletion has actually replaced it', () => {
    const live = version()
    const binding = createBinding(INPUT.bindingId, live.grant, INPUT.epoch)
    binding.ids = []
    binding.active = live
    expect(bindingConflicts([binding], [ID])).toEqual([{ moduleId: ID, bindingId: binding.id }])

    binding.active = undefined
    binding.previous = live
    expect(bindingConflicts([binding], [ID])).toEqual([])
  })

  it('allows query variants only for exact granted source IDs and rejects replayed build versions', () => {
    const source = BUILD.modules[0]
    if (!source) {
      throw new Error('Missing compiled test source')
    }
    const variant = { ...source, id: `${ID}?raw` }
    validateBuild(INPUT, { ...BUILD, modules: [variant] })
    expect(() => validateBuild(INPUT, { ...BUILD, epoch: INPUT.epoch - 1 })).toThrow(/stale/i)
    expect(() => validateBuild(INPUT, { ...BUILD, baseRevision: INPUT.baseRevision - 1 })).toThrow(
      /mismatched/i
    )
    expect(() =>
      validateBuild(INPUT, { ...BUILD, modules: [{ ...variant, id: 'src/shared/other.ts?raw' }] })
    ).toThrow(/unapproved/i)
  })

  it('does not treat a different resolved import edge as a duplicate generation', () => {
    const live = version()
    const entry = BUILD.modules[0]
    if (!entry) {
      throw new Error('Missing compiled test source')
    }
    const alias = { key: 'src/shared/dep.ts', spec: './dep', names: ['value'] }
    const previous = { ...live, build: { ...BUILD, modules: [{ ...entry, imports: [alias] }] } }
    const redirected = {
      ...previous,
      build: {
        ...BUILD,
        modules: [{ ...entry, imports: [{ ...alias, key: 'src/shared/dep/index.ts' }] }]
      }
    }
    expect(sameVersion(previous, redirected)).toBe(false)
  })

  it('distinguishes same-size edits and inode replacement from unchanged scans', () => {
    expect(sameScannedFiles(SCAN, { ...SCAN, files: [{ ...FILE }] })).toBe(true)
    expect(sameScannedFiles(SCAN, { ...SCAN, files: [{ ...FILE, stamp: '110:120' }] })).toBe(false)
    expect(
      sameScannedFiles(SCAN, {
        ...SCAN,
        files: [{ ...FILE, identity: { ...FILE.identity, ino: '4' } }]
      })
    ).toBe(false)
  })
})
