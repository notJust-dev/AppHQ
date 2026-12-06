import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { disconnectAccountFn } from '@/fns/settings'
import { takeConnectResultFn } from '@/fns/tiktok'
import { formatCount, formatMoment } from '@/lib/format'
import { accessLostLine } from '@/lib/attention'
import { accountPermissionsQuery, syncRunsQuery, type AccountFamily } from '@/lib/queries'
import { sourceLabel } from '@/lib/sources'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { Panel } from '@/components/Panel'
import { SettingsPage } from '@/components/SettingsPage'
import { Private } from '@/components/Private'
import { FamilyLogo, SourceLogo } from '@/components/SourceLogo'
import { Status } from '@/components/Status'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

export type ConnectedAccount = AccountFamily['accounts'][number]
export type FamilyName = AccountFamily['family']

/** The integrations as people know them, in the order the Integrations page lists them. */
export const SOURCES: {
  family: FamilyName
  title: string
  to:
    | '/settings/integrations/app-store'
    | '/settings/integrations/google-play'
    | '/settings/integrations/revenuecat'
    | '/settings/integrations/meta'
    | '/settings/integrations/tiktok'
    | '/settings/integrations/search-console'
    | '/settings/integrations/youtube'
  brings: string
  /** What it finds, one and many. */
  noun: [string, string]
}[] = [
  {
    family: 'app_store',
    title: 'App Store Connect',
    to: '/settings/integrations/app-store',
    brings: 'Downloads, store page views and reviews for your iOS apps.',
    noun: ['iOS app', 'iOS apps'],
  },
  {
    family: 'google_play',
    title: 'Google Play',
    to: '/settings/integrations/google-play',
    brings: 'Installs, store listing visitors and reviews for your Android apps.',
    noun: ['Android app', 'Android apps'],
  },
  {
    family: 'revenuecat',
    title: 'RevenueCat',
    to: '/settings/integrations/revenuecat',
    brings: "Revenue, MRR, trials and subscribers. Each app connects its own project, on the app's settings page.",
    noun: ['project', 'projects'],
  },
  {
    family: 'meta',
    title: 'Facebook and Instagram',
    to: '/settings/integrations/meta',
    brings: 'Page and Instagram views, reach, followers and posts.',
    noun: ['Page or account', 'Pages and accounts'],
  },
  {
    family: 'tiktok',
    title: 'TikTok',
    to: '/settings/integrations/tiktok',
    brings: 'Video views and followers.',
    noun: ['account', 'accounts'],
  },
  {
    family: 'youtube',
    title: 'YouTube',
    to: '/settings/integrations/youtube',
    brings: 'Daily views, subscribers and videos for your channels.',
    noun: ['channel', 'channels'],
  },
  {
    family: 'search_console',
    title: 'Google Search Console',
    to: '/settings/integrations/search-console',
    brings: "Google search clicks, impressions and position for your apps' websites.",
    noun: ['website', 'websites'],
  },
]

/** The `sync_runs` sources each integration writes: Meta syncs Pages and Instagram apart. */
export const SYNC_SOURCES: Record<FamilyName, string[]> = {
  app_store: ['app_store'],
  google_play: ['google_play'],
  revenuecat: ['revenuecat'],
  meta: ['facebook', 'instagram'],
  tiktok: ['tiktok'],
  youtube: ['youtube'],
  search_console: ['search_console'],
}

export const sourceOf = (family: FamilyName) => SOURCES.find((source) => source.family === family)!

/** A family with nothing connected, for when the API has not listed it. */
export const emptyFamily = (family: FamilyName): AccountFamily => ({
  family,
  accounts: [],
  assets: { total: 0, linked: 0, newlyFound: 0 },
})

export const CONNECTION_STATUS: Record<string, string> = {
  ok: 'Connected',
  needs_reauth: 'Needs connecting again',
  error: 'Last sync failed',
}

/** How long a page keeps refreshing after something was started in the background. */
const WATCH_MS = 90_000
const WATCH_INTERVAL_MS = 4_000

/**
 * A connect or sync runs in the background on the API, so after starting one the page refreshes
 * for a while instead of showing the state from before.
 */
export function useWatch() {
  const queryClient = useQueryClient()
  const [watching, setWatching] = useState(false)
  useEffect(() => {
    if (!watching) return
    const timer = setTimeout(() => setWatching(false), WATCH_MS)
    return () => clearTimeout(timer)
  }, [watching])

  return {
    refetchInterval: watching ? WATCH_INTERVAL_MS : (false as const),
    dataChanged: () => {
      setWatching(true)
      // Covers the portfolio too, so it does not show totals from before the change.
      void queryClient.invalidateQueries()
    },
  }
}

/** The frame of one integration's page: where it sits, what it brings, and its panels. */
export function SourcePage(props: { family: FamilyName; title: string; intro?: string; children: ReactNode }) {
  return (
    <SettingsPage
      crumbs={[{ label: 'Integrations', to: '/settings/integrations' }]}
      title={props.title}
      icon={<FamilyLogo family={props.family} className="size-6" />}
      description={props.intro}
    >
      {props.children}
      <RecentSyncs family={props.family} />
    </SettingsPage>
  )
}

const RUN_RESULT: Record<string, string> = { ok: 'Succeeded', error: 'Failed', running: 'Running' }

/**
 * The integration's latest sync runs, newest first: when, for which app, how it went, and the
 * error in full when one failed. Nothing until it has synced once.
 */
function RecentSyncs({ family }: { family: FamilyName }) {
  const sources = SYNC_SOURCES[family]
  const { data: runs } = useQuery({
    ...syncRunsQuery(sources),
    // While a run is going, so it turns into its result without a reload.
    refetchInterval: (query) => (query.state.data?.some((run) => run.status === 'running') ? 5_000 : false),
  })
  if (!runs || runs.length === 0) return null
  const named = sources.length > 1
  return (
    <Section title="Recent syncs" flush>
      <ul className="divide-y">
        {runs.map((run) => (
          <li key={run.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="figures text-sm">{formatMoment(run.startedAt)}</p>
              {(named || run.appName) && (
                <p className="text-xs text-muted-foreground">
                  {named && sourceLabel(run.source)}
                  {named && run.appName && ' · '}
                  {run.appName && <Private>{run.appName}</Private>}
                </p>
              )}
              {/* An error can name an app or account. */}
              {run.error && (
                <p data-private="" className="mt-1 max-w-prose text-xs break-words text-muted-foreground">
                  {run.error}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              {run.status === 'ok' && (
                <span className="figures text-xs text-muted-foreground">
                  {formatCount(run.rowsWritten)} {run.rowsWritten === 1 ? 'row' : 'rows'}
                </span>
              )}
              <Status tone={run.status === 'error' ? 'danger' : run.status === 'running' ? 'off' : 'ok'}>
                {RUN_RESULT[run.status] ?? run.status}
              </Status>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** A panel on an integration's page. `flush` lets a list run edge to edge. */
export function Section(props: { title: string; intro?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <Panel title={props.title} description={props.intro} bodyClassName={props.flush ? '' : undefined}>
      {props.children}
    </Panel>
  )
}

/** Numbered instructions for getting a key or setting up an app on the service's side. */
export function Steps({ children }: { children: ReactNode }) {
  return (
    <ol className="mb-6 list-decimal space-y-2 pl-5 marker:text-faint">
      {children}
    </ol>
  )
}

/** How much of what an integration found is tracked, and how much of the rest is new. */
export function Found(props: { family: AccountFamily }) {
  const { total, linked, newlyFound } = props.family.assets
  if (props.family.accounts.length === 0) return null
  const [one, many] = sourceOf(props.family.family).noun
  return (
    <p className="border-t px-5 py-3 text-muted-foreground">
      {formatCount(linked)} out of {formatCount(total)} {total === 1 ? one : many} tracked
      {newlyFound > 0 && (
        <>
          ,{' '}
          <Link to="/settings/apps/new" className="font-medium text-foreground underline underline-offset-4">
            {formatCount(newlyFound)} new
          </Link>
        </>
      )}
    </p>
  )
}

/** The sign-ins or keys of an integration, with their state. */
export function AccountList(props: { accounts: ConnectedAccount[]; detail?: (account: ConnectedAccount) => string | null }) {
  // Only owners and admins may disconnect; until the API says so, nobody sees the button.
  const { data: permissions } = useQuery(accountPermissionsQuery())
  // Pages show the list only once something is connected; the connect form says the rest.
  if (props.accounts.length === 0) return null
  return (
    <ul className="divide-y">
      {props.accounts.map((account) => {
        const detail = props.detail?.(account)
        const lost = accessLostLine(account)
        return (
          <li key={account.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
            <span className="min-w-0 break-words">
              {account.displayName ? (
                <Private className="font-medium">{account.displayName}</Private>
              ) : (
                <span className="font-medium">{sourceLabel(account.provider)}</span>
              )}
              {(account.provider === 'facebook' || account.provider === 'instagram') && (
                <SourceLogo source={account.provider} className="ml-2 text-muted-foreground" />
              )}
              {detail && <Private className="block text-xs text-muted-foreground">{detail}</Private>}
              {account.lastSyncedAt && (
                <span className="mt-0.5 block text-xs text-faint">Synced {formatMoment(account.lastSyncedAt)}</span>
              )}
              {lost && <span className="mt-1.5 block max-w-prose text-xs text-destructive">{lost}</span>}
              {account.note && <span className="mt-1.5 block max-w-prose text-xs text-warning">{account.note}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {/* Being listed means connected; only a problem is worth a label. */}
              {account.status !== 'ok' && (
                <Status tone={account.status === 'needs_reauth' ? 'danger' : 'warn'}>
                  {CONNECTION_STATUS[account.status] ?? account.status}
                </Status>
              )}
              {permissions?.canDisconnect && <DisconnectAccount account={account} />}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** What Disconnect deletes from AppHQ for each kind of account. */
const DELETES: Record<string, string> = {
  youtube: 'its videos and daily numbers',
  tiktok: 'its videos and daily numbers',
  facebook: 'its posts and daily numbers',
  instagram: 'its posts and daily numbers',
  app_store: 'the downloads, store page views and reviews of its apps',
  google_play: 'the installs, store listing visitors and reviews of its apps',
  revenuecat: 'the revenue, trials and subscribers of its project',
  search_console: 'the search clicks and impressions of its websites',
}

const FACEBOOK_ACCESS = (
  <>
    Remove AppHQ from{' '}
    <a href="https://www.facebook.com/settings?tab=business_tools" target="_blank" rel="noreferrer" className="underline underline-offset-4">
      Business integrations in your Facebook settings
    </a>
    .
  </>
)

/**
 * Where to remove AppHQ's access by hand when the provider did not confirm it was revoked. Also
 * said after an organization or an account is deleted.
 */
export const REMOVE_ACCESS: Record<string, ReactNode> = {
  youtube: (
    <>
      Remove AppHQ from your{' '}
      <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noreferrer" className="underline underline-offset-4">
        Google account’s third-party access
      </a>
      .
    </>
  ),
  tiktok: <>Remove AppHQ in the TikTok app, under Settings and privacy, Security & permissions, Apps and services permissions.</>,
  facebook: FACEBOOK_ACCESS,
  instagram: FACEBOOK_ACCESS,
}

/**
 * After a deletion, one line per platform that did not confirm that AppHQ's access is gone, with
 * where to remove it by hand.
 */
export function UnconfirmedAccess(props: { providers: string[] }) {
  // Facebook and Instagram share one place to remove it.
  const shown = props.providers.filter((provider) => provider !== 'instagram' || !props.providers.includes('facebook'))
  return (
    <span className="flex flex-col gap-1">
      {shown.map((provider) => (
        <span key={provider}>
          {sourceLabel(provider)} did not confirm that AppHQ’s access is gone.{' '}
          {REMOVE_ACCESS[provider] ?? `Remove AppHQ’s access in your ${sourceLabel(provider)} settings.`}
        </span>
      ))}
    </span>
  )
}

/** Keys stay valid at the provider after a disconnect: where to revoke them. */
const KEY_REMAINS: Record<string, string> = {
  app_store: 'The key still exists. Revoke it in App Store Connect, under Users and Access, Integrations.',
  google_play:
    'The service account still exists. Delete it, or its key, in your Google Cloud project, and remove its user in Play Console.',
  search_console:
    'The service account still exists. Delete it, or its key, in your Google Cloud project, and remove its user in Search Console.',
  revenuecat: 'The key still exists. Revoke it under the project’s API keys in RevenueCat.',
}

/** The Disconnect button of one account, behind a dialog that says what goes. */
/**
 * Disconnect, with its confirmation. Opened from its own button, or, with `open` and
 * `onOpenChange`, from elsewhere such as a row's menu.
 */
export function DisconnectAccount(props: { account: ConnectedAccount; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const { account } = props
  const disconnect = useServerFn(disconnectAccountFn)
  const queryClient = useQueryClient()
  const [ownOpen, setOwnOpen] = useState(false)
  const controlled = props.open !== undefined
  const open = controlled ? props.open === true : ownOpen
  const setOpen = (next: boolean) => (controlled ? props.onOpenChange?.(next) : setOwnOpen(next))
  const name = account.displayName ?? sourceLabel(account.provider)
  const platform = sourceLabel(account.provider)
  const mutation = useMutation({
    mutationFn: () => disconnect({ data: { connectionId: account.id } }),
    onSuccess: async (result) => {
      if (!result.ok) return
      setOpen(false)
      const done = (
        <span>
          Disconnected <Private>{name}</Private> and deleted its data.
        </span>
      )
      if (result.revocation === 'unconfirmed') {
        toast.warning(done, {
          description: <>{platform} did not confirm that AppHQ’s access is gone. {REMOVE_ACCESS[account.provider]}</>,
          duration: 20_000,
        })
      } else if (result.revocation === 'kept') {
        toast.success(done, {
          description: 'AppHQ keeps its Facebook access while other Pages or accounts from the same sign-in are connected.',
        })
      } else if (result.revocation === 'none' && KEY_REMAINS[account.provider]) {
        toast.success(done, { description: KEY_REMAINS[account.provider], duration: 15_000 })
      } else {
        toast.success(done)
      }
      // Every page that counted this account changes, the portfolio's totals included.
      await queryClient.invalidateQueries()
    },
  })
  const result = mutation.data
  const problem = mutation.isError
    ? 'Could not reach the dashboard server. Try again.'
    : result && !result.ok
      ? result.message
      : null

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!mutation.isPending) setOpen(next)
        if (!next) mutation.reset()
      }}
    >
      {!controlled && (
        <AlertDialogTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Disconnect ${name}`}>
            Disconnect
          </Button>
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Disconnect <Private>{name}</Private>?
          </AlertDialogTitle>
          <AlertDialogDescription>
            AppHQ deletes {DELETES[account.provider] ?? 'what it read through this account'} and stops reading it. This
            can’t be undone. Nothing on {platform} itself is deleted, and your apps stay.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.isPending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
            {mutation.isPending && <Spinner />}
            {mutation.isPending ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const PROVIDER_NAMES = { tiktok: 'TikTok', meta: 'Facebook and Instagram', youtube: 'YouTube' } as const

/**
 * The outcome of a sign-in, read once when the browser comes back from the provider. `clear`
 * drops the marker from the address so a reload does not try to read it again.
 */
export function ConnectResult(props: {
  connected: keyof typeof PROVIDER_NAMES | undefined
  clear: () => void
  onConnected: () => void
}) {
  const { connected, clear, onConnected } = props
  const take = useServerFn(takeConnectResultFn)
  const [result, setResult] = useState<{
    ok: boolean
    message: string
    provider?: keyof typeof PROVIDER_NAMES
  } | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (!connected || started.current) return
    started.current = true
    take()
      .then((outcome) => {
        setResult(outcome)
        if (outcome?.ok) onConnected()
      })
      .catch(() => setResult({ ok: false, message: 'Could not read how the sign-in went. Check the list below.' }))
    clear()
  }, [connected, clear, onConnected, take])

  if (!result) return null
  const provider = PROVIDER_NAMES[result.provider ?? connected ?? 'tiktok']
  return (
    <Alert variant={result.ok ? 'default' : 'destructive'} role="status">
      {result.ok ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
      <AlertTitle>{result.ok ? `${provider} connected` : `${provider} not connected`}</AlertTitle>
      {/* A success names the account and the app it went to. */}
      <AlertDescription data-private={result.ok ? '' : undefined}>{result.message}</AlertDescription>
    </Alert>
  )
}

/** Where to read about the developer-side setup, folded away from everyday use. */
export function DeveloperSetup(props: { summary: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl bg-card px-5 py-3.5 ring-1 ring-foreground/10">
      <summary className="cursor-pointer font-medium marker:text-faint">{props.summary}</summary>
      <div className="mt-3 space-y-3 text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs [&_code]:text-foreground">
        {props.children}
      </div>
    </details>
  )
}
