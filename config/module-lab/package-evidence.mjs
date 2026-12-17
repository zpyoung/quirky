import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { release, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

function installedBytes(dir) {
  let bytes = 0
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const entry = lstatSync(path)
    bytes += entry.isDirectory() ? installedBytes(path) : entry.size
  }
  return bytes
}

function measurePackage(executable) {
  accessSync(executable, constants.X_OK)
  const app = dirname(dirname(dirname(executable)))
  const installed = installedBytes(app)
  const scratch = mkdtempSync(join(tmpdir(), 'quirky-module-package-'))
  try {
    const zip = join(scratch, 'Quirky.zip')
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip], { stdio: 'inherit' })
    return { installedBytes: installed, compressedBytes: statSync(zip).size }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function difference(stock, candidate) {
  const bytes = candidate - stock
  return { bytes, percent: (100 * bytes) / stock }
}

const {
  GITHUB_SHA: sourceSha,
  QUIRKY_LAB_REPORT_DIR: reportDir,
  QUIRKY_LAB_STOCK_EXECUTABLE: stockExecutable,
  QUIRKY_E2E_PACKAGED_EXECUTABLE: candidateExecutable
} = process.env
if (!sourceSha || !reportDir || !stockExecutable || !candidateExecutable) {
  throw new Error('Expected GITHUB_SHA, QUIRKY_LAB_REPORT_DIR, and both packaged executables')
}

const root = new URL('../../', import.meta.url)
const lockfileSha256 = createHash('sha256')
  .update(readFileSync(new URL('pnpm-lock.yaml', root)))
  .digest('hex')
const packages = [
  'electron',
  'electron-vite',
  'vite',
  'typescript',
  'react',
  'react-dom',
  '@vitejs/plugin-react',
  'oxc-transform-react'
]
const versions = Object.fromEntries(
  packages.map((name) => {
    const manifest = new URL(`node_modules/${name}/package.json`, root)
    return [name, JSON.parse(readFileSync(manifest, 'utf8')).version]
  })
)
const stock = measurePackage(stockExecutable)
const candidate = measurePackage(candidateExecutable)
const delta = {
  installed: difference(stock.installedBytes, candidate.installedBytes),
  compressed: difference(stock.compressedBytes, candidate.compressedBytes)
}
const result = {
  sourceSha,
  lockfileSha256,
  runner: { architecture: process.arch, darwin: release(), node: process.versions.node },
  versions,
  stock,
  candidate,
  delta
}
writeFileSync(join(reportDir, 'package-sizes.json'), `${JSON.stringify(result, null, 2)}\n`)

const markdown = `### Package sizes

| Size | Stock (bytes) | Candidate (bytes) | Delta (bytes) | Delta (%) |
| --- | ---: | ---: | ---: | ---: |
| Installed | ${stock.installedBytes} | ${candidate.installedBytes} | ${delta.installed.bytes} | ${delta.installed.percent.toFixed(2)}% |
| ZIP | ${stock.compressedBytes} | ${candidate.compressedBytes} | ${delta.compressed.bytes} | ${delta.compressed.percent.toFixed(2)}% |

Installed size sums logical bytes of files and symlinks in the app bundle without following symlinks. ZIP size uses the same macOS zip command on both ad-hoc packages, not release archives.
`
writeFileSync(join(reportDir, 'package-sizes.md'), markdown)
console.log(markdown.trimEnd())
