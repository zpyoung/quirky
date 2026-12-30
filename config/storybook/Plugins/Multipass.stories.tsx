import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import RunTargetCombobox from '@/components/new-workspace/RunTargetCombobox'
import { PluginVmRecipeConsentPreview } from '@/components/settings/PluginVmRecipeConsentPreview'
import type { ProjectHostSetupOption } from '@/lib/project-host-setup-options'
import manifest from '../../../resources/plugins/launch/zpyoung.quirky-multipass-recipes/quirky-plugin.json'
import artifact from '../../../resources/plugins/launch/zpyoung.quirky-multipass-recipes/recipes/ubuntu-lts.json'
import {
  listPluginVmRecipeCommands,
  parsePluginVmRecipeArtifact
} from '../../../src/shared/plugins/plugin-vm-recipe-artifact'

const recipe = parsePluginVmRecipeArtifact(JSON.stringify(artifact))
const recipes = [recipe]
const preview = [{ ...recipe, commands: listPluginVmRecipeCommands(recipe) }]
const hosts: ProjectHostSetupOption[] = [
  {
    kind: 'ready',
    id: 'local-atlas',
    hostId: 'local',
    projectId: 'atlas',
    repoId: 'atlas',
    label: 'This Mac',
    detail: 'Atlas checkout',
    path: '/storybook/atlas'
  }
]

function RecipeHost({ view = 'picker' }: { view?: 'picker' | 'consent' }) {
  const [recipeId, setRecipeId] = useState<string | null>(null)
  return (
    <div className="min-h-64 w-full max-w-xl p-4">
      {view === 'consent' ? (
        <PluginVmRecipeConsentPreview recipes={preview} />
      ) : (
        <RunTargetCombobox
          hostOptions={hosts}
          hostValue={null}
          recipes={recipes}
          recipeValue={recipeId}
          onRecipeChange={setRecipeId}
        />
      )}
    </div>
  )
}

const meta = {
  title: 'Plugins/Multipass',
  component: RecipeHost,
  tags: ['optional'],
  parameters: {
    docs: {
      description: {
        component: `${manifest.name} is optional. Settings shows the exact lifecycle commands at consent; an approved recipe can then be chosen as the run target in the workspace composer.`
      }
    }
  }
} satisfies Meta<typeof RecipeHost>
export default meta

type Story = StoryObj<typeof meta>

export const LifecycleConsent: Story = {
  args: { view: 'consent' },
  play: async ({ canvas }) => {
    const commands = within(canvas.getByRole('region', { name: 'VM recipe commands' }))
    await expect(commands.getByText(recipe.name)).toBeVisible()
    await expect(commands.getByLabelText(`${recipe.name} · Create command`)).toHaveTextContent(
      artifact.create
    )
    await expect(commands.getByLabelText(`${recipe.name} · Suspend command`)).toHaveTextContent(
      artifact.suspend
    )
    await expect(commands.getByLabelText(`${recipe.name} · Resume command`)).toHaveTextContent(
      artifact.resume
    )
    await expect(commands.getByLabelText(`${recipe.name} · Destroy command`)).toHaveTextContent(
      artifact.destroy
    )
  }
}

export const ChooseWorkspaceRecipe: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const body = within(canvasElement.ownerDocument.body)
    const target = canvas.getByRole('combobox', { name: 'Run on' })
    await userEvent.click(target)
    await userEvent.type(target, 'Ubuntu')
    await userEvent.keyboard('{Enter}')
    const option = await body.findByRole('option', { name: /Multipass Ubuntu LTS/ })
    await expect(option).toHaveTextContent('destroy configured')
    await userEvent.click(option)
    await expect(canvas.getByText(recipe.name, { exact: false })).toBeVisible()
    await userEvent.click(target)
    await userEvent.click(await body.findByRole('option', { name: /This Mac/ }))
    await expect(canvas.getByText('This Mac')).toBeVisible()
    await expect(canvas.queryByText(recipe.name, { exact: false })).not.toBeInTheDocument()
  }
}
