import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/types'
import { PAIR_HANDLERS } from './pair'

// The pre-guard host rejects extra keys before dispatching its pairing handler.
const legacyPairingParams = z.strictObject({
  scope: z.enum(['runtime', 'mobile']),
  address: z.string().optional(),
  grantDesktopControl: z.boolean().optional(),
  rotate: z.boolean().optional()
})

describe('quirky pair on an older host', () => {
  it.each([false, true])('does not retry an unguarded request (mobile=%s)', async (mobile) => {
    const client = new RuntimeClient('/unused-pairing-profile', 1, null, null, 'quirky')
    const unsafeHandler = vi.fn()
    const call = vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
      expect(method).toBe('pairing.createOffer')
      const parsed = legacyPairingParams.safeParse(params)
      if (parsed.success) {
        unsafeHandler()
        throw new Error('Unguarded pairing reached the legacy handler')
      }
      throw new RuntimeClientError('invalid_argument', parsed.error.issues[0]!.message)
    })
    const flags = new Map<string, string | boolean>([
      ['address', '127.0.0.1'],
      ['mobile', mobile]
    ])

    await expect(
      PAIR_HANDLERS.pair!({ client, cwd: '/', flags, json: true })
    ).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: expect.stringContaining('Update the host')
    })
    expect(call).toHaveBeenCalledOnce()
    expect(unsafeHandler).not.toHaveBeenCalled()
  })
})
