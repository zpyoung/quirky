{
  const { app, ipcMain } = require('electron')
  const fs = require('node:fs')
  const crypto = require('node:crypto')
  const { join } = require('node:path')
  const { pathToFileURL } = require('node:url')
  const root = fs.realpathSync(process.env.QUIRKY_LAB_DIR)
  const entry = join(__dirname, '../renderer/index.html')
  const lab = join(__dirname, '../renderer/lab.html')
  const url = pathToFileURL(lab).href
  // Window creation precedes loadMainWindow, regardless of how Rolldown split the main bundle.
  app.on('browser-window-created', (_, window) => {
    const load = window.loadFile.bind(window)
    window.loadFile = (file, options) => load(file === entry ? lab : file, options)
  })
  const pending = new Map()
  let watcher
  let owner
  function trusted(event) {
    return (
      event.senderFrame === event.sender.mainFrame && event.senderFrame.url.split(/[?#]/)[0] === url
    )
  }
  function finish(ticket, error) {
    fs.rmSync(join(root, `${ticket}.js`), { force: true })
    fs.writeFileSync(
      join(root, `${ticket}.tmp`),
      JSON.stringify(error ? { status: 'error', detail: error } : { status: 'ok' })
    )
    fs.renameSync(join(root, `${ticket}.tmp`), join(root, `${ticket}.ack`))
    pending.delete(ticket)
  }
  function deliver(name) {
    if (!/^[a-f0-9]{32}\.ready$/.test(name)) {
      return
    }
    const ticket = name.slice(0, 32)
    const file = join(root, name)
    if (pending.has(ticket) || !fs.existsSync(file)) {
      return
    }
    try {
      if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 2_000_000) {
        throw new Error('Invalid artifact')
      }
      const { id, sha256, script, detach } = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.unlinkSync(file)
      if (
        !/^src\/renderer\/src\/[\w./-]+\.tsx$/.test(id) ||
        id.includes('..') ||
        crypto.createHash('sha256').update(script).digest('hex') !== sha256
      ) {
        throw new Error('Invalid module or digest')
      }
      const path = join(root, `${ticket}.js`)
      fs.writeFileSync(path, script, { flag: 'wx', mode: 0o400 })
      pending.set(ticket, id)
      owner.send('module-lab:apply', { ticket, id, detach, url: pathToFileURL(path).href })
    } catch (error) {
      finish(ticket, String(error))
    }
  }
  ipcMain.on('module-lab:ready', (event) => {
    if (!trusted(event)) {
      return
    }
    owner = event.sender
    watcher?.close()
    watcher = fs.watch(root, (_event, name) => {
      if (name) {
        deliver(name)
      }
    })
    fs.readdirSync(root).forEach(deliver)
  })
  ipcMain.on('module-lab:ack', (event, ticket, error) => {
    if (trusted(event) && owner === event.sender && pending.has(ticket)) {
      finish(ticket, error)
    }
  })
}
