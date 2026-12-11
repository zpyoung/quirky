import { _electron as electron } from '@stablyai/playwright-test'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export async function launchAgentPickerFixture(output: string) {
  const [
    { build: buildMain },
    { build: buildRenderer },
    { default: react },
    { default: tailwindcss }
  ] = await Promise.all([
    import('esbuild'),
    import('vite'),
    import('@vitejs/plugin-react'),
    import('@tailwindcss/vite')
  ])
  const root = process.cwd()
  const main = path.join(output, 'main.cjs')
  await buildMain({
    entryPoints: [path.join(root, 'tests/tools/benchmarks/spinner-rendering/main.ts')],
    outfile: main,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron']
  })
  const renderer = path.join(output, 'renderer')
  await buildRenderer({
    configFile: false,
    root: path.join(root, 'tests/tools/omp-picker-search-rendered'),
    base: './',
    logLevel: 'warn',
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': path.join(root, 'src/renderer/src') } },
    build: { outDir: renderer, emptyOutDir: true }
  })
  const { ELECTRON_RUN_AS_NODE: _runAsNode, ...env } = process.env
  const app = await electron.launch({
    args: [main],
    env: { ...env, QUIRKY_BACKGROUND_LAUNCH: '1' }
  })
  return { app, fixtureUrl: pathToFileURL(path.join(renderer, 'index.html')) }
}
