const PREFIX = 'quirky://resources/'
const ID = /^(res|mem|lnk)_[0-9a-f-]{36}$/

export type SavedRoute = { of: 'resource' | 'membership' | 'association'; id: string }

/** Names a random ID only, so a copied link tells nothing about the project or the resource. */
export const routeTo = (id: string): string => `${PREFIX}${id}`

export function readRoute(text: string): SavedRoute | null {
  const route = text.trim()
  const id = route.startsWith(PREFIX) ? route.slice(PREFIX.length) : ''
  switch (ID.exec(id)?.[1]) {
    case 'res':
      return { of: 'resource', id }
    case 'mem':
      return { of: 'membership', id }
    case 'lnk':
      return { of: 'association', id }
    default:
      return null
  }
}
