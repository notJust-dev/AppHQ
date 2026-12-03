import { createFileRoute } from '@tanstack/react-router'
import { DeleteAccountDialog } from '@/components/DeleteAccountDialog'
import { Panel } from '@/components/Panel'
import { Private } from '@/components/Private'
import { SettingsPage } from '@/components/SettingsPage'
import { SignOutButton } from '@/components/SignOutButton'
import { Button } from '@/components/ui/button'
import { getAccountFn } from '@/fns/account'

/**
 * How the visitor signed in, and signing out. With an account, also deleting it. The dashboard
 * password is nobody's account, so under it the page only says so and signs out.
 */
export const Route = createFileRoute('/_app/settings/account')({
  loader: async ({ context }) => {
    if (context.via !== 'account') return { via: context.via, email: null, name: '' }
    const { account } = await getAccountFn()
    return { via: context.via, email: account?.email ?? null, name: account?.name ?? '' }
  },
  head: () => ({ meta: [{ title: 'Account · AppHQ' }] }),
  component: AccountPage,
})

function AccountPage() {
  const { via, email, name } = Route.useLoaderData()
  if (via !== 'account') {
    return (
      <SettingsPage title="Account" description="How you signed in to this dashboard.">
        <Panel title="Dashboard password" description="The password is shared, not anyone’s own account.">
          <SignOutButton />
        </Panel>
      </SettingsPage>
    )
  }
  return (
    <SettingsPage title="Account" description="Your own sign-in. Each member of an organization has their own.">
      <Panel title="Signed in as">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 break-words">
            {name && (
              <>
                <Private className="font-medium">{name}</Private>{' '}
              </>
            )}
            <Private className={name ? 'text-muted-foreground' : 'font-medium'}>{email ?? 'Unknown'}</Private>
          </p>
          <SignOutButton />
        </div>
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
