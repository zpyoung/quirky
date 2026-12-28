// Hardcoded-color check for the mobile app, scoped by
// config/oxlint-design-system.json to mobile/** (theme-definition and
// brand-artwork files are exempted there). Only values bound to color-keyed
// style properties or color props are judged; categorical data palettes and
// state-keyed color maps are not style colors and stay silent.

const COLOR_TEXT =
  /^(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([^)]+\)|hsla?\([^)]+\))$/

function isColorKey(key) {
  // shadowColor is React Native elevation plumbing, not a theme surface color.
  return (
    key !== 'shadowColor' &&
    (key === 'color' ||
      key === 'background' ||
      key === 'fill' ||
      key === 'stroke' ||
      key.endsWith('Color'))
  )
}

function keyName(node) {
  if (!node || node.computed) {
    return null
  }
  if (node.key.type === 'Identifier') {
    return node.key.name
  }
  return node.key.type === 'Literal' ? node.key.value : null
}

function colorTexts(node) {
  if (!node) {
    return []
  }
  if (node.type === 'Literal') {
    return typeof node.value === 'string' ? [node.value] : []
  }
  if (node.type === 'TemplateLiteral') {
    return node.expressions.length === 0
      ? node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
      : []
  }
  if (node.type === 'ConditionalExpression') {
    return [...colorTexts(node.consequent), ...colorTexts(node.alternate)]
  }
  if (node.type === 'LogicalExpression') {
    return [...colorTexts(node.left), ...colorTexts(node.right)]
  }
  return []
}

export default {
  meta: { name: 'mobile-design-tokens' },
  rules: {
    'no-hardcoded-mobile-color': {
      create(context) {
        const check = (node, key, valueNode) => {
          const offender = colorTexts(valueNode).find((text) => COLOR_TEXT.test(text.trim()))
          if (offender) {
            context.report({
              node,
              message: `${key}: '${offender.trim()}': hardcoded mobile color — use a palette token from mobile/src/theme/mobile-theme.ts (colors / paletteForScheme), or add the token there for both schemes.`
            })
          }
        }
        return {
          Property(node) {
            const key = keyName(node)
            if (key && typeof key === 'string' && isColorKey(key)) {
              check(node, key, node.value)
            }
          },
          JSXOpeningElement(node) {
            for (const attribute of node.attributes ?? []) {
              if (attribute.type !== 'JSXAttribute') {
                continue
              }
              const key = attribute.name?.name ?? attribute.name?.local?.name
              if (!key || !isColorKey(key)) {
                continue
              }
              const value =
                attribute.value?.type === 'JSXExpressionContainer'
                  ? attribute.value.expression
                  : attribute.value
              if (value) {
                check(attribute, key, value)
              }
            }
          }
        }
      }
    }
  }
}
