import type { Operand, Reference } from '../extraction/module-facts'
import type { FlowNode, IndexedModule, IndexedModules } from '../flow/indexed-modules'
import type { LinkTarget } from '../resolution/module-links'
import type { OperandView } from './behavior-contract'

/** Constants that only name other constants. More than this is no code a person wrote. */
const MAX_ALIASES = 4

export type HeldNumber = { value: number; node: FlowNode; label: string }

/** Finds the declarations that conditions and arguments name, and the numbers those hold. */
export class NamedValues {
  constructor(private readonly modules: IndexedModules) {}

  /** The declaration a reference names, and the members read from it. */
  declaration(
    module: IndexedModule,
    ref: Reference | undefined
  ): { node: FlowNode; members: readonly string[] } | null {
    if (ref?.to === 'symbol') {
      return { node: { module, symbol: ref.symbol }, members: ref.members }
    }
    if (ref?.to !== 'import') {
      return null
    }
    const [imported, ...members] = ref.members
    const at = module.facts.imports[ref.import]!.names.findIndex((one) => one.imported === imported)
    const name = module.links.names[ref.import]?.[at]
    const target = name === undefined ? null : module.target(name)
    const node = target?.to === 'symbol' ? this.modules.node(target) : null
    return node && { node, members }
  }

  /** The number a link leads to, when nothing can give it another value. */
  linked(target: LinkTarget): HeldNumber | null {
    const node =
      target.to === 'symbol' && target.certainty === 'exact' ? this.modules.node(target) : null
    return node && this.held(node, [])
  }

  number(module: IndexedModule, operand: Operand | undefined): HeldNumber | null {
    const found = operand?.is === 'name' ? this.declaration(module, operand.ref) : null
    return found && this.held(found.node, found.members)
  }

  view(module: IndexedModule, operand: Operand): OperandView {
    if (operand.is === 'name') {
      const held = this.number(module, operand)
      return held
        ? { is: 'number', value: held.value, label: operand.label }
        : { is: 'name', label: operand.label }
    }
    return operand.is === 'call' ? { is: 'call', label: operand.label } : operand
  }

  private held({ module, symbol }: FlowNode, members: readonly string[]): HeldNumber | null {
    let at = module
    let index = symbol
    for (let hops = 0; hops <= MAX_ALIASES && index !== null; hops += 1) {
      const { reassigned, numbers, name } = at.facts.symbols[index]!
      const value = reassigned ? undefined : numbers?.[members.join('.')]
      if (value !== undefined) {
        const label = [name, ...members].join('.')
        return { value, node: { module: at, symbol: index }, label }
      }
      const alias = at.links.symbols.find((one) => one.symbol === index)?.alias
      const target = reassigned || alias === undefined ? null : at.target(alias)
      const next = target?.to === 'symbol' ? this.modules.node(target) : null
      if (!next) {
        return null
      }
      at = next.module
      index = next.symbol
    }
    return null
  }
}
