import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { withScratch } from './mobile-web-app-bundle-test-fixture.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { packagedTerminalWebglGlyphsPlugin } from './packaged-terminal-webgl-glyphs.mjs'

const projectDir = fileURLToPath(new URL('../..', import.meta.url))

// The sharded `test` job does not install mobile dependencies, so anything that runs esbuild over
// the route tree is skipped there and run for real in pr.yml's mobile_web_app job.
const itBundling = mobileWebAppDependenciesPresent() ? it : it.skip

itBundling('recovers each packed terminal glyph path exactly before the renderer uses it', () =>
  withScratch(async (scratch) => {
    const vendorDir = join(scratch, '@xterm/addon-webgl/lib')
    const entry = join(vendorDir, 'addon-webgl.mjs')
    const paths = [
      `M0,0 ${'Q0.0482,1,0.0602,0.9975 T0.1084,0.9859 '.repeat(650)}Z`,
      `M1,0 ${'L0.6754,0.6075 Q0.7542,0.612,0.7815,0.6218 '.repeat(400)}Z`,
      'M.5,0 L.5,1'
    ]
    const otherDataPath = `not-a-glyph-path:${'x'.repeat(600)}`
    const plainGlyphPath = `M9,9 ${'L1,1 '.repeat(200)}Z`
    const source = [
      `export const glyphs = [${paths.map((path) => `{data:{d:${JSON.stringify(path)}}}`).join(',')}];`,
      `export const otherData = {data:{d:${JSON.stringify(otherDataPath)}}};`,
      `export const plainGlyphPath = ${JSON.stringify(plainGlyphPath)};`
    ].join('\n')
    await mkdir(vendorDir, { recursive: true })
    await writeFile(entry, source)
    const { outputFiles } = await build({
      entryPoints: [entry],
      bundle: true,
      format: 'iife',
      globalName: 'testAddon',
      minify: true,
      nodePaths: [join(projectDir, 'mobile/node_modules')],
      plugins: [packagedTerminalWebglGlyphsPlugin()],
      write: false
    })
    const [output] = outputFiles
    const context = { atob, TextDecoder }
    runInNewContext(output.text, context)
    const recovered = context.testAddon.glyphs.map(({ data }) => data.d)
    expect(recovered).toEqual(paths)
    for (const [index, path] of paths.entries()) {
      expect(Buffer.from(recovered[index], 'utf8').equals(Buffer.from(path, 'utf8'))).toBe(true)
    }
    // Only long `data:{d:…}` glyph paths are packed; every other literal reaches the bundle verbatim.
    expect(output.text).toContain(paths[2])
    expect(context.testAddon.otherData.data.d).toBe(otherDataPath)
    expect(output.text).toContain(otherDataPath)
    expect(context.testAddon.plainGlyphPath).toBe(plainGlyphPath)
    expect(output.text).toContain(plainGlyphPath)
    expect(output.contents.byteLength).toBeLessThan(Buffer.byteLength(source) / 2)
  })
)
