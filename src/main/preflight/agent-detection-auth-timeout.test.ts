import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as PreflightCommandExec from '../ipc/preflight-command-exec'

const { execLocal } = vi.hoisted(() => ({ execLocal: vi.fn() }))
vi.mock('../ipc/preflight-command-exec', async (importActual) => ({
  ...(await importActual<typeof PreflightCommandExec>()),
  execLocalPreflightCommandOrThrow: execLocal
}))

import { isGhAuthenticated, isGlabAuthenticated } from './agent-detection'

const timedOut = (): Error =>
  Object.assign(new Error('Timed out running gh'), { code: 'ETIMEDOUT' })
const failed = (stderr: string): Error =>
  Object.assign(new Error('Failed running gh'), { code: 1, stdout: '', stderr })

function answer(
  responses: Record<string, () => Promise<{ stdout: string; stderr: string }>>
): void {
  execLocal.mockImplementation((_binary: string, args: string[]) => {
    const respond = responses[args.slice(0, 2).join(' ')]
    return respond ? respond() : Promise.reject(new Error(`unexpected ${args.join(' ')}`))
  })
}

const probe = (binary: string): { installed: true; binary: string } => ({
  installed: true,
  binary
})

beforeEach(() => {
  execLocal.mockReset()
})

describe('gh auth probe after a timeout', () => {
  it('answers from the stored token when auth status times out on the network', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': async () => ({ stdout: 'gho_x\n', stderr: '' })
    })
    await expect(isGhAuthenticated(probe('gh'))).resolves.toBe(true)
  })

  it.each([
    'no oauth token found for github.com',
    "the token for github.com has expired; please run 'gh auth login' to re-authenticate"
  ])('reports signed out when gh says %s', async (stderr) => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': () => Promise.reject(failed(stderr))
    })
    await expect(isGhAuthenticated(probe('gh'))).resolves.toBe(false)
  })

  it('trusts a definitive signed-out answer over a stored token', async () => {
    answer({
      'auth status': () => Promise.reject(failed('You are not logged into any GitHub hosts.')),
      'auth token': async () => ({ stdout: 'gho_revoked\n', stderr: '' })
    })
    await expect(isGhAuthenticated(probe('gh'))).resolves.toBe(false)
  })
})

describe('glab auth probe after a timeout', () => {
  it('answers from the stored token, and reads no token as signed out', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get': async () => ({ stdout: 'glpat-x\n', stderr: '' })
    })
    await expect(isGlabAuthenticated(probe('glab'))).resolves.toBe(true)

    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get': async () => ({ stdout: '', stderr: '' })
    })
    await expect(isGlabAuthenticated(probe('glab'))).resolves.toBe(false)
  })
})
