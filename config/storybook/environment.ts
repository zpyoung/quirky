const options = {
  theme: [
    { value: 'dark', title: 'Dark' },
    { value: 'light', title: 'Light' }
  ],
  workspace: [
    { value: 'worktree', title: 'Worktree' },
    { value: 'folder', title: 'Folder' }
  ],
  connection: [
    { value: 'local', title: 'Local' },
    { value: 'remote', title: 'Remote' },
    { value: 'reconnecting', title: 'Reconnecting' },
    { value: 'offline', title: 'Offline' }
  ],
  data: [
    { value: 'typical', title: 'Typical' },
    { value: 'empty', title: 'Empty' },
    { value: 'overloaded', title: 'Overloaded' },
    { value: 'error', title: 'Error' }
  ],
  content: [
    { value: 'normal', title: 'Normal' },
    { value: 'longNames', title: 'Long names' },
    { value: 'longPaths', title: 'Long paths' },
    { value: 'unicode', title: 'Unicode' }
  ]
} as const

export type StoryEnvironment = {
  [Key in keyof typeof options]: (typeof options)[Key][number]['value']
}

export function storyEnvironment(globals: Record<string, unknown>): StoryEnvironment {
  return {
    theme: selectedValue(options.theme, globals.theme),
    workspace: selectedValue(options.workspace, globals.workspace),
    connection: selectedValue(options.connection, globals.connection),
    data: selectedValue(options.data, globals.data),
    content: selectedValue(options.content, globals.content)
  }
}

function selectedValue<Value extends string>(
  items: readonly [{ value: Value }, ...{ value: Value }[]],
  candidate: unknown
): Value {
  return items.find(({ value }) => value === candidate)?.value ?? items[0].value
}

export const environmentDefaults = storyEnvironment({})

export function environmentToolbar(key: keyof StoryEnvironment, icon: string) {
  return { icon, items: [...options[key]] }
}
