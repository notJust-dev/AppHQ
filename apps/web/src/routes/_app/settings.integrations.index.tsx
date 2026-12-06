import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { CONNECTION_STATUS, SOURCES, SYNC_SOURCES, emptyFamily } from '@/components/integrations/shared'
import { Panel } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SettingsPage } from '@/components/SettingsPage'
import { FamilyLogo } from '@/components/SourceLogo'
import { Status } from '@/components/Status'
import { buttonVariants } from '@/components/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { formatCount, formatDay, formatMoment } from '@/lib/format'
import { metaHealth } from '@/lib/meta'
import {
  accountsQuery,
  syncScheduleQuery,
  syncStatusQuery,
  type AccountFamily,
  type SyncRun,
  type SyncSchedule,
} from '@/lib/queries'
import { sourceLabel } from '@/lib/sources'

export const Route = createFileRoute('/_app/settings/integrations/')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(accountsQuery()),
      context.queryClient.ensureQueryData(syncStatusQuery()),
      context.queryClient.ensureQueryData(syncScheduleQuery()),
    ]),
  component: IntegrationsPage,
})

/** Every integration on one screen: whether it is connected, what it found, and what needs you. */
function IntegrationsPage() {
  const { data: families } = useSuspenseQuery(accountsQuery())
  const { data: runs } = useSuspenseQuery(syncStatusQuery())
  const { data: schedule } = useSuspenseQuery(syncScheduleQuery())
  const family = (name: AccountFamily['family']) =>
    families.find((entry) => entry.family === name) ?? emptyFamily(name)

  return (
    <SettingsPage title="Integrations">
      <Panel bodyClassName="" footer={<ScheduleLine schedule={schedule} />}>
        <ul className="divide-y">
          {SOURCES.map((source) => (
            <li key={source.family}>
              <SourceRow source={source} family={family(source.family)} runs={runs} />
            </li>
          ))}
        </ul>
      </Panel>
    </SettingsPage>
  )
}

/** One integration: the whole row links to its page, with its state in a line. */
function SourceRow(props: { source: (typeof SOURCES)[number]; family: AccountFamily; runs: SyncRun[] }) {
  const { source, family } = props
  const { accounts, assets } = family
  const connected = accounts.length > 0
  // The latest run of each of its data sources; one that failed says why.
  const failed = connected
    ? props.runs.find((run) => SYNC_SOURCES[source.family].includes(run.source) && run.status === 'error')
    : undefined
  const attention = attentionOf(family) ?? (failed ? 'The last sync failed.' : null)
  const lastSync = accounts
    .map((account) => account.lastSyncedAt)
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1)

  const who = connected ? whoIsConnected(family) : null
  const parts = connected
    ? [
        assets.total > 0 && source.family !== 'meta' && source.family !== 'tiktok' && source.family !== 'youtube'
          ? `${formatCount(assets.total)} ${assets.total === 1 ? source.noun[0] : source.noun[1]}`
          : null,
        assets.newlyFound > 0 ? `${formatCount(assets.newlyFound)} new` : null,
        lastSync ? `synced ${formatMoment(lastSync)}` : null,
      ].filter((part): part is string => Boolean(part))
    : [source.brings]

  return (
    <Item asChild className="rounded-none px-5 py-4 focus-visible:ring-inset">
      <Link to={source.to}>
        <ItemMedia className="size-9 rounded-lg border bg-muted text-muted-foreground" aria-hidden="true">
          <FamilyLogo family={source.family} className={source.family === 'meta' ? 'size-3.5' : 'size-4'} />
        </ItemMedia>
        <ItemContent className="min-w-0 basis-56">
          <ItemTitle>{source.title}</ItemTitle>
          <ItemDescription className="break-words">
            {/* Names of accounts are private; a count of them is not. */}
            {who && (who.named ? <Private>{who.text}</Private> : who.text)}
            {who && parts.length > 0 && ' · '}
            {parts.join(' · ')}
          </ItemDescription>
          {attention && <p className="max-w-prose text-xs text-warning">{attention}</p>}
          {/* An error can name an app or account. */}
          {failed?.error && (
            <p data-private="" className="line-clamp-2 max-w-prose text-xs break-words text-muted-foreground">
              {failed.error}
            </p>
          )}
        </ItemContent>
        <ItemActions>
          {connected ? (
            <>
              <Status tone={attention ? 'warn' : 'ok'}>{attention ? 'Needs attention' : 'Connected'}</Status>
              <ChevronRight
                aria-hidden="true"
                className="size-4 text-muted-foreground transition-transform group-hover/item:translate-x-0.5"
              />
            </>
          ) : (
            // The row is the link; this only shows what it does.
            <>
              <span className="sr-only">Not connected</span>
              <span aria-hidden="true" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                Connect
              </span>
            </>
          )}
        </ItemActions>
      </Link>
    </Item>
  )
}

/** Who is signed in, as briefly as the list allows, and whether that names them. */
function whoIsConnected({ family, accounts }: AccountFamily): { text: string; named: boolean } {
  const names = accounts.map((account) => account.displayName ?? sourceLabel(account.provider))
  switch (family) {
    case 'meta': {
      const pages = accounts.filter((account) => account.provider === 'facebook').length
      const instagram = accounts.filter((account) => account.provider === 'instagram').length
      const text = [
        pages > 0 ? `${pages} ${pages === 1 ? 'Page' : 'Pages'}` : null,
        instagram > 0 ? `${instagram} Instagram ${instagram === 1 ? 'account' : 'accounts'}` : null,
      ]
        .filter(Boolean)
        .join(' and ')
      return { text, named: false }
    }
    case 'revenuecat':
      return names.length <= 2 ? { text: names.join(', '), named: true } : { text: `${names.length} projects`, named: false }
    default:
      return names.length <= 2 ? { text: names.join(', '), named: true } : { text: `${names.length} accounts`, named: false }
  }
}

/** The one thing about an integration that needs the person, if any. */
function attentionOf(family: AccountFamily): ReactNode {
  const broken = family.accounts.find((account) => account.status !== 'ok')
  if (broken) {
    const what = `${(CONNECTION_STATUS[broken.status] ?? broken.status).toLowerCase()}.`
    if (!broken.displayName) return `${sourceLabel(broken.provider)}: ${what}`
    return (
      <>
        <Private>{broken.displayName}</Private>: {what}
      </>
    )
  }
  const noted = family.accounts.find((account) => account.note)
  if (noted?.note) return noted.note
  if (family.family === 'meta' && family.accounts.length > 0) {
    const { missing, renewBy, renewSoon, ended } = metaHealth(family.accounts)
    if (missing.length > 0) return 'Missing permissions, so some numbers cannot be read.'
    if (renewBy && ended) return `The sign-in ended on ${formatDay(renewBy.slice(0, 10))}, so Instagram stopped syncing. Sign in again.`
    if (renewBy && renewSoon) return `Sign in again by ${formatDay(renewBy.slice(0, 10))} so Instagram keeps syncing.`
  }
  return null
}

/** How the data stays fresh, under the list: the schedule, and when it last and next runs. */
function ScheduleLine({ schedule }: { schedule: SyncSchedule }) {
  if (schedule.everyHours === 0) {
    return (
      <p className="text-xs">
        Scheduled syncs are off (<code>SYNC_EVERY_HOURS=0</code>). Services sync when they are connected, or with{' '}
        <code>npm run cli -- sync</code> in <code>apps/api</code>.
      </p>
    )
  }
  const every = schedule.everyHours === 1 ? 'every hour' : `every ${schedule.everyHours} hours`
  return (
    <p className="text-xs">
      Every connected service syncs {every}, re-reading the last ten days so late corrections are picked up.
      {schedule.last && <> Last sync {formatMoment(schedule.last.startedAt)}.</>}
      {schedule.nextAt && <> Next around {formatMoment(schedule.nextAt)}.</>}
    </p>
  )
}
