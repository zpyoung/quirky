import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { collectLocalizationCandidates } from './audit-localization-coverage.mjs'
import {
  buildRuntimeRequiredCatalog,
  collectRuntimeRequiredCatalogProblems,
  collectRuntimeRequiredKeys
} from './generate-runtime-required-english-catalog.mjs'
import {
  collectLocalizationKeyReferences,
  main as verifyCatalog
} from './verify-localization-catalog.mjs'
import { compareExtraction } from './verify-localization-extraction.mjs'
import { collectStringLeaves } from './locale-translation-policy.mjs'

const root = process.cwd()
const pickerDirectory = 'src/renderer/src/components/agent'
const localeDirectory = 'src/renderer/src/i18n/locales'
const paths = [
  'AgentLaunchModelList.tsx',
  'AgentLaunchPicker.tsx',
  'AgentLaunchPickerPane.tsx',
  'AgentLaunchPickerParts.tsx',
  'agent-launch-picker-models.ts',
  'use-agent-launch-picker-host.ts'
]
const references = []
const findings = []
for (const file of paths) {
  const absolute = path.join(root, pickerDirectory, file)
  const source = await fs.readFile(absolute, 'utf8')
  references.push(...collectLocalizationKeyReferences(absolute, source, root))
  findings.push(...collectLocalizationCandidates(absolute, source, root))
}
assert.deepEqual(findings, [], 'Unlocalized picker copy')

const keys = new Set(references.map(({ key }) => key))
const inScope = (key) => key.startsWith('agentLaunchPicker.') || keys.has(key)
const readEntries = async (file) =>
  new Map(
    collectStringLeaves(JSON.parse(await fs.readFile(file, 'utf8')))
      .filter(({ key }) => inScope(key))
      .map(({ key, value }) => [key, value])
  )
const localeFiles = (await fs.readdir(localeDirectory)).filter((file) => file.endsWith('.json'))
const english = await readEntries(path.join(localeDirectory, 'en.json'))
assert.deepEqual([...english.keys()].sort(), [...keys].sort(), 'Picker catalog coverage')
for (const { key, fallback } of references) {
  assert.equal(fallback, english.get(key), `English fallback: ${key}`)
}

const extracted = await readEntries(process.argv[2])
const { dynamicDefaults, missingFromEnglish, orphans, fallbackDrift, placeholderMismatches } =
  compareExtraction(
    buildRuntimeRequiredCatalog(extracted, extracted.keys()),
    buildRuntimeRequiredCatalog(english, keys)
  )
assert.deepEqual(
  { dynamicDefaults, missingFromEnglish, orphans, fallbackDrift, placeholderMismatches },
  {
    dynamicDefaults: [],
    missingFromEnglish: [],
    orphans: [],
    fallbackDrift: [],
    placeholderMismatches: []
  }
)
const shipped = await readEntries('src/renderer/src/i18n/en-runtime-required.json')
const { missing, contradicting } = collectRuntimeRequiredCatalogProblems(
  english,
  collectRuntimeRequiredKeys(english, references),
  shipped
)
assert.deepEqual({ missing, contradicting }, { missing: [], contradicting: [] })

const projection = await fs.mkdtemp(path.join(os.tmpdir(), 'quirky-picker-locales-'))
try {
  const destination = path.join(projection, localeDirectory)
  await fs.mkdir(destination, { recursive: true })
  for (const file of localeFiles) {
    const entries = await readEntries(path.join(localeDirectory, file))
    assert.deepEqual([...entries.keys()].sort(), [...keys].sort(), `${file} picker key parity`)
    for (const [key, value] of entries) {
      assert.ok(value.trim(), `${file} has an empty ${key}`)
    }
    await fs.writeFile(
      path.join(destination, file),
      JSON.stringify(buildRuntimeRequiredCatalog(entries, keys))
    )
  }
  assert.equal(await verifyCatalog(projection, { fix: false }, references), 0)
  console.log(
    `Verified ${keys.size} extracted picker keys across ${localeFiles.length} shipped catalogs; no raw copy or runtime English drift.`
  )
} finally {
  await fs.rm(projection, { recursive: true, force: true })
}
