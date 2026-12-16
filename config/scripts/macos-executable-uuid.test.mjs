import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  assertMacExecutableUuid,
  giveMacExecutableUniqueUuid,
  rewriteMachOUuids
} = require('./macos-executable-uuid.cjs')

const ARM64 = 0x0100000c
const X86_64 = 0x01000007
const STOCK_UUID = Buffer.from('4C4C44C055553144A1E0C291B44FDBE3', 'hex')

function thinSlice(cpuType) {
  const header = Buffer.alloc(32)
  header.writeUInt32LE(0xfeedfacf, 0)
  header.writeUInt32LE(cpuType, 4)
  header.writeUInt32LE(2, 12)
  header.writeUInt32LE(2, 16)
  header.writeUInt32LE(16 + 24, 20)
  const other = Buffer.alloc(16, 0xaa)
  other.writeUInt32LE(0x19, 0)
  other.writeUInt32LE(16, 4)
  const uuid = Buffer.alloc(24)
  uuid.writeUInt32LE(0x1b, 0)
  uuid.writeUInt32LE(24, 4)
  STOCK_UUID.copy(uuid, 8)
  return Buffer.concat([header, other, uuid, Buffer.alloc(8, 0xbb)])
}

function fatBinary(slices) {
  const table = Buffer.alloc(8 + slices.length * 20)
  table.writeUInt32BE(0xcafebabe, 0)
  table.writeUInt32BE(slices.length, 4)
  const parts = [table]
  let offset = 4096
  slices.forEach((slice, i) => {
    table.writeUInt32BE(slice.readUInt32LE(4), 8 + i * 20)
    table.writeUInt32BE(offset, 8 + i * 20 + 8)
    table.writeUInt32BE(slice.length, 8 + i * 20 + 12)
    const end = parts.reduce((n, p) => n + p.length, 0)
    parts.push(Buffer.alloc(offset - end), slice)
    offset += 4096
  })
  return Buffer.concat(parts)
}

const uuidAt = (buffer, offset) => buffer.subarray(offset, offset + 16).toString('hex')

describe('rewriteMachOUuids', () => {
  it('replaces the stock UUID of a thin executable and nothing else', () => {
    const original = thinSlice(ARM64)
    const rewritten = Buffer.from(original)
    rewriteMachOUuids(rewritten, 'com.zpyoung.quirky', 'Quirky')
    expect(uuidAt(rewritten, 56)).toBe('d23e7a052f1283ef8a8a75403e349cc5')
    expect(Buffer.concat([rewritten.subarray(0, 56), rewritten.subarray(72)])).toEqual(
      Buffer.concat([original.subarray(0, 56), original.subarray(72)])
    )
  })

  it('gives every slice of a universal executable its own stable UUID', () => {
    const binary = fatBinary([thinSlice(X86_64), thinSlice(ARM64)])
    rewriteMachOUuids(binary, 'com.zpyoung.quirky', 'Quirky')
    rewriteMachOUuids(binary, 'com.zpyoung.quirky', 'Quirky')
    expect(uuidAt(binary, 4096 + 56)).toBe('94d6c974d45780879bf686d49f4d72bb')
    expect(uuidAt(binary, 8192 + 56)).toBe('d23e7a052f1283ef8a8a75403e349cc5')
  })

  it('refuses an executable without LC_UUID', () => {
    const slice = thinSlice(ARM64)
    slice.writeUInt32LE(0x1a, 48)
    expect(() => rewriteMachOUuids(slice, 'com.zpyoung.quirky', 'Quirky')).toThrow('has no LC_UUID')
  })
})

describe.runIf(process.platform === 'darwin' && process.arch === 'arm64')(
  'giveMacExecutableUniqueUuid',
  () => {
    it('leaves a signed, runnable arm64 executable that passes the release check', () => {
      const dir = mkdtempSync(join(tmpdir(), 'quirky-exe-uuid-'))
      try {
        const executable = join(dir, 'Quirky')
        execFileSync('/usr/bin/clang', ['-arch', 'arm64', '-x', 'c', '-', '-o', executable], {
          input: 'int main(void) { return 0; }'
        })
        expect(() => assertMacExecutableUuid(executable, 'com.zpyoung.quirky')).toThrow(
          'expected D23E7A05-2F12-83EF-8A8A-75403E349CC5'
        )
        giveMacExecutableUniqueUuid(executable, 'com.zpyoung.quirky')
        execFileSync(executable)
        execFileSync('codesign', ['--verify', '--strict', executable])
        assertMacExecutableUuid(executable, 'com.zpyoung.quirky')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
)
