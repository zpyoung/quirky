import { app, BrowserWindow } from 'electron'
import { createServer } from 'node:http'
import { applyBackgroundActivationPolicy } from '../window/foreground-activation-policy'
import {
  preserveBrowserGuestFormData,
  readBrowserGuestDiscardBlock
} from './browser-guest-discard-protection'
import {
  readBrowserGuestCurrentFormData,
  readBrowserPageStateFormData
} from './browser-page-state-form-data'

const server = createServer((request, response) => {
  const path = request.url ?? '/'
  if (request.method === 'POST' && path === '/see-other') {
    response.writeHead(303, { location: '/result' }).end()
  } else if (request.method === 'POST' && path === '/temporary') {
    response.writeHead(307, { location: '/result' }).end()
  } else {
    let body = path
    if (path.startsWith('/form/')) {
      const [action, multipart] = path.slice('/form'.length).split('?')
      const encoding = multipart === 'multipart' ? ' enctype="multipart/form-data"' : ''
      body = `<form method="post" action="${action}"${encoding}><input name="q" value="1"></form>`
    } else if (path === '/select') {
      body =
        '<select name="t"><option value="other">Other</option><option value="text/plain">Plain</option></select>'
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(body)
  }
})

async function run(): Promise<void> {
  if (process.env.QUIRKY_BACKGROUND_LAUNCH !== '1') {
    throw new Error('Form history fixture requires background launch')
  }
  applyBackgroundActivationPolicy()
  await app.whenReady()
  const listening = Promise.withResolvers<void>()
  server.once('error', listening.reject)
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Form history fixture did not get a TCP port')
  }
  const origin = `http://127.0.0.1:${address.port}`
  const win = new BrowserWindow({ show: false })
  const contents = win.webContents
  const submit = async (action: string) => {
    await win.loadURL(`${origin}/form/${action}`)
    const loaded = Promise.withResolvers<void>()
    contents.once('did-navigate', () => contents.once('did-stop-loading', loaded.resolve))
    await contents.executeJavaScript('document.forms[0].submit()')
    await loaded.promise
    return readBrowserGuestCurrentFormData(contents)
  }

  await win.loadURL(`${origin}/plain`)
  const plain = readBrowserGuestCurrentFormData(contents)
  const post = await submit('result')
  const seeOther = await submit('see-other')
  const temporary = await submit('temporary')
  const multipart = await submit('result?multipart')

  contents.once('did-start-navigation', () => preserveBrowserGuestFormData(contents))
  const replaced = Promise.withResolvers<void>()
  contents.once('did-navigate-in-page', () => replaced.resolve())
  await contents.executeJavaScript('history.replaceState(null, "", location.href)')
  await replaced.promise
  const afterReplace = readBrowserGuestCurrentFormData(contents)
  const discardBlock = readBrowserGuestDiscardBlock(contents, { devToolsActive: false })

  await win.loadURL(`${origin}/select`)
  await contents.executeJavaScript(
    'document.querySelector("select").value = "text/plain"; document.querySelector("select").dispatchEvent(new Event("change"))'
  )
  await win.loadURL(`${origin}/plain`)
  const history = contents.navigationHistory
  const savedState = history.getEntryAtIndex(history.getActiveIndex() - 1)?.pageState
  const savedSelect = {
    savesType: Buffer.from(savedState ?? '', 'base64').includes(
      Buffer.from('text/plain', 'utf16le')
    ),
    formData: readBrowserPageStateFormData(savedState)
  }
  console.log(
    `FORM_HISTORY_RESULT:${JSON.stringify({ plain, post, seeOther, temporary, multipart, afterReplace, discardBlock, savedSelect })}`
  )
  win.destroy()
  server.close()
  app.exit(0)
}

void run().catch((error: unknown) => {
  console.error(error)
  app.exit(1)
})
