import type { HandoffTransport } from '../extraction/module-facts'
import type { FlowNode, IndexedModule, IndexedModules } from '../flow/indexed-modules'
import { promiseUse } from './promise-use'

/** How far functions that return what another one gives are followed. */
const MAX_RETURNS = 4

const ANSWERED: ReadonlySet<HandoffTransport> = new Set([
  'electron-ipc',
  'runtime-rpc',
  'plugin-command',
  'plugin-request',
  'plugin-export'
])

/** What a message that crosses a boundary gives its sender. */
export function sentOver(
  module: IndexedModule,
  at: number,
  transport: HandoffTransport
): 'answered' | 'one_way' | 'direct' {
  // Emitting runs the listeners at once. A bridge only passes on what is behind it.
  if (transport === 'event' || transport === 'preload-bridge') {
    return 'direct'
  }
  const method = module.facts.calls[at]!.target.members.at(-1)
  return ANSWERED.has(transport) && !(transport === 'electron-ipc' && method === 'send')
    ? 'answered'
    : 'one_way'
}

/** Says whether a call gives a promise, from what it calls and from how its answer is used. */
export class CallNature {
  constructor(private readonly modules: IndexedModules) {}

  of(module: IndexedModule, at: number, depth = 0): 'sync' | 'async' | 'one_way' | 'unknown' {
    const { facts, links } = module
    const sent = facts.handoffs.find(({ call, role }) => call === at && role === 'send')
    const over = sent ? sentOver(module, at, sent.transport) : 'direct'
    if (over !== 'direct') {
      return over === 'answered' ? 'async' : 'one_way'
    }
    const use = promiseUse(module, at)
    if (use.way === 'chained' || use.way === 'joined') {
      return 'async'
    }
    const target = module.target(links.calls[at]!.target)
    if (target.to === 'global' && target.members.at(-1) === 'fetch') {
      return 'async'
    }
    const node = target.to === 'symbol' ? this.modules.node(target) : null
    return node ? this.answer(node, depth) : 'unknown'
  }

  /** What calling a function gives. */
  answer({ module, symbol }: FlowNode, depth = 0): 'sync' | 'async' | 'unknown' {
    const { symbols, exits, calls } = module.facts
    const { async, kind, code } = symbols[symbol!]!
    if (async) {
      return 'async'
    }
    if (code === undefined || (kind !== 'function' && kind !== 'method' && kind !== 'callback')) {
      return kind === 'class' ? 'sync' : 'unknown'
    }
    const given = exits.filter(({ kind: way, owner }) => way === 'return' && owner === symbol)
    const returned = calls.flatMap(({ owner }, at) =>
      owner === symbol && promiseUse(module, at).way === 'returned' ? [at] : []
    )
    const natures = returned.map((at) =>
      depth < MAX_RETURNS ? this.of(module, at, depth + 1) : 'unknown'
    )
    if (natures.includes('async')) {
      return 'async'
    }
    // A returned variable can hold a promise too.
    const plain = given.every(({ value }) => value?.is !== 'name' && value?.is !== 'other')
    return plain && natures.every((nature) => nature === 'sync') ? 'sync' : 'unknown'
  }
}
