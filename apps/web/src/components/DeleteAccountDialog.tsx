import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { UnconfirmedAccess } from '@/components/integrations/shared'
import { Private } from '@/components/Private'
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
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { deleteAccountFn, getDeletionPlanFn } from '@/fns/account'

/** A list of names as a sentence: "A", "A and B", "A, B and C". */
const listOf = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

/**
 * Deleting the visitor's own account, behind a dialog that first says what goes with it: which
 * organizations they alone belong to (deleted too), which they leave, or why it can't be done
 * yet. Opened from `trigger`: Settings › Account, and the Request access page for someone not
 * in the dashboard. Afterwards the browser signs out and goes to the public page.
 */
export function DeleteAccountDialog(props: { email: string; trigger: ReactNode }) {
  const { email } = props
  const remove = useServerFn(deleteAccountFn)
  const loadPlan = useServerFn(getDeletionPlanFn)
  const queryClient = useQueryClient()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  // Read when the dialog opens, so it names the organizations as they are then.
  const plan = useQuery({ queryKey: ['account-deletion-plan'], queryFn: () => loadPlan(), enabled: open, staleTime: 0 })
  const matches = typed.trim().toLowerCase() === email.toLowerCase()
  const mutation = useMutation({
    mutationFn: () => remove({ data: { email: typed } }),
    onSuccess: async (result) => {
      if (!result.ok) return
      setOpen(false)
      const done = 'Your account was deleted.'
      if (result.unconfirmed.length > 0) {
        toast.warning(done, { description: <UnconfirmedAccess providers={result.unconfirmed} />, duration: 30_000 })
      } else {
        toast.success(done)
      }
      // The session is gone on the API; signing out clears its cookies here.
      await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(
        () => undefined,
      )
      queryClient.clear()
      await router.invalidate()
      await router.navigate({ to: '/' })
    },
  })
  const result = mutation.data
  const problem = mutation.isError
    ? 'Could not reach the dashboard server. Try again.'
    : result && !result.ok
      ? result.message
      : null
  const refused = plan.data?.refused ?? null

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!mutation.isPending) setOpen(next)
        if (!next) {
          mutation.reset()
          setTyped('')
        }
      }}
    >
      <AlertDialogTrigger asChild>{props.trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            if (matches && plan.data && !refused) mutation.mutate()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Delete your account?</AlertDialogTitle>
            {plan.isPending ? (
              <AlertDialogDescription className="flex items-center gap-2">
                <Spinner /> Looking at your organizations…
              </AlertDialogDescription>
            ) : plan.isError ? (
              <AlertDialogDescription>Could not reach the dashboard server. Close this and try again.</AlertDialogDescription>
            ) : refused ? (
              <AlertDialogDescription>{refused}</AlertDialogDescription>
            ) : (
              <AlertDialogDescription asChild>
                <div className="flex flex-col gap-2">
                  <p>
                    AppHQ deletes your account, <Private>{email}</Private>, and everything it stores about you: how you
                    sign in, your sessions and invitations to your address. This can’t be undone.
                  </p>
                  {plan.data.deletes.length > 0 && (
                    <p>
                      You are the only member of <Private>{listOf(plan.data.deletes)}</Private>, so{' '}
                      {plan.data.deletes.length === 1 ? 'it is' : 'they are'} deleted too, with everything in{' '}
                      {plan.data.deletes.length === 1 ? 'it' : 'them'}: all connected accounts and their credentials, all
                      stored numbers, posts and reviews, and the apps. Nothing on the platforms themselves is deleted;
                      AppHQ asks each one to take back its access.
                    </p>
                  )}
                  {plan.data.leaves.length > 0 && (
                    <p>
                      You leave <Private>{listOf(plan.data.leaves)}</Private>;{' '}
                      {plan.data.leaves.length === 1 ? 'it stays' : 'they stay'} as {plan.data.leaves.length === 1 ? 'it is' : 'they are'} for the other members.
                    </p>
                  )}
                </div>
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          {plan.data && !refused && (
            <Field data-invalid={problem !== null}>
              <FieldLabel htmlFor="delete-account-email">
                <span>
                  Type <Private className="font-semibold">{email}</Private> to confirm
                </span>
              </FieldLabel>
              <Input
                id="delete-account-email"
                type="email"
                autoComplete="off"
                value={typed}
                data-private=""
                onChange={(event) => setTyped(event.target.value)}
                aria-invalid={problem !== null}
              />
              {problem && <FieldError>{problem}</FieldError>}
            </Field>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation.isPending}>{refused ? 'Close' : 'Cancel'}</AlertDialogCancel>
            {plan.data && !refused && (
              <Button type="submit" variant="destructive" disabled={!matches || mutation.isPending}>
                {mutation.isPending && <Spinner />}
                {mutation.isPending ? 'Deleting…' : 'Delete account'}
              </Button>
            )}
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
