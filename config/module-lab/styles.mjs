import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { compile } from 'tailwindcss'
import ts from 'typescript-api'
import {
  assembleStyle,
  markStyleAsset,
  markStyleImport,
  markStyleSource,
  styleReferences,
  styleSources
} from './style-assets.mjs'

const APP_CSS = 'src/renderer/src/assets/main.css'
const DESIGN = 'quirky-local-design\n'
const DESIGN_REFERENCE = 'quirky:theme'
const DESIGN_FRAMEWORK = 'quirky:framework'
const DESIGN_IMPORTS = 'quirky:imported-theme'
const BUILD_ASSET = 'data:application/x-quirky-local-ref,'
const FIRST_PARTY = /^(?:src\/renderer\/src|src\/shared)\//
const ASSET_SOURCE = /^(?:src\/renderer\/src|src\/shared|resources)\//
const STYLE_MARKER = /--quirky-local-(?:open|close|import)\b|quirky-local-ref:/i
const CSS_ESCAPE = /\\(?:([a-f0-9]{1,6})[ \t\n\r\f]?|(\r\n|[\n\r\f])|([\s\S]))/gi
const CSS_STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`
const CSS_TOKEN = new RegExp(
  String.raw`\/\*[\s\S]*?\*\/|${CSS_STRING}|(?:[-\w]|\\(?:[a-f\d]{1,6}\s?|.))+\(|[(),]`,
  'gi'
)
const CSS_ARG = new RegExp(String.raw`^\s*(${CSS_STRING}|(?:\\[\s\S]|[^()"'\\])*)\)`, 'i')
const CSS_IMPORT = new RegExp(String.raw`^\s*(${CSS_STRING})`, 'i')
const IMPORT_FUNCTION = /^(layer|supports)(?:\s*\(|\b)/i
const TAILWIND_DIRECTIVE = /^(apply|custom-variant|tailwind|theme|utility|variant)$/

let styleParser

export function installStyleParser(parser) {
  styleParser = parser
}

function parse(body, options) {
  if (!styleParser) {
    const buildRequire = createRequire(resolve('package.json'))
    styleParser = createRequire(buildRequire.resolve('vite'))('postcss').parse
  }
  return styleParser(body, options)
}

function cssUnescape(value) {
  return value.replace(CSS_ESCAPE, (_escape, hex, newline, char) => {
    if (!hex) {
      return newline ? '' : char
    }
    const point = Number.parseInt(hex, 16)
    return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)
      ? '\ufffd'
      : String.fromCodePoint(point)
  })
}

function cssString(value) {
  const trimmed = value.trim()
  return cssUnescape(trimmed[0] === '"' || trimmed[0] === "'" ? trimmed.slice(1, -1) : trimmed)
}

function urlArgument(text, start) {
  const match = CSS_ARG.exec(text.slice(start))
  if (!match) {
    throw new Error('Invalid CSS URL')
  }
  return { value: cssString(match[1]), end: start + match[0].length }
}

function readImport(params) {
  const text = params.trim()
  const quoted = CSS_IMPORT.exec(text)
  if (quoted) {
    return { value: cssString(quoted[1]), conditions: text.slice(quoted[0].length).trim() }
  }
  const url = /^url\(/i.exec(text)
  if (!url) {
    throw new Error(`Expected a literal stylesheet import: ${params}`)
  }
  const { value, end } = urlArgument(text, url[0].length)
  return { value, conditions: text.slice(end).trim() }
}

function scopeImport(body, conditions) {
  const scopes = []
  let remaining = conditions
  for (const kind of ['layer', 'supports']) {
    const functionHead = IMPORT_FUNCTION.exec(remaining)
    if (functionHead?.[1].toLowerCase() !== kind) {
      continue
    }
    if (!functionHead[0].endsWith('(')) {
      if (kind !== 'layer') {
        throw new Error(`Invalid CSS import condition: ${conditions}`)
      }
      scopes.push('@layer')
      remaining = remaining.slice(functionHead[0].length).trim()
      continue
    }
    const tokens = new RegExp(CSS_TOKEN)
    tokens.lastIndex = functionHead[0].length
    let depth = 1
    for (let token = tokens.exec(remaining); token; token = tokens.exec(remaining)) {
      const value = token[0]
      if (value.endsWith('(') && value[0] !== '"' && value[0] !== "'") {
        depth++
      } else if (value === ')' && --depth === 0) {
        const arg = remaining.slice(functionHead[0].length, token.index).trim()
        scopes.push(kind === 'layer' ? `@layer ${arg}` : `@supports (${arg})`)
        remaining = remaining.slice(tokens.lastIndex).trim()
        break
      }
    }
    if (depth !== 0) {
      throw new Error(`Unbalanced CSS import condition: ${conditions}`)
    }
  }
  if (remaining) {
    scopes.push(`@media ${remaining}`)
  }
  return scopes.reduceRight((css, scope) => `${scope} {\n${css}\n}`, body)
}

function rewriteUrls(text, replace) {
  if (!text.includes('(')) {
    return text
  }
  const tokens = new RegExp(CSS_TOKEN)
  const functions = []
  let result = ''
  let cursor = 0
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0]
    if (token.startsWith('/*')) {
      continue
    }
    const name = token.endsWith('(') ? cssUnescape(token.slice(0, -1)).toLowerCase() : null
    let replacement
    if (name === 'url' || name === 'src') {
      const { value, end } = urlArgument(text, tokens.lastIndex)
      replacement = replace(value)
      tokens.lastIndex = end
    } else if (token[0] === '"' || token[0] === "'") {
      if (functions.at(-1)?.endsWith('image-set')) {
        replacement = replace(cssString(token))
      }
    } else if (name !== null) {
      functions.push(name)
    } else if (token === ')') {
      functions.pop()
    }
    if (replacement !== undefined) {
      result += text.slice(cursor, match.index) + replacement
      cursor = tokens.lastIndex
    }
  }
  return cursor ? result + text.slice(cursor) : text
}

function rewriteCss(id, body, onImport, onAsset) {
  const css = parse(body, { from: id })
  css.walkAtRules((rule) => {
    if (cssUnescape(rule.name).toLowerCase() !== 'import') {
      return
    }
    rule.name = 'import'
    const { value, conditions } = readImport(rule.params)
    const replacement = onImport(value, conditions)
    if (replacement !== undefined) {
      rule.replaceWith(...parse(replacement).nodes)
    }
  })
  css.walkDecls((declaration) => {
    declaration.value = rewriteUrls(declaration.value, onAsset)
  })
  return css
}

function reference(id, spec, style = false) {
  if (!style && (/^data:/i.test(spec) || spec.startsWith('#'))) {
    return
  }
  if (!spec || spec.startsWith('//') || /^[a-z][\w+.-]*:/i.test(spec) || /[\p{Cc}\\]/u.test(spec)) {
    throw new Error(
      `${id}: CSS requires an installed or approved local ${style ? 'stylesheet' : 'asset'}: ${spec}`
    )
  }
  const hash = spec.indexOf('#')
  const fragment =
    hash === -1 || hash === spec.length - 1
      ? ''
      : `#${encodeURI(spec.slice(hash + 1)).replaceAll('"', '%22')}`
  const path = decodeURIComponent((hash === -1 ? spec : spec.slice(0, hash)).split('?')[0])
  const alias = /^(?:@|@renderer)\//.exec(path)
  const key = posix.normalize(
    alias
      ? `src/renderer/src/${path.slice(alias[0].length)}`
      : path.startsWith('/src/')
        ? `src/renderer${path}`
        : posix.join(posix.dirname(id), path)
  )
  if (
    (path.startsWith('/') && !path.startsWith('/src/')) ||
    /[\\%#?\p{Cc}]/u.test(key) ||
    key === '..' ||
    key.startsWith('../') ||
    (!style && FIRST_PARTY.test(id) && !ASSET_SOURCE.test(key))
  ) {
    throw new Error(`${id}: CSS reference escapes the source graph: ${spec}`)
  }
  return { spec, key, fragment }
}

const importsFor = () => {
  const imports = new Map()
  return {
    list: () => [...imports.values()],
    add({ spec, key }, style = false) {
      imports.set(`${spec}\0${key}`, { spec, key, names: style ? [] : ['default'] })
    }
  }
}

export function scanStyleDependencies(id, source, packages = new Set()) {
  if (STYLE_MARKER.test(source)) {
    throw new Error(`${id}: reserved local stylesheet marker`)
  }
  const imports = importsFor()
  const css = rewriteCss(
    id,
    source,
    (value, conditions) => {
      if (value === 'tailwindcss') {
        return
      }
      const edge = packages.has(value) ? { spec: value, key: value } : reference(id, value, true)
      imports.add(edge, true)
      return scopeImport(markStyleImport(edge.key), conditions)
    },
    (value) => {
      const edge = reference(id, value)
      if (!edge) {
        return
      }
      imports.add(edge)
      return markStyleAsset(edge.key, edge.fragment)
    }
  )
  return { body: css.toString(), imports: imports.list() }
}

let cachedDesign
let cachedInput
function design(input) {
  if (cachedInput !== input || !cachedDesign) {
    const stored = input.startsWith(DESIGN)
      ? JSON.parse(input.slice(DESIGN.length))
      : { reference: input, framework: '', imported: '', candidates: [], packages: [] }
    cachedDesign = {
      ...stored,
      installed: new Set(stored.candidates),
      packages: new Set(stored.packages)
    }
    cachedInput = input
  }
  return cachedDesign
}

function loadDesign(id, installed) {
  const content =
    id === DESIGN_REFERENCE
      ? installed.reference
      : id === DESIGN_FRAMEWORK
        ? `${installed.framework}\n@reference "${DESIGN_IMPORTS}";`
        : id === DESIGN_IMPORTS
          ? installed.imported
          : undefined
  if (content === undefined) {
    throw new Error(`Unapproved Tailwind stylesheet: ${id}`)
  }
  return { content, base: '.', path: id }
}

export async function compileStyle(id, source, designCss) {
  const installed = design(designCss)
  const linked = scanStyleDependencies(id, source, installed.packages)
  const css = parse(linked.body, { from: id })
  let usesTailwind = /\btheme\(/.test(linked.body)
  const utilities = []
  css.walkAtRules((rule) => {
    const name = cssUnescape(rule.name).toLowerCase()
    if (name === 'import') {
      if (id !== APP_CSS || readImport(rule.params).value !== 'tailwindcss') {
        throw new Error(`${id}: use the installed Quirky theme without importing another reset`)
      }
      const { conditions } = readImport(rule.params)
      rule.params = `"${DESIGN_FRAMEWORK}"${conditions ? ` ${conditions}` : ''}`
      usesTailwind = true
    } else if (name === 'reference') {
      if (readImport(rule.params).value !== 'tailwindcss') {
        throw new Error(`${id}: CSS @reference cannot load a file outside the installed design`)
      }
      rule.name = 'reference'
      rule.params = `"${DESIGN_REFERENCE}"`
      usesTailwind = true
    } else if (name === 'plugin' || name === 'config') {
      throw new Error(`${id}: Tailwind checkout plugins and configuration are not loaded`)
    } else if (name === 'charset' || (name === 'source' && !rule.params.startsWith('inline('))) {
      rule.remove()
    } else if (name === 'source' || TAILWIND_DIRECTIVE.test(name)) {
      rule.name = name
      if (name === 'utility') {
        if (rule.params.endsWith('-*')) {
          throw new Error(`${id}: functional @utility definitions require a rebuild`)
        }
        utilities.push(rule.params)
      }
      usesTailwind = true
    }
  })
  if (!usesTailwind) {
    return { body: css.toString(), imports: linked.imports }
  }
  const prefix = id === APP_CSS ? '' : `@theme {}\n@reference "${DESIGN_REFERENCE}";\n`
  // Emit named utilities with their defining sheet. Consumers may be in another binding.
  const outlet =
    utilities.length && id !== APP_CSS ? '\n@layer utilities { @tailwind utilities; }' : ''
  const pipeline = await compile(`${prefix}${css}${outlet}`, {
    polyfills: 0,
    loadStylesheet: async (key) => loadDesign(key, installed)
  })
  return {
    body: pipeline.build(id === APP_CSS ? installed.candidates.concat(utilities) : utilities),
    imports: linked.imports
  }
}

const IDENT_CHAR = /[\w\u0080-\uffff-]/
const SELECTOR_LIST_PSEUDOS = new Set([
  'not',
  'is',
  'where',
  'has',
  'matches',
  '-webkit-any',
  '-moz-any',
  'host',
  'host-context',
  'slotted'
])
const KEYFRAME_REFERENCE = /^(?:-\w+-)?animation(?:-name)?$/i

class UnsupportedStyleModule extends Error {}

function stringHash(text) {
  let hash = 5381
  for (let index = text.length; index;) {
    hash = (hash * 33) ^ text.charCodeAt(--index)
  }
  return hash >>> 0
}

function closingParen(text, open) {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    const char = text[index]
    if (char === '"' || char === "'") {
      index = quoteEnd(text, index)
    } else if (char === '(') {
      depth++
    } else if (char === ')' && --depth === 0) {
      return index
    }
  }
  throw new UnsupportedStyleModule('unbalanced selector')
}

function quoteEnd(text, start) {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === '\\') {
      index++
    } else if (text[index] === text[start]) {
      return index
    }
  }
  throw new UnsupportedStyleModule('unterminated string in selector')
}

function scopeSelectors(text, localName, inheritedGlobal) {
  let output = ''
  let global = inheritedGlobal
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '\\') {
      throw new UnsupportedStyleModule('escaped selector')
    }
    if (char === '"' || char === "'") {
      const end = quoteEnd(text, index)
      output += text.slice(index, end + 1)
      index = end + 1
    } else if (char === '[') {
      let end = index
      while (text[end] !== ']') {
        end = text[end] === '"' || text[end] === "'" ? quoteEnd(text, end) + 1 : end + 1
        if (end >= text.length) {
          throw new UnsupportedStyleModule('unbalanced attribute selector')
        }
      }
      output += text.slice(index, end + 1)
      index = end + 1
    } else if (char === ',') {
      global = inheritedGlobal
      output += char
      index++
    } else if (char === '.') {
      let end = index + 1
      while (end < text.length && IDENT_CHAR.test(text[end])) {
        end++
      }
      if (end === index + 1) {
        throw new UnsupportedStyleModule('unparsable class selector')
      }
      const name = text.slice(index + 1, end)
      output += global ? `.${name}` : `.${localName(name)}`
      index = end
    } else if (char === '#' && !global) {
      throw new UnsupportedStyleModule('id selector')
    } else if (char === ':') {
      let end = index + 1
      if (text[end] === ':') {
        end++
      }
      const nameStart = end
      while (end < text.length && IDENT_CHAR.test(text[end])) {
        end++
      }
      const name = text.slice(nameStart, end).toLowerCase()
      if (text[end] !== '(') {
        if (name === 'global' || name === 'local') {
          global = name === 'global'
          index = end
          while (/\s/.test(text[index] ?? '')) {
            index++
          }
        } else {
          output += text.slice(index, end)
          index = end
        }
        continue
      }
      const close = closingParen(text, end)
      const inner = text.slice(end + 1, close)
      if (name === 'global' || name === 'local') {
        output += scopeSelectors(inner, localName, name === 'global')
      } else if (SELECTOR_LIST_PSEUDOS.has(name)) {
        output += `${text.slice(index, end + 1)}${scopeSelectors(inner, localName, global)})`
      } else if (name === 'nth-child' || name === 'nth-last-child') {
        const of = /\sof\s/.exec(inner)
        output += of
          ? `${text.slice(index, end + 1)}${inner.slice(0, of.index + of[0].length)}${scopeSelectors(inner.slice(of.index + of[0].length), localName, global)})`
          : text.slice(index, close + 1)
      } else {
        output += text.slice(index, close + 1)
      }
      index = close + 1
    } else {
      output += char
      index++
    }
  }
  return output
}

/**
 * Compiles a CSS Module the way the installed build scopes it: local classes become
 * `_name_hash_line` with the hash taken from the marked source. Features whose scoping this
 * compiler does not reproduce (composes, keyframes, ids, escapes) return `unsupported` so the
 * caller can route the edit through an isolated build instead of guessing.
 *
 * @returns {Promise<{body: string, imports: object[], classes: [string, string][]} | {unsupported: string}>}
 */
export async function compileStyleModule(id, source, designCss) {
  const { body, imports } = await compileStyle(id, source, designCss)
  const hashInput = markStyleSource(id, body)
  const hash = stringHash(hashInput).toString(36).slice(0, 5)
  const classes = new Map()
  const localName = (name) => {
    let scoped = classes.get(name)
    if (scoped === undefined) {
      const line = hashInput.slice(0, hashInput.indexOf(`.${name}`)).split(/[\r\n]/).length
      scoped = `_${name}_${hash}_${line}`
      classes.set(name, scoped)
    }
    return scoped
  }
  try {
    const css = parse(body, { from: id })
    css.walkAtRules((rule) => {
      if (/^(?:-\w+-)?keyframes$|^(?:value|scope|counter-style)$/i.test(cssUnescape(rule.name))) {
        throw new UnsupportedStyleModule(`@${rule.name}`)
      }
    })
    css.walkDecls((declaration) => {
      if (/^composes$/i.test(declaration.prop) || KEYFRAME_REFERENCE.test(declaration.prop)) {
        throw new UnsupportedStyleModule(declaration.prop)
      }
    })
    css.walkRules((rule) => {
      if (/^:(?:export|import)\b/.test(rule.selector)) {
        throw new UnsupportedStyleModule(rule.selector)
      }
      rule.selector = scopeSelectors(rule.selector, localName, false)
    })
    return { body: css.toString(), imports, classes: [...classes] }
  } catch (error) {
    if (error instanceof UnsupportedStyleModule) {
      return { unsupported: error.message }
    }
    throw error
  }
}

function utilityCandidates(id, source, installed) {
  const tree = ts.createSourceFile(id, source, ts.ScriptTarget.Latest)
  const found = new Set()
  const add = (text) => {
    for (const candidate of text.split(/\s+/)) {
      if (candidate && !installed.has(candidate)) {
        found.add(candidate)
      }
    }
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      return
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      add(node.text)
    } else if (ts.isTemplateExpression(node)) {
      add(node.head.text.replace(/\S+$/, ''))
      for (const { literal } of node.templateSpans) {
        const text = literal.text.replace(/^\S+/, '')
        add(ts.isTemplateTail(literal) ? text : text.replace(/\S+$/, ''))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return [...found]
}

export async function compileUtilities(id, source, designCss) {
  const installed = design(designCss)
  const candidates = utilityCandidates(id, source, installed.installed)
  if (!candidates.length) {
    return { body: '', imports: [] }
  }
  const pipeline = await compile(
    `@reference "${DESIGN_REFERENCE}";\n@layer utilities { @tailwind utilities; }`,
    {
      polyfills: 0,
      loadStylesheet: async (key) => loadDesign(key, installed)
    }
  )
  const css = pipeline.build(candidates)
  const linked = scanStyleDependencies(id, css)
  return {
    body: /@layer utilities\s*\{/.test(linked.body) ? linked.body : '',
    imports: linked.imports
  }
}

function packageStyle(root, id) {
  return id === 'tw-animate-css'
    ? join(root, 'node_modules/tw-animate-css/dist/tw-animate.css')
    : createRequire(join(root, 'package.json')).resolve(id)
}

export function createStyleDesign(root = process.cwd(), installedStyles = []) {
  const read = (id) => readFileSync(id, 'utf8')
  const theme = read(packageStyle(root, 'tailwindcss/theme.css'))
  const preflight = read(packageStyle(root, 'tailwindcss/preflight.css'))
  const framework = `@layer theme, base, components, utilities;\n@layer theme {${theme}}\n@layer base {${preflight}}\n@layer utilities { @tailwind utilities; }`
  const visited = new Set()
  const definitions = []
  const imported = []
  function collect(file, id) {
    if (visited.has(file)) {
      return
    }
    visited.add(file)
    const css = parse(read(file), { from: file })
    for (const rule of css.nodes) {
      if (rule.type !== 'atrule') {
        continue
      }
      if (/^(theme|custom-variant|utility)$/.test(rule.name)) {
        const css = `${rule}${rule.nodes ? '' : ';'}`
        definitions.push(css)
        if (id !== APP_CSS) {
          imported.push(css)
        }
      } else if (rule.name === 'import') {
        const { value } = readImport(rule.params)
        if (value === 'tw-animate-css') {
          collect(packageStyle(root, value), value)
        } else if (value.startsWith('.')) {
          collect(resolve(dirname(file), value), reference(id, value, true).key)
        }
      }
    }
  }
  const app = join(root, APP_CSS)
  collect(app, APP_CSS)
  const require = createRequire(packageStyle(root, '@tailwindcss/vite'))
  const { Scanner } = require('@tailwindcss/oxide')
  const sources = [{ base: join(root, 'src/renderer'), pattern: '**/*', negated: false }]
  parse(read(app), { from: app }).walkAtRules('source', ({ params }) => {
    const negated = params.startsWith('not ')
    const match = CSS_IMPORT.exec(negated ? params.slice(4) : params)
    if (match) {
      sources.push({ base: dirname(app), pattern: cssString(match[1]), negated })
    }
  })
  return (
    DESIGN +
    JSON.stringify({
      reference: `${theme}\n${definitions.join('\n')}`,
      framework,
      imported: imported.join('\n'),
      candidates: new Scanner({ sources }).scan(),
      packages: installedStyles.filter((id) => !FIRST_PARTY.test(id))
    })
  )
}

function inputId(root, file) {
  const path = relative(root, file)
  const pkg = file.lastIndexOf('/node_modules/')
  if (pkg !== -1) {
    return file.slice(pkg + '/node_modules/'.length)
  }
  return FIRST_PARTY.test(path) ? path : undefined
}

export function createInstalledStylePlugin({ root, onEntry, onStyles }) {
  const entries = new Map()
  const emittedAssets = new Map()
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

  function readStyle(context, id, file, source, chain = []) {
    if (chain.includes(id)) {
      throw new Error(`Installed stylesheet import cycle: ${[...chain, id].join(' → ')}`)
    }
    const imports = importsFor()
    const css = rewriteCss(
      id,
      source,
      (spec, conditions) => {
        if (spec === 'tailwindcss') {
          return
        }
        let edge = reference(id, spec, true)
        let target = ASSET_SOURCE.test(edge.key)
          ? join(root, edge.key)
          : resolve(dirname(file), spec.split(/[?#]/)[0])
        if (!spec.startsWith('.') && !spec.startsWith('/') && !/^(@|@renderer)\//.test(spec)) {
          try {
            target = packageStyle(root, spec)
            edge = { spec, key: spec }
          } catch (error) {
            if (
              error.code !== 'MODULE_NOT_FOUND' &&
              error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED'
            ) {
              throw error
            }
          }
        }
        imports.add(edge, true)
        return scopeImport(
          readStyle(context, edge.key, target, readFileSync(target, 'utf8'), [...chain, id]),
          conditions
        )
      },
      (spec) => {
        if (spec.startsWith(BUILD_ASSET)) {
          return
        }
        const edge = reference(id, spec)
        if (!edge) {
          return
        }
        imports.add(edge)
        if (!emittedAssets.has(edge.key)) {
          const path = ASSET_SOURCE.test(edge.key)
            ? join(root, edge.key)
            : resolve(dirname(file), decodeURIComponent(spec.split(/[?#]/)[0]))
          const bytes = readFileSync(path)
          const ref = context.emitFile({ type: 'asset', name: basename(path), source: bytes })
          emittedAssets.set(edge.key, ref)
          entries.set(edge.key, {
            id: edge.key,
            digest: digest(bytes),
            imports: [],
            exports: ['default'],
            kind: 'asset'
          })
        }
        return `url("${BUILD_ASSET}${encodeURIComponent(edge.key)}${edge.fragment}")`
      }
    )
    css.walkAtRules('charset', (rule) => {
      rule.remove()
    })
    entries.set(id, {
      id,
      digest: digest(source),
      imports: imports.list(),
      exports: [],
      kind: 'style'
    })
    return markStyleSource(id, css.toString())
  }

  const assetMarker = new RegExp(`url\\("${BUILD_ASSET}([^"#]+)(#[^"]*)?"\\)`, 'g')
  return {
    name: 'quirky-installed-styles',
    enforce: 'pre',
    transform(source, file) {
      if (!isAbsolute(file) || extname(file) !== '.css') {
        return
      }
      const id = inputId(root, file)
      if (id !== undefined) {
        return readStyle(this, id, file, source)
      }
    },
    generateBundle(_options, bundle) {
      const styles = Object.create(null)
      const sheets = Object.create(null)
      const assets = Object.create(null)
      for (const entry of Object.values(bundle)) {
        if (entry.type !== 'asset' || !entry.fileName.endsWith('.css')) {
          continue
        }
        const css = String(entry.source).replace(assetMarker, (_url, key, fragment) =>
          markStyleAsset(decodeURIComponent(key), fragment)
        )
        for (const [id, body] of styleSources(css)) {
          styles[id] ??= body
          const graph = entries.get(id)
          if (graph) {
            graph.chunk ??= entry.fileName
          }
        }
        sheets[entry.fileName] = css
        for (const id of styleReferences(css).assets) {
          if (!assets[id]) {
            assets[id] = this.getFileName(emittedAssets.get(id))
          }
        }
        entry.source = assembleStyle(css, {
          style: (id) => styles[id],
          changed: () => false,
          asset: (id) => {
            const file = assets[id]
            if (!file) {
              throw new Error(`Missing emitted style asset: ${id}`)
            }
            return posix.relative(posix.dirname(entry.fileName), file)
          }
        }).body
      }
      for (const [id, entry] of entries) {
        if (assets[id]) {
          entry.chunk = assets[id]
        }
        if (entry.chunk) {
          onEntry(entry)
        }
      }
      onStyles({ sheets, styles, assets })
    }
  }
}
