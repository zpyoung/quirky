import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { decideBrowserFileRequest, scopedBrowserFileLink } from './browser-file-navigation-policy'

it('keeps file assets in the chosen folder and only lets browser navigation change it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-browser-file-policy-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const preview = join(root, 'preview')
  const sibling = join(root, 'sibling')
  await mkdir(preview)
  await mkdir(sibling)
  const index = join(preview, 'index.html')
  const stylesheet = join(preview, 'style.css')
  const siblingIndex = join(sibling, 'index.html')
  await Promise.all([index, stylesheet, siblingIndex].map((path) => writeFile(path, 'fixture')))
  const linked = join(preview, 'linked.html')
  await symlink(siblingIndex, linked)

  const events = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: file policy reads liveness and the stub's navigation events only.
  const webContents = Object.assign(events, {
    isDestroyed: () => false,
    isLoading: () => false
  }) as unknown as Electron.WebContents
  const file = (path: string): string => pathToFileURL(path).href
  const request = (
    path: string,
    resourceType: Electron.OnBeforeRequestListenerDetails['resourceType'],
    initiatorOrigin?: string
  ) => decideBrowserFileRequest({ url: file(path), webContents, resourceType, initiatorOrigin })

  events.emit('did-navigate', {}, 'https://example.test/')
  await expect(request(index, 'mainFrame', 'https://example.test')).resolves.toEqual({
    cancel: true
  })
  await expect(request(index, 'mainFrame')).resolves.toEqual({})
  events.emit('did-navigate', {}, file(index))

  await expect(request(stylesheet, 'stylesheet', 'file://')).resolves.toEqual({})
  await expect(request(stylesheet, 'xhr', 'file://')).resolves.toEqual({ cancel: true })
  await expect(request(siblingIndex, 'mainFrame', 'file://')).resolves.toEqual({ cancel: true })
  await expect(request(linked, 'subFrame', 'file://')).resolves.toEqual({ cancel: true })
  await expect(scopedBrowserFileLink(webContents, file(linked))).resolves.toBeNull()
  await expect(scopedBrowserFileLink(webContents, `${file(stylesheet)}#asset`)).resolves.toBe(
    `${file(await realpath(stylesheet))}#asset`
  )

  await expect(request(siblingIndex, 'mainFrame')).resolves.toEqual({})
  events.emit('did-navigate', {}, file(siblingIndex))
  await expect(request(stylesheet, 'stylesheet', 'file://')).resolves.toEqual({ cancel: true })
})
