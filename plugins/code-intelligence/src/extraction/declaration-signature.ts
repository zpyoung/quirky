import type * as t from '@babel/types'
import type { SourceText } from './source-text'
import { isFunctionNode, patternNames, withoutAssertions, type FunctionNode } from './syntax-node'

type SignatureNode = FunctionNode | t.TSDeclareFunction | t.TSDeclareMethod

/** Everything a caller can see. A default value only shows that the argument can be left out. */
export function functionSignature(source: SourceText, node: SignatureNode): string[] {
  const parameters = node.params.map((parameter) =>
    parameter.type === 'AssignmentPattern'
      ? `${source.sliceCode(parameter.left)} =`
      : source.sliceCode(parameter)
  )
  return [
    `${'async' in node && node.async ? 'async' : ''} ${'generator' in node && node.generator ? '*' : ''}`,
    node.typeParameters ? source.sliceCode(node.typeParameters) : '',
    ...parameters,
    node.returnType ? source.sliceCode(node.returnType) : ''
  ]
}

type ClassMember =
  | Exclude<t.ClassBody['body'][number], t.StaticBlock | t.TSIndexSignature>
  | t.TSParameterProperty

const accessOf = (node: ClassMember): string =>
  ('accessibility' in node && node.accessibility !== 'public' && node.accessibility) || ''

const isMarked = (node: ClassMember, modifier: 'abstract' | 'optional' | 'readonly'): boolean =>
  Reflect.get(node, modifier) === true

/** What decides, beside its type, who can use a member and how. */
export function memberModifiers(node: ClassMember): string {
  const marks = (['abstract', 'optional', 'readonly'] as const).filter((one) => isMarked(node, one))
  return [accessOf(node), ...marks].join(' ')
}

/** What code that extends, creates or stands in for a class has to provide, by name only: each
 *  member has its own signature. */
function requirements(source: SourceText, { body: { body } }: t.Class): string[] {
  const written = body.filter(
    (node) => node.type !== 'StaticBlock' && node.type !== 'TSIndexSignature'
  )
  const isConstructor = (node: ClassMember) => 'kind' in node && node.kind === 'constructor'
  const constructors = written.filter(isConstructor)
  const parameters = constructors.flatMap((node) => ('params' in node ? node.params : []))
  const members: ClassMember[] = [
    ...written.filter((node) => !isConstructor(node)),
    ...parameters.filter((node) => node.type === 'TSParameterProperty')
  ]
  // Nothing but a subclass can stand in for a class with a private or protected member.
  const isClosed = members.some(
    (node) => accessOf(node) !== '' || ('key' in node && node.key.type === 'PrivateName')
  )
  const isRequired = (node: ClassMember) =>
    isMarked(node, 'abstract') ||
    !(isClosed || isMarked(node, 'optional') || ('static' in node && node.static))
  const needsArguments = parameters.length > 0 || constructors.some((node) => accessOf(node) !== '')
  return [
    `${isClosed ? 'closed' : ''} ${needsArguments ? 'new' : ''}`,
    ...body.flatMap((node) => (node.type === 'TSIndexSignature' ? source.sliceCode(node) : [])),
    ...new Set(
      members
        .filter(isRequired)
        .flatMap((node) =>
          'key' in node ? source.sliceCode(node.key) : patternNames(node.parameter)
        )
        .toSorted()
    )
  ]
}

export function classSignature(source: SourceText, node: t.Class): string[] {
  return [
    node.type === 'ClassDeclaration' && node.abstract ? 'abstract' : '',
    ...[node.typeParameters, node.superClass, node.superTypeArguments].map((part) =>
      part ? source.sliceCode(part) : ''
    ),
    ...(node.implements ?? []).map((part) => source.sliceCode(part)),
    ...requirements(source, node)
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
    return [source.sliceCode(node)]
  }
  return node.properties.flatMap((property) => {
    if (property.type === 'SpreadElement') {
      return [source.sliceCode(property)]
    }
    const shape = property.type === 'ObjectMethod' ? property : property.value
    return [source.sliceCode(property.key), ...valueSignature(source, shape)]
  })
}

export function variableSignature(source: SourceText, node: t.VariableDeclarator): string[] {
  const { typeAnnotation } = node.id.type === 'VoidPattern' ? {} : node.id
  if (typeAnnotation) {
    return [source.sliceCode(typeAnnotation)]
  }
  return node.init ? valueSignature(source, node.init) : []
}
