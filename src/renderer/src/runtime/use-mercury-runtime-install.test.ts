import { describe, expect, it } from 'vitest'
import { MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY } from '../../../shared/managed-runtime-install'
import { MERCURY_RUNTIME_CAPABILITY } from '../../../shared/mercury-runtime'
import { mercuryCapabilityOf, resolveMercuryRuntimeHost } from './use-mercury-runtime-install'

const PAIRED = { kind: 'environment' as const, environmentId: 'bot-host' }

describe('resolveMercuryRuntimeHost', () => {
  it('manages the paired Bot host the Settings picker names, bound to its verified runtime', () => {
    const capability = mercuryCapabilityOf([
      MERCURY_RUNTIME_CAPABILITY,
      MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY
    ])
    expect(resolveMercuryRuntimeHost(PAIRED, capability, 'runtime-7')).toEqual({
      capability: 'removable',
      subject: { target: PAIRED, runtimeId: 'runtime-7', agent: 'mercury' }
    })
    // no verified runtime id yet: nothing is asked of a host that might be another instance
    expect(resolveMercuryRuntimeHost(PAIRED, capability, null).subject).toBeNull()
  })

  it('hides Mercury on a mixed-version host that predates it, and waits on an unheard one', () => {
    const older = mercuryCapabilityOf(['managed-runtime.install.v1', 'managed-runtime.remove.v1'])
    expect(older).toBe('none')
    expect(resolveMercuryRuntimeHost(PAIRED, older, 'runtime-7')).toEqual({
      capability: 'none',
      subject: null
    })
    expect(mercuryCapabilityOf(undefined)).toBeNull()
    expect(resolveMercuryRuntimeHost(PAIRED, null, 'runtime-7').subject).toBeNull()
  })

  it('addresses this computer without a runtime id, and offers no Remove where the host has none', () => {
    const installOnly = mercuryCapabilityOf([MERCURY_RUNTIME_CAPABILITY])
    expect(resolveMercuryRuntimeHost({ kind: 'local' }, installOnly, 'ignored')).toEqual({
      capability: 'installable',
      subject: { target: { kind: 'local' }, runtimeId: null, agent: 'mercury' }
    })
  })
})
