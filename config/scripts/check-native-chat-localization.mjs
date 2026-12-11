import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildRuntimeRequiredCatalog,
  collectRuntimeRequiredCatalogProblems,
  collectRuntimeRequiredKeys,
  RUNTIME_REQUIRED_RELATIVE_PATH
} from './generate-runtime-required-english-catalog.mjs'
import { collectStringLeaves } from './locale-translation-policy.mjs'
import {
  collectLocalizationReferences,
  main as verifyCatalog
} from './verify-localization-catalog.mjs'
import { compareExtraction } from './verify-localization-extraction.mjs'

const root = process.cwd()
const localeDirectory = 'src/renderer/src/i18n/locales'
const prefix = 'components.chat.'
const locales = ['en', 'es', 'fr', 'ja', 'ko', 'zh']
const readEntries = async (file) => {
  const catalog = JSON.parse(await fs.readFile(file, 'utf8'))
  return new Map(
    collectStringLeaves(catalog)
      .filter(({ key }) => key.startsWith(prefix))
      .map(({ key, value }) => [key, value])
  )
}
const references = (await collectLocalizationReferences(root)).filter(({ key }) =>
  key.startsWith(prefix)
)
const liveKeys = [...new Set(references.map(({ key }) => key))].sort()
assert.ok(liveKeys.length > 0, 'No production Chat references found')
const extracted = await readEntries(process.argv[2])
assert.deepEqual(
  [...extracted.keys()].sort(),
  liveKeys,
  'CLI extraction differs from source references'
)
const english = await readEntries(path.join(localeDirectory, 'en.json'))
const catalogKeys = [...english.keys()].sort()
const { missingFromEnglish, placeholderMismatches, fallbackDrift, dynamicDefaults, orphans } =
  compareExtraction(
    buildRuntimeRequiredCatalog(extracted, extracted.keys()),
    buildRuntimeRequiredCatalog(english, catalogKeys)
  )
assert.deepEqual(missingFromEnglish, [], 'Extracted Chat keys missing from English')
assert.deepEqual(placeholderMismatches, [], 'Chat source and catalog placeholders disagree')
const shipped = await readEntries(RUNTIME_REQUIRED_RELATIVE_PATH)
const { missing, contradicting } = collectRuntimeRequiredCatalogProblems(
  english,
  collectRuntimeRequiredKeys(english, references),
  shipped
)
assert.deepEqual({ missing, contradicting }, { missing: [], contradicting: [] })

const projection = await fs.mkdtemp(path.join(os.tmpdir(), 'quirky-chat-locales-'))
try {
  const destination = path.join(projection, localeDirectory)
  await fs.mkdir(destination, { recursive: true })
  for (const locale of locales) {
    const file = `${locale}.json`
    const entries = await readEntries(path.join(localeDirectory, file))
    assert.deepEqual([...entries.keys()].sort(), catalogKeys, `${locale} Chat key parity`)
    for (const [key, value] of entries) {
      assert.ok(value.trim(), `${locale} has an empty ${key}`)
    }
    await fs.writeFile(
      path.join(destination, file),
      JSON.stringify(buildRuntimeRequiredCatalog(entries, catalogKeys))
    )
  }
  assert.equal(await verifyCatalog(projection, { fix: false }, references), 0)
} finally {
  await fs.rm(projection, { recursive: true, force: true })
}

console.log(
  `${liveKeys.length} production Chat keys, ${catalogKeys.length}/${catalogKeys.length} entries in each of ${locales.join(', ')}.`
)
console.log(`Catalog-only Chat keys (${orphans.length}): ${orphans.join(', ') || 'none'}.`)
console.log(
  `Extraction reports ${dynamicDefaults.length} dynamic defaults and ${fallbackDrift.length} wording differences.`
)
