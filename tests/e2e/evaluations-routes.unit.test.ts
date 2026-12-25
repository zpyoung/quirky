import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { z } from 'zod'

const manifestSchema = z.object({
  contributes: z.object({
    requests: z
      .array(z.object({ pluginKey: z.string(), name: z.string(), version: z.number() }))
      .default([]),
    provides: z
      .array(z.object({ name: z.string(), version: z.number(), consumers: z.array(z.string()) }))
      .default([])
  })
})
const contributionsOf = (pluginKey: string) =>
  manifestSchema.parse(
    JSON.parse(
      readFileSync(`plugins/${pluginKey.replace('quirky.', '')}/quirky-plugin.json`, 'utf8')
    )
  ).contributes

it('is let in by the plugins that it asks', () => {
  const refused = contributionsOf('quirky.evaluations').requests.filter(
    ({ pluginKey, name, version }) =>
      !contributionsOf(pluginKey).provides.some(
        (route) =>
          route.name === name &&
          route.version === version &&
          route.consumers.includes('quirky.evaluations')
      )
  )
  expect(refused).toEqual([])
})
