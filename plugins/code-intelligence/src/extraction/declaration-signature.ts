import type * as t from '@babel/types'
import type { SourceText } from './source-text'
import { isFunctionNode, withoutAssertions, type FunctionNode } from './syntax-node'

type SignatureNode = FunctionNode | t.TSDeclareFunction | t.TSDeclareMethod

/** Everything a caller can see. A default value only shows that the argument can be left out. */
export function functionSignature(source: SourceText, node: SignatureNode): string[] {
  const parameters = node.params.map((parameter) =>
    parameter.type === 'AssignmentPattern'
      ? `${source.slice(parameter.left)} =`
      : source.slice(parameter)
  )
  return [
    `${'async' in node && node.async ? 'async' : ''} ${'generator' in node && node.generator ? '*' : ''}`,
    node.typeParameters ? source.slice(node.typeParameters) : '',
    ...parameters,
    node.returnType ? source.slice(node.returnType) : ''
  ]
}

export function classSignature(source: SourceText, node: t.Class): string[] {
  return [
    node.type === 'ClassDeclaration' && node.abstract ? 'abstract' : '',
    ...[node.typeParameters, node.superClass, node.superTypeArguments].map((part) =>
      part ? source.slice(part) : ''
    ),
    ...(node.implements ?? []).map((part) => source.slice(part))
  ]
}

/** A value without a type annotation shows its own shape, but never the bodies inside it. */
export function valueSignature(source: SourceText, value: t.Node): string[] {
  const node = withoutAssertions(value)
  if (isFunctionNode(node)) {
    return functionSignature(source, node)
  }
  if (node.type === 'ClassExpression') {
    return classSignature(source, node)
  }
  if (node.type !== 'ObjectExpression') {
    return [source.slice(node)]
  }
  return node.properties.flatMap((property) => {
    if (property.type === 'SpreadElement') {
      return [source.slice(property)]
    }
    const shape = property.type === 'ObjectMethod' ? property : property.value
    return [source.slice(property.key), ...valueSignature(source, shape)]
  })
}

export function variableSignature(source: SourceText, node: t.VariableDeclarator): string[] {
  const { typeAnnotation } = node.id.type === 'VoidPattern' ? {} : node.id
  if (typeAnnotation) {
    return [source.slice(typeAnnotation)]
  }
  return node.init ? valueSignature(source, node.init) : []
}
