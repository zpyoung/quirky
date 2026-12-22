import { afterEach, vi } from 'vitest'
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => {
    throw new Error('AppEnvironment not initialized')
  }
}))

afterEach(() => vi.unstubAllEnvs())
