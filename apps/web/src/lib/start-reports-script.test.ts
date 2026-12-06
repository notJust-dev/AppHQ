import { execFile } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startReportsScript } from './start-reports-script'

/** Runs the script with Node, against a stand-in for Apple that answers `status` to every request. */
describe('the script that starts App Store reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'start-reports-'))
  const keyPath = join(dir, 'AuthKey_TESTKEY123.p8')
  const scriptPath = join(dir, 'start-app-store-reports.mjs')
  const seen: { auth: string; body: { data: { attributes: { accessType: string }; relationships: { app: { data: { id: string } } } } } }[] = []
  let status = 201
  let server: Server

  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
    writeFileSync(
      scriptPath,
      startReportsScript([
        { appleId: '100000001', name: 'Test App One' },
        { appleId: '100000002', name: "Test App \"Two\"" },
      ]),
    )
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        seen.push({ auth: request.headers.authorization ?? '', body: JSON.parse(body) })
        response.writeHead(status).end('{}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  })
  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const runScript = (...args: string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const { port } = server.address() as AddressInfo
      execFile(
        process.execPath,
        [scriptPath, ...args],
        { env: { ...process.env, APP_STORE_CONNECT_API_URL: `http://127.0.0.1:${port}` } },
        (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
      )
    })

  it('asks for the daily reports and the history of every app, signed with the key', async () => {
    seen.length = 0
    const result = await runScript(keyPath, 'test-issuer')
    expect(result.code).toBe(0)
    expect(seen.map((request) => [request.body.data.relationships.app.data.id, request.body.data.attributes.accessType])).toEqual([
      ['100000001', 'ONGOING'],
      ['100000001', 'ONE_TIME_SNAPSHOT'],
      ['100000002', 'ONGOING'],
      ['100000002', 'ONE_TIME_SNAPSHOT'],
    ])
    const [header, payload] = seen[0]!.auth.replace('Bearer ', '').split('.')
    expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toMatchObject({ alg: 'ES256', kid: 'TESTKEY123' })
    expect(JSON.parse(Buffer.from(payload!, 'base64url').toString())).toMatchObject({ iss: 'test-issuer', aud: 'appstoreconnect-v1' })
    expect(result.stdout).toContain('Test App "Two": daily reports started, history started.')
  })

  it('takes reports that are already on as done', async () => {
    status = 409
    const result = await runScript(keyPath, 'test-issuer')
    status = 201
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('Test App One: daily reports already on, history already on.')
  })

  it('stops at the first app when the key is not an Admin key', async () => {
    seen.length = 0
    status = 403
    const result = await runScript(keyPath, 'test-issuer')
    status = 201
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('It needs the Admin role.')
    expect(seen).toHaveLength(1)
  })

  it('explains how to run it when an argument is missing', async () => {
    const result = await runScript(keyPath)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Usage:')
  })
})
