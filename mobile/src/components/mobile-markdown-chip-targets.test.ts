import { describe, expect, it } from 'vitest'
import { collectMobileMarkdownChipTargets } from './mobile-markdown-chip-targets'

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
