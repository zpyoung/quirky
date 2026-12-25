import { z } from 'zod'

/** A link someone can open. One that carries a password must not be stored. */
export const evidenceUrl = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine((url) => !new URL(url).username && !new URL(url).password)
