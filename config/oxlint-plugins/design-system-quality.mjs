// Design-system rules for the changed-lines gate (config/oxlint-design-system.json). Token rules
// judge one literal; focus/motion judge only literals written directly in one className and bail
// out when that expression references anything unresolved (variables, spreads, members).

function tokenParts(token) {
  const variants = []
  let depth = 0
  let part = ''
  for (const char of token.startsWith('!') ? token.slice(1) : token) {
    if (char === '[') {
      depth += 1
    } else if (char === ']') {
      depth = Math.max(0, depth - 1)
    }
    if (char === ':' && depth === 0) {
      variants.push(part)
      part = ''
    } else {
      part += char
    }
  }
  const plain = part.endsWith('!') ? part.slice(0, -1) : part
  return { token, className: plain, variants }
}

function literalTexts(node) {
  if (node?.type === 'Literal') {
    return typeof node.value === 'string' ? [node.value] : []
  }
  if (node?.type !== 'TemplateLiteral') {
    return []
  }
  return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw)
}

function unwrap(node) {
  return [
    'TSAsExpression',
    'TSSatisfiesExpression',
    'TSNonNullExpression',
    'ChainExpression'
  ].includes(node?.type)
    ? unwrap(node.expression)
    : node
}

function attributeName(attribute) {
  return attribute?.name?.name ?? attribute?.name?.local?.name ?? null
}

function elementName(openingElement) {
  const name = openingElement.name
  if (name?.type === 'JSXIdentifier') {
    return name.name
  }
  return name?.type === 'JSXMemberExpression' ? (name.property?.name ?? null) : null
}

// String literals written directly in a className expression. Anything the
// expression merely references (identifier, member, spread) makes it
// unresolved, and callers bail instead of guessing at the missing half.
function classTextsInExpression(node, state) {
  const current = unwrap(node)
  if (!current) {
    return
  }
  if (current.type === 'Literal' || current.type === 'TemplateLiteral') {
    state.texts.push(...literalTexts(current))
    if (current.type === 'TemplateLiteral') {
      for (const expression of current.expressions) {
        classTextsInExpression(expression, state)
      }
    }
    return
  }
  if (current.type === 'JSXExpressionContainer') {
    classTextsInExpression(current.expression, state)
    return
  }
  if (current.type === 'CallExpression') {
    for (const argument of current.arguments) {
      classTextsInExpression(argument, state)
    }
    return
  }
  if (current.type === 'ConditionalExpression') {
    classTextsInExpression(current.consequent, state)
    classTextsInExpression(current.alternate, state)
    return
  }
  if (current.type === 'LogicalExpression') {
    if (current.operator !== '&&') {
      classTextsInExpression(current.left, state)
    }
    classTextsInExpression(current.right, state)
    return
  }
  if (current.type === 'BinaryExpression') {
    classTextsInExpression(current.left, state)
    classTextsInExpression(current.right, state)
    return
  }
  if (current.type === 'ArrayExpression') {
    for (const element of current.elements) {
      classTextsInExpression(element, state)
    }
    return
  }
  if (
    current.type === 'Identifier' ||
    current.type === 'MemberExpression' ||
    current.type === 'SpreadElement'
  ) {
    state.unresolved = true
  }
}

function elementClassTokens(openingElement) {
  const state = { texts: [], unresolved: false }
  for (const attribute of openingElement.attributes ?? []) {
    if (attribute.type === 'JSXSpreadAttribute') {
      state.unresolved = true
    } else if (attributeName(attribute) === 'className') {
      if (attribute.value?.type === 'Literal') {
        state.texts.push(...literalTexts(attribute.value))
      } else if (attribute.value?.type === 'JSXExpressionContainer') {
        classTextsInExpression(attribute.value.expression, state)
      }
    }
  }
  const tokens = state.texts.flatMap((text) => text.split(/\s+/).filter(Boolean).map(tokenParts))
  return state.unresolved ? null : tokens
}

const LENGTH = /^[-\d.]+(?:px|rem|em|pt|vw|vh|svw|svh|dvw|dvh|%)$/

// Inner text of an arbitrary-value utility, e.g. '13px' from 'text-[13px]'.
// The prefix is followed by '-['; slicing past the prefix alone would leave
// a leading '-' that the bracket pattern must not have to absorb.
function arbitraryContent(className, prefix) {
  if (!className.startsWith(`${prefix}-[`)) {
    return null
  }
  return /^\[(.*)\]$/.exec(className.slice(prefix.length + 1))?.[1] ?? null
}

function typographyOffense(className) {
  let content = arbitraryContent(className, 'text')
  if (content !== null) {
    if (content.includes('var(--') || content.startsWith('color:')) {
      return null
    }
    const value = content.startsWith('length:') ? content.slice(7) : content
    return LENGTH.test(value) || /^[\d.]+$/.test(value)
      ? 'Use a named type step (text-3xs, text-2xs, text-xs, text-sm, ...) from docs/STYLEGUIDE.md "Typography", not an arbitrary size.'
      : null
  }
  for (const [prefix, message] of [
    [
      'leading',
      'Use a named leading step (leading-none, leading-tight, ...) instead of an arbitrary line-height.'
    ],
    // tracking-[0.05em] is the documented uppercase-label recipe.
    [
      'tracking',
      'Use a named tracking step or the documented tracking-[0.05em] recipe in docs/STYLEGUIDE.md.'
    ]
  ]) {
    content = arbitraryContent(className, prefix)
    if (content === null) {
      continue
    }
    if (prefix === 'tracking' && content === '0.05em') {
      return null
    }
    return !content.includes('var(--') && (LENGTH.test(content) || /^[\d.]+$/.test(content))
      ? message
      : null
  }
  content = arbitraryContent(className, 'font')
  return content !== null && /^\d+$/.test(content)
    ? 'Use a named weight (font-medium, font-semibold, ...) instead of an arbitrary numeric weight.'
    : null
}

const UNDOCUMENTED_SHADOWS = new Set([
  'shadow-sm',
  'shadow-md',
  'shadow-lg',
  'shadow-xl',
  'shadow-2xl',
  'shadow-inner'
])

function shadowOffense(className) {
  if (className.startsWith('shadow-[')) {
    const content = arbitraryContent(className, 'shadow')
    return content !== null && !content.includes('var(--')
      ? 'Use a documented elevation (border, shadow-xs, shadow-floating); add a new level as a token in main.css per docs/STYLEGUIDE.md "Elevation & shadows".'
      : null
  }
  return UNDOCUMENTED_SHADOWS.has(className)
    ? 'shadow-sm/md/lg/xl/2xl/inner are not documented levels: use border, shadow-xs, or shadow-floating (docs/STYLEGUIDE.md "Elevation & shadows").'
    : null
}

function isRemovalPlain(className) {
  return (
    ['outline-none', 'outline-hidden', 'outline-0', 'ring-0'].includes(className) ||
    /^outline-\[(?:0|none|0px)\]$/.test(className)
  )
}

function focusOffense(tokens) {
  const removal = tokens.find(
    (token) =>
      isRemovalPlain(token.className) &&
      (token.variants.length === 0 || token.variants.some((variant) => variant.includes('focus')))
  )
  if (!removal) {
    return null
  }
  const replaced = tokens.some((token) => {
    if (isRemovalPlain(token.className)) {
      return false
    }
    if (
      token.className === 'ring' ||
      (token.className.startsWith('ring-') && !token.className.startsWith('ring-offset-')) ||
      (token.className.startsWith('outline-') && !token.className.startsWith('outline-offset-'))
    ) {
      return true
    }
    if (!token.variants.some((variant) => variant.includes('focus'))) {
      return false
    }
    const focusedBorder =
      token.className.startsWith('border-') &&
      !['border-0', 'border-none'].includes(token.className)
    return focusedBorder || token.className.startsWith('shadow-')
  })
  return replaced
    ? null
    : {
        offender: removal.token,
        message:
          'Focus indicator removed without a replacement: keep focus-visible:ring-2 focus-visible:ring-ring (inset variant for full-width rows) next to outline-none. See docs/STYLEGUIDE.md.'
      }
}

const ANIMATE_MOTION = /^(?:animate-(?:spin|ping|pulse|bounce|in|out)|animate-\[.*\])$/

function motionOffense(tokens) {
  for (const token of tokens) {
    if (token.variants.includes('motion-safe')) {
      continue
    }
    if (ANIMATE_MOTION.test(token.className)) {
      const treated = tokens.some(
        (candidate) =>
          candidate.variants.includes('motion-reduce') &&
          ['animate-none', 'hidden'].includes(candidate.className)
      )
      if (!treated) {
        return {
          offender: token.token,
          message:
            'Animation needs a reduced-motion treatment here: motion-safe:animate-spin, motion-reduce:animate-none, or motion-reduce:hidden (spinners: LoadingSpinner). See docs/STYLEGUIDE.md "Animation".'
        }
      }
    }
    const transitionContent =
      token.className === 'transition-all' || token.className === 'transition-transform'
        ? 'all'
        : (arbitraryContent(token.className, 'transition') ?? '')
    if (/transform|translate|scale|rotate|\ball\b/.test(transitionContent.replaceAll('_', ' '))) {
      const treated = tokens.some(
        (candidate) =>
          candidate.variants.includes('motion-reduce') && candidate.className === 'transition-none'
      )
      if (!treated) {
        return {
          offender: token.token,
          message:
            'Movement transition needs motion-reduce:transition-none (or motion-safe: gating) on the same element. See docs/STYLEGUIDE.md "Animation".'
        }
      }
    }
  }
  return null
}

// undefined = dynamic expression (may render a name); '' = statically empty.
function attributeValue(attribute) {
  const value = attribute?.value
  if (!value) {
    return ''
  }
  if (value.type === 'Literal') {
    return typeof value.value === 'string' ? value.value : undefined
  }
  if (value.type !== 'JSXExpressionContainer') {
    return undefined
  }
  const expression = unwrap(value.expression)
  if (expression?.type === 'Literal') {
    return expression.value === null ? '' : String(expression.value)
  }
  if (expression?.type === 'TemplateLiteral' && expression.expressions.length === 0) {
    return expression.quasis[0].value.cooked ?? expression.quasis[0].value.raw
  }
  return expression?.type === 'JSXEmptyExpression' ? '' : undefined
}

function iconButtonOffense(node) {
  const opening = node.openingElement
  const tag = elementName(opening)
  if (tag !== 'button' && tag !== 'Button') {
    return null
  }
  const attributes = opening.attributes ?? []
  if (attributes.some((a) => a.type === 'JSXSpreadAttribute' || attributeName(a) === 'asChild')) {
    return null
  }
  for (const attribute of attributes) {
    const name = attributeName(attribute)
    if (name === 'aria-label' || name === 'aria-labelledby') {
      const value = attributeValue(attribute)
      if (value === undefined || value.trim() !== '') {
        return null
      }
    }
  }
  const state = {
    indeterminate: false,
    hasText: false,
    hasIcon: false,
    hasOther: false,
    hasContent: false
  }
  const visit = (child) => {
    if (child.type === 'JSXText') {
      if (child.value.trim() !== '') {
        state.hasText = true
      }
    } else if (child.type === 'JSXFragment') {
      for (const fragmentChild of child.children ?? []) {
        visit(fragmentChild)
      }
    } else if (child.type === 'JSXElement') {
      const childOpening = child.openingElement
      if ((childOpening.attributes ?? []).some((a) => a.type === 'JSXSpreadAttribute')) {
        state.indeterminate = true
        return
      }
      const hidden = (childOpening.attributes ?? []).find((a) => attributeName(a) === 'aria-hidden')
      if (hidden && attributeValue(hidden) === 'true') {
        return
      }
      state.hasContent = true
      const name = elementName(childOpening)
      if (name === 'img') {
        const alt = (childOpening.attributes ?? []).find((a) => attributeName(a) === 'alt')
        const altValue = alt ? attributeValue(alt) : ''
        if (altValue === undefined || altValue.trim() !== '') {
          state.hasText = true
        } else {
          state.hasIcon = true
        }
        return
      }
      if (name && (/^[A-Z]/.test(name) || name === 'svg' || name.includes('-'))) {
        state.hasIcon = true
      } else if (name !== 'span' && name !== 'div') {
        state.hasOther = true
      }
      for (const grandchild of child.children ?? []) {
        visit(grandchild)
      }
    } else if (child.type === 'JSXExpressionContainer') {
      const expression = unwrap(child.expression)
      if (!expression || expression.type === 'JSXEmptyExpression') {
        return
      }
      if (expression.type === 'Literal') {
        if (typeof expression.value === 'string' && expression.value.trim() !== '') {
          state.hasText = true
        }
      } else if (expression.type === 'TemplateLiteral' && expression.expressions.length === 0) {
        if (literalTexts(expression).some((text) => text.trim() !== '')) {
          state.hasText = true
        }
      } else if (expression.type === 'JSXElement' || expression.type === 'JSXFragment') {
        visit(expression)
      } else {
        state.indeterminate = true
      }
    }
  }
  for (const child of node.children ?? []) {
    visit(child)
  }
  if (state.indeterminate || state.hasText) {
    return null
  }
  const message =
    'Icon-only button has no accessible name: add aria-label (plus a Tooltip label where a hover name is needed, as in SidebarToolbar); title alone is not reliable.'
  const size = attributes.find((a) => attributeName(a) === 'size')
  const sizeValue = size ? attributeValue(size) : undefined
  if (typeof sizeValue === 'string' && /^icon(?:-|$)/.test(sizeValue)) {
    return message
  }
  return !state.hasOther && (state.hasIcon || !state.hasContent) ? message : null
}

function tokenRule(offense) {
  return {
    create(context) {
      const check = (node) => {
        for (const text of literalTexts(node)) {
          for (const token of text.split(/\s+/).filter(Boolean)) {
            const message = offense(tokenParts(token).className)
            if (message) {
              context.report({ node, message: `${token}: ${message}` })
              return
            }
          }
        }
      }
      return { Literal: check, TemplateLiteral: check }
    }
  }
}

function elementRule(offense) {
  return {
    create(context) {
      return {
        JSXOpeningElement(node) {
          const tokens = elementClassTokens(node)
          if (!tokens) {
            return
          }
          const found = offense(tokens)
          if (found) {
            context.report({ node, message: `${found.offender}: ${found.message}` })
          }
        }
      }
    }
  }
}

export default {
  meta: { name: 'design-system-quality' },
  rules: {
    'no-arbitrary-typography': tokenRule(typographyOffense),
    'no-undocumented-shadow': tokenRule(shadowOffense),
    'no-unreplaced-focus-removal': elementRule(focusOffense),
    'require-accessible-name': {
      create(context) {
        return {
          JSXElement(node) {
            const message = iconButtonOffense(node)
            if (message) {
              context.report({ node: node.openingElement, message })
            }
          }
        }
      }
    },
    'require-reduced-motion': {
      create(context) {
        const base = elementRule(motionOffense).create(context)
        return {
          ...base,
          CallExpression(node) {
            if (node.callee?.type !== 'MemberExpression' || node.callee.computed) {
              return
            }
            if (!['scrollIntoView', 'scrollTo'].includes(node.callee.property?.name)) {
              return
            }
            const options = unwrap(node.arguments?.[0])
            if (options?.type !== 'ObjectExpression') {
              return
            }
            const behavior = options.properties.find(
              (p) =>
                p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === 'behavior'
            )
            const value = unwrap(behavior?.value)
            if (value?.type === 'Literal' && value.value === 'smooth') {
              context.report({
                node,
                message:
                  'Smooth scripted scroll ignores reduced-motion CSS: pass behavior: motionSafeScrollBehavior() instead of a literal smooth.'
              })
            }
          }
        }
      }
    }
  }
}
