import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeTrustKey,
  normalizeCodexHookSourcePath,
  normalizeHookTrustKeyForLookup,
  type CodexTrustEntry
} from './config-toml-trust'

function entry(sourcePath: string): CodexTrustEntry {
  return {
    sourcePath,
    eventLabel: 'stop',
    groupIndex: 2,
    handlerIndex: 3,
    command: 'irrelevant'
  }
}

describe('Codex hook trust source path normalization', () => {
  it('normalizes POSIX doubles, dot segments, repeated separators, and trailing slashes', () => {
    expect(normalizeCodexHookSourcePath('//tmp/a//b/../hooks.json/')).toBe('/tmp/a/hooks.json')
  })

  it('resolves relative native paths to the absolute discovery shape', () => {
    expect(normalizeCodexHookSourcePath('relative/../hooks.json')).toBe(resolve('hooks.json'))
  })

  it('preserves POSIX case, literal backslashes, spaces, and Unicode bytes', () => {
    const sourcePath = '/tmp/Üser Name/e\u0301\\literal/Hooks.JSON'
    expect(normalizeCodexHookSourcePath(sourcePath)).toBe(sourcePath)
  })

  it('builds the key byte-for-byte from the normalized source and positional suffix', () => {
    expect(computeTrustKey(entry('/home/rod/.codex/../.codex/hooks.json'))).toBe(
      '/home/rod/.codex/hooks.json:stop:2:3'
    )
  })
})

describe('Codex hook trust key lookup normalization', () => {
  it('keeps POSIX paths case-sensitive', () => {
    const upper = '/home/Üser/.codex/hooks.json:stop:2:3'
    const lower = '/home/üser/.codex/hooks.json:stop:2:3'
    expect(normalizeHookTrustKeyForLookup(upper)).not.toBe(normalizeHookTrustKeyForLookup(lower))
  })
})
