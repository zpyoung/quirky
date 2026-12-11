import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const markerFile = process.env.QUIRKY_DEV_WRAPPER_TEST_VITE_FILE

if (markerFile) {
  mkdirSync(path.dirname(markerFile), { recursive: true })
  const pending = `${markerFile}.${process.pid}.tmp`
  writeFileSync(pending, `${process.argv.slice(2).join('\n')}\n`, 'utf8')
  renameSync(pending, markerFile)
}
