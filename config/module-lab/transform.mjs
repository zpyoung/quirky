import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { transformSync } from 'oxc-transform-react'
import { parseAst } from 'vite'

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function resolveEdge(id, spec) {
  const key = spec.startsWith('.')
    ? join(dirname(id), spec)
    : spec.replace(/^@(?:renderer)?\//, 'src/renderer/src/')
  if (!key.startsWith('src/')) {
    return spec
  }
  const stem = normalize(key)
  return (
    ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx']
      .map((suffix) => stem + suffix)
      .find((file) => /\.[jt]sx?$/.test(file) && existsSync(file)) ?? stem
  )
}

export function compile(id, source) {
  const annotated = /['"]use memo['"]/.test(source)
  const result = transformSync(id, source, {
    jsx: { runtime: 'automatic', development: true, refresh: id.endsWith('x') },
    reactCompiler: annotated ? { target: '19', compilationMode: 'annotation' } : false
  })
  if (result.fatal) {
    throw new Error(result.errors.map((error) => error.message).join('\n'))
  }
  const { code } = result
  const imports = []
  const exports = []
  for (const node of parseAst(code).body) {
    if (node.type === 'ExportDefaultDeclaration') {
      exports.push('default')
    }
    if (node.type === 'ExportNamedDeclaration') {
      const decl = node.declaration
      if (decl?.id?.name) {
        exports.push(decl.id.name)
      }
      for (const binding of decl?.declarations ?? []) {
        if (binding.id.name) {
          exports.push(binding.id.name)
        }
      }
      for (const specifier of node.specifiers) {
        exports.push(specifier.exported.name ?? specifier.exported.value)
      }
    }
    if (node.type === 'ImportDeclaration' && node.specifiers.length) {
      const spec = node.source.value
      const names = node.specifiers.map((item) =>
        item.type === 'ImportDefaultSpecifier'
          ? 'default'
          : item.type === 'ImportNamespaceSpecifier'
            ? '*'
            : (item.imported.name ?? item.imported.value)
      )
      imports.push({ spec, names, key: resolveEdge(id, spec) })
    }
  }
  return { code, imports, exports: exports.sort(), annotated }
}

// Keep Rolldown's static linking (including live bindings and cycles). Never force a lazy chunk to load.
export function instrument(id, compiled) {
  const { code, imports } = compiled
  const lines = []
  if (code.includes('$RefreshReg$') || code.includes('$RefreshSig$')) {
    lines.push(
      `const $RefreshReg$ = (type, key) => globalThis.__moduleLab.register(type, ${JSON.stringify(id)} + ' ' + key), $RefreshSig$ = globalThis.__moduleLab.signatures(${JSON.stringify(id)});`
    )
  }
  lines.push(code)
  for (const [i, { spec, key, names }] of imports.entries()) {
    if (/\.(css|svg|png|wasm)|\?|^virtual:/.test(spec)) {
      continue
    }
    const ns = `__lab_ns_${i}`
    const refs =
      key.startsWith('src/') || names.includes('*') || spec === 'react'
        ? ns
        : `({${names.map((name) => `${JSON.stringify(name)}: ${ns}[${JSON.stringify(name)}]`).join(',')}})`
    lines.push(
      `import * as ${ns} from ${JSON.stringify(spec)};globalThis.__moduleLab.provide(${JSON.stringify(key)}, () => ${refs});`
    )
  }
  return lines.join('\n')
}
