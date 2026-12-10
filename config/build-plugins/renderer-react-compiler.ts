import type { Options } from '@vitejs/plugin-react'

// Imperative xterm and mutable virtualizer reads aren't safe to memoize automatically.
export function rendererReactOptions(): Options {
  return process.env.QUIRKY_REACT_COMPILER === '0'
    ? {}
    : { compiler: { target: '19', compilationMode: 'annotation' } }
}
