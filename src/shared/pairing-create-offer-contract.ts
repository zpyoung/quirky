import { z } from 'zod'

export const PAIRING_CREATE_OFFER_METHOD = 'pairing.createOffer'

export const PairingCreateOfferParamsSchema = z
  .object({
    scope: z.enum(['mobile', 'runtime']),
    address: z.string().min(1).max(512).optional(),
    grantDesktopControl: z.boolean().optional(),
    rotate: z.boolean().optional()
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
