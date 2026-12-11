import { z } from 'zod'

export const PAIRING_CREATE_OFFER_METHOD = 'pairing.createOffer'
export const PAIRING_OFFER_MIN_TTL_SECONDS = 60
export const PAIRING_OFFER_MAX_TTL_SECONDS = 30 * 24 * 60 * 60

export const PairingCreateOfferParamsSchema = z
  .object({
    scope: z.enum(['mobile', 'runtime']),
    address: z.string().min(1).max(512).optional(),
    grantDesktopControl: z.boolean().optional(),
    rotate: z.boolean().optional(),
    // Older hosts reject this field before running the handler that could rebind the listener.
    preserveListener: z.literal(true).optional(),
    // Older hosts reject unknown keys, so the CLI sends this only when --ttl is given.
    ttlSeconds: z
      .number()
      .int()
      .min(PAIRING_OFFER_MIN_TTL_SECONDS)
      .max(PAIRING_OFFER_MAX_TTL_SECONDS)
      .optional()
  })
  .strict()
  .refine((params) => params.scope === 'runtime' || params.grantDesktopControl !== true, {
    message: 'desktop control can be granted only to a runtime client'
  })

export type PairingCreateOfferParams = z.infer<typeof PairingCreateOfferParamsSchema>

export type PairingCreateOfferResult =
  | {
      available: true
      scope: 'mobile' | 'runtime'
      pairingUrl: string
      endpoint: string
      deviceId: string
      webClientUrl: string | null
      /** Terminal QR text for mobile offers; runtime clients paste the URL. */
      qr: string | null
    }
  | { available: false; reason: string; guidance: string }
