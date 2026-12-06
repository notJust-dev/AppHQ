import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AppIcon } from '@/components/AppIcon'
import { Panel } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SettingsPage } from '@/components/SettingsPage'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { assignAssetFn, createAppFn, markSeenFn } from '@/fns/assets'
import { KIND_LABEL, assetDetail } from '@/lib/assets'
import { STARTS_APP, newAssets } from '@/lib/attention'
import { appsQuery, assetsQuery, type AppSummary, type Asset } from '@/lib/queries'

/**
 * Adds an app: from a store app or RevenueCat project an integration found, so it keeps its name
 * and history, or by name alone, for an app that is not in a store yet.
 */
export const Route = createFileRoute('/_app/settings/apps/new')({
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(assetsQuery()),
      context.queryClient.ensureQueryData(appsQuery()),
    ]),
  component: NewAppPage,
})

/** A search box joins the list once it is longer than this. */
const SEARCH_FROM = 8

function NewAppPage() {
  const { data: assets } = useSuspenseQuery(assetsQuery())
  const { data: apps } = useSuspenseQuery(appsQuery())
  const queryClient = useQueryClient()
  const markSeen = useServerFn(markSeenFn)

  // What was new when the page opened keeps its tag while the page is open, though it is marked
  // seen right away.
  const [fresh] = useState(() => new Set(newAssets(assets).map((asset) => asset.id)))
  useEffect(() => {
    if (fresh.size === 0) return
    markSeen({ data: { assetIds: [...fresh] } })
      .then(() => queryClient.invalidateQueries())
      .catch(() => {})
  }, [fresh, markSeen, queryClient])

  const found = assets
    .filter((asset) => asset.appId === null && STARTS_APP.has(asset.kind))
    .sort((a, b) => b.foundAt.localeCompare(a.foundAt) || a.name.localeCompare(b.name))

  return (
    <SettingsPage crumbs={[{ label: 'Apps', to: '/settings/apps' }]} title="Add an app">
      {found.length > 0 && <FoundList found={found} fresh={fresh} apps={apps} />}
      <ByName first={found.length === 0} />
    </SettingsPage>
  )
}

/** The store apps and projects not tracked yet, newest first, each one click from being an app. */
function FoundList(props: { found: Asset[]; fresh: Set<string>; apps: AppSummary[] }) {
  const { found, fresh, apps } = props
  const [query, setQuery] = useState('')
  const assign = useServerFn(assignAssetFn)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const mutation = useMutation({
    mutationFn: (input: { assetId: string; appId: string }) => assign({ data: input }),
    onSuccess: async (result, input) => {
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      await queryClient.invalidateQueries()
      if (input.appId === 'new' && result.appId) {
        toast.success('App added. Its history is being fetched; the charts fill in within a few minutes.')
        await navigate({ to: '/settings/apps/$appId', params: { appId: result.appId } })
      } else {
        toast.success('Linked. Its history is being fetched; the charts fill in within a few minutes.')
      }
    },
    onError: () => toast.error('Could not save that. Try again.'),
  })

  const needle = query.trim().toLowerCase()
  const shown = needle
    ? found.filter((asset) =>
        [asset.name, asset.bundleId, asset.externalId, asset.account].some((text) => text?.toLowerCase().includes(needle)),
      )
    : found

  return (
    <Panel
      title="Found by your integrations"
      bodyClassName=""
    >
      {found.length > SEARCH_FROM && (
        <div className="relative border-b px-5 py-3">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-8 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search found apps"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-9"
          />
        </div>
      )}
      {shown.length === 0 ? (
        <p className="px-5 py-6 text-muted-foreground">Nothing found matches “{query.trim()}”.</p>
      ) : (
        <ul className="divide-y">
          {shown.map((asset) => {
            const suggested = apps.find((app) => app.id === asset.suggestedAppId)
            const busy = mutation.isPending && mutation.variables?.assetId === asset.id
            return (
              <li key={asset.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3">
                <AssetName asset={asset} isNew={fresh.has(asset.id)} />
                <div className="flex flex-wrap gap-2">
                  {suggested && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={mutation.isPending}
                      onClick={() => mutation.mutate({ assetId: asset.id, appId: suggested.id })}
                    >
                      Link to <Private>{suggested.name}</Private>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={suggested ? 'ghost' : 'default'}
                    disabled={mutation.isPending}
                    onClick={() => mutation.mutate({ assetId: asset.id, appId: 'new' })}
                  >
                    {busy && mutation.variables?.appId === 'new' && <Spinner />}
                    Add as app
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/** The name of a found app, with what kind it is, what tells it apart, and the account it came through. */
function AssetName({ asset, isNew }: { asset: Asset; isNew: boolean }) {
  const detail = assetDetail(asset)
  return (
    <span className="flex min-w-0 items-center gap-3">
      {/* Store apps whose account gave an icon; it helps tell an app from its old twin. */}
      {asset.iconUrl && <AppIcon app={asset} className="size-8 text-xs" />}
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2">
          <Private className="font-medium break-words">{asset.name}</Private>
          {isNew && <Badge variant="warning">New</Badge>}
        </span>
        <span className="block text-xs text-muted-foreground">
          {KIND_LABEL[asset.kind] ?? asset.label}
          {detail && (
            <>
              {' · '}
              <Private>{detail}</Private>
            </>
          )}
          {asset.account && asset.account !== asset.name && (
            <>
              {' · via '}
              <Private>{asset.account}</Private>
            </>
          )}
        </span>
      </span>
    </span>
  )
}

/** An app by name alone; its settings page then picks what feeds it. */
function ByName({ first }: { first: boolean }) {
  const create = useServerFn(createAppFn)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const mutation = useMutation({
    mutationFn: (appName: string) => create({ data: { name: appName } }),
    onSuccess: async (result) => {
      if (!result.ok) return
      await queryClient.invalidateQueries()
      await navigate({ to: '/settings/apps/$appId', params: { appId: result.appId } })
    },
  })
  const result = mutation.data
  const problem = mutation.isError
    ? 'Could not reach the dashboard server. Try again.'
    : result && !result.ok
      ? result.message
      : null

  return (
    <Panel
      title={first ? 'Start from a name' : 'Or start from a name'}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          mutation.mutate(name)
        }}
      >
        <Field data-invalid={problem !== null}>
          <FieldLabel htmlFor="new-app-name">App name</FieldLabel>
          <div className="flex flex-wrap gap-2">
            <Input
              id="new-app-name"
              name="new-app-name"
              required
              maxLength={80}
              autoFocus={first}
              value={name}
              data-private=""
              onChange={(event) => setName(event.target.value)}
              aria-invalid={problem !== null}
              className="min-w-0 flex-1 basis-56"
            />
            <Button type="submit" variant={first ? 'default' : 'outline'} disabled={mutation.isPending}>
              {mutation.isPending && <Spinner />}
              {mutation.isPending ? 'Adding…' : 'Add app'}
            </Button>
          </div>
          {problem && <FieldError>{problem}</FieldError>}
        </Field>
      </form>
    </Panel>
  )
}
