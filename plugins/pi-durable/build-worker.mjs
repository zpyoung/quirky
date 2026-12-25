import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { build, version as esbuildVersion } from 'esbuild'

const { values: options } = parseArgs({ options: { check: { type: 'boolean', default: false } } })
const HERE = import.meta.dirname
const BUNDLE = 'bin/pi-durable-worker.mjs'
const RECORD = 'bin/bundle-record.json'
const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i

const manifest = JSON.parse(await readFile(join(HERE, 'package.json'), 'utf8'))

async function bundleWorker() {
  const { outputFiles, metafile } = await build({
    absWorkingDir: HERE,
    entryPoints: ['worker/durable-worker.mjs'],
    outfile: BUNDLE,
    write: false,
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    metafile: true,
    logLevel: 'error',
    // CommonJS packages inside the bundle still ask for Node's own modules with require().
    banner: {
      js: "/* oxlint-disable -- built by build-worker.mjs */\nimport{createRequire as quirkyCreateRequire}from'node:module';const require=quirkyCreateRequire(import.meta.url);"
    }
  })
  const [output] = Object.values(metafile.outputs)
  const outside = output.imports.map(({ path }) => path).filter((path) => !path.startsWith('node:'))
  return { bytes: outputFiles[0].contents, inputs: Object.keys(output.inputs), outside }
}

/** The packages whose code is in the bundle, each with the license it ships. */
async function bundledPackages(inputs) {
  const folders = new Set(
    inputs.flatMap((input) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1] ?? [])
  )
  return Promise.all(
    [...folders].toSorted().map(async (folder) => {
      const directory = join(HERE, folder.split('/').join(sep))
      const { name, version, license, repository } = JSON.parse(
        await readFile(join(directory, 'package.json'), 'utf8')
      )
      const file = (await readdir(directory)).find((entry) => LICENSE_FILE.test(entry))
      const text = file ? (await readFile(join(directory, file), 'utf8')).trim() : null
      return { name, version, license, source: repository?.url ?? repository ?? null, text }
    })
  )
}

const notice = ({ name, version, license, source, text }) =>
  [
    `${name} ${version}`,
    `License: ${license}`,
    ...(source ? [`Source: ${source}`] : []),
    '',
    text ?? 'The package names this license and ships no license file.'
  ].join('\n')

const { bytes: code, inputs, outside } = await bundleWorker()
const packages = await bundledPackages(inputs)
const unlicensed = packages.filter(({ license }) => !license)
if (unlicensed.length > 0) {
  throw new Error(`No license is named by ${unlicensed.map(({ name }) => name).join(', ')}`)
}
// Inside the file, because a packed plugin carries only the files its manifest names.
const notices = packages.map(notice).join(`\n\n${'-'.repeat(72)}\n\n`)
if (notices.includes('*/')) {
  throw new Error('A license would end the comment that carries it')
}
const bytes = Buffer.concat([code, Buffer.from(`/*! Packages in this file\n\n${notices}\n*/\n`)])
const record = {
  worker: manifest.version,
  library: manifest.dependencies['@earendil-works/pi-durable'],
  esbuild: esbuildVersion,
  bytes: bytes.byteLength,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  importsOutsideNode: outside.toSorted(),
  packages: packages.map(({ name, version, license }) => `${name}@${version} (${license})`)
}
const files = new Map([
  [BUNDLE, bytes],
  [RECORD, Buffer.from(`${JSON.stringify(record, null, 2)}\n`)]
])

if (options.check) {
  const saved = JSON.parse(await readFile(join(HERE, RECORD), 'utf8'))
  if (saved.esbuild !== esbuildVersion) {
    throw new Error(`Built with esbuild ${saved.esbuild}, and this is ${esbuildVersion}. Rebuild.`)
  }
  for (const [path, expected] of files) {
    if (!expected.equals(await readFile(join(HERE, path)))) {
      throw new Error(`${path} is not what these sources build. Run "npm run build".`)
    }
  }
  console.log(`${BUNDLE} matches its sources: ${record.sha256}`)
} else {
  await mkdir(join(HERE, 'bin'), { recursive: true })
  await Promise.all([...files].map(([path, contents]) => writeFile(join(HERE, path), contents)))
  await chmod(join(HERE, BUNDLE), 0o755)
  console.log(JSON.stringify(record, null, 2))
}
