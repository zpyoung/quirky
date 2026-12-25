import type { CopiedText } from '../frozen-input'

/** What a capture hands to the store for a saved text snippet. */
export const copyOf = (text: string, more: Partial<CopiedText> = {}): CopiedText => ({
  source: {
    version: 1,
    kind: 'snippet',
    identity: 'snippet:checks',
    name: 'How to check a change',
    hostId: 'local',
    workspace: null,
    headCommit: null,
    uncommitted: null,
    manifestDigest: null,
    lines: null,
    record: null,
    coverage: null,
    keptText: 'whole'
  },
  revisionOf: 'binding:1',
  label: 'How to check a change',
  text,
  ...more
})
