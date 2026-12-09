import { z } from 'zod'
import { MouseButton, MouseXY } from './browser-params'
import { OptionalFiniteNumber, OptionalPlainString } from './rpc-param-primitives'

export const MouseClick = MouseXY.extend({
  button: OptionalPlainString,
  radius: OptionalFiniteNumber,
  modifiers: MouseButton.shape.modifiers,
  fileChooserRefusal: z.literal(1).optional(),
  atomic: z.boolean().optional()
})
