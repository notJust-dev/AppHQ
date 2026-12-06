import { and, eq } from 'drizzle-orm'
import { readAnalyticsState, type KnownRequests } from '../connectors/app-store/analytics.js'
import { AppStoreError, createAppStoreClient, type AppStoreClient } from '../connectors/app-store/client.js'
import {
  findAppStoreConnection,
  readAppStoreCredentials,
  trackedIosApps,
} from '../connectors/app-store/connector.js'
import { isPrivateKey } from '../connectors/app-store/token.js'
import { connections } from '../db/schema.js'
import type { Secrets } from '../lib/crypto.js'
import type { Scope } from '../organizations/scope.js'
import { ConnectInputError } from './errors.js'

export interface StartReportsResult {
  /** Tracked iOS apps whose reports are now on. */
  apps: number
  /** Report requests made now; the rest already existed. */
  started: number
}

/**
 * Asks Apple, with an Admin key used once, to start the analytics reports of every tracked iOS
 * app that lacks them: an ongoing request and a history snapshot. Only an Admin key may ask;
 * after that, the stored key (Sales and Reports) reads them. The Admin key is held in memory for
 * this call only: it is never stored, logged or sent anywhere but Apple. The request ids are
 * kept, so the stored key need not list an app's requests to find them.
 */
export async function startAppStoreReports(
  deps: Scope & { secrets: Secrets; fetch?: typeof fetch },
  input: { keyId: string; privateKey: string },
): Promise<StartReportsResult> {
  const keyId = input.keyId.trim()
  const privateKey = input.privateKey.trim()
  if (!isPrivateKey(privateKey)) {
    throw new ConnectInputError('The private key is not valid. Use the whole .p8 file, including the BEGIN and END lines.')
  }
  const connection = await findAppStoreConnection(deps)
  if (!connection?.accessTokenEnc) throw new ConnectInputError('Connect App Store Connect first.')

  // The same team as the stored key, so the same Issuer ID and vendor.
  const stored = readAppStoreCredentials(deps.secrets, connection.accessTokenEnc)
  const client = createAppStoreClient({ credentials: { ...stored, keyId, privateKey }, fetch: deps.fetch })

  const tracked = await trackedIosApps(deps, connection.id)
  if (tracked.length === 0) {
    throw new ConnectInputError('No iOS app is tracked yet. Add one on the Apps page first.')
  }

  const found: Record<string, KnownRequests> = {}
  let started = 0
  try {
    for (const app of tracked) {
      const result = await startFor(client, app.iosAppId)
      found[app.iosAppId] = result.known
      started += result.started
    }
  } catch (err) {
    if (err instanceof AppStoreError && err.status === 401) {
      throw new ConnectInputError(
        'Apple did not accept this key. Check the Key ID, and that the key belongs to the same team as the connected one.',
      )
    }
    if (err instanceof AppStoreError && err.status === 403) {
      throw new ConnectInputError('This key may not start analytics reports. Generate one with the Admin role.')
    }
    throw err
  }

  // Read again just before writing, so a sync that finished meanwhile is not undone.
  await deps.run(async (tx) => {
    const [current] = await tx
      .select({ details: connections.details })
      .from(connections)
      .where(and(eq(connections.organizationId, deps.organizationId), eq(connections.id, connection.id)))
    const state = readAnalyticsState(current?.details)
    state.requests = { ...state.requests, ...found }
    state.missing = state.missing.filter((appleId) => !(appleId in found))
    state.needsAdmin = state.missing.length > 0
    await tx
      .update(connections)
      .set({
        details: { ...((current?.details as Record<string, unknown> | null) ?? {}), analytics: state },
        updatedAt: new Date(),
      })
      .where(and(eq(connections.organizationId, deps.organizationId), eq(connections.id, connection.id)))
  })

  return { apps: tracked.length, started }
}

/** One app: makes the requests it lacks, and returns the ids of both. */
async function startFor(client: AppStoreClient, appleId: string): Promise<{ known: KnownRequests; started: number }> {
  const idsOf = async () => {
    const requests = await client.listReportRequests(appleId)
    return {
      ongoing: requests.find((request) => request.accessType === 'ONGOING' && !request.stopped)?.id,
      snapshot: requests.find((request) => request.accessType === 'ONE_TIME_SNAPSHOT')?.id,
    }
  }
  let known = await idsOf()
  let started = 0
  if (!known.ongoing) {
    await client.createReportRequest(appleId, 'ONGOING')
    started++
  }
  if (!known.snapshot) {
    await client.createReportRequest(appleId, 'ONE_TIME_SNAPSHOT')
    started++
  }
  if (started > 0) known = await idsOf()
  return {
    known: { ...(known.ongoing ? { ongoing: known.ongoing } : {}), ...(known.snapshot ? { snapshot: known.snapshot } : {}) },
    started,
  }
}
