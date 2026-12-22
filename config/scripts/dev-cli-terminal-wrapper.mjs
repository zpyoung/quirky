import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function prepareDevCliTerminalWrappers({ repoRoot, userDataPath, electronExecutable }) {
  const binDir = path.join(repoRoot, 'out', 'bin')
  const userDataBinDir = path.join(userDataPath, 'cli', 'bin')
  const cliPath = path.join(repoRoot, 'out', 'cli', 'index.js')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(userDataBinDir, { recursive: true })

  {
    const wrapperContent = `#!/usr/bin/env bash\nexport QUIRKY_USER_DATA_PATH=${JSON.stringify(userDataPath)}\nexport QUIRKY_DEV_CLI_INVOCATION=1\nexport QUIRKY_APP_EXECUTABLE=${JSON.stringify(electronExecutable)}\nexport QUIRKY_APP_EXECUTABLE_NEEDS_APP_ROOT=1\nexec node ${JSON.stringify(cliPath)} "$@"\n`
    for (const targetDir of [binDir, userDataBinDir]) {
      for (const commandName of ['quirky-dev', 'quirky']) {
        const wrapperPath = path.join(targetDir, commandName)
        writeFileSync(wrapperPath, wrapperContent, 'utf8')
        chmodSync(wrapperPath, 0o755)
      }
    }
  }

  return { binDir, userDataBinDir }
}
