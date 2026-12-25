import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: options } = parseArgs({
  options: { checkout: { type: 'string' }, out: { type: 'string' } }
})
if (!options.checkout) {
  throw new Error('Pass --checkout with a clone of the reviewed revision in reviewed-source.json')
}
const HERE = import.meta.dirname
const reviewed = JSON.parse(await readFile(join(HERE, 'reviewed-source.json'), 'utf8'))

/** The TypeScript each published file was built from, as its own source map carries it. */
async function publishedSources(packageDirectory) {
  const entries = await readdir(join(packageDirectory, 'dist'), {
    recursive: true,
    withFileTypes: true
  })
  const sources = new Map()
  for (const entry of entries.filter(({ name }) => name.endsWith('.js.map'))) {
    const map = JSON.parse(await readFile(join(entry.parentPath, entry.name), 'utf8'))
    map.sources.forEach((source, index) => {
      const path = resolve(entry.parentPath, map.sourceRoot ?? '', source)
      sources.set(relative(packageDirectory, path), map.sourcesContent?.[index])
    })
  }
  return sources
}

const readReviewed = (path) => readFile(path, 'utf8').catch(() => null)
const report = {}
for (const [name, { directory, differs }] of Object.entries(reviewed.packages)) {
  const published = await publishedSources(
    join(HERE, '../../../plugins/pi-durable/node_modules/@earendil-works', name)
  )
  const different = []
  for (const [path, content] of published) {
    if ((await readReviewed(join(options.checkout, directory, path))) !== content) {
      different.push(path)
    }
  }
  different.sort()
  report[name] = {
    compared: published.size,
    different,
    asReviewed: published.size > 0 && different.join() === differs.join()
  }
}
console.log(JSON.stringify(report, null, 2))
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
}
process.exitCode = Object.values(report).every(({ asReviewed }) => asReviewed) ? 0 : 1
