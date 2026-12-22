import { describe, expect, it } from 'vitest'
import { ipykernelInstallCommand, venvSetupCommand } from './ipynb-kernel-setup-commands'

describe('copyable setup commands', () => {
  it('quotes the install command for POSIX shells', () => {
    const pip = ' -m pip install -U ipykernel'
    expect(ipykernelInstallCommand('/v/bin/python')).toBe(`'/v/bin/python'${pip}`)
    expect(ipykernelInstallCommand('/my env/bin/python')).toBe(`'/my env/bin/python'${pip}`)
    expect(ipykernelInstallCommand('/Dev&Test/bin/python')).toBe(`'/Dev&Test/bin/python'${pip}`)
    expect(ipykernelInstallCommand("/Bob's/bin/python")).toBe(`'/Bob'\\''s/bin/python'${pip}`)
  })

  it('creates the venv and installs into it only when creation succeeded', () => {
    expect(venvSetupCommand('/usr/bin/python3', '/my repo')).toBe(
      "'/usr/bin/python3' -m venv '/my repo/.venv' && '/my repo/.venv/bin/python' -m pip install -U ipykernel"
    )
    expect(venvSetupCommand('/usr/bin/python3', '/')).toBe(
      "'/usr/bin/python3' -m venv '/.venv' && '/.venv/bin/python' -m pip install -U ipykernel"
    )
  })
})
