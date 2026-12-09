import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { qwenHomeConfigDir } from './qwen-config-dir'

describe('qwenHomeConfigDir', () => {
  it('follows an absolute or tilde QWEN_HOME and ignores a relative one', () => {
    expect(qwenHomeConfigDir({ QWEN_HOME: '/data/qwen' }, '/home/u')).toBe('/data/qwen')
    expect(qwenHomeConfigDir({ QWEN_HOME: '~/qwen' }, '/home/u')).toBe(join('/home/u', 'qwen'))
    expect(qwenHomeConfigDir({ QWEN_HOME: 'relative' }, '/home/u')).toBe(join('/home/u', '.qwen'))
    expect(qwenHomeConfigDir({}, '/home/u')).toBe(join('/home/u', '.qwen'))
  })
})
