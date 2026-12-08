import type { UserConfig } from 'electron-vite'

/**
 * Serves the dev renderer through Vite's bundled dev mode: a few bundled chunks instead of
 * thousands of per-module requests, so startup and full reloads are faster. QUIRKY_DEV_BUNDLED=0
 * opts out.
 */
export function withBundledRendererDev(
  config: UserConfig,
  env: NodeJS.ProcessEnv = process.env
): UserConfig {
  const renderer = config.renderer
  if (env.QUIRKY_DEV_BUNDLED === '0' || !renderer || typeof renderer === 'function') {
    return config
  }
  const rollupOptions = renderer.build?.rollupOptions
  const output = Array.isArray(rollupOptions?.output) ? undefined : rollupOptions?.output
  return {
    ...config,
    renderer: {
      ...renderer,
      experimental: { ...renderer.experimental, bundledDev: true },
      build: {
        ...renderer.build,
        rollupOptions: {
          ...rollupOptions,
          // chunks shared by the HTML entries otherwise run before the entry chunk's React Refresh preamble
          output: { ...output, strictExecutionOrder: true }
        }
      }
    }
  }
}
