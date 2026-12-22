import { describe, expect, it } from 'vitest'
import {
  buildFreshShellProbeInputSequence,
  buildSettledShellProbeInputSequence
} from './terminal-probe-input-sequence'

const command = "'/usr/local/bin/node' '-e' 'console.log(1)'\r"

describe('buildFreshShellProbeInputSequence', () => {
  it('does not prefix fresh shell probes with interrupt or line-kill bytes', () => {
    expect(buildFreshShellProbeInputSequence(command)).toEqual([command])
    expect(buildFreshShellProbeInputSequence(command).join('')).not.toContain('\x03')
    expect(buildFreshShellProbeInputSequence(command).join('')).not.toContain('\x15')
  })
})

describe('buildSettledShellProbeInputSequence', () => {
  it.each(['linux', 'darwin'] as const)('preserves the POSIX reset on %s', () => {
    expect(buildSettledShellProbeInputSequence(command)).toEqual(['\x03\x15', command])
  })
})
