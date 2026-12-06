import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { AppIcon } from '@/components/AppIcon'
import { NoData } from '@/components/NoData'
import { Private } from '@/components/Private'
import { SourceLogo } from '@/components/SourceLogo'
import { Panel } from '@/components/Panel'
import { SettingsPage } from '@/components/SettingsPage'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHead,
} from '@/components/ui/table'
import { ATTENTION, LOGO_OF_KIND } from '@/lib/assets'
import { appsQuery, assetsQuery, type AppSummary, type Asset } from '@/lib/queries'
import { sourceLabel } from '@/lib/sources'

export const Route = createFileRoute('/_app/settings/apps/')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(appsQuery()),
      context.queryClient.ensureQueryData(assetsQuery()),
    ]),
  component: AppsPage,
})

/**
 * Each app with what feeds it. What the integrations found that belongs to no app yet is added
 * from the Add app page, or picked from an app's own page.
 */
function AppsPage() {
  const { data: apps } = useSuspenseQuery(appsQuery())
  const { data: assets } = useSuspenseQuery(assetsQuery())

  return (
    <SettingsPage
      title="Apps"
      actions={
        <Button asChild>
          <Link to="/settings/apps/new">
            <Plus aria-hidden="true" />
            Add app
          </Link>
        </Button>
      }
    >
      <Panel bodyClassName="">
        <AppsOverview apps={apps} assets={assets} />
      </Panel>
    </SettingsPage>
  )
}

/** Every app, and the shared accounts, with what feeds each one. */
function AppsOverview({ apps, assets }: { apps: AppSummary[]; assets: Asset[] }) {
  const of = (appId: string) => assets.filter((asset) => asset.appId === appId)
  // Shared accounts only earn a row once something belongs to them.
  const rows = apps.filter((app) => app.kind !== 'portfolio' || of(app.id).length > 0)

  if (rows.length === 0) {
    return (
      <p className="px-5 py-6 text-muted-foreground">
        No apps yet. Connect a service in Integrations, then add the apps you want to track from
        what it finds, or add one by name with Add app.
      </p>
    )
  }

  return (
    <Table className="min-w-[700px]">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">App</TableHead>
          <TableHead scope="col">Stores</TableHead>
          <TableHead scope="col">Revenue</TableHead>
          <TableHead scope="col">Website</TableHead>
          <TableHead scope="col">Social</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((app) => {
          const mine = of(app.id)
          const one = (kind: string) => mine.find((asset) => asset.kind === kind)
          const social = mine.filter((asset) => asset.social)
          const portfolio = app.kind === 'portfolio'
          return (
            <TableRow key={app.id} className="align-top">
              <TableRowHead className="align-top">
                <span className="flex items-start gap-2.5">
                  {!portfolio && <AppIcon app={app} className="size-6 text-[11px]" />}
                  <span className="min-w-0 pt-0.5">
                    {/* Setup links to setup: the name opens the app's settings. Its numbers are on
                        Overview, whose table is the one that opens them. */}
                    <Link
                      to="/settings/apps/$appId"
                      params={{ appId: app.id }}
                      className="hover:underline hover:underline-offset-4"
                    >
                      {portfolio ? app.name : <Private>{app.name}</Private>}
                    </Link>
                    {portfolio && (
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">
                        Accounts that promote several apps
                      </span>
                    )}
                  </span>
                </span>
              </TableRowHead>
              {portfolio ? (
                <TableCell colSpan={3} className="align-top text-muted-foreground">
                  Social accounts only
                </TableCell>
              ) : (
                <>
                  <StoresCell ios={one('ios_app')} android={one('android_app')} />
                  <SlotCell asset={one('revenuecat_project')} detail={(asset) => asset.name} />
                  <SlotCell asset={one('search_console_site')} detail={(asset) => asset.name} />
                </>
              )}
              <TableCell className="align-top">
                {social.length === 0 ? (
                  <None />
                ) : (
                  <ul className="space-y-1">
                    {social.map((asset) => (
                      <li key={asset.id}>
                        {/* The logo stays on the handle's line. */}
                        <span className="whitespace-nowrap">
                          <SourceLogo source={LOGO_OF_KIND[asset.kind] ?? asset.kind} className="mr-1.5 text-muted-foreground" />
                          <Private>{asset.name}</Private>
                        </span>
                        <Attention asset={asset} />
                      </li>
                    ))}
                  </ul>
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

/** Which stores the app is in, as their logos; the bundle id and package are on its settings. */
function StoresCell({ ios, android }: { ios: Asset | undefined; android: Asset | undefined }) {
  const stores = [
    { source: 'app_store', asset: ios },
    { source: 'google_play', asset: android },
  ].filter((store): store is { source: string; asset: Asset } => store.asset !== undefined)

  return (
    <TableCell className="align-top">
      {stores.length === 0 ? (
        <None />
      ) : (
        <>
          <span className="flex items-center gap-2.5 pt-0.5">
            {stores.map((store) => (
              <SourceLogo key={store.source} source={store.source} className="size-[18px]" />
            ))}
          </span>
          {stores.map((store) => (
            <Attention key={store.source} asset={store.asset} />
          ))}
        </>
      )}
    </TableCell>
  )
}

function SlotCell(props: { asset: Asset | undefined; detail: (asset: Asset) => string }) {
  return (
    <TableCell className="align-top break-words">
      {props.asset ? (
        <>
          <Private>{props.detail(props.asset)}</Private>
          <Attention asset={props.asset} />
        </>
      ) : (
        <None />
      )}
    </TableCell>
  )
}

function None() {
  return (
    <span className="text-faint">
      <NoData label="None" />
    </span>
  )
}

/** Says so when the integration behind an asset needs the person, naming it. */
function Attention({ asset }: { asset: Asset }) {
  const note = ATTENTION[asset.status]
  if (!note || !asset.provider) return null
  return (
    <span className="block text-xs font-medium text-warning">
      {sourceLabel(asset.provider)} {note}
    </span>
  )
}
