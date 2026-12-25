import { expect, it } from 'vitest'
import catalogs from './translations.json'

const { es, ...others } = catalogs
const placeholders = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([name]) => name).sort()

it.each(Object.entries(others))('translates every string into %s', (_language, catalog) => {
  expect(Object.keys(catalog).sort()).toEqual(Object.keys(es).sort())
})

it.each(Object.entries(catalogs))('keeps the names and counts filled in in %s', (_, catalog) => {
  for (const [english, translated] of Object.entries(catalog)) {
    expect(placeholders(translated), english).toEqual(placeholders(english))
  }
})
