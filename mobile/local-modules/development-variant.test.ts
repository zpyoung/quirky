import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

const load = createRequire(import.meta.url)
const { applyLocalDevVariant, VARIANT_ENV } = load('./development-variant.cjs')
const appConfig = load('../app.config.js')
const { expo: baseConfig } = load('../app.json')

describe('local-dev variant', () => {
  afterEach(() => {
    delete process.env[VARIANT_ENV]
  })

  it('gives the binary its own identity, runtime and no update channel', () => {
    const variant = applyLocalDevVariant(baseConfig)
    expect(variant.name).toBe('Quirky Local Dev')
    expect(variant.ios.bundleIdentifier).toBe(`${baseConfig.ios.bundleIdentifier}.localdev`)
    expect(variant.android.package).toBe(`${baseConfig.android.package}.localdev`)
    expect(variant.android.googleServicesFile).toBeUndefined()
    expect(variant.runtimeVersion).toBe('local-dev')
    expect(variant.updates.enabled).toBe(false)
    expect(variant.scheme).not.toBe(baseConfig.scheme)
  })

  it('applies through app.config.js only when the variant env is set', () => {
    const production = appConfig({ config: baseConfig })
    expect(production.name).toBe(baseConfig.name)
    expect(production.ios.bundleIdentifier).toBe(baseConfig.ios.bundleIdentifier)
    expect(production.runtimeVersion).toBeUndefined()
    expect(production.updates).toBeUndefined()

    process.env[VARIANT_ENV] = 'local-dev'
    const local = appConfig({ config: baseConfig })
    expect(local.name).toBe('Quirky Local Dev')
    expect(local.ios.bundleIdentifier.endsWith('.localdev')).toBe(true)
  })
})
