import { catalog } from './settings-search-catalog'

export const getGeneralProjectRuntimeSearchEntries = catalog(
  'auto.components.settings.general.search.',
  [
    {
      title: ['defaultProjectRuntime', 'Default Project Runtime'],
      description: [
        'defaultProjectRuntimeDescription',
        'Choose the runtime inherited by local Windows projects.'
      ],
      keywords: {
        projectRuntime: 'project runtime',
        runtime: 'runtime',
        windowsHost: 'windows host',
        wsl: 'wsl',
        distro: 'distro',
        execution: 'execution'
      }
    }
  ]
)
