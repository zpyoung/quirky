import { existsSync, readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath } from 'node:url'

const SUFFIXES = ['.ts', '.tsx', '/index.ts']

// The repository's sources omit extensions, which Node refuses, and a scoring folder has no
// dependencies of its own.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const target = new URL(specifier, context.parentURL).href
      const suffix = SUFFIXES.find((candidate) => existsSync(fileURLToPath(target + candidate)))
      return nextResolve(suffix ? target + suffix : specifier, context)
    }
    return nextResolve(
      specifier,
      specifier === 'zod' ? { ...context, parentURL: import.meta.url } : context
    )
  },
  load(url, context, nextLoad) {
    if (!/\.tsx?$/.test(url)) {
      return nextLoad(url, context)
    }
    // Node's own loader refuses parameter properties, which these sources use
    const source = readFileSync(fileURLToPath(url), 'utf8')
    return {
      format: 'module',
      source: stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url }),
      shortCircuit: true
    }
  }
})
