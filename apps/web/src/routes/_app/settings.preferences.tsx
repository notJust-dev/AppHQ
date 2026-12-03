import { createFileRoute } from '@tanstack/react-router'
import { Monitor, Moon, Sun } from 'lucide-react'
import { RadioGroup } from 'radix-ui'
import { Panel } from '@/components/Panel'
import { SettingsPage } from '@/components/SettingsPage'
import { applyTheme, useThemeChoice, type ThemeChoice } from '@/lib/theme'

/**
 * How the dashboard looks to this visitor: for now the theme. Kept in this browser, so every
 * member and every device has its own.
 */
export const Route = createFileRoute('/_app/settings/preferences')({
  head: () => ({ meta: [{ title: 'Preferences · AppHQ' }] }),
  component: PreferencesPage,
})

const THEMES: { value: ThemeChoice; label: string; Icon: typeof Sun }[] = [
  { value: 'system', label: 'System', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
]

function PreferencesPage() {
  return (
    <SettingsPage title="Preferences" description="How the dashboard looks to you. Kept in this browser only.">
      <Panel title="Theme" description="Light, dark, or whichever your system uses.">
        <ThemePicker />
      </Panel>
    </SettingsPage>
  )
}

function ThemePicker() {
  const choice = useThemeChoice()
  return (
    <RadioGroup.Root
      aria-label="Theme"
      value={choice}
      onValueChange={(value) => applyTheme(value as ThemeChoice)}
      className="grid grid-cols-3 gap-2 sm:max-w-md"
    >
      {THEMES.map(({ value, label, Icon }) => (
        <RadioGroup.Item
          key={value}
          value={value}
          className="flex flex-col items-center gap-2 rounded-lg border bg-card px-3 py-4 text-sm font-medium text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=checked]:border-foreground data-[state=checked]:text-foreground"
        >
          <Icon aria-hidden="true" className="size-5" />
          {label}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  )
}
