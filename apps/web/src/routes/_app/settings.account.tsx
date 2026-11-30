import { createFileRoute, redirect } from '@tanstack/react-router'
import { DeleteAccountDialog } from '@/components/DeleteAccountDialog'
import { Panel } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SettingsPage } from '@/components/SettingsPage'
import { Button } from '@/components/ui/button'
import { getAccountFn } from '@/fns/account'

/**
 * The visitor's own sign-in account. Only for an account: the dashboard password is nobody's,
 * so under it this page doesn't exist.
 */
export const Route = createFileRoute('/_app/settings/account')({
  beforeLoad: ({ context }) => {
    if (context.via !== 'account') throw redirect({ to: '/settings/members' })
  },
  loader: async () => {
    const { account } = await getAccountFn()
    return { email: account?.email ?? null, name: account?.name ?? '' }
  },
  head: () => ({ meta: [{ title: 'Account · AppHQ' }] }),
  component: AccountPage,
})

function AccountPage() {
  const { email, name } = Route.useLoaderData()
  return (
    <SettingsPage title="Account" description="Your own sign-in. Each member of an organization has their own.">
      <Panel title="Signed in as">
        <p className="break-words">
          {name && (
            <>
              <Private className="font-medium">{name}</Private>{' '}
            </>
          )}
          <Private className={name ? 'text-muted-foreground' : 'font-medium'}>{email ?? 'Unknown'}</Private>
        </p>
      </Panel>
      {email && (
        // The end of the page, set apart.
        <Panel
          title="Delete your account"
          description="Deletes your sign-in and everything AppHQ stores about you."
          className="mt-6 ring-destructive/30"
        >
          <DeleteAccountDialog email={email} trigger={<Button variant="destructive">Delete account…</Button>} />
        </Panel>
      )}
    </SettingsPage>
  )
}

