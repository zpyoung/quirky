import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  nativeChatChipKey,
  type NativeChatChipTarget
} from '../../../src/shared/native-chat-chip-scan'
import {
  collectMobileMarkdownChipTargets,
  useMobileMarkdownChips,
  type MobileMarkdownChipAssets
} from './mobile-markdown-chip-targets'
import type { MobileMarkdownChips } from './mobile-markdown-inline'

describe('collectMobileMarkdownChipTargets', () => {
  it('batches each prose mention once and skips code, math, links and paths', () => {
    const source = [
      'Fixed QRK-38 in PR #770 at 411a6511d1, not #771; see docs/QRK-38/a.md.',
      '**Also QRK-38** and `QRK-40` and $a1b2c3d$ and [QRK-41](https://x.io/QRK-42)',
      '',
      '```',
      'QRK-43 a1b2c3d',
      '```'
    ].join('\n')
    expect(collectMobileMarkdownChipTargets(source)).toEqual([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
  })
})

let renderer: ReactTestRenderer | null = null
let currentChips: MobileMarkdownChips | undefined

function Probe({
  source,
  assets,
  enabled
}: {
  source: string
  assets: MobileMarkdownChipAssets | undefined
  enabled: boolean
}): null {
  currentChips = useMobileMarkdownChips(source, assets, enabled)
  return null
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  currentChips = undefined
})

async function flushChips() {
  await act(async () => {})
  await act(async () => {})
}

async function show(source: string, assets: MobileMarkdownChipAssets, enabled = true) {
  await act(async () => {
    if (renderer) {
      renderer.update(createElement(Probe, { source, assets, enabled }))
    } else {
      renderer = create(createElement(Probe, { source, assets, enabled }))
    }
  })
  await flushChips()
}
describe('useMobileMarkdownChips', () => {
  it('looks up each mention once across messages, stays idle while disabled, and opens through its assets', async () => {
    const openChip = vi.fn()
    const resolveChips = vi.fn(async (targets: readonly NativeChatChipTarget[]) =>
      Object.fromEntries(
        targets.map((target) => [nativeChatChipKey(target), target.kind === 'issue'])
      )
    )
    const assets: MobileMarkdownChipAssets = { resolveChips, openChip }
    await show('Fixed QRK-38 in PR #770', assets, false)
    expect(resolveChips).not.toHaveBeenCalled()
    expect(currentChips).toBeUndefined()
    await show('Fixed QRK-38 in PR #770', assets)
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(resolveChips).toHaveBeenCalledWith([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 }
    ])
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(true)
    expect(currentChips?.isResolved({ kind: 'pr', number: 770 })).toBe(false)
    currentChips?.open({ kind: 'issue', key: 'QRK-38' })
    expect(openChip).toHaveBeenCalledWith({ kind: 'issue', key: 'QRK-38' })
    await show('QRK-38 again in a later message', assets)
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(true)
  })

  it("ignores a late answer from the previous scope's assets", async () => {
    const first = Promise.withResolvers<Record<string, boolean>>()
    const resolveFirst = vi.fn<MobileMarkdownChipAssets['resolveChips']>(() => first.promise)
    const resolveSecond = vi.fn<MobileMarkdownChipAssets['resolveChips']>(async () => ({
      'issue:QRK-38': false
    }))
    const firstAssets: MobileMarkdownChipAssets = { resolveChips: resolveFirst, openChip: vi.fn() }
    const secondAssets: MobileMarkdownChipAssets = {
      resolveChips: resolveSecond,
      openChip: vi.fn()
    }
    await show('Fixed QRK-38', firstAssets)
    expect(resolveFirst).toHaveBeenCalledTimes(1)
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(false)
    await show('Fixed QRK-38', secondAssets)
    expect(resolveSecond).toHaveBeenCalledTimes(1)
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(false)
    first.resolve({ 'issue:QRK-38': true })
    await flushChips()
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(false)
    expect(resolveFirst).toHaveBeenCalledTimes(1)
    expect(resolveSecond).toHaveBeenCalledTimes(1)
  })

  it('retries a mention whose lookup batch failed', async () => {
    const resolveChips = vi
      .fn<MobileMarkdownChipAssets['resolveChips']>()
      .mockRejectedValueOnce(new Error('socket closed'))
      .mockResolvedValueOnce({ 'issue:QRK-38': true })
    const assets: MobileMarkdownChipAssets = { resolveChips, openChip: vi.fn() }
    await show('Fixed QRK-38', assets)
    expect(resolveChips).toHaveBeenCalledTimes(1)
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(false)
    await show('QRK-38, fixed', assets)
    expect(resolveChips).toHaveBeenCalledTimes(2)
    expect(currentChips?.isResolved({ kind: 'issue', key: 'QRK-38' })).toBe(true)
  })
})
