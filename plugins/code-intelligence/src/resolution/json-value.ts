import { parseExpression } from '@babel/parser'
import type { Node } from '@babel/types'
import type { z } from 'zod'

export type Json = z.infer<ReturnType<typeof z.json>>

function valueOf(node: Node): Json {
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value
    case 'ArrayExpression':
      return node.elements.map((element) => (element ? valueOf(element) : null))
    case 'ObjectExpression':
      return Object.fromEntries(
        node.properties.flatMap((property) =>
          property.type === 'ObjectProperty' && property.key.type === 'StringLiteral'
            ? [[property.key.value, valueOf(property.value)]]
            : []
        )
      )
    default:
      return null
  }
}

/** Reads JSON with comments and trailing commas, which `tsconfig.json` allows. Nothing is run. */
export function parseJsonc(text: string): Json {
  return valueOf(parseExpression(text.replace(/^\uFEFF/, ''), { attachComment: false }))
}
