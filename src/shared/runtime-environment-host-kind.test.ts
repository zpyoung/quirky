import { describe, expect, it } from 'vitest'
import { classifyRuntimeEnvironmentHost } from './runtime-environment-host-kind'

const tunnel = { sshTargetId: 't', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }

describe('classifyRuntimeEnvironmentHost', () => {
  it.each([
    ['no deployment', {}],
    ['a null deployment', { quirkydDeployment: null }]
  ])('treats %s as a network host', (_name, environment) => {
    expect(classifyRuntimeEnvironmentHost(environment)).toEqual({ kind: 'network', environment })
  })

  it.each([
    ['an SSH link saved without its kind', { quirkydDeployment: tunnel }],
    ['an SSH link', { quirkydDeployment: { kind: 'ssh' as const, ...tunnel } }],
    [
      'SSH access to a paired server',
      { sshAccess: { ...tunnel, endpointId: 'tunnel', previousPreferredEndpointId: 'lan' } }
    ]
  ])('treats %s as an SSH-tunneled host', (_name, environment) => {
    expect(classifyRuntimeEnvironmentHost(environment)).toEqual({ kind: 'ssh', environment })
  })
})
