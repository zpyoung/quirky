'use strict'

// Loads one native build dir in a fresh Node or Electron process: `<runtime> this.cjs <module> <dir>`.
// Why a child: a failed addon load can poison the process that attempted it.

const { accessSync, constants } = require('node:fs')
const { join } = require('node:path')
function probeNativeBuildDir(moduleName, dir) {
  if (moduleName === 'node-pty') {
    require(join(dir, 'pty.node'))
    if (process.platform === 'darwin') {
      accessSync(join(dir, 'spawn-helper'), constants.X_OK)
    }
    return
  }
  throw new Error(`no probe for ${moduleName}`)
}

if (require.main === module) {
  const [moduleName, dir] = process.argv.slice(2)
  try {
    probeNativeBuildDir(moduleName, dir)
  } catch (error) {
    console.error(`${moduleName}: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

module.exports = { probeNativeBuildDir }
