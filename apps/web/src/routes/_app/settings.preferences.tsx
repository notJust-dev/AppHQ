import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { Monitor, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { SettingsPage } from '@/components/SettingsPage'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { savePreferencesFn } from '@/fns/preferences'
import { preferencesQuery } from '@/lib/queries'
import { languageName } from '@/lib/reviews'
import { applyTheme, useThemeChoice, type ThemeChoice } from '@/lib/theme'

/**
 * How the dashboard looks and reads to this visitor. The theme is kept in this browser, so every
 * device has its own; the language is kept with the account, since the server uses it too.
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
      <Language />
    </SettingsPage>
  )
}

/**
 * The visitor's language, for the whole dashboard. Only English for now; more come as people ask
 * for them. Until the dashboard is translated, it is used for reviews: those written in another
 * language are translated into it.
 */
function Language() {
  const { data } = useQuery(preferencesQuery())
  const save = useServerFn(savePreferencesFn)
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: async (language: 'en') => {
      const result = await save({ data: { language } })
      if (!result.ok) throw new Error(result.message)
    },
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ['preferences'] }), queryClient.invalidateQueries({ queryKey: ['reviews'] })]),
    onError: (err) => toast.error(err.message),
  })
  if (!data) return null

  return (
    <div className="grid gap-2">
      <Label htmlFor="language">Language</Label>
      <Select value={data.language} disabled={change.isPending} onValueChange={(value) => change.mutate(value as 'en')}>
        <SelectTrigger id="language" className="w-44">
          <SelectValue>{languageName(data.language)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {data.languages.map((tag) => (
            <SelectItem key={tag} value={tag}>
              {languageName(tag)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
