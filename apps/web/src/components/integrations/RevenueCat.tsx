import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useServerFn } from '@tanstack/react-start'
import { useId, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { AppIcon } from '@/components/AppIcon'
import { Private } from '@/components/Private'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { useAssetActions } from '@/components/useAssetActions'
import { connectRevenueCatFn } from '@/fns/settings'
import type { AppSummary, Asset } from '@/lib/queries'

/*
 * RevenueCat works by project. A project comes in through a secret key today (one key, one
 * project), and could come through a RevenueCat sign-in later; once it is in AppHQ it is the same
 * either way. The RevenueCat page lists the projects and the app each feeds; an app's page picks
 * one, or adds one with a key.
 */

type Connected = Extract<Awaited<ReturnType<typeof connectRevenueCatFn>>, { ok: true }>['projects']

/**
 * A secret key: adds its project, links it to `appId` when given, or replaces the key of
 * `projectId` when given.
 */
export function RevenueCatKeyForm(props: {
  appId?: string
  projectId?: string
  submitLabel: string
  onConnected: (projects: Connected) => void
}) {
  const connect = useServerFn(connectRevenueCatFn)
  const queryClient = useQueryClient()
  const inputId = useId()
  const [apiKey, setApiKey] = useState('')
  const mutation = useMutation({
    mutationFn: () => connect({ data: { apiKey, appId: props.appId, projectId: props.projectId } }),
    onSuccess: async (result) => {
      if (!result.ok) return
      setApiKey('')
      props.onConnected(result.projects)
      await queryClient.invalidateQueries()
    },
  })
  const result = mutation.data

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        mutation.mutate()
      }}
    >
      <p className="text-xs text-muted-foreground">
        In RevenueCat, open the project, then Project settings › API keys. Create a secret key,
        version 2, with read access to Charts &amp; metrics and Project configuration.
      </p>
      <div className="flex flex-wrap gap-2">
        <Label htmlFor={inputId} className="sr-only">
          RevenueCat secret key
        </Label>
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          required
          minLength={8}
          placeholder="sk_…"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          className="min-w-0 flex-1 basis-48"
        />
        <Button type="submit" disabled={mutation.isPending}>
          {mutation.isPending && <Spinner />}
          {mutation.isPending ? 'Connecting…' : props.submitLabel}
        </Button>
      </div>
      <p role="status" className="text-sm text-destructive empty:hidden">
        {mutation.isError && 'Could not reach the dashboard server. Try again.'}
        {result && !result.ok && result.message}
      </p>
    </form>
  )
}

/** Says what connecting a key did, in a toast. */
export function toastConnected(projects: Connected) {
  const project = projects[0]
  if (!project) {
    toast.success('Connected.')
    return
  }
  toast.success(
    <span>
      Connected <Private>{project.name}</Private>.
      {project.appName ? (
        <>
          {' It feeds '}
          <Private>{project.appName}</Private>
          {project.movedFrom && (
            <>
              {' instead of '}
              <Private>{project.movedFrom}</Private>
            </>
          )}
          ; its history is being fetched.
        </>
      ) : (
        ' Pick the app it feeds.'
      )}
      {project.replaced && (
        <>
          {' '}
          <Private>{project.replaced}</Private> is no longer in the app.
        </>
      )}
    </span>,
    { duration: 8000 },
  )
}

/**
 * From an app's page: pick a project in AppHQ that feeds no app yet, or add one with a key.
 * Projects that feed another app are left out: moving one is rare, and done on the RevenueCat page.
 */
export function ConnectRevenueCatDialog(props: {
  app: AppSummary
  /** Every RevenueCat project in AppHQ. */
  projects: Asset[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { app } = props
  const actions = useAssetActions()
  const projects = props.projects.filter((project) => project.appId === null)
  const [choice, setChoice] = useState('')
  const close = () => {
    setChoice('')
    props.onOpenChange(false)
  }

  return (
    <Dialog open={props.open} onOpenChange={(open) => (open ? props.onOpenChange(true) : close())}>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            Connect RevenueCat to <Private>{app.name}</Private>
          </DialogTitle>
        </DialogHeader>

        {projects.length > 0 && (
          <div>
            <fieldset className="-mx-5 max-h-[40dvh] overflow-y-auto border-y">
              <legend className="sr-only">Connected projects</legend>
              <ul className="divide-y">
                {projects.map((project) => (
                    <li key={project.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-muted/50">
                        <input
                          type="radio"
                          name="revenuecat-project"
                          className="size-4 shrink-0 accent-foreground"
                          checked={choice === project.id}
                          onChange={() => setChoice(project.id)}
                        />
                        {project.iconUrl && <AppIcon app={project} className="size-7 text-xs" />}
                        <span className="min-w-0">
                          <Private className="block font-medium break-words">{project.name}</Private>
                          {project.bundleId && (
                            <Private className="block text-xs break-all text-muted-foreground">{project.bundleId}</Private>
                          )}
                        </span>
                      </label>
                    </li>
                ))}
              </ul>
            </fieldset>
            <DialogFooter className="mt-4">
              <Button
                disabled={!choice || actions.pending}
                onClick={() => {
                  actions.assign(choice, app.id)
                  close()
                }}
              >
                Link
              </Button>
            </DialogFooter>
          </div>
        )}

        <div className={projects.length > 0 ? 'border-t pt-4' : undefined}>
          {projects.length > 0 && <h3 className="mb-2 text-sm font-medium">Or add a project with a secret key</h3>}
          <RevenueCatKeyForm
            appId={app.id}
            submitLabel="Connect"
            onConnected={(connected) => {
              toastConnected(connected)
              close()
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** A dialog around the key form, for adding a project or replacing a project's key. */
export function RevenueCatKeyDialog(props: {
  title: ReactNode
  projectId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
        </DialogHeader>
        <RevenueCatKeyForm
          projectId={props.projectId}
          submitLabel={props.projectId ? 'Replace key' : 'Connect'}
          onConnected={(connected) => {
            if (props.projectId) toast.success('Key replaced.')
            else toastConnected(connected)
            props.onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
