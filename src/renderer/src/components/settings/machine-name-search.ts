import { catalog } from './settings-search-catalog'

export const getMachineNameSearchEntries = catalog(
  'auto.components.settings.machine.name.search.',
  [
    {
      title: ['title', 'Machine name'],
      description: [
        'description',
        'Choose the name other devices and hosts list this computer under.'
      ],
      keywords: {
        machineName: 'machine name',
        machine: 'machine',
        hostname: 'hostname',
        computer: 'computer',
        rename: 'rename',
        name: 'name'
      }
    }
  ]
)

/** Keywords for the machine name, shared by every pane that mounts the field. */
export function getMachineNameSearchKeywords(): string[] {
  return getMachineNameSearchEntries()[0].keywords ?? []
}
