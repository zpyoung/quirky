import type { Preview } from '@storybook/react-vite'
import '../../src/renderer/src/assets/main.css'

const preview: Preview = {
  parameters: { layout: 'fullscreen', backgrounds: { disable: true } },
  globalTypes: {
    theme: {
      description: 'Quirky color scheme',
      toolbar: {
        icon: 'paintbrush',
        dynamicTitle: true,
        items: [
          { value: 'dark', title: 'Dark' },
          { value: 'light', title: 'Light' }
        ]
      }
    }
  },
  initialGlobals: { theme: 'dark' }
}

export default preview
