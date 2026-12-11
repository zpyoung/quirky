import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ALL_TUI_AGENTS } from '../../src/shared/tui-agent-display-names'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const GROK = `#!/bin/sh
case "$1" in
  --version) [ ! -f "$0.updated" ] && echo 1.0.0 || echo 2.0.0 ;;
  update)
    if [ ! -f "$0.attempted" ]; then
      : > "$0.attempted"
      echo 'Updater interrupted' >&2
    else
      : > "$0.updated"
    fi
    exit 1 ;;
  *) exit 2 ;;
esac
`

async function installFixture(path: string, source: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, source, { mode: 0o700 })
}

test('checks with the status bar hidden, rechecks on open, and retries on the owning host', async ({
  electronApp,
  quirkyPage
}, testInfo) => {
  const dir = await mkdtemp(join(tmpdir(), 'quirky-agent-cli-update-e2e-'))
  let releasesRead = 0
  const releases = createServer((_request, response) => {
    releasesRead++
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ version: '2.0.0' }))
  })
  releases.listen(0, '127.0.0.1')
  await once(releases, 'listening')
  const address = releases.address()
  if (!address || typeof address === 'string') {
    throw new Error('No release fixture address')
  }
  try {
    const bin = join(dir, 'bin')
    const omp = join(dir, 'Cellar', 'omp', '1.0.0', 'bin', 'omp')
    await installFixture(join(bin, 'grok'), GROK)
    await installFixture(omp, '#!/bin/sh\necho 1.0.0\n')
    await symlink(omp, join(bin, 'omp'))
    await electronApp.evaluate(({ session }, url) => {
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ['https://registry.npmjs.org/*'] },
        (_details, respond) => respond({ redirectURL: url })
      )
    }, `http://127.0.0.1:${address.port}/latest`)
    await waitForSessionReady(quirkyPage)
    await quirkyPage.evaluate(
      async ({ bin, disabledTuiAgents }) => {
        window.__store?.getState().setStatusBarVisible(false)
        const settings = await window.api.settings.set({
          disabledTuiAgents,
          agentDefaultEnv: { grok: { PATH: bin }, omp: { PATH: bin } }
        })
        window.__store?.setState({ settings })
      },
      {
        bin,
        disabledTuiAgents: ALL_TUI_AGENTS.filter((agent) => agent !== 'grok' && agent !== 'omp')
      }
    )

    const status = quirkyPage.getByRole('button', { name: 'Agent CLI updates' })
    await expect.poll(() => releasesRead, { timeout: 25_000 }).toBeGreaterThanOrEqual(2)
    await expect(status).toHaveCount(0)
    await quirkyPage.evaluate(() => window.__store?.getState().setStatusBarVisible(true))
    await status.click()
    const popover = quirkyPage.getByRole('dialog', { name: 'Agent CLI updates' })
    await expect(popover.getByText('This computer')).toBeVisible()
    await expect(popover.getByText('brew upgrade omp')).toBeVisible()
    await popover.getByRole('button', { name: 'Copy', exact: true }).click()
    await expect
      .poll(() => quirkyPage.evaluate(() => window.api.ui.readClipboardText()))
      .toBe('brew upgrade omp')
    await testInfo.attach('agent-cli-update-popover', {
      body: await popover.screenshot(),
      contentType: 'image/png'
    })

    await status.click()
    await writeFile(omp, '#!/bin/sh\n# OMP was updated outside Quirky.\necho 2.0.0\n')
    await status.click()
    await expect(popover.getByText('brew upgrade omp')).toHaveCount(0)
    await quirkyPage.clock.install()
    await popover.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(quirkyPage.getByText(/update did not finish on This computer/)).toBeVisible()
    await quirkyPage.clock.fastForward(30_000)
    await quirkyPage.locator('[data-sonner-toast]').getByRole('button', { name: 'Retry' }).click()
    await expect(quirkyPage.getByText(/is up to date on This computer/)).toBeVisible()
    await expect(quirkyPage.getByText(/update did not finish on This computer/)).toHaveCount(0)
  } finally {
    const closed = once(releases, 'close')
    releases.closeAllConnections()
    releases.close()
    await closed
    await rm(dir, { recursive: true, force: true })
  }
})
