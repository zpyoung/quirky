import { describe, expect, it } from 'vitest'
import { buildReadDirErrorBreadcrumb, classifyReadDirPath } from './readdir-error-diagnostics'

describe('classifyReadDirPath', () => {
  it('classifies a UNC path without leaking it', () => {
    const classification = classifyReadDirPath('\\\\server\\share\\home\\u\\repo', undefined)
    expect(classification).toEqual({ hasConnectionId: false, isUNC: true })
  })

  it('flags the SSH connection without recording it', () => {
    const classification = classifyReadDirPath('/remote/repo', 'ssh-1')
    expect(classification).toEqual({ hasConnectionId: true, isUNC: false })
  })

  it('never includes the raw path in the classification', () => {
    const classification = classifyReadDirPath('\\\\server\\share\\secret\\path', 'ssh-9')
    expect(JSON.stringify(classification)).not.toContain('secret')
  })
})

describe('buildReadDirErrorBreadcrumb', () => {
  it('captures throw site, error code/name, and path classification', () => {
    const breadcrumb = buildReadDirErrorBreadcrumb({
      dirPath: '\\\\server\\share\\home\\u\\repo',
      connectionId: undefined,
      throwSite: 'readdir',
      error: Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
    })
    expect(breadcrumb).toEqual({
      throwSite: 'readdir',
      errorName: 'Error',
      errorCode: 'EIO',
      hasConnectionId: false,
      isUNC: true
    })
  })

  it('omits errorCode when the error has none', () => {
    const breadcrumb = buildReadDirErrorBreadcrumb({
      dirPath: '/remote/repo',
      connectionId: 'ssh-1',
      throwSite: 'ssh-provider',
      error: new Error('Remote connection dropped.')
    })
    expect(breadcrumb).toMatchObject({ throwSite: 'ssh-provider', errorName: 'Error' })
    expect(breadcrumb.errorCode).toBeUndefined()
    expect(breadcrumb.hasConnectionId).toBe(true)
  })
})
