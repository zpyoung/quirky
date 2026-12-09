import { z } from 'zod'
import { MouseXY } from './browser-params'
import { OptionalFiniteNumber, OptionalPlainString } from './rpc-param-primitives'

export const MouseModifiers = z
  .unknown()
  .transform((v) => (Array.isArray(v) ? v : undefined))
  .pipe(z.union([z.array(z.enum(['cmd', 'ctrl', 'alt', 'shift'])), z.undefined()]))
  .optional()

export const MouseClick = MouseXY.extend({
  button: OptionalPlainString,
  radius: OptionalFiniteNumber,
  modifiers: MouseModifiers,
  atomic: z.boolean().optional()
})
