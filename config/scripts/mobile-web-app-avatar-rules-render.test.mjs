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

const ROUTE = `/${MOBILE_WEB_APP_ROUTE_ROOT}/avatar-rules-probe`
const HOST = {
  id: 'fixture-avatar',
  name: 'Fixture Avatar',
  endpoint: 'ws://fixture',
  lastConnected: 1
}
const RULE = {
  id: 'arule_mobile_fixture',
  text: 'Use the standard triage checklist',
  kind: 'judgment',
  action: null,
  scope: { kind: 'repo', id: 'fixture-repo' },
  coversKinds: ['ask', 'failed'],
  state: 'proposed',
  createdBy: 'avatar',
  createdAt: 1,
  confirmedAt: null,
  removedAt: null
}
const executablePath = process.env.QUIRKY_MOBILE_WEB_RENDER_BROWSER
const renderAvailable = Boolean(executablePath) || mobileWebAppDependenciesPresent()
const describeRender = renderAvailable ? describe : describe.skip
const screenshotDir = process.env.QUIRKY_AVATAR_RULES_SCREENSHOTS

let scratch
let served
let browser

beforeAll(async () => {
  if (!renderAvailable) {
    return
  }
  scratch = await mkdtemp(join(tmpdir(), 'quirky-mobile-avatar-rules-'))
  const appDir = join(scratch, 'app')
  const routes = join(appDir, MOBILE_WEB_APP_ROUTE_ROOT)
  const mobileSrc = join(projectDir, 'mobile', 'src')
  await mkdir(routes, { recursive: true })
  await writeFile(join(routes, '_layout.tsx'), LAYOUT_SOURCE)
  // Mount the shipped screen and host client without registering a hybrid WebView route.
  await writeFile(
    join(routes, 'avatar-rules-probe.tsx'),
    `
import { useState } from 'react'
import { Pressable, Text } from 'react-native'
import { AvatarRulesScreen } from ${JSON.stringify(join(mobileSrc, 'avatar/AvatarRulesScreen'))}
import { useHostClient } from ${JSON.stringify(join(mobileSrc, 'transport/host-client-hooks'))}

export default function AvatarRulesProbe() {
  const { client, state } = useHostClient('${HOST.id}')
  const [open, setOpen] = useState(true)
  return open ? <AvatarRulesScreen client={client} connState={state} onBack={() => setOpen(false)} /> : (
    <Pressable accessibilityRole="button" onPress={() => setOpen(true)}><Text>Open rules</Text></Pressable>
  )
}
`
  )
  const built = await buildMobileWebAppBundle({
    appDir,
    outDir: join(scratch, 'bundle'),
    pageRoutes: [{ pathname: ROUTE, grants: [] }]
  })
  served = await createBundleServer({ outDir: built.outDir, cspHeader: await readShellCsp() })
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true })
  }
}, 240_000)
afterAll(async () => {
  await browser?.close()
  served?.server.close()
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
  }
})

async function openPage(coversKinds, owner = HOST, rulesReply) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== served.origin) {
      errors.push(`Off-origin request: ${request.url()}`)
    }
  })
  const faultGrant = await readBridgeFaultGrant()
  await page.addInitScript(installShellDouble, {
    version: await readBridgeProtocolVersion(),
    sessionId: 'avatar-rules-render-session',
    buildId: 'avatar-rules-render-fixture',
    route: { pathname: ROUTE, params: {} },
    host: owner,
    storage: {},
    faultGrant,
    pageRoutes: [ROUTE],
    replies: {
      'avatar.rules': rulesReply ?? {
        rules: [
          RULE,
          { ...RULE, id: 'arule_unbound', text: 'Keep the tone concise', coversKinds: null }
        ]
      },
      'avatar.ruleConfirm': { rule: { ...RULE, state: 'active', coversKinds, confirmedAt: 2 } }
    }
  })
  await page.goto(`${served.origin}/`, { waitUntil: 'domcontentloaded' })
  return { page, errors }
}

async function writes(page) {
  return await page.evaluate(() =>
    globalThis.__quirkyRenderCheckRequests.filter(({ method }) => method !== 'avatar.rules')
  )
}

describeRender('mobile Avatar Rules in a real browser', () => {
  it.each([
    ['complete', [], ['ask', 'failed']],
    ['narrowed', ['Failed'], ['ask']],
    ['empty', ['Question', 'Failed'], []]
  ])(
    'confirms %s coverage explicitly',
    async (name, turnOff, expected) => {
      const { page, errors } = await openPage(expected)
      try {
        const row = page.getByTestId('avatar-rule-row').filter({ hasText: RULE.text })
        const question = row.getByRole('checkbox', { name: 'Question' })
        const failed = row.getByRole('checkbox', { name: 'Failed' })
        await question.waitFor({ state: 'visible' })
        expect(await question.getAttribute('aria-checked')).toBe('true')
        expect(await failed.getAttribute('aria-checked')).toBe('true')
        await page.getByText('Ask the avatar to suggest it again', { exact: false }).waitFor()
        if (name === 'narrowed') {
          await failed.click()
          expect(await failed.getAttribute('aria-checked')).toBe('false')
          await page.getByRole('button', { name: 'Back', exact: true }).click()
          await page.getByRole('button', { name: 'Open rules' }).waitFor()
          expect(await writes(page)).toEqual([])
          await page.getByRole('button', { name: 'Open rules' }).click()
          await failed.waitFor({ state: 'visible' })
          expect(await failed.getAttribute('aria-checked')).toBe('true')
        }
        for (const label of turnOff) {
          const toggle = row.getByRole('checkbox', { name: label })
          await toggle.click()
          expect(await toggle.getAttribute('aria-checked')).toBe('false')
        }
        if (name === 'empty') {
          await row
            .getByText('With nothing chosen, this rule can’t settle anything.', { exact: true })
            .waitFor()
        }
        if (screenshotDir) {
          await page.screenshot({ path: join(screenshotDir, `avatar-rules-mobile-${name}.png`) })
        }
        await row.getByRole('button', { name: `Confirm rule: ${RULE.text}` }).click()
        await expect
          .poll(() => writes(page))
          .toEqual([
            { method: 'avatar.ruleConfirm', params: { ruleId: RULE.id, coversKinds: expected } }
          ])
        expect(await page.evaluate(() => globalThis.__quirkyRenderCheckFaults)).toEqual([])
        expect(errors).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000
  )

  it.each([
    ['north', { 'project:shared': 'North checkout' }, 'Project · North checkout'],
    ['south', { 'project:shared': 'South checkout' }, 'Project · South checkout'],
    ['older', undefined, 'Project unavailable'],
    ['retired', { 'project:replacement': 'North checkout' }, 'Project unavailable']
  ])(
    'shows the project scope from the %s owner reply only',
    async (name, names, expected) => {
      const rule = { ...RULE, scope: { kind: 'project', id: 'project:shared' }, state: 'active' }
      const { page, errors } = await openPage(
        rule.coversKinds,
        { ...HOST, name },
        { rules: [rule], ...(names === undefined ? {} : { projectScopeNames: names }) }
      )
      try {
        const chip = page.getByTestId('avatar-rule-scope')
        await chip.waitFor({ state: 'visible' })
        expect(await chip.textContent()).toBe(expected)
        if (screenshotDir) {
          await page.screenshot({
            path: join(screenshotDir, `avatar-project-scope-mobile-${name}.png`)
          })
        }
        expect(await writes(page)).toEqual([])
        expect(await page.evaluate(() => globalThis.__quirkyRenderCheckFaults)).toEqual([])
        expect(errors).toEqual([])
      } finally {
        await page.close()
      }
    },
    60_000
  )
})
