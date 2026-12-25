import type * as t from '@babel/types'
import type { FactRecorder, Frame } from './fact-recorder'
import { withMembers, type ImportFact, type Reference } from './module-facts'
import { keyName, withoutAssertions } from './syntax-node'

function dynamic(reason: Extract<Reference, { to: 'dynamic' }>['reason']): Reference {
  return { to: 'dynamic', reason, members: [] }
}

/** Says what an expression names, using only this file. */
export class ExpressionReader {
  /** Declarations and inline functions by their node, so each is numbered once. */
  readonly symbols = new Map<t.Node, number>()
  private readonly imports = new Map<t.Node, number>()

  constructor(private readonly recorder: FactRecorder) {}

  symbol(symbol: number): Reference {
    return { to: 'symbol', symbol, members: [] }
  }

  import(node: t.Node, fact: Omit<ImportFact, 'range'>): number {
    const { facts, source } = this.recorder
    facts.imports.push({ ...fact, range: source.range(node) })
    const index = facts.imports.length - 1
    this.imports.set(node, index)
    return index
  }

  /** The module an `import(…)` or `require(…)` loads, recorded the first time it is asked for. */
  loadedModule(node: t.Node, frame: Frame): Reference | null {
    const known = this.imports.get(node)
    if (known !== undefined) {
      return { to: 'import', import: known, members: [] }
    }
    let kind: ImportFact['kind']
    let argument: t.Node | undefined
    if (node.type === 'ImportExpression') {
      kind = 'dynamic'
      argument = node.source
    } else if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'require' &&
      !frame.scope.find('require')
    ) {
      kind = 'require'
      argument = node.arguments[0]
    } else {
      return null
    }
    const specifier = argument?.type === 'StringLiteral' ? argument.value : null
    const { owner } = frame
    return {
      to: 'import',
      import: this.import(node, { specifier, kind, owner, names: [] }),
      members: []
    }
  }

  read(expression: t.Node, frame: Frame): Reference {
    const node = withoutAssertions(expression)
    switch (node.type) {
      case 'Identifier':
        return this.named(node.name, frame)
      case 'JSXIdentifier':
        return this.named(node.name, frame)
      case 'JSXMemberExpression':
        return withMembers(this.read(node.object, frame), [node.property.name])
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const member = keyName(node.property, node.computed)
        return member === null
          ? dynamic('computed_member')
          : withMembers(this.read(node.object, frame), [member])
      }
      case 'ThisExpression':
        return frame.self ?? dynamic('this_value')
      case 'Super':
        return frame.self?.to === 'symbol'
          ? { ...frame.self, inherited: true }
          : dynamic('this_value')
      case 'AwaitExpression':
        return this.loadedModule(withoutAssertions(node.argument), frame) ?? dynamic('expression')
      default: {
        const symbol = this.symbols.get(node)
        return symbol === undefined
          ? (this.loadedModule(node, frame) ?? dynamic('expression'))
          : this.symbol(symbol)
      }
    }
  }

  private named(name: string, frame: Frame): Reference {
    const found = frame.scope.find(name)
    return found
      ? (found.binding.target ?? dynamic('local_value'))
      : { to: 'global', members: [name] }
  }
}

type BoundName = {
  name: string
  /** Where in the value the name comes from. Null when a default or a rest makes that unclear. */
  members: string[] | null
}

/** The names a destructuring pattern introduces and the member each of them stands for. */
export function patternBindings(pattern: t.Node, members: string[] | null = []): BoundName[] {
  switch (pattern.type) {
    case 'Identifier':
      return [{ name: pattern.name, members }]
    case 'ObjectPattern':
      return pattern.properties.flatMap((property) => {
        if (property.type === 'RestElement') {
          return patternBindings(property.argument, null)
        }
        const key = keyName(property.key, property.computed)
        return patternBindings(property.value, members && key !== null ? [...members, key] : null)
      })
    case 'ArrayPattern':
      return pattern.elements.flatMap((element) => (element ? patternBindings(element, null) : []))
    case 'AssignmentPattern':
      return patternBindings(pattern.left, null)
    case 'RestElement':
      return patternBindings(pattern.argument, null)
    default:
      return []
  }
}
