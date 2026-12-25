import type { ModuleFacts } from '../extraction/module-facts'
import { symbolKey } from './handoff-linking'
import type { LinkTarget, ModuleLinks } from './module-links'

/** What finds the modules that mention something, without reading the others. */
export const linkKey = {
  /** Calls, hands over, imports or exposes a symbol. */
  uses: (path: string, symbol: string) => `uses ${symbolKey(path, symbol)}`,
  sends: (transport: string, name: string) => `sends ${transport} ${name}`,
  handles: (transport: string, name: string) => `handles ${transport} ${name}`,
  /** Sends or registers under a name only running the code can tell. */
  openSends: (transport: string) => `open-sends ${transport}`,
  /** Sends a template with fixed parts, one of the names above. */
  sendPatterns: (transport: string) => `send-patterns ${transport}`,
  openHandles: (transport: string) => `open-handles ${transport}`,
  /** Has a method of this name, or calls one on a value nobody can place. */
  member: (name: string) => `member ${name}`,
  memberCall: (name: string) => `member-call ${name}`,
  /** Has a function that does exactly this, so one that moved can be found again. */
  code: (digest: string) => `code ${digest}`,
  manifests: 'manifests'
}

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(['window', 'globalThis', 'self'])
const MEMBER_KINDS: ReadonlySet<string> = new Set(['method', 'callback', 'function'])

/** The bridge member a call on `window` names: `api.list` for `window.api.list()`. */
export function bridgeName(target: LinkTarget): string | null {
  const [root, ...rest] = target.to === 'global' ? target.members : []
  return root !== undefined && GLOBAL_OBJECTS.has(root) && rest.length >= 2 ? rest.join('.') : null
}

/** Everything one module can be found under. */
export function linkKeysOf(path: string, facts: ModuleFacts, links: ModuleLinks): string[] {
  const keys = new Set<string>()
  const mention = (at: number) => {
    const target = links.targets[at]!
    const symbols =
      target.to === 'symbol' ? [target] : target.to === 'ambiguous' ? target.candidates : []
    for (const one of symbols) {
      // A reader looks at the module that declares a symbol anyway.
      if (one.path !== path) {
        keys.add(linkKey.uses(one.path, one.symbol))
      }
    }
  }
  for (const { target, passes } of links.calls) {
    mention(target)
    passes.forEach(mention)
    const callee = links.targets[target]!
    const bridge = bridgeName(callee)
    if (bridge !== null) {
      keys.add(linkKey.sends('preload-bridge', bridge))
    }
    const member = callee.to === 'dynamic' ? callee.members.at(-1) : undefined
    if (member !== undefined) {
      keys.add(linkKey.memberCall(member))
    }
  }
  links.names.flat().forEach(mention)
  for (const { kind, member, code } of facts.symbols) {
    if (member !== undefined && MEMBER_KINDS.has(kind)) {
      keys.add(linkKey.member(member))
    }
    if (code !== undefined) {
      keys.add(linkKey.code(code))
    }
  }
  for (const [at, { transport, role, name: sent }] of facts.handoffs.entries()) {
    const { names, handler, exposes = [] } = links.handoffs[at]!
    const [named, open] =
      role === 'send' ? [linkKey.sends, linkKey.openSends] : [linkKey.handles, linkKey.openHandles]
    names.forEach((name) => keys.add(named(transport, name)))
    if (names.length === 0 && transport !== 'event') {
      keys.add(open(transport))
      if (role === 'send' && sent.to === 'pattern') {
        keys.add(linkKey.sendPatterns(transport))
      }
    }
    if (handler !== undefined) {
      mention(handler)
    }
    for (const { name, target } of exposes) {
      keys.add(linkKey.handles(transport, name))
      mention(target)
    }
  }
  if (facts.plugin) {
    keys.add(linkKey.manifests)
  }
  return [...keys].sort()
}
