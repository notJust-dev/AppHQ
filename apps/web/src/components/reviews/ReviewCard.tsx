import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { ArrowUpRight, Check, Sparkles } from 'lucide-react'
import { Fragment, useId, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { AppIcon } from '@/components/AppIcon'
import { Private } from '@/components/Private'
import { SourceLogo } from '@/components/SourceLogo'
import { Stars } from '@/components/reviews/common'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { draftReplyFn, replyToReviewFn } from '@/fns/reviews'
import { formatDay } from '@/lib/format'
import type { ReplyTemplate, Review } from '@/lib/queries'
import { countryName, flag, languageName } from '@/lib/reviews'
import { cn } from '@/lib/utils'

const STORE_CONSOLE = { app_store: 'App Store Connect', google_play: 'Play Console' } as const

/** Parts of a line, with a dot between each two; the ones left out are skipped. */
function dotted(parts: ReactNode[]) {
  return parts.filter(Boolean).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <span aria-hidden="true">·</span>}
      {part}
    </Fragment>
  ))
}

/** Where a review comes from: a country for the App Store, a language for Google Play. */
/** Where a review comes from: the App Store country as its flag, named on hover; the Google Play language. */
function origin(review: Review): ReactNode {
  if (review.country) {
    const name = countryName(review.country)
    const mark = flag(review.country)
    if (!mark) return name
    return (
      <Tooltip key="origin">
        <TooltipTrigger asChild>
          <span role="img" aria-label={name} className="cursor-default">
            {mark}
          </span>
        </TooltipTrigger>
        <TooltipContent>{name}</TooltipContent>
      </Tooltip>
    )
  }
  if (review.language) return languageName(review.language)
  return null
}

/**
 * One review: a quiet line of who wrote it, where and when, beside the app and store it is about;
 * then the stars and the reviewer's words, and Reply and Mark as done (or as to do).
 */
export function ReviewCard(props: {
  review: Review
  iconUrl: string | null
  /** Whether to name the app: not when the inbox shows one app only. */
  showApp: boolean
  ai: boolean
  templates: ReplyTemplate[]
  /** Marks the review done, or to do again. */
  onMark: (done: boolean) => void
  pending: boolean
}) {
  const { review, onMark, pending } = props
  const [composing, setComposing] = useState(false)
  const [original, setOriginal] = useState(false)

  const translated = review.translatedTo !== null && (review.translatedTitle !== null || review.translatedBody !== null)
  const showTranslation = translated && !original
  const title = showTranslation ? (review.translatedTitle ?? review.title) : review.title
  const rawBody = showTranslation ? (review.translatedBody ?? review.body) : review.body
  // A short review often repeats its title as its text; say it once.
  const body = rawBody && rawBody.trim() !== title?.trim() ? rawBody : null
  const consoleName = STORE_CONSOLE[review.store as keyof typeof STORE_CONSOLE] ?? 'the store'
  const canReply = review.replyLimit !== null
  const where = origin(review)
  const edited = review.editedAt && review.editedAt.slice(0, 10) !== review.createdAt.slice(0, 10)

  return (
    <article className="flex flex-col gap-3 px-5 py-4">
      {/* Who wrote it and when on the left; which app and store it is about on the right. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          {dotted([
            // The flag sits right before the name, like an avatar, without a dot between.
            (where || review.author) && (
              <span key="who" className="inline-flex items-center gap-1">
                {where}
                {review.author && <Private>{review.author}</Private>}
              </span>
            ),
            <time key="date" dateTime={review.createdAt}>
              {formatDay(review.createdAt.slice(0, 10))}
            </time>,
            edited && `edited ${formatDay(review.editedAt!.slice(0, 10))}`,
            review.done && (
              <span key="done" className="inline-flex items-center gap-1">
                <Check aria-hidden="true" className="size-3.5" />
                Done
              </span>
            ),
          ])}
        </p>
        <p className="flex shrink-0 items-center gap-x-1.5">
          {dotted([
            props.showApp && (
              <Link
                key="app"
                to="."
                search={(previous) => ({ ...previous, app: review.appId })}
                className="inline-flex items-center gap-1.5 font-medium text-foreground hover:underline"
              >
                <AppIcon app={{ name: review.appName, iconUrl: props.iconUrl }} className="size-4 text-[9px]" />
                <Private>{review.appName}</Private>
              </Link>
            ),
            review.appVersion && (
              <span key="version" title={review.device ? `On ${review.device}` : undefined}>
                v{review.appVersion}
              </span>
            ),
            // The store, which opens the review there when the store gives a link.
            review.storeUrl ? (
              <Tooltip key="store">
                <TooltipTrigger asChild>
                  <a
                    href={review.storeUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open in ${consoleName}`}
                    className="-my-1 -mr-1 inline-flex items-center gap-0.5 rounded-md p-1 transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <SourceLogo source={review.store} decorative className="size-3.5" />
                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                  </a>
                </TooltipTrigger>
                <TooltipContent>Open in {consoleName}</TooltipContent>
              </Tooltip>
            ) : (
              <SourceLogo key="store" source={review.store} className="size-3.5" />
            ),
          ])}
        </p>
      </div>

      {/* Reviews often name the app, so privacy mode blurs their words; the stars stay. */}
      {/* Kept to a reading width: the card spans the page, its prose does not. */}
      <div className="max-w-prose space-y-1">
        {/* The stars and the title read as one line; a long title wraps under itself, not the stars. */}
        <div className="flex items-start gap-2.5">
          <Stars rating={review.rating} className="h-5 shrink-0" />
          {title && (
            <h2 data-private="" className="min-w-0 font-semibold">
              {title}
            </h2>
          )}
        </div>
        {body && (
          <p data-private="" className="whitespace-pre-line text-pretty text-foreground/90">
            {body}
          </p>
        )}
        {translated && (
          <p className="text-xs text-muted-foreground">
            {showTranslation
              ? `Translated from ${review.sourceLanguage ? languageName(review.sourceLanguage) : 'another language'} · `
              : `Original${review.sourceLanguage ? `, in ${languageName(review.sourceLanguage)}` : ''} · `}
            <button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={() => setOriginal(!original)}>
              {showTranslation ? 'Show original' : 'Show translation'}
            </button>
          </p>
        )}
      </div>

      {review.reply && !composing && (
        <div className="max-w-prose border-l-2 pl-3 text-sm">
          <p className="text-xs text-muted-foreground">
            Your reply{review.repliedAt ? ` · ${formatDay(review.repliedAt.slice(0, 10))}` : ''}
          </p>
          <p data-private="" className="mt-0.5 whitespace-pre-line text-foreground/90">
            {review.reply}
          </p>
        </div>
      )}

      {composing && canReply ? (
        <ReplyComposer review={review} ai={props.ai} templates={props.templates} onDone={() => setComposing(false)} />
      ) : (
        <div className="-mt-1 -ml-2.5 flex flex-wrap items-center gap-1">
          {canReply && (
            <Button variant="ghost" size="sm" onClick={() => setComposing(true)}>
              {review.reply ? 'Edit reply' : 'Reply'}
            </Button>
          )}
          {review.done ? (
            <Button variant="ghost" size="sm" disabled={pending} onClick={() => onMark(false)}>
              Mark as to do
            </Button>
          ) : (
            <Button variant="ghost" size="sm" disabled={pending} onClick={() => onMark(true)}>
              Mark as done
            </Button>
          )}
        </div>
      )}
    </article>
  )
}

/** Writing a reply, by hand, from a saved reply, or drafted by Claude; then sending it to the store. */
function ReplyComposer(props: { review: Review; ai: boolean; templates: ReplyTemplate[]; onDone: () => void }) {
  const { review } = props
  const id = useId()
  const limit = review.replyLimit ?? 350
  const [text, setText] = useState(review.reply ?? '')
  const [templateId, setTemplateId] = useState<string | undefined>()
  const [translation, setTranslation] = useState<{ text: string; language: string } | null>(null)
  const queryClient = useQueryClient()
  const sendReply = useServerFn(replyToReviewFn)
  const draftReply = useServerFn(draftReplyFn)

  const send = useMutation({
    mutationFn: async () => {
      const result = await sendReply({ data: { reviewId: review.id, text } })
      if (!result.ok) throw new Error(result.message)
      return result.value
    },
    onSuccess: async (sent) => {
      toast.success(
        sent.pending
          ? 'Reply sent. Apple checks replies before they appear, usually within a day.'
          : review.store === 'google_play'
            ? 'Reply posted on Google Play.'
            : 'Reply posted on the App Store.',
      )
      await queryClient.invalidateQueries({ queryKey: ['reviews'] })
      props.onDone()
    },
    onError: (err) => toast.error(err.message),
  })

  const draft = useMutation({
    mutationFn: async () => {
      const result = await draftReply({ data: { reviewId: review.id, templateId } })
      if (!result.ok) throw new Error(result.message)
      return result.value
    },
    onSuccess: (result) => {
      setText(result.reply)
      setTranslation(result.translation ? { text: result.translation, language: result.language } : null)
    },
    onError: (err) => toast.error(err.message),
  })

  const over = text.trim().length > limit
  const chooseTemplate = (value: string) => {
    const template = props.templates.find((entry) => entry.id === value)
    setTemplateId(template?.id)
    if (template) {
      setText(template.body.replaceAll('{app}', review.appName))
      setTranslation(null)
    }
  }

  return (
    <div className="grid max-w-3xl gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{review.reply ? 'Replace your reply' : 'Your reply'}</Label>
        {/* Quiet like the review's own actions: the text box is the one box here. */}
        <div className="-mr-2.5 flex flex-wrap items-center gap-1">
          {props.templates.length > 0 && (
            <Select value={templateId ?? ''} onValueChange={chooseTemplate}>
              <SelectTrigger
                aria-label="Saved reply"
                size="sm"
                className="w-auto border-transparent bg-transparent shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted"
              >
                <SelectValue placeholder="Use a saved reply">
                  {props.templates.find((template) => template.id === templateId)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {props.templates.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={!props.ai || draft.isPending}
            title={props.ai ? undefined : 'Set ANTHROPIC_API_KEY on the API to draft replies with Claude.'}
            onClick={() => draft.mutate()}
          >
            {draft.isPending ? <Spinner /> : <Sparkles aria-hidden="true" />}
            {templateId ? 'Adapt with AI' : 'Draft with AI'}
          </Button>
        </div>
      </div>
      <Textarea
        id={id}
        data-private=""
        value={text}
        rows={4}
        aria-invalid={over || undefined}
        onChange={(event) => {
          setText(event.target.value)
          setTranslation(null)
        }}
      />
      {translation && (
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">In your language: </span>
          <span data-private="">{translation.text}</span>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={cn('text-xs text-muted-foreground', over && 'text-destructive')}>
          {text.trim().length.toLocaleString('en-US')} / {limit.toLocaleString('en-US')} characters.{' '}
          {review.store === 'app_store' ? 'Public once Apple has checked it.' : 'Public on Google Play right away.'}
          {review.reply && ' It replaces your earlier reply.'}
        </p>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" onClick={props.onDone}>
            Cancel
          </Button>
          <Button size="sm" disabled={!text.trim() || over || send.isPending} onClick={() => send.mutate()}>
            {send.isPending && <Spinner />}
            Send reply
          </Button>
        </div>
      </div>
    </div>
  )
}
