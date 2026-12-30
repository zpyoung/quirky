import type { Preview } from '@storybook/react-vite'
import { jsx } from 'react/jsx-runtime'
import { environmentDefaults, environmentToolbar, storyEnvironment } from './environment'
import { installPreviewHost } from './preview-host'
import { RendererPreview } from './renderer-preview'
import './preview.css'

function viewport(name: string, width: number, height: number, type: 'desktop' | 'mobile') {
  return { name, styles: { width: `${width}px`, height: `${height}px` }, type }
}

type Toolbar = NonNullable<NonNullable<Preview['globalTypes']>[string]['toolbar']>

function toolbar(
  key: Parameters<typeof environmentToolbar>[0],
  icon: NonNullable<Toolbar['icon']>
): Toolbar {
  return { ...environmentToolbar(key, icon), icon }
}

const preview: Preview = {
  beforeAll: installPreviewHost,
  beforeEach: installPreviewHost,
  decorators: [
    (Story, { globals, id }) =>
      jsx(RendererPreview, { theme: storyEnvironment(globals).theme, children: jsx(Story, {}) }, id)
  ],
  parameters: {
    layout: 'fullscreen',
    backgrounds: { disable: true },
    viewport: {
      options: {
        sidebar: viewport('Sidebar', 340, 760, 'desktop'),
        split: viewport('Split', 640, 760, 'desktop'),
        window: viewport('Window', 960, 760, 'desktop'),
        laptop: viewport('Laptop', 1280, 900, 'desktop'),
        mobile: viewport('Mobile', 375, 760, 'mobile')
      }
    }
  },
  globalTypes: {
    theme: {
      name: 'Theme',
      description: 'Quirky color scheme',
      toolbar: toolbar('theme', 'paintbrush')
    },
    workspace: {
      name: 'Workspace',
      description: 'Workspace type',
      toolbar: toolbar('workspace', 'folder')
    },
    connection: {
      name: 'Connection',
      description: 'Connection state',
      toolbar: toolbar('connection', 'link')
    },
    data: {
      name: 'Data',
      description: 'Fixture data state',
      toolbar: toolbar('data', 'database')
    },
    content: {
      name: 'Content',
      description: 'Fixture content',
      toolbar: toolbar('content', 'document')
    }
  },
  initialGlobals: environmentDefaults
}

export default preview
