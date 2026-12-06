import { createFileRoute } from '@tanstack/react-router'
import { Monitor, Moon, Sun } from 'lucide-react'
import { SettingsPage } from '@/components/SettingsPage'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
  const choice = useThemeChoice()
  return (
    <SettingsPage title="Preferences">
      <div className="grid gap-2">
        <Label htmlFor="theme">Theme</Label>
        <Select value={choice} onValueChange={(value) => applyTheme(value as ThemeChoice)}>
          <SelectTrigger id="theme" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEMES.map(({ value, label, Icon }) => (
              <SelectItem key={value} value={value}>
                <Icon aria-hidden="true" />
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </SettingsPage>
  )
}
