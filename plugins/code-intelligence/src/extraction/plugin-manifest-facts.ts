import { parseExpression } from '@babel/parser'
import type * as t from '@babel/types'
import { isContractName, propertyOf, writtenName } from './contract-name'
import { emptyFacts } from './fact-recorder'
import type { ModuleFacts, PluginDeclaration } from './module-facts'
import { SourceText } from './source-text'

type Kind = PluginDeclaration['kind']

/** Where a manifest declares each kind, and the fields that name it and the command behind it. */
const LISTS: readonly (readonly [
  field: string,
  kind: Kind,
  name: string,
  handler: string | null
])[] = [
  ['commands', 'command', 'id', 'id'],
  ['panelCommands', 'panel', 'id', 'id'],
  ['jobs', 'job', 'id', 'command'],
  ['chatWorkflows', 'workflow', 'id', 'handler'],
  ['provides', 'provides', 'name', 'handler'],
  ['exports', 'export', 'name', 'command'],
  ['requests', 'request', 'name', null],
  ['calls', 'call', 'name', null],
  ['liveResources', 'live_resource', 'type', 'handler']
]

function objectAt(node: t.Node | null, key: string): t.ObjectExpression | null {
  const value = node?.type === 'ObjectExpression' ? propertyOf(node, key) : null
  return value?.type === 'ObjectExpression' ? value : null
}

function itemsOf(node: t.Node | null): t.Node[] {
  return node?.type === 'ArrayExpression' ? node.elements.filter((one) => one !== null) : []
}

/** Reads a `quirky-plugin.json` as data. Its declarations are claims, not proof of a handler. */
export function pluginManifestFacts(text: string): ModuleFacts {
  const root = parseExpression(text)
  const source = new SourceText(text)
  const publisher = root.type === 'ObjectExpression' && writtenName(propertyOf(root, 'publisher'))
  const id = root.type === 'ObjectExpression' && writtenName(propertyOf(root, 'id'))
  if (!publisher || !id) {
    return emptyFacts('failed')
  }
  const contributes = objectAt(root, 'contributes')
  const declarations: PluginDeclaration[] = []
  const tools = contributes && propertyOf(contributes, 'tools')
  const command = writtenName(tools)
  if (tools && command) {
    declarations.push({
      kind: 'tool',
      name: command,
      version: null,
      handler: command,
      provider: null,
      consumers: [],
      range: source.range(tools)
    })
  }
  for (const [field, kind, nameField, handlerField] of LISTS) {
    for (const item of itemsOf(contributes && propertyOf(contributes, field))) {
      const name = item.type === 'ObjectExpression' && writtenName(propertyOf(item, nameField))
      if (item.type !== 'ObjectExpression' || !name) {
        continue
      }
      const version = propertyOf(item, 'version')
      declarations.push({
        kind,
        name,
        version: version?.type === 'NumericLiteral' ? version.value : null,
        handler: handlerField === null ? null : writtenName(propertyOf(item, handlerField)),
        provider: writtenName(propertyOf(item, 'pluginKey')),
        consumers: itemsOf(propertyOf(item, 'consumers')).flatMap((one) => writtenName(one) ?? []),
        range: source.range(item)
      })
    }
  }
  const key = `${publisher}.${id}`
  return isContractName(key)
    ? { ...emptyFacts('indexed'), plugin: { key, declarations } }
    : emptyFacts('failed')
}
