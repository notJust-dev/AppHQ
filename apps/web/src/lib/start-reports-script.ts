/**
 * A small Node script that starts Apple's analytics reports (store page views and impressions)
 * for the given apps with an Admin key, for people who would rather not give AppHQ that key even
 * once. It runs on their own machine, needs Node 18 or later and nothing installed, and talks only
 * to Apple. The apps' Apple IDs are filled in; the key file and the Issuer ID are arguments.
 */
export function startReportsScript(apps: { appleId: string; name: string }[]): string {
  const list = apps.map((app) => `  { appleId: ${JSON.stringify(app.appleId)}, name: ${JSON.stringify(app.name)} },`).join('\n')
  return `// Starts App Store analytics reports (store page views and impressions) for your apps,
// so AppHQ can read them with a Sales and Reports key. Made by AppHQ.
//
// Needs Node 18 or later. Run it with an Admin team key from App Store Connect
// (Users and Access > Integrations > App Store Connect API > Team Keys):
//
//   node start-app-store-reports.mjs <path to AuthKey_XXXXXXXXXX.p8> <Issuer ID>
//
// The Key ID is read from the file name; add it as a third argument if you renamed the file.
// The key never leaves this computer: it only signs the requests sent to Apple. When the
// reports are started, you can revoke the Admin key in App Store Connect.

import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const APPS = [
${list}
]

const [keyPath, issuerId, keyIdArgument] = process.argv.slice(2)
const keyId = keyIdArgument ?? basename(keyPath ?? '').match(/^AuthKey_([A-Z0-9]+)\\.p8$/)?.[1]
if (!keyPath || !issuerId || !keyId) {
  console.error('Usage: node start-app-store-reports.mjs <AuthKey_XXXXXXXXXX.p8> <Issuer ID> [Key ID]')
  process.exit(1)
}
const key = createPrivateKey(readFileSync(keyPath, 'utf8'))
const API = process.env.APP_STORE_CONNECT_API_URL ?? 'https://api.appstoreconnect.apple.com'

function token() {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const input = part({ alg: 'ES256', kid: keyId, typ: 'JWT' }) + '.' + part({ iss: issuerId, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })
  const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
  return input + '.' + signature.toString('base64url')
}

async function start(app, accessType) {
  const response = await fetch(API + '/v1/analyticsReportRequests', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token(), 'content-type': 'application/json' },
    body: JSON.stringify({
      data: {
        type: 'analyticsReportRequests',
        attributes: { accessType },
        relationships: { app: { data: { type: 'apps', id: app.appleId } } },
      },
    }),
  })
  if (response.ok) return 'started'
  // Apple answers 409 when the request already exists.
  if (response.status === 409) return 'already on'
  if (response.status === 401) throw new Error('Apple did not accept the key. Check the Key ID and the Issuer ID.')
  if (response.status === 403) throw new Error('This key may not start reports. It needs the Admin role.')
  throw new Error('Apple answered ' + response.status + ': ' + (await response.text()))
}

let failed = false
for (const app of APPS) {
  try {
    const daily = await start(app, 'ONGOING')
    const history = await start(app, 'ONE_TIME_SNAPSHOT')
    console.log(app.name + ': daily reports ' + daily + ', history ' + history + '.')
  } catch (error) {
    failed = true
    console.error(app.name + ': ' + error.message)
    if (/Admin role|did not accept/.test(error.message)) break
  }
}
if (failed) process.exit(1)
console.log('Done. AppHQ finds the reports on its next sync; Apple makes the first ones within a day or two.')
`
}
