import { describe, expect, it, vi } from 'vitest'
import { createFakePipedChild } from '../../shared/__fixtures__/fake-spawned-child'
import { stopBundledRipgrep } from './bundled-ripgrep-stop'

const { killChild } = vi.hoisted(() => ({ killChild: vi.fn() }))
vi.mock('../../shared/ripgrep-process-availability', () => ({
  killSpawnedRipgrepProcess: killChild
}))

describe('bundled search process termination', () => {
  it('coalesces duplicate stops of one child', () => {
    const child = createFakePipedChild()

    stopBundledRipgrep(child)
    stopBundledRipgrep(child)

    expect(killChild).toHaveBeenCalledExactlyOnceWith(child)
  })
})
