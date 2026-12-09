import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Panel, SettingRow } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SettingsPage } from '@/components/SettingsPage'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  createReplyTemplateFn,
  deleteReplyTemplateFn,
  saveAppReplyInstructionsFn,
  saveReviewSettingsFn,
  updateReplyTemplateFn,
} from '@/fns/reviews'
import {
  appReplyInstructionsQuery,
  replyTemplatesQuery,
  reviewAiStatusQuery,
  reviewSettingsQuery,
  type ReplyTemplate,
} from '@/lib/queries'

/**
 * How reviews are answered, for the whole organization: what every drafted reply should know,
 * each app's, and saved replies.
 */
export const Route = createFileRoute('/_app/settings/reviews')({
  head: () => ({ meta: [{ title: 'Reviews settings · AppHQ' }] }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.ensureQueryData(reviewSettingsQuery()),
      context.queryClient.ensureQueryData(reviewAiStatusQuery()),
      context.queryClient.ensureQueryData(appReplyInstructionsQuery()),
      context.queryClient.ensureQueryData(replyTemplatesQuery()),
    ]),
  component: ReviewSettingsPage,
})

/** A change that answers `{ ok, message }`, refreshing the review queries after it. */
function useSave<Input>(run: (input: Input) => Promise<{ ok: true } | { ok: false; message: string }>, success?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: Input) => {
      const result = await run(input)
      if (!result.ok) throw new Error(result.message)
    },
    onSuccess: async () => {
      if (success) toast.success(success)
      await queryClient.invalidateQueries({ queryKey: ['reviews'] })
    },
    onError: (err) => toast.error(err.message),
  })
}

function ReviewSettingsPage() {
  const { data: ai } = useSuspenseQuery(reviewAiStatusQuery())
  return (
    <SettingsPage title="Reviews">
      {!ai.enabled && (
        <Alert>
          <AlertTitle>AI is off</AlertTitle>
          <AlertDescription>Set ANTHROPIC_API_KEY on the API to translate reviews and draft replies.</AlertDescription>
        </Alert>
      )}
      <InstructionsPanel />
      <TemplatesPanel />
    </SettingsPage>
  )
}

/**
 * What drafted replies should know: one set for every reply, then one per app on top of it. Only
 * apps that have their own are listed; "Add for an app" picks one of the others.
 */
function InstructionsPanel() {
  const { data: apps } = useSuspenseQuery(appReplyInstructionsQuery())
  const [adding, setAdding] = useState(false)
  const withInstructions = apps.filter((app) => app.replyInstructions)
  const without = apps.filter((app) => !app.replyInstructions)

  return (
    <Panel
      title="AI generated replies"
      bodyClassName="divide-y"
      actions={
        !adding &&
        without.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus aria-hidden="true" />
            Add for an app
          </Button>
        )
      }
    >
      <EveryReplyRow />
      {withInstructions.map((app) => (
        <AppInstructionsRow key={app.appId} app={app} />
      ))}
      {adding && <AddAppInstructions apps={without} onDone={() => setAdding(false)} />}
    </Panel>
  )
}

function EveryReplyRow() {
  const { data: settings } = useSuspenseQuery(reviewSettingsQuery())
  const [instructions, setInstructions] = useState(settings.replyInstructions ?? '')
  const save = useSave(useServerFn(saveReviewSettingsFn), 'Saved.')
  const id = useId()
  const changed = instructions.trim() !== (settings.replyInstructions ?? '')

  return (
    <SettingRow label="System prompt for all apps" htmlFor={id} stacked>
      <div className="grid gap-2">
        <Textarea
          id={id}
          rows={4}
          maxLength={4000}
          value={instructions}
          placeholder={'Friendly and plain. Sign off as “The Habitloop team”.\nFor bugs, point to support@example.com.'}
          onChange={(event) => setInstructions(event.target.value)}
        />
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="outline"
            disabled={!changed || save.isPending}
            onClick={() => save.mutate({ data: { replyInstructions: instructions.trim() || null } })}
          >
            {save.isPending && <Spinner />}
            Save
          </Button>
        </div>
      </div>
    </SettingRow>
  )
}

type AppInstructions = { appId: string; name: string; replyInstructions: string | null }

function AddAppInstructions({ apps, onDone }: { apps: AppInstructions[]; onDone: () => void }) {
  const [appId, setAppId] = useState<string>()
  const [value, setValue] = useState('')
  const save = useSave(useServerFn(saveAppReplyInstructionsFn), 'Saved.')
  const ids = { app: useId(), text: useId() }
  return (
    <form
      className="grid gap-3 px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!appId) return
        save.mutate({ data: { appId, replyInstructions: value.trim() } }, { onSuccess: onDone })
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={ids.app}>App</Label>
        <Select value={appId} onValueChange={setAppId}>
          <SelectTrigger id={ids.app} className="w-56">
            <SelectValue placeholder="Choose an app" />
          </SelectTrigger>
          <SelectContent>
            {apps.map((app) => (
              <SelectItem key={app.appId} value={app.appId}>
                <Private>{app.name}</Private>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.text}>Instructions</Label>
        <Textarea
          id={ids.text}
          rows={3}
          maxLength={4000}
          value={value}
          placeholder="Its features, known problems, what is coming."
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!appId || !value.trim() || save.isPending}>
          {save.isPending && <Spinner />}
          Save
        </Button>
      </div>
    </form>
  )
}

function AppInstructionsRow({ app }: { app: AppInstructions }) {
  const [value, setValue] = useState(app.replyInstructions ?? '')
  const save = useSave(useServerFn(saveAppReplyInstructionsFn), 'Saved.')
  const remove = useSave(useServerFn(saveAppReplyInstructionsFn), 'Removed.')
  const id = useId()
  const changed = value.trim() !== (app.replyInstructions ?? '')
  return (
    <SettingRow label={<Private>{app.name}</Private>} htmlFor={id} stacked>
      <div className="grid gap-2">
        <Textarea id={id} rows={3} maxLength={4000} value={value} onChange={(event) => setValue(event.target.value)} />
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ data: { appId: app.appId, replyInstructions: null } })}
          >
            {remove.isPending ? <Spinner /> : <Trash2 aria-hidden="true" />}
            Remove
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!changed || !value.trim() || save.isPending}
            onClick={() => save.mutate({ data: { appId: app.appId, replyInstructions: value.trim() } })}
          >
            {save.isPending && <Spinner />}
            Save
          </Button>
        </div>
      </div>
    </SettingRow>
  )
}

/** Saved replies: posted as they are, or a start for a drafted one. */
function TemplatesPanel() {
  const { data: templates } = useSuspenseQuery(replyTemplatesQuery())
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const remove = useSave(useServerFn(deleteReplyTemplateFn), 'Deleted.')

  return (
    <Panel
      title="Saved replies"
      description="{app} becomes the app’s name."
      bodyClassName="divide-y"
      actions={
        editing !== 'new' && (
          <Button size="sm" variant="outline" onClick={() => setEditing('new')}>
            <Plus aria-hidden="true" />
            Add a reply
          </Button>
        )
      }
    >
      {editing === 'new' && <TemplateForm onDone={() => setEditing(null)} />}
      {templates.length === 0 && editing !== 'new' && <p className="px-5 py-4 text-muted-foreground">No saved replies yet.</p>}
      {templates.map((template) =>
        editing === template.id ? (
          <TemplateForm key={template.id} template={template} onDone={() => setEditing(null)} />
        ) : (
          <div key={template.id} className="flex items-start justify-between gap-4 px-5 py-4">
            <div className="min-w-0">
              <p className="font-medium">{template.name}</p>
              <p className="mt-1 line-clamp-3 text-sm whitespace-pre-line text-muted-foreground">{template.body}</p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="icon-sm" variant="ghost" aria-label={`Edit ${template.name}`} onClick={() => setEditing(template.id)}>
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${template.name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate({ data: { id: template.id } })}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </div>
        ),
      )}
    </Panel>
  )
}

function TemplateForm({ template, onDone }: { template?: ReplyTemplate; onDone: () => void }) {
  const [name, setName] = useState(template?.name ?? '')
  const [body, setBody] = useState(template?.body ?? '')
  const create = useSave(useServerFn(createReplyTemplateFn), 'Saved.')
  const update = useSave(useServerFn(updateReplyTemplateFn), 'Saved.')
  const ids = { name: useId(), body: useId() }
  const pending = create.isPending || update.isPending
  const submit = async () => {
    if (template) await update.mutateAsync({ data: { id: template.id, name: name.trim(), body: body.trim() } })
    else await create.mutateAsync({ data: { name: name.trim(), body: body.trim() } })
    onDone()
  }
  return (
    <form
      className="grid gap-3 px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit().catch(() => undefined)
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={ids.name}>Name</Label>
        <Input id={ids.name} value={name} maxLength={80} placeholder="Thanks for a good review" onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={ids.body}>Reply</Label>
        <Textarea
          id={ids.body}
          rows={4}
          value={body}
          placeholder="Thank you for the kind words! We’re glad {app} helps."
          onChange={(event) => setBody(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {body.trim().length} characters. Google Play takes up to 350.
        </p>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim() || !body.trim() || pending}>
          {pending && <Spinner />}
          Save
        </Button>
      </div>
    </form>
  )
}
