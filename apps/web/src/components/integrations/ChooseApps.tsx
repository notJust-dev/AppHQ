import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AppIcon } from '@/components/AppIcon'
import { Private } from '@/components/Private'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { decideAssetsFn } from '@/fns/assets'
import { appsQuery, assetsQuery, type Asset } from '@/lib/queries'

/**
 * Right after connecting a store account: every app it found, to pick the ones to track in one
 * go. Each picked app becomes an app, or joins the app it clearly matches; the ones left out are
 * marked seen, and stay on the Add app page. Apps already tracked are listed as such.
 */
export function ChooseApps(props: {
  kind: 'ios_app' | 'android_app'
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // Fetched afresh when it opens: a list cached from before connecting lacks the new apps.
  const assetsResult = useQuery({ ...assetsQuery(), enabled: props.open, refetchOnMount: 'always' })
  const ready = assetsResult.isSuccess && !assetsResult.isFetching
  const assets = ready ? assetsResult.data : undefined
  const { data: apps } = useQuery({ ...appsQuery(), enabled: props.open })
  const found = (assets ?? []).filter((asset) => asset.kind === props.kind && !asset.ignored)
  const waiting = found.filter((asset) => asset.appId === null)
  const tracked = found.filter((asset) => asset.appId !== null)

  // Everything picked to begin with: most accounts are mostly apps people want.
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const waitingKey = waiting.map((asset) => asset.id).join()
  useEffect(() => setPicked(new Set(waitingKey ? waitingKey.split(',') : [])), [waitingKey])

  // Nothing new to decide, as after replacing a key: no need to ask.
  const { open, onOpenChange } = props
  const nothingNew = assets !== undefined && waiting.length === 0
  useEffect(() => {
    if (open && nothingNew) onOpenChange(false)
  }, [open, nothingNew, onOpenChange])

  const queryClient = useQueryClient()
  const decide = useServerFn(decideAssetsFn)
  const mutation = useMutation({
    mutationFn: () =>
      decide({
        data: {
          assign: waiting
            .filter((asset) => picked.has(asset.id))
            .map((asset) => ({ assetId: asset.id, appId: asset.suggestedAppId ?? ('new' as const) })),
          ignore: waiting.filter((asset) => !picked.has(asset.id)).map((asset) => asset.id),
        },
      }),
    onSuccess: async (result) => {
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success(
        result.linked === 0
          ? 'Nothing tracked. You can add apps later on the Apps page.'
          : `Tracking ${result.linked} ${result.linked === 1 ? 'app' : 'apps'}. Their history is being fetched; the charts fill in within a few minutes.`,
      )
      props.onOpenChange(false)
      await queryClient.invalidateQueries()
    },
    onError: () => toast.error('Could not save that. Try again.'),
  })

  const nameOf = (appId: string | null) => apps?.find((app) => app.id === appId)?.name
  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const count = picked.size

  return (
    <Dialog open={props.open && !nothingNew} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Which apps do you want to track?</DialogTitle>
        </DialogHeader>

        {!assets ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : (
          <div className="-mx-5 max-h-[50dvh] overflow-y-auto border-y">
            {waiting.length > 0 && (
              <div className="flex items-center justify-between gap-3 border-b bg-muted/50 px-5 py-2 text-xs text-muted-foreground">
                <span>
                  {count} of {waiting.length} picked
                </span>
                <button
                  type="button"
                  className="font-medium text-foreground underline underline-offset-4"
                  onClick={() => setPicked(count === waiting.length ? new Set() : new Set(waiting.map((asset) => asset.id)))}
                >
                  {count === waiting.length ? 'Select none' : 'Select all'}
                </button>
              </div>
            )}
            <ul className="divide-y">
              {waiting.map((asset) => (
                <li key={asset.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-muted/50">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-foreground"
                      checked={picked.has(asset.id)}
                      onChange={() => toggle(asset.id)}
                    />
                    <FoundApp asset={asset} />
                    {asset.suggestedAppId && (
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                        Joins <Private>{nameOf(asset.suggestedAppId) ?? 'your app'}</Private>
                      </span>
                    )}
                  </label>
                </li>
              ))}
              {tracked.map((asset) => (
                <li key={asset.id} className="flex items-center gap-3 px-5 py-3 opacity-70">
                  <span className="size-4 shrink-0" aria-hidden="true" />
                  <FoundApp asset={asset} />
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">Already tracked</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={mutation.isPending}>
            Decide later
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending || waiting.length === 0}>
            {mutation.isPending && <Spinner />}
            {count === 0 ? 'Ignore them all' : `Track ${count} ${count === 1 ? 'app' : 'apps'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FoundApp({ asset }: { asset: Asset }) {
  // An iOS app's bundle id, or an Android app's package name, which is its id.
  const id = asset.bundleId ?? (asset.kind === 'android_app' ? asset.externalId : null)
  return (
    <span className="flex min-w-0 items-center gap-3">
      <AppIcon app={asset} className="size-8 text-xs" />
      <span className="min-w-0">
        <Private className="block font-medium break-words">{asset.name}</Private>
        {id && <Private className="block text-xs break-all text-muted-foreground">{id}</Private>}
      </span>
    </span>
  )
}
