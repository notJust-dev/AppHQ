import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { MoreHorizontal, Plus } from 'lucide-react'
import { useId, useState } from 'react'
import { Private } from '@/components/Private'
import { Status } from '@/components/Status'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAssetActions, type AssetActions } from '@/components/useAssetActions'
import {
  CONNECTION_STATUS,
  DisconnectAccount,
  Section,
  SourcePage,
  emptyFamily,
  type ConnectedAccount,
} from '@/components/integrations/shared'
import { RevenueCatKeyDialog, RevenueCatKeyForm, toastConnected } from '@/components/integrations/RevenueCat'
import { accessLostLine } from '@/lib/attention'
import { formatMoment } from '@/lib/format'
import { accountPermissionsQuery, accountsQuery, appsQuery, assetsQuery, type AppSummary, type Asset } from '@/lib/queries'

export const Route = createFileRoute('/_app/settings/integrations/revenuecat')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(appsQuery()),
      context.queryClient.ensureQueryData(assetsQuery()),
      context.queryClient.ensureQueryData(accountsQuery()),
    ]),
  component: RevenueCatPage,
})

/** Not in an app, in the app picker. */
const NONE = 'none'

/**
 * The RevenueCat projects in AppHQ, each with the app it feeds, and a way to add one. A secret key
 * brings one project; whichever way a project came in, it is linked to an app here or from the
 * app's page.
 */
function RevenueCatPage() {
  const { data: apps } = useSuspenseQuery(appsQuery())
  const { data: assets } = useSuspenseQuery(assetsQuery())
  const { data: families } = useSuspenseQuery(accountsQuery())
  const { data: permissions } = useQuery(accountPermissionsQuery())
  const actions = useAssetActions()
  const [adding, setAdding] = useState(false)
  const family = families.find((entry) => entry.family === 'revenuecat') ?? emptyFamily('revenuecat')
  const ownApps = apps.filter((app) => app.kind !== 'portfolio')
  const projectOf = (account: ConnectedAccount) =>
    assets.find((asset) => asset.kind === 'revenuecat_project' && asset.externalId === account.externalAccountId)

  return (
    <SourcePage
      family="revenuecat"
      title="RevenueCat"
      intro="Revenue, MRR, trials and subscribers, by project. About a year of history is fetched when a project joins an app."
    >
      {family.accounts.length === 0 ? (
        <Section title="Connect a project">
          <RevenueCatKeyForm submitLabel="Connect" onConnected={toastConnected} />
        </Section>
      ) : (
        <>
          <Section title="Projects" flush>
            <ul className="divide-y">
              {family.accounts.map((account) => (
                <ProjectRow
                  key={account.id}
                  account={account}
                  project={projectOf(account)}
                  apps={ownApps}
                  actions={actions}
                  canDisconnect={permissions?.canDisconnect === true}
                />
              ))}
            </ul>
          </Section>
          <div>
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus aria-hidden="true" />
              Add a project
            </Button>
          </div>
          <RevenueCatKeyDialog title="Add a RevenueCat project" open={adding} onOpenChange={setAdding} />
        </>
      )}
    </SourcePage>
  )
}

/** One project: when it last synced, the app it feeds, and its key. */
function ProjectRow(props: {
  account: ConnectedAccount
  project: Asset | undefined
  apps: AppSummary[]
  actions: AssetActions
  canDisconnect: boolean
}) {
  const { account, project, apps, actions } = props
  const [replacing, setReplacing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const selectId = useId()
  const name = account.displayName ?? project?.name ?? 'RevenueCat project'
  const lost = accessLostLine(account)
  // An app holds one project; picking one that has another replaces it.
  const holds = (app: AppSummary) => app.assets.some((asset) => asset.kind === 'revenuecat_project' && asset.id !== project?.id)

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
      <span className="min-w-0 break-words">
        <Private className="font-medium">{name}</Private>
        {project?.bundleId && <Private className="block text-xs text-muted-foreground">{project.bundleId}</Private>}
        {account.lastSyncedAt && <span className="mt-0.5 block text-xs text-faint">Synced {formatMoment(account.lastSyncedAt)}</span>}
        {lost && <span className="mt-1.5 block max-w-prose text-xs text-destructive">{lost}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        {account.status !== 'ok' && (
          <Status tone={account.status === 'needs_reauth' ? 'danger' : 'warn'}>
            {CONNECTION_STATUS[account.status] ?? account.status}
          </Status>
        )}
        {project && (
          <>
            <Label htmlFor={selectId} className="sr-only">
              App fed by {name}
            </Label>
            <Select
              value={project.appId ?? NONE}
              onValueChange={(value) => actions.assign(project.id, value === NONE ? null : value)}
              disabled={actions.pending}
            >
              <SelectTrigger id={selectId} size="sm" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Not in an app</SelectItem>
                {apps.map((app) => (
                  <SelectItem key={app.id} value={app.id}>
                    <Private>{app.name}</Private>
                    {holds(app) ? ' (replaces its project)' : ''}
                  </SelectItem>
                ))}
                <SelectSeparator />
                <SelectItem value="new">Add as new app</SelectItem>
              </SelectContent>
            </Select>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`More for ${name}`}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setReplacing(true)}>Replace key</DropdownMenuItem>
            {props.canDisconnect && (
              <DropdownMenuItem variant="destructive" onSelect={() => setDisconnecting(true)}>
                Disconnect
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      <RevenueCatKeyDialog
        title={
          <>
            Replace the key for <Private>{name}</Private>
          </>
        }
        projectId={account.externalAccountId ?? undefined}
        open={replacing}
        onOpenChange={setReplacing}
      />
      {props.canDisconnect && <DisconnectAccount account={account} open={disconnecting} onOpenChange={setDisconnecting} />}
    </li>
  )
}
