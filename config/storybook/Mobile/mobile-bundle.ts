import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import type { Plugin } from 'vite'
import {
  installShellDouble,
  readBridgeFaultGrant,
  readBridgeProtocolVersion
} from '../../scripts/mobile-web-app-render-harness.mjs'
import { contentTypeForExtension } from '../../scripts/mobile-web-bundle-manifest.mjs'

const prefix = '/storybook-mobile/'
const shellPrefix = `${prefix}shell/`
const bundleDir = fileURLToPath(new URL('../../../out/mobile-web/', import.meta.url))
const manifestPath = join(bundleDir, 'manifest.json')
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  'media-src blob: data:',
  'frame-src blob: data:',
  "worker-src 'none'",
  "connect-src 'self'",
  "form-action 'none'",
  'base-uri about:'
].join('; ')

type MobileManifest = {
  buildId: string
  assets: { path: string; contentType: string }[]
  routes: { pathname: string; grants: string[]; optionalGrants?: string[] }[]
}

type BundleFile = { contentType: string; content: () => Promise<Buffer> }

async function loadBundle(): Promise<Map<string, BundleFile>> {
  const manifestText = await readFile(manifestPath, 'utf8').catch(async (error: unknown) => {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
    // CI brings the packaged output and lacks the mobile toolchain. Keep the standalone builder
    // outside Vite's config module graph so only the local fallback loads its dependencies.
    const builder = fileURLToPath(
      new URL('../../scripts/build-mobile-web-app-bundle.mjs', import.meta.url)
    )
    await promisify(execFile)(process.execPath, [builder])
    return readFile(manifestPath, 'utf8')
  })
  const manifest: MobileManifest = JSON.parse(manifestText)
  const [version, faultGrant] = await Promise.all([
    readBridgeProtocolVersion(),
    readBridgeFaultGrant()
  ])
  const bridge = await build({
    entryPoints: [fileURLToPath(new URL('./shell-bridge.ts', import.meta.url))],
    platform: 'browser',
    format: 'iife',
    bundle: true,
    write: false,
    define: {
      QUIRKY_REVIEW_HTML_MARKER: JSON.stringify(
        process.env.STORYBOOK_REVIEW_TEST_HTML_MARKER === '1'
      ),
      QUIRKY_STORY_MOBILE_MANIFEST: JSON.stringify({
        buildId: manifest.buildId,
        routes: manifest.routes
      }),
      QUIRKY_STORY_MOBILE_PROTOCOL: JSON.stringify({ version, faultGrant })
    },
    banner: { js: `const installStoryShell = ${installShellDouble.toString()};` }
  })
  const files = new Map<string, BundleFile>()
  for (const { path, contentType } of manifest.assets) {
    if (path === 'index.html') {
      const original = await readFile(join(bundleDir, path), 'utf8')
      const content = Buffer.from(
        original
          .replace(
            '<head>',
            `<head><meta http-equiv="Content-Security-Policy" content="${policy}" />`
          )
          .replace(
            '<div id="root"></div>',
            `<div id="root"></div>\n<script src="${prefix}bridge.js"></script>`
          )
      )
      files.set(`${prefix}index.html`, { contentType, content: async () => content })
    } else {
      files.set(`/${path}`, { contentType, content: () => readFile(join(bundleDir, path)) })
    }
  }
  files.set(`${prefix}manifest.json`, {
    contentType: 'application/json',
    content: async () => Buffer.from(manifestText)
  })
  files.set(`${prefix}bridge.js`, {
    contentType: 'text/javascript',
    content: async () => Buffer.from(bridge.outputFiles[0].contents)
  })
  return files
}

async function readShellFiles(dir: string): Promise<Map<string, BundleFile>> {
  const files = new Map<string, BundleFile>()
  await Promise.all(
    (await readdir(dir)).map(async (name) => {
      const bytes = await readFile(join(dir, name))
      files.set(`${shellPrefix}${name}`, {
        contentType: contentTypeForExtension(extname(name).slice(1)),
        content: async () => bytes
      })
    })
  )
  return files
}

async function loadShellBundle(): Promise<Map<string, BundleFile>> {
  // CI prebuilds once per lane, reusing those exact bytes across Vitest shards and Playwright.
  const prebuilt = process.env.QUIRKY_STORYBOOK_MOBILE_SHELL_DIR
  if (prebuilt) {
    return readShellFiles(prebuilt)
  }
  const dir = await mkdtemp(join(tmpdir(), 'quirky-storybook-mobile-shell-'))
  try {
    const builder = fileURLToPath(
      new URL('../../scripts/build-storybook-mobile-shell.mjs', import.meta.url)
    )
    await promisify(execFile)(process.execPath, [builder, dir])
    return await readShellFiles(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function mobileBundle(): Plugin {
  let bundle: Promise<Map<string, BundleFile>> | undefined
  let shellBundle: Promise<Map<string, BundleFile>> | undefined
  const getBundle = (): Promise<Map<string, BundleFile>> => (bundle ??= loadBundle())
  const getShellBundle = (): Promise<Map<string, BundleFile>> => (shellBundle ??= loadShellBundle())
  return {
    name: 'quirky-storybook-mobile-bundle',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split('?', 1)[0]
        if (!path || (!path.startsWith(prefix) && !/^\/assets\/[\da-f]{64}\.[\w]+$/.test(path))) {
          next()
          return
        }
        try {
          const shell = path.startsWith(shellPrefix)
          const file = (await (shell ? getShellBundle() : getBundle())).get(path)
          if (!file) {
            next()
            return
          }
          response.setHeader('Content-Type', file.contentType)
          response.end(await file.content())
        } catch (error) {
          next(error)
        }
      })
    },
    async generateBundle() {
      for (const files of await Promise.all([getBundle(), getShellBundle()])) {
        for (const [path, file] of files) {
          this.emitFile({ type: 'asset', fileName: path.slice(1), source: await file.content() })
        }
      }
    }
  }
}
