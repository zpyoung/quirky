import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getHostKimiHome, resolveKimiHome } from './kimi-runtime-home'

describe('resolveKimiHome', () => {
  const originalKimiCodeHome = process.env.KIMI_CODE_HOME

  beforeEach(() => {
    delete process.env.KIMI_CODE_HOME
  })

  afterEach(() => {
    if (originalKimiCodeHome === undefined) {
      delete process.env.KIMI_CODE_HOME
    } else {
      process.env.KIMI_CODE_HOME = originalKimiCodeHome
    }
  })

  it('resolves the host home', async () => {
    expect(await resolveKimiHome()).toEqual({
      runtime: 'host',
      path: getHostKimiHome()
    })
  })
})
