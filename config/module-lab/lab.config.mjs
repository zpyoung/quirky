import { resolve, relative } from 'node:path'
import { writeFileSync } from 'node:fs'
import { electronViteConfig } from '../../electron.vite.config.ts'
import { compile, digest, instrument } from './transform.mjs'

const renderer = electronViteConfig.renderer
const graph = new Map()
const lab = {
  name: 'module-lab',
  enforce: 'pre',
  transform(source, path) {
    // Only React's development distributions have the reconciler refresh hooks.
    if (/\/node_modules\/(react|react-dom|scheduler)\//.test(path)) {
      return source.replaceAll('process.env.NODE_ENV', '"development"')
    }
    const id = relative(process.cwd(), path)
    if (!/^src\/(renderer\/src|shared)\/.*\.[jt]sx?$/.test(id)) {
      return
    }
    const compiled = compile(id, source)
    const { code, ...metadata } = compiled
    graph.set(id, {
      ...metadata,
      digest: digest(source),
      compilerOutput: code.includes('react/compiler-runtime')
    })
    const body = instrument(id, compiled)
    return id === 'src/renderer/src/main.tsx'
      ? `import * as compiler from 'react/compiler-runtime';globalThis.__moduleLab.provide('react/compiler-runtime',()=>compiler);\n${body}`
      : body
  },
  generateBundle(_options, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') {
        continue
      }
      for (const path of chunk.moduleIds) {
        const entry = graph.get(relative(process.cwd(), path))
        if (entry) {
          entry.chunk = chunk.fileName
        }
      }
    }
    writeFileSync(
      resolve(process.env.QUIRKY_LAB_REPORT_DIR, 'graph.json'),
      JSON.stringify(Object.fromEntries(graph))
    )
    console.log(`Module lab: ${graph.size} first-party modules`)
  }
}

export default {
  ...renderer,
  root: resolve('src/renderer'),
  base: './',
  publicDir: false,
  plugins: [
    lab,
    ...renderer.plugins.filter(
      (plugin) =>
        !Array.isArray(plugin) || !plugin.some((item) => item?.name === 'vite:react-babel')
    )
  ],
  build: {
    ...renderer.build,
    target: 'es2022',
    outDir: resolve('out/module-lab'),
    emptyOutDir: true,
    manifest: false,
    assetsDir: 'lab-assets',
    minify: false,
    rollupOptions: {
      ...renderer.build.rollupOptions,
      input: { index: resolve('src/renderer/index.html') },
      output: { strictExecutionOrder: true }
    }
  }
}
