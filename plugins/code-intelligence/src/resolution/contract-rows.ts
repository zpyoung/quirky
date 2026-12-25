import { digestOf } from '../content-digest'
import type { HandoffTransport, ModuleFacts, PluginDeclaration } from '../extraction/module-facts'
import { isTestPath } from '../flow/consumer-surface'
import { bridgeName } from './link-keys'
import type { LinkedHandoff, LinkTarget, ModuleLinks } from './module-links'

/** One contract a module answers or uses, as a list of capabilities needs it. */
export type ContractRow = {
  role: 'send' | 'handle'
  transport: HandoffTransport
  /** The name in the source, or where the constant that holds it is declared. */
  name: string
  /** False for a constant or a template, whose text the index doesn't have. */
  literal: boolean
  /** Digest of the text, so a literal and a constant that holds it meet. */
  digest: string | null
  /** The plugin that answers. For a sender, by the digest of its key. */
  provider: string | null
  version: number | null
  /** The function that answers, in whichever file it is. */
  path: string | null
  symbol: string | null
  line: number
}

/** How a manifest entry can be asked for. The other kinds are what a plugin asks of others. */
const PROVIDED: ReadonlyMap<PluginDeclaration['kind'], HandoffTransport> = new Map([
  ['provides', 'plugin-request'],
  ['export', 'plugin-export'],
  ['job', 'plugin-job'],
  ['command', 'plugin-command'],
  ['tool', 'plugin-command'],
  ['panel', 'plugin-command'],
  ['workflow', 'plugin-command'],
  ['live_resource', 'plugin-command']
])

function digestIn(names: readonly string[]): string | null {
  return names.find((name) => name.startsWith('='))?.slice(1) ?? null
}

function functionOf(target: LinkTarget | undefined): Pick<ContractRow, 'path' | 'symbol'> {
  return target?.to === 'symbol'
    ? { path: target.path, symbol: target.symbol }
    : { path: null, symbol: null }
}

function declaredRows({ plugin }: ModuleFacts): ContractRow[] {
  const rows = new Map<string, ContractRow>()
  for (const { kind, name: own, version, handler, range } of plugin?.declarations ?? []) {
    const transport = PROVIDED.get(kind)
    // A manifest lists one command under several headings, and all of them start the same code.
    const name = transport === 'plugin-command' ? handler : own
    const key = `${transport} ${name} ${version}`
    if (transport && name && !rows.has(key)) {
      rows.set(key, {
        role: 'handle',
        transport,
        name,
        literal: true,
        digest: digestOf(name),
        provider: plugin!.key,
        version: transport === 'plugin-command' ? null : version,
        path: null,
        symbol: null,
        line: range[0]
      })
    }
  }
  return [...rows.values()]
}

function providerDigest({ providers = [] }: LinkedHandoff): string | null {
  return digestIn(providers)
}

/** The contracts in one module. Code that only tests use answers and relies on nothing. */
export function contractRowsOf(
  path: string,
  facts: ModuleFacts,
  links: ModuleLinks
): ContractRow[] {
  if (isTestPath(path)) {
    return []
  }
  const rows = declaredRows(facts)
  for (const [at, { call, transport, role, name, version }] of facts.handoffs.entries()) {
    const linked = links.handoffs[at]!
    const { names, handler, exposes = [] } = linked
    const line = facts.calls[call]!.range[0]
    const common = { role, transport, line, provider: null, version: null }
    for (const { name: member, target } of exposes) {
      const digest = digestOf(member)
      rows.push({
        ...common,
        name: member,
        literal: true,
        digest,
        ...functionOf(links.targets[target])
      })
    }
    // A plugin's manifest names its commands, and a bridge is what it exposes.
    if (transport === 'preload-bridge' || (role === 'handle' && transport === 'plugin-command')) {
      continue
    }
    const shown = name.to === 'pattern' ? name.parts.join('*') : names[0]
    if (shown !== undefined) {
      rows.push({
        ...common,
        name: shown,
        literal: name.to === 'name',
        digest: digestIn(names),
        ...(role === 'send' ? { provider: providerDigest(linked), version: version ?? null } : {}),
        ...functionOf(handler === undefined ? undefined : links.targets[handler])
      })
    }
  }
  for (const [at, { target }] of links.calls.entries()) {
    const bridge = bridgeName(links.targets[target]!)
    if (bridge !== null) {
      rows.push({
        role: 'send',
        transport: 'preload-bridge',
        name: bridge,
        literal: true,
        digest: digestOf(bridge),
        provider: null,
        version: null,
        path: null,
        symbol: null,
        line: facts.calls[at]!.range[0]
      })
    }
  }
  return rows
}
