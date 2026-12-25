import { z } from 'zod'

const PREFIX = 'quirky://resources/'
const routeSchema = z
  .templateLiteral([PREFIX, z.string()])
  .transform((route) => route.slice(PREFIX.length))
  .pipe(z.string().regex(/^(?:res|mem)_[0-9a-f-]{36}$/))

export type SavedRoute = { of: 'resource' | 'membership'; id: string }

/** Names a random ID only, so a copied link tells nothing about the project or the resource. */
export const routeTo = (id: string): string => `${PREFIX}${id}`

export function readRoute(text: string): SavedRoute | null {
  const { data: id } = routeSchema.safeParse(text.trim())
  return id ? { of: id.startsWith('mem_') ? 'membership' : 'resource', id } : null
}
