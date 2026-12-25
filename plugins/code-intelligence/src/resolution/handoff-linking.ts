import { digestOf } from '../content-digest'
import type { ContractName, HandoffFact, Reference } from '../extraction/module-facts'
import type { View } from './module-linker'
import type { LinkedHandoff, LinkTarget } from './module-links'

type Linking = {
  read: (target: Reference) => LinkTarget
  view: (path: string) => View | null
  /** Follows one symbol of a module to where it is declared. */
  symbol: (view: View, symbol: number) => LinkTarget
  intern: (target: LinkTarget) => number
}

/** More functions than any preload script hands out. */
const MAX_EXPOSED = 5000
const MAX_EXPOSED_DEPTH = 6

export function symbolKey(path: string, symbol: string): string {
  return `${path}#${symbol}`
}

/** Stands for a name, so that a literal and a constant that holds it match without its text. */
export function digestKey(name: string): string {
  return name.startsWith('=') ? name : `=${digestOf(name)}`
}

/** Whether a handoff that is known under these names uses this one. */
export function isNamed(names: readonly string[], name: string): boolean {
  return names.includes(name) || names.includes(digestKey(name))
}

/** A constant by where it is declared, the longest part of the reference that is a symbol, and by what it holds. */
function constantKeys(constant: Reference, { read, view }: Linking): string[] {
  const { members } = constant
  const least = constant.to === 'import' ? 1 : 0
  for (let length = members.length; length >= least; length -= 1) {
    const found = read({ ...constant, members: members.slice(0, length) })
    if (found.to === 'symbol' && found.certainty === 'exact') {
      const rest = members.slice(length)
      const { holds } = view(found.path)?.symbols.find(({ name }) => name === found.symbol) ?? {}
      const held = holds && Object.entries(holds).find(([member]) => member === rest.join('.'))
      return [
        [symbolKey(found.path, found.symbol), ...rest].join('.'),
        ...(held ? [`=${held[1]}`] : [])
      ]
    }
  }
  return []
}

function namesOf(name: ContractName, linking: Linking): string[] {
  const written = name.to === 'name' ? [name.name, digestKey(name.name)] : []
  const constant = name.to === 'name' || name.to === 'constant' ? name.constant : undefined
  return [...new Set([...written, ...(constant ? constantKeys(constant, linking) : [])])]
}

function scopeKey(target: LinkTarget): string | null {
  switch (target.to) {
    case 'symbol':
      return target.certainty === 'reassigned' ? null : symbolKey(target.path, target.symbol)
    case 'global':
      return `global:${target.members.join('.')}`
    case 'external':
      return `external:${[target.specifier, ...target.members].join('.')}`
    default:
      return null
  }
}

/** Every member an object holds, followed to where each is declared. */
function exposed(root: string, target: LinkTarget, linking: Linking): LinkedHandoff['exposes'] {
  const found: { name: string; target: number }[] = []
  const follow = (name: string, at: LinkTarget, depth: number): void => {
    if (found.length >= MAX_EXPOSED) {
      return
    }
    const view = at.to === 'symbol' && at.kind === 'object' ? linking.view(at.path) : null
    const symbol = at.to === 'symbol' ? at.symbol : null
    const parent = view?.symbols.findIndex((one) => one.name === symbol) ?? -1
    if (at.to !== 'symbol' || !view || parent === -1) {
      found.push({ name, target: linking.intern(at) })
      return
    }
    if (depth === MAX_EXPOSED_DEPTH) {
      return
    }
    for (const member of view.members.get(parent) ?? []) {
      const { member: key } = view.symbols[member]!
      if (key !== undefined) {
        follow(`${name}.${key}`, linking.symbol(view, member), depth + 1)
      }
    }
  }
  follow(root, target, 0)
  return found
}

export function linkedHandoff(handoff: HandoffFact, linking: Linking): LinkedHandoff {
  const { transport, name, provider, scope, handler } = handoff
  const names = namesOf(name, linking)
  const target = handler && linking.read(handler)
  const [root] = names
  return {
    names,
    ...(provider ? { providers: namesOf(provider, linking) } : {}),
    ...(scope ? { scope: scopeKey(linking.read(scope)) } : {}),
    ...(target ? { handler: linking.intern(target) } : {}),
    ...(transport === 'preload-bridge' && target && root !== undefined
      ? { exposes: exposed(root, target, linking) }
      : {})
  }
}
