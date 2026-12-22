import { homedir } from 'node:os'
import type {
  RuntimeSkillCommandSurface,
  RuntimeSkillCommandHost
} from './runtime-skill-command-contract'
import { resolveSkillProviderRoots } from './runtime-skill-install-authority'

export class RuntimeSkillCommands implements RuntimeSkillCommandSurface {
  constructor(private readonly host: RuntimeSkillCommandHost) {}

  async resolveSkillDiscoveryProviderRoots() {
    return resolveSkillProviderRoots(this.host, {
      scope: 'global',
      homeDirectory: homedir()
    })
  }
}
