import { and, eq, ne } from 'drizzle-orm'
import { AppStoreError, createAppStoreClient, type AppStoreClient } from '../connectors/app-store/client.js'
import { APP_STORE } from '../connectors/app-store/connector.js'
import { developerOf } from '../connectors/app-store/sales-report.js'
import { saveAppStoreApps } from '../connectors/app-store/link-apps.js'
import { isPrivateKey, type AppStoreCredentials } from '../connectors/app-store/token.js'
import { connections } from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import type { Scope } from '../organizations/scope.js'
import { addDays, todayUtc } from '../lib/dates.js'
import { accessWorks } from '../connectors/access.js'
import { ConnectInputError } from './errors.js'

export { ConnectInputError }

export interface AppStoreConnectResult {
  /** Apps in the App Store account. */
  apps: number
  /** How many of the account's apps already belong to an app; the rest wait on the Apps page. */
  linked: number
  /** Whether the key may read customer reviews (the Customer Support role); null with no app to try. */
  reviews: boolean | null
}

/**
 * Connects the App Store Connect account: checks the key, the vendor number and whether it may
 * read reviews against Apple,
 * stores the key encrypted, and saves the account's apps for the person to pick from. Analytics
 * reports are asked for later, by the sync, for the apps that are tracked.
 */
export async function connectAppStore(
  deps: Scope & { secrets: Secrets; fetch?: typeof fetch },
  input: AppStoreCredentials,
): Promise<AppStoreConnectResult> {
  const credentials: AppStoreCredentials = {
    issuerId: input.issuerId.trim(),
    keyId: input.keyId.trim(),
    vendorNumber: input.vendorNumber.trim(),
    privateKey: input.privateKey.trim(),
  }
  if (!isPrivateKey(credentials.privateKey)) {
    throw new ConnectInputError(
      'The private key is not valid. Paste the whole .p8 file, including the BEGIN and END lines.',
    )
  }

  // Encrypt first: if the key cannot be stored, fail before sending anything anywhere.
  const encrypted = deps.secrets.encrypt(JSON.stringify(credentials))
  const client = createAppStoreClient({ credentials, fetch: deps.fetch })

  // Listing apps proves the key. Asking for a report proves the vendor number and the role;
  // "no report for that day" is a fine answer.
  const storeApps = await client.listApps()
  const report = await client.getDailySalesReport(addDays(todayUtc(), -2))
  // The seller name, when that day had sales; otherwise the first sync with a report finds it.
  const developer = report ? developerOf(report) : null
  // Reviews need another role (Customer Support); a key without it is said so now, not after a sync.
  const reviews = storeApps[0] ? await mayReadReviews(client, storeApps[0].appleId) : null

  const connection = {
    // The seller name; the vendor number is the connection's external id.
    displayName: developer,
    accessTokenEnc: encrypted,
    status: 'ok',
    // Connected again: any loss of access is over.
    ...accessWorks,
    // A new key starts over: whether it may ask for analytics reports is found out again.
    details: reviews === null ? null : { reviews: { access: reviews ? 'ok' : 'forbidden', checkedAt: new Date().toISOString() } },
    updatedAt: new Date(),
  }
  // Apple has answered; the database work is one unit of its own.
  const saved = await deps.run(async (tx) => {
    // One App Store account per organization: a different vendor replaces the previous one.
    await tx
      .delete(connections)
      .where(and(eq(connections.organizationId, deps.organizationId), eq(connections.provider, APP_STORE), ne(connections.externalAccountId, credentials.vendorNumber)))
    const [row] = await tx
      .insert(connections)
      .values({ organizationId: deps.organizationId, provider: APP_STORE, externalAccountId: credentials.vendorNumber, ...connection })
      .onConflictDoUpdate({
        target: [connections.organizationId, connections.provider, connections.externalAccountId],
        // Connected again on a day without sales: keep the seller name an earlier report gave.
        set: developer ? connection : { ...connection, displayName: undefined },
      })
      .returning({ id: connections.id })
    return row
  })
  if (!saved) throw new Error('could not save the App Store connection')

  const { linked } = await saveAppStoreApps(deps, saved.id, storeApps)

  return { apps: storeApps.length, linked, reviews }
}

/** Whether the key may read an app's customer reviews; only a refusal says no. */
async function mayReadReviews(client: AppStoreClient, appleId: string): Promise<boolean> {
  try {
    // Since now: one page is enough to learn whether Apple answers.
    await client.listReviews(appleId, new Date())
    return true
  } catch (err) {
    if (err instanceof AppStoreError && err.status === 403) return false
    throw err
  }
}
