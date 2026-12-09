import { useMutation, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useServerFn } from '@tanstack/react-start'
import { CircleCheck, Download, ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { Private } from '@/components/Private'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { KeyFileField, checkP8, keyIdFromFileName } from '@/components/integrations/KeyFileField'
import { ChooseApps } from '@/components/integrations/ChooseApps'
import {
  AccountList,
  Found,
  Section,
  SourcePage,
  Steps,
  emptyFamily,
  useWatch,
} from '@/components/integrations/shared'
import { connectAppStoreFn, startAppStoreReportsFn } from '@/fns/settings'
import { startReportsScript } from '@/lib/start-reports-script'
import { accountsQuery } from '@/lib/queries'

export const Route = createFileRoute('/_app/settings/integrations/app-store')({
  loader: ({ context }) => context.queryClient.ensureQueryData(accountsQuery()),
  component: AppStorePage,
})

function AppStorePage() {
  const watch = useWatch()
  const { data: families } = useSuspenseQuery({ ...accountsQuery(), refetchInterval: watch.refetchInterval })
  const family = families.find((entry) => entry.family === 'app_store') ?? emptyFamily('app_store')
  const account = family.accounts[0]
  const [replacing, setReplacing] = useState(false)
  const [outcome, setOutcome] = useState<ConnectOutcome | null>(null)
  // Right after connecting: pick the apps to track from what the key found.
  const [choosing, setChoosing] = useState(false)

  return (
    <SourcePage family="app_store" title="App Store Connect">
      {family.accounts.length > 0 && (
        <Section title="Account" flush>
          <AccountList accounts={family.accounts} />
          <Found family={family} />
        </Section>
      )}

      {outcome && (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertDescription>
            <Connected result={outcome} />
          </AlertDescription>
        </Alert>
      )}

      {account && account.reportsMissing.length > 0 && (
        <PageViews apps={account.reportsMissing} onStarted={watch.dataChanged} />
      )}

      {account && !replacing ? (
        <div>
          <Button variant="outline" onClick={() => setReplacing(true)}>Use a different key</Button>
        </div>
      ) : (
        <Section title={account ? 'Use a different key' : 'Connect'}>
          <Steps>
            <li>
              In App Store Connect, open{' '}
              <a
                href="https://appstoreconnect.apple.com/access/integrations/api"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
              >
                Users and Access › Integrations › App Store Connect API
                <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>
              , then the Team Keys tab.
            </li>
            <li>
              Generate a key with these two roles:
              <ul className="mt-2 mb-1 list-disc space-y-1 pl-5 marker:text-faint">
                <li>
                  <strong className="font-medium text-foreground">Sales and Reports</strong>, for downloads and
                  store page views
                </li>
                <li>
                  <strong className="font-medium text-foreground">Customer Support</strong>, to read and answer reviews
                </li>
              </ul>
            </li>
            <li>Download the key file.</li>
            <li>Copy the Issuer ID shown above the list of keys.</li>
            <li>
              Your vendor number is in{' '}
              <a
                href="https://appstoreconnect.apple.com/itc/payments_and_financial_reports"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
              >
                Payments and Financial Reports
                <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>
              , next to your name.
            </li>
            <li>
              Connect below, then add the apps you want to track on the Apps page. Nothing is added
              on its own.
            </li>
          </Steps>
          <ConnectForm
            onConnected={(result) => {
              setOutcome(result)
              setReplacing(false)
              watch.dataChanged()
              if (result.apps > 0) setChoosing(true)
            }}
          />
          {account && (
            <div className="mt-4">
              <Button variant="outline" onClick={() => setReplacing(false)}>Keep the current key</Button>
            </div>
          )}
        </Section>
      )}
      <ChooseApps kind="ios_app" open={choosing} onOpenChange={setChoosing} />
    </SourcePage>
  )
}

type ConnectOutcome = {
  apps: number
  linked: number
  reviews: boolean | null
}

function ConnectForm({ onConnected }: { onConnected: (result: ConnectOutcome) => void }) {
  const connect = useServerFn(connectAppStoreFn)
  const empty = { issuerId: '', keyId: '', vendorNumber: '', privateKey: '' }
  const [fields, setFields] = useState(empty)
  const set = (name: keyof typeof empty) => (event: { target: { value: string } }) =>
    setFields((current) => ({ ...current, [name]: event.target.value }))

  const mutation = useMutation({
    mutationFn: () => connect({ data: fields }),
    onSuccess: (result) => {
      if (!result.ok) return
      setFields(empty)
      onConnected(result)
    },
  })
  const result = mutation.data
  const keyReady = fields.privateKey !== '' && checkP8(fields.privateKey) === null

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (keyReady) mutation.mutate()
      }}
    >
      <KeyFileField
        label="Key file"
        accept=".p8"
        fileHint="AuthKey_….p8"
        pastePlaceholder="Paste the contents of the .p8 file, including the BEGIN and END lines"
        value={fields.privateKey}
        check={checkP8}
        onChange={(text, fileName) =>
          setFields((current) => ({
            ...current,
            privateKey: text,
            // Apple names the file after the key, so the Key ID comes with it.
            keyId: keyIdFromFileName(fileName) ?? current.keyId,
          }))
        }
      />
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="app-store-keyId">Key ID</FieldLabel>
          <Input
            id="app-store-keyId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            required
            minLength={4}
            value={fields.keyId}
            onChange={set('keyId')}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="app-store-issuerId">Issuer ID</FieldLabel>
          <Input
            id="app-store-issuerId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            required
            minLength={8}
            value={fields.issuerId}
            onChange={set('issuerId')}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="app-store-vendorNumber">Vendor number</FieldLabel>
          <Input
            id="app-store-vendorNumber"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            required
            pattern="[0-9]{4,15}"
            title="Digits only. It is shown in Payments and Financial Reports."
            value={fields.vendorNumber}
            data-private=""
            onChange={set('vendorNumber')}
          />
        </Field>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Stored encrypted on the API. The key is not shown again and never reaches the browser after
        this.
      </p>
      <div className="mt-4">
        <Button type="submit" disabled={mutation.isPending || !keyReady}>
          {mutation.isPending && <Spinner />}
          {mutation.isPending ? 'Connecting…' : 'Connect App Store Connect'}
        </Button>
      </div>
      <div role="status" className="mt-3 text-sm text-destructive empty:hidden">
        {mutation.isError && 'Could not reach the dashboard server. Try again.'}
        {result && !result.ok && result.message}
      </div>
    </form>
  )
}

function Connected(props: { result: ConnectOutcome }) {
  const { apps, linked } = props.result
  const waiting = apps - linked
  return (
    <>
      <p>
        Connected. {apps} {apps === 1 ? 'app' : 'apps'} found
        {linked > 0 && `, ${linked} already part of an app`}.{' '}
        {waiting > 0 && (
          <>
            Add the ones you want to track on the{' '}
            <Link to="/settings/apps/new" className="font-medium underline underline-offset-4">
              Add app page
            </Link>
            ; a year of downloads is fetched for each one you add.
          </>
        )}
      </p>
      {props.result.reviews === false && (
        <p className="mt-2">
          This key may not read customer reviews, so they will not sync. To get them, generate a key
          that also has the Customer Support role and use it instead.
        </p>
      )}
    </>
  )
}

/**
 * Store page views and impressions for the apps whose analytics reports are not started: Apple
 * lets only an Admin key start them. Either AppHQ uses an Admin key once and keeps nothing, or
 * the person runs a script with it on their own computer.
 */
function PageViews({ apps, onStarted }: { apps: { appleId: string; name: string }[]; onStarted: () => void }) {
  const names = apps.map((app) => app.name)
  return (
    <Section
      title="Turn on store page views"
      intro={
        <>
          Apple makes page view and impression reports only after an Admin key asks for them, once
          per app. From then on, the connected key reads them every day, back to January 2024. Off
          for: <Private>{names.join(', ')}</Private>.
        </>
      }
    >
      <div className="grid gap-8">
        <div>
          <h3 className="font-medium">Use an Admin key once</h3>
          <p className="mt-1 mb-4 max-w-prose text-sm text-muted-foreground">
            Generate a team key with the Admin role and add it here. AppHQ uses it for this one
            request and does not store it. Revoke it in App Store Connect afterwards.
          </p>
          <AdminKeyForm onStarted={onStarted} />
        </div>
        <div className="border-t pt-6">
          <h3 className="font-medium">Or run it yourself</h3>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">
            A small script does the same from your computer, so the Admin key never leaves it. It
            needs Node 18 or later and nothing else. Run it with the key file and your Issuer ID:
          </p>
          <pre className="mt-3 overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            node start-app-store-reports.mjs AuthKey_XXXXXXXXXX.p8 &lt;Issuer ID&gt;
          </pre>
          <p className="mt-3 max-w-prose text-sm text-muted-foreground">
            AppHQ finds the reports on its next sync. Revoke the Admin key afterwards.
          </p>
          <div className="mt-4">
            <Button variant="outline" onClick={() => downloadScript(apps)}>
              <Download aria-hidden="true" />
              Download the script
            </Button>
          </div>
        </div>
      </div>
    </Section>
  )
}

/** Saves the script, with these apps filled in, from the browser: nothing is asked of the server. */
function downloadScript(apps: { appleId: string; name: string }[]) {
  const url = URL.createObjectURL(new Blob([startReportsScript(apps)], { type: 'text/javascript' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'start-app-store-reports.mjs'
  link.click()
  URL.revokeObjectURL(url)
}

function AdminKeyForm({ onStarted }: { onStarted: () => void }) {
  const start = useServerFn(startAppStoreReportsFn)
  const empty = { keyId: '', privateKey: '' }
  const [fields, setFields] = useState(empty)
  const mutation = useMutation({
    mutationFn: () => start({ data: fields }),
    onSuccess: (result) => {
      // The key leaves the page as soon as it has been used, whatever the answer.
      setFields(empty)
      if (result.ok) onStarted()
    },
  })
  const result = mutation.data
  const keyReady = fields.privateKey !== '' && checkP8(fields.privateKey) === null

  if (result?.ok) {
    return (
      <Alert role="status">
        <CircleCheck aria-hidden="true" />
        <AlertDescription>
          Started for {result.apps} {result.apps === 1 ? 'app' : 'apps'}. Apple makes the first
          reports within a day or two, and AppHQ reads them on its next sync. You can revoke the
          Admin key in App Store Connect now.
        </AlertDescription>
      </Alert>
    )
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (keyReady) mutation.mutate()
      }}
    >
      <KeyFileField
        label="Admin key file"
        accept=".p8"
        fileHint="AuthKey_….p8"
        pastePlaceholder="Paste the contents of the .p8 file, including the BEGIN and END lines"
        value={fields.privateKey}
        check={checkP8}
        onChange={(text, fileName) =>
          setFields((current) => ({
            privateKey: text,
            keyId: keyIdFromFileName(fileName) ?? current.keyId,
          }))
        }
      />
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="app-store-admin-keyId">Key ID</FieldLabel>
          <Input
            id="app-store-admin-keyId"
            type="text"
            autoComplete="off"
            spellCheck={false}
            required
            minLength={4}
            value={fields.keyId}
            onChange={(event) => setFields((current) => ({ ...current, keyId: event.target.value }))}
          />
        </Field>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Used once for this request, then dropped. It is not stored, logged or shown again.
      </p>
      <div className="mt-4">
        <Button type="submit" disabled={mutation.isPending || !keyReady}>
          {mutation.isPending && <Spinner />}
          {mutation.isPending ? 'Starting…' : 'Start the reports'}
        </Button>
      </div>
      <div role="status" className="mt-3 text-sm text-destructive empty:hidden">
        {mutation.isError && 'Could not reach the dashboard server. Try again.'}
        {result && !result.ok && result.message}
      </div>
    </form>
  )
}
