import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeQuirkydPrebuildTrees } from './merge-quirkyd-prebuilds.mjs'
import {
  COMPAT_SLOT_ADDONS,
  findSlotProblems,
  isCompatSlot,
  sha256Of
} from './quirkyd-prebuild-slot-contents.mjs'

const dirs = []
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'quirkyd-prebuild-merge-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** One CI lane's `out/quirkyd-prebuilds`: a single slot plus its manifest. */
function laneTree(slot, { version = '1.1.0', nodeHeaders = '24.21.0', bytes = slot } = {}) {
  const dir = temp()
  const [platform, arch, targetLibc = 'none'] = slot.split('-')
  const compat = isCompatSlot(slot)
  const libc = compat ? 'glibc' : targetLibc
  const glibc = compat ? '2.17' : libc === 'glibc' ? '2.28' : null
  const files = {}
  for (const file of [
    'pty.node',
    ...(platform === 'darwin' ? ['spawn-helper'] : []),
    ...(compat ? Object.keys(COMPAT_SLOT_ADDONS) : [])
  ]) {
    const binary = join(dir, slot, ...file.split('/'))
    mkdirSync(dirname(binary), { recursive: true })
    writeFileSync(binary, bytes)
    files[file] = sha256Of(binary)
  }
  const manifest = {
    schemaVersion: 2,
    module: 'node-pty',
    version,
    napi: 8,
    nodeHeaders,
    slots: {
      [slot]: { platform, arch, libc, glibc, napi: 8, files }
    }
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}

describe('mergeQuirkydPrebuildTrees', () => {
  it('unions one slot per lane into a matrix that --require-slots accepts', () => {
    const out = join(temp(), 'quirkyd-prebuilds')
    const merged = mergeQuirkydPrebuildTrees(
      [laneTree('darwin-arm64'), laneTree('linux-x64-musl'), laneTree('linux-x64-glibc217')],
      out
    )

    expect(Object.keys(merged.slots)).toEqual([
      'darwin-arm64',
      'linux-x64-glibc217',
      'linux-x64-musl'
    ])
    const written = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
    expect(findSlotProblems(written, out, Object.keys(merged.slots))).toEqual([])
  })

  it('refuses a lane whose files no longer match its own manifest', () => {
    const lane = laneTree('linux-x64-musl')
    writeFileSync(join(lane, 'linux-x64-musl', 'pty.node'), 'tampered')

    expect(() => mergeQuirkydPrebuildTrees([lane], join(temp(), 'out'))).toThrow(
      'linux-x64-musl/pty.node: sha256 does not match the manifest'
    )
  })

  it('refuses the same slot from two lanes instead of letting the last one win', () => {
    const out = join(temp(), 'out')
    expect(() =>
      mergeQuirkydPrebuildTrees(
        [laneTree('linux-x64-glibc'), laneTree('linux-x64-glibc', { bytes: 'other' })],
        out
      )
    ).toThrow('linux-x64-glibc appears in both')
  })

  it('refuses lanes built against different node-pty or Node headers', () => {
    expect(() =>
      mergeQuirkydPrebuildTrees(
        [laneTree('linux-arm64-glibc'), laneTree('darwin-arm64', { version: '1.2.0' })],
        join(temp(), 'out')
      )
    ).toThrow('refusing to merge node-pty 1.2.0')
    expect(() =>
      mergeQuirkydPrebuildTrees(
        [laneTree('linux-arm64-glibc'), laneTree('darwin-arm64', { nodeHeaders: '24.20.0' })],
        join(temp(), 'out')
      )
    ).toThrow('Node 24.20.0 headers')
  })

  it('rejects a stale Intel lane without creating a release matrix', () => {
    const out = join(temp(), 'out')
    expect(() => mergeQuirkydPrebuildTrees([laneTree('darwin-x64')], out)).toThrow(
      'darwin-x64: unsupported slot'
    )
    expect(existsSync(out)).toBe(false)
  })

  it('refuses an empty lane and an output that is also a source', () => {
    expect(() => mergeQuirkydPrebuildTrees([temp()], join(temp(), 'out'))).toThrow(
      'holds no prebuild slot manifest'
    )
    const lane = laneTree('darwin-arm64')
    expect(() => mergeQuirkydPrebuildTrees([lane], lane)).toThrow('both a source and the output')
  })
})
