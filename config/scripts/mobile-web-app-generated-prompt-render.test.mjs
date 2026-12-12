import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium } from 'playwright-core'
import { buildMobileWebAppBundle } from './build-mobile-web-app-bundle.mjs'
import { mobileWebAppDependenciesPresent } from './mobile-web-app-bundle-dependencies.mjs'
import { MOBILE_WEB_APP_ROUTE_ROOT } from './mobile-web-app-route-manifest.mjs'
import {
  createBundleServer,
  installShellDouble,
  projectDir,
  readBridgeFaultGrant,
  readBridgeProtocolVersion,
  readShellCsp
} from './mobile-web-app-render-harness.mjs'
import { LAYOUT_SOURCE } from './mobile-web-app-terminal-probe-route.mjs'

/**
 * The phone draws your own chat message through its Markdown renderer. A Quirky-generated prompt in
 * that bubble must show its untrusted sections as literal text: no heading, link or list made of the
 * data, whatever blank lines or brackets it holds.
 */

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/generated-prompt-probe`
const bundles = mobileWebAppDependenciesPresent()
const describeRender = bundles ? describe : describe.skip

const HOSTILE_DIFF = [
  '+first ]]> second ]]> third',
  '+# Not a heading',
  '',
  '-[hostile link](https://hostile.invalid/diff)',
  '+<a href="https://hostile.invalid/html">hostile html link</a> [bracket] <tag> & text',
  '',
  '',
  '',
  ' - not a list item <![CDATA[ marker ]]]]> end'
].join('\n')
const HOSTILE_GUIDANCE =
  '[hostile guidance link](https://hostile.invalid/guidance)\n\n# Guidance heading\n]]>\n]]>\n\n- item'
const HOSTILE_FAILURE =
  'hook failed\n\n# Failure heading\n[hostile failure link](https://hostile.invalid/failure)'

function probeRouteSource({ markdownModule, commitModule, failureModule }) {
  return `import { View } from 'react-native'
import { MobileMarkdown } from ${JSON.stringify(markdownModule)}
import { buildCommitPrompt } from ${JSON.stringify(commitModule)}
import { buildFixCommitFailurePrompt } from ${JSON.stringify(failureModule)}

const samples = [
  ['commit', buildCommitPrompt(${JSON.stringify(HOSTILE_DIFF)}, ${JSON.stringify(HOSTILE_GUIDANCE)})],
  ['failure', buildFixCommitFailurePrompt({
    summary: 'summary', error: ${JSON.stringify(HOSTILE_FAILURE)}, entries: [], worktreePath: '/tmp/work',
    commitMessage: 'msg', customInstruction: ${JSON.stringify(HOSTILE_GUIDANCE)}
  })],
  ['control', '# Real heading\\n\\n[real link](https://ok.invalid/real)']
]

export default function GeneratedPromptProbeRoute() {
  globalThis.__quirkyGeneratedPromptProbe = true
  return (
    <View style={{ padding: 16, gap: 16 }}>
      {samples.map(([id, text]) => (
        <View key={id} nativeID={id}>
          <MobileMarkdown content={text} tone="userMessage" />
        </View>
      ))}
    </View>
  )
}
`
}

let browser = null
let origin = null
let scratch = null
let server = null

beforeAll(async () => {
  if (!bundles) {
    return
  }
  const cspHeader = await readShellCsp()
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-web-generated-prompt-'))
  const appDir = join(scratch, 'app')
  const routeDir = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  await mkdir(routeDir, { recursive: true })
  await writeFile(join(routeDir, '_layout.tsx'), LAYOUT_SOURCE)
  await writeFile(
    join(routeDir, 'generated-prompt-probe.tsx'),
    probeRouteSource({
      markdownModule: join(projectDir, 'mobile', 'src', 'components', 'MobileMarkdown'),
      commitModule: join(projectDir, 'src', 'shared', 'commit-message-prompt'),
      failureModule: join(projectDir, 'src', 'shared', 'source-control-commit-failure')
    })
  )
  const built = await buildMobileWebAppBundle({
    appDir,
    outDir: join(scratch, 'bundle'),
    pageRoutes: [{ pathname: ROUTE, grants: [] }]
  })
  const served = await createBundleServer({ outDir: built.outDir, cspHeader })
  server = served.server
  origin = served.origin
  const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
}, 600_000)

afterAll(async () => {
  await browser?.close()
  server?.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

describeRender('a generated prompt in the phone message bubble', () => {
  it('shows untrusted sections as literal text and still draws real Markdown outside them', async () => {
    const faultGrant = await readBridgeFaultGrant()
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
    await page.addInitScript(installShellDouble, {
      version: await readBridgeProtocolVersion(),
      sessionId: 'generated-prompt-session',
      buildId: 'generated-prompt-build',
      route: { pathname: ROUTE, params: {} },
      host: { id: 'prompt-host', name: 'Prompt Host', endpoint: 'ws://prompt', lastConnected: 1 },
      storage: {},
      faultGrant,
      grants: [faultGrant],
      pageRoutes: [ROUTE],
      replies: {}
    })
    await page.goto(`${origin}/`, { waitUntil: 'load' })
    await page.waitForFunction(
      () =>
        globalThis.__quirkyGeneratedPromptProbe !== undefined ||
        (globalThis.__quirkyRenderCheckFaults ?? []).length > 0,
      { timeout: 60_000, polling: 100 }
    )
    expect(await page.evaluate(() => globalThis.__quirkyRenderCheckFaults ?? [])).toEqual([])
    const facts = (id) =>
      page.evaluate((target) => {
        const root = document.getElementById(target)
        const nodes = [...(root?.querySelectorAll('div, span') ?? [])]
        const pointer = (node) => getComputedStyle(node).cursor === 'pointer'
        const ownText = (node) =>
          [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim())
        return {
          text: root?.innerText ?? '',
          // A link is a pointer-cursor span; a heading is a bold block that carries its own text.
          links: nodes.filter((node) => pointer(node) && !pointer(node.parentElement)).length,
          images: root?.querySelectorAll('img').length ?? 0,
          headings: nodes.filter(
            (node) => ownText(node) && Number(getComputedStyle(node).fontWeight) >= 600
          ).length
        }
      }, id)

    await page
      .waitForFunction(
        () => document.getElementById('control')?.innerText.includes('Real heading'),
        {
          timeout: 30_000
        }
      )
      .catch(async (cause) => {
        const body = await page.evaluate(() => document.body.innerText)
        throw new Error(`The probe did not draw its Markdown: ${JSON.stringify(body)}`, { cause })
      })
    // The control proves this probe can see a heading and a link when Markdown makes them.
    const markup = (id) =>
      page.evaluate((target) => document.getElementById(target)?.innerHTML.slice(0, 1800), id)
    expect(
      await facts('control'),
      `control markup: ${await markup('control')} commit markup: ${await markup('commit')}`
    ).toMatchObject({ headings: 1, links: 1 })

    const commit = await facts('commit')
    const failure = await facts('failure')
    for (const drawn of [commit, failure]) {
      expect(drawn.links).toBe(0)
      expect(drawn.headings).toBe(0)
      expect(drawn.images).toBe(0)
    }
    expect(commit.text).toContain('[hostile link](https://hostile.invalid/diff)')
    expect(commit.text).toContain('# Not a heading')
    expect(commit.text).toContain('+first ]]> second ]]> third')
    expect(commit.text).toContain(
      '<a href="https://hostile.invalid/html">hostile html link</a> [bracket] <tag> & text'
    )
    expect(commit.text).toContain(' - not a list item <![CDATA[ marker ]]]]> end')
    expect(commit.text).toContain('# Guidance heading\n]]>\n]]>\n\n- item')
    expect(commit.text).toContain('[hostile guidance link](https://hostile.invalid/guidance)')
    expect(failure.text).toContain('hook failed')
    expect(errors).toEqual([])
    await page.close()
  }, 300_000)
})
