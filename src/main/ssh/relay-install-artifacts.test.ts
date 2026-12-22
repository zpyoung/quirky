import { describe, expect, it } from 'vitest'
import { relayArtifactFilenames } from './relay-install-artifacts'

describe('relay install artifacts', () => {
  it('requires the relay entry and the pty-master cloexec patch', () => {
    expect(relayArtifactFilenames()).toContain('relay.js')
    expect(relayArtifactFilenames()).toContain('node-pty-1.1.0-master-cloexec-patch.cjs')
  })
})
