// This disposable CI process exits without unwinding the install transaction.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { randomUUID } = require('node:crypto')
const { syncBuiltinESMExports } = require('node:module')
const [base, phase, mode] = process.argv.slice(2)
const pluginsDir = join(base, 'plugins')
const sourcePath = join(base, 'source')
const pluginKey = 'lab.recovery'
const hostVersion = '2026.1212.0'
let armed = false
const rename = fs.rename
fs.rename = async (source, target) => {
  await rename(source, target)
  if (
    armed &&
    target === join(phase === 'plugins.lock.json' ? pluginsDir : join(pluginsDir, pluginKey), phase)
  ) {
    process.exit(77)
  }
}
syncBuiltinESMExports()
const { installPluginFromLocalPath } = require('../../src/main/plugins/plugin-install.ts')
const { discoverPlugins } = require('../../src/main/plugins/plugin-discovery.ts')
const { PluginGenerations } = require('../../src/main/plugins/plugin-generation.ts')
const { PluginWorkflowStore } = require('../../src/main/plugins/plugin-workflow-store.ts')
const row = { collection: 'tasks', id: 'first' }
function identity(schema) {
  const guard = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(guard, 0, 1)
  return {
    scope: 'pilot',
    projectId: 'pilot',
    pluginKey,
    codeRevision: String(schema),
    generation: randomUUID(),
    launchLimit: 0,
    guard,
    schema,
    handlers: [],
    range: {
      min: 1,
      max: 2,
      write: schema,
      additions:
        schema === 1
          ? []
          : [{ version: 2, collection: row.collection, field: 'done', value: false }]
    }
  }
}
async function install(schema) {
  const manifest = {
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'lab',
    id: 'recovery',
    name: 'Recovery',
    version: `${schema}.0.0`,
    main: 'worker.mjs',
    engines: { quirky: '>=1.0.0' },
    requires: { commands: 1, records: 1 },
    capabilities: [{ kind: 'records:own' }],
    dataSchema: identity(schema).range,
    contributes: { commands: [{ id: 'read', title: 'Read' }] }
  }
  await fs.writeFile(join(sourcePath, 'quirky-plugin.json'), JSON.stringify(manifest))
  await fs.writeFile(
    join(sourcePath, 'worker.mjs'),
    `export default {prepare(r){r.command('read',()=>${schema})}}`
  )
  const result = await installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion })
  assert.ok(result.ok, result.error)
}
async function discover() {
  const rows = await discoverPlugins({
    pluginsDir,
    devPluginPaths: [],
    api2: true,
    projectId: 'pilot',
    hostVersion
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].pluginKey, pluginKey)
  assert.ok(rows[0].manifest, rows[0].error)
  return rows[0]
}
async function run() {
  const db = new PluginWorkflowStore(base)
  if (mode === 'interrupt') {
    await fs.mkdir(sourcePath, { recursive: true })
    await install(1)
    const routes = new PluginGenerations()
    routes.reconcile([await discover()])
    db.run(identity(1), 'records.commit', {
      writes: [{ ...row, expectedRevision: 0, schema: 1, value: { task: 'retain' } }]
    })
    db.run(identity(2), 'migrate', {})
    armed = true
    await install(2)
    armed = false
    const [change] = routes.reconcile([await discover()])
    assert.equal(change.reason, 'reload')
    assert.equal(phase, 'routes')
    process.exit(77)
  }
  const selected = await discover()
  const version = phase === '.publication.json' ? 1 : 2
  assert.equal(selected.manifest.dataSchema.write, version)
  const lock = JSON.parse(await fs.readFile(join(pluginsDir, 'plugins.lock.json'), 'utf8'))
  assert.equal(lock.plugins[pluginKey].contentHash, selected.contentHash)
  assert.equal((await discover()).contentHash, selected.contentHash)
  const saved = db.run(identity(version), 'records.get', row)
  assert.deepEqual(saved.value, { task: 'retain', done: false })
  assert.equal(saved.revision, 2)
  assert.throws(
    () => db.run({ ...identity(1), range: { min: 1, max: 1, write: 1 } }, 'migrate', {}),
    /unsupported_schema/
  )
  db.close()
  console.log(phase, selected.contentHash, 'migration survived restart')
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
