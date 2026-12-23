import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { canonicalJson, plainRequest, PROOF_NONCE_HEADER, PROOF_SIGNATURE_HEADER, proofAction, proofMessage, proofOf, proofPlan, proofRequest, sha256Hex } from '../../shared/proof.ts'
import { capRaised } from '../../shared/widening.ts'

/*
 * «Narrowing is free from anywhere; widening is hers to prove» (the security judge of 10 Nov 2026), from the apps'
 * side: what the iPhone signs with Face ID is, byte for byte, what the server verifies; a change is signed only on
 * the iPhone and only when it widens; and the screens that can widen something go through the one function that
 * signs (ajustes/acts.ts `signed` → api/client.ts). The Face ID sheet itself is the phone's: not here.
 */

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

test('the message the iPhone signs is the one the server verifies, byte for byte', async () => {
  // The same strings server/test/prueba-desde-el-iphone.test.ts pins.
  assert.equal(canonicalJson({ b: 1, a: [{ z: 'é', y: undefined, x: null }], c: { 10: 1, 9: 2 } }), '{"a":[{"x":null,"z":"é"}],"b":1,"c":{"10":1,"9":2}}')
  assert.equal(
    proofMessage('patch', '/api/agents/agt_1?x=1', 'n-1', { provider: 'openai', model: 'gpt', proof: { nonce: 'n-1', signature: 'zzz' } }),
    `faro:PATCH /api/agents/agt_1:v1\nn-1\n${sha('{"model":"gpt","provider":"openai"}')}`,
  )
  assert.equal(proofMessage('GET', '/api/export', 'n-2', undefined), 'faro:GET /api/export:v1\nn-2\n44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a')
  // The path is signed as the server reads it: the conversation it names, encoded as it travels, without the query.
  assert.equal(proofAction('post', `/api/computer/${encodeURIComponent('cnv_1/x y')}/take?_ft=secreto`), 'POST /api/computer/cnv_1%2Fx%20y/take')
  // The phone hashes with its own SHA-256 (the web view offers none without a secure context): it is SHA-256.
  for (const text of ['', 'a', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'ñ€😀'.repeat(41), JSON.stringify({ number: '4242 4242 4242 4242', cvc: '123' }), 'k'.repeat(100_000)]) {
    assert.equal(sha256Hex(text), sha(text), `${text.length} characters`)
  }

  // And the server's own check accepts what the client would send, and nothing else (server/src/api/proof.ts).
  const { requireProof } = await import('../../server/src/api/proof.ts')
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const who = { kind: 'device' as const, deviceId: 'dev_1', name: 'iPhone', publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }
  /** A nonce store like the server's table: fresh once. */
  const store = (...nonces: string[]) => {
    const live = new Set(nonces)
    return { get: (_sql: string, nonce: string) => (live.has(nonce) ? { nonce } : undefined), run: (_sql: string, nonce: string) => void live.delete(nonce), live } as any
  }
  const faceId = (message: string) => sign('sha256', Buffer.from(message), keys.privateKey).toString('base64')
  const cases: [string, string, unknown][] = [
    ['POST', '/api/vault/logins', { domain: 'correo.example', username: 'lupe', password: 'una-clave-larga' }],
    ['PUT', '/api/budget', { monthlyUsd: 30 }],
    ['PATCH', '/api/settings', { proactivity: 'auto' }],
    ['POST', '/api/computer/cnv_1/take', {}],
    ['DELETE', '/api/preferences/std_1', undefined],
    ['GET', '/api/export', undefined],
  ]
  for (const [method, path, body] of cases) {
    const sent = proofRequest(method, body, { nonce: 'n-1', signature: faceId(proofMessage(method, path, 'n-1', body)) })
    // What the server receives: the JSON body as it parses it (or none), and the headers.
    const received = { method, path, body: sent.body === undefined ? {} : JSON.parse(JSON.stringify(sent.body)), headers: sent.headers }
    const db = store('n-1')
    assert.doesNotThrow(() => requireProof(db, who, received), `${method} ${path}`)
    assert.equal(db.live.size, 0, 'the nonce is spent')
    assert.throws(() => requireProof(db, who, received), /confírmalo en un móvil vinculado/, 'and does not work twice')
    // Another route, another body: refused.
    assert.throws(() => requireProof(store('n-1'), who, { ...received, path: `${path}x` }), /confírmalo en un móvil vinculado/)
    assert.throws(() => requireProof(store('n-1'), who, { ...received, body: { ...received.body, extra: 1 } }), /confírmalo en un móvil vinculado/)
    // The Mac app is not asked.
    assert.doesNotThrow(() => requireProof(store(), { kind: 'desktop', strong: false }, { method, path, body }))
  }
  // Where the proof travels: in the body when there is one, in two headers when there is none; never in the URL.
  assert.deepEqual(proofRequest('PUT', { monthlyUsd: 30 }, { nonce: 'n', signature: 's' }), { body: { monthlyUsd: 30, proof: { nonce: 'n', signature: 's' } }, headers: {} })
  assert.deepEqual(proofRequest('DELETE', undefined, { nonce: 'n', signature: 's' }), { headers: { [PROOF_NONCE_HEADER]: 'n', [PROOF_SIGNATURE_HEADER]: 's' } })
  assert.deepEqual(proofOf({ proof: { nonce: 'n', signature: 's' } }), { nonce: 'n', signature: 's' })
})

test('signed(): only the iPhone signs, and only what widens; the plain request is the one that was always sent', () => {
  assert.equal(proofPlan('mobile', true), 'sign')
  assert.equal(proofPlan('mobile', false), 'plain')
  // The Mac has its admin token (and Touch ID where it always had it); a development tab has neither: the server decides.
  assert.equal(proofPlan('desktop', true), 'plain')
  assert.equal(proofPlan('web', true), 'plain')
  // Plain: the body as it was, a POST without one still sends `{}`, a GET or a DELETE sends none.
  assert.deepEqual(plainRequest('PUT', { monthlyUsd: 10 }), { body: { monthlyUsd: 10 }, headers: {} })
  assert.deepEqual(plainRequest('POST', undefined), { body: {}, headers: {} })
  assert.deepEqual(plainRequest('GET', undefined), { headers: {} })
  assert.deepEqual(plainRequest('DELETE', undefined), { headers: {} })
  assert.equal(JSON.stringify(plainRequest('POST', { paused: true }).body), JSON.stringify({ paused: true }))

  // What each screen asks before it signs (the same functions the server asks: shared/widening.ts).
  // Gasto: lowering the cap is free; raising or removing it is signed.
  assert.deepEqual([capRaised(20, 10), capRaised(null, 10), capRaised(20, 20), capRaised(20, 30), capRaised(20, null)], [false, false, false, true, true])
})

test('the screens that can widen something go through the one function that signs', () => {
  const client = read('../src/api/client.ts')
  const acts = read('../src/ajustes/acts.ts')
  // One implementation: plain unless the iPhone and widening; then a fresh nonce, Face ID over the shared message,
  // and the proof sent with the request. A cancelled Face ID is her sentence, not a raw error.
  // (A property like get/post, so a view that was handed the client's functions still signs.)
  assert.match(client, /signed = async <T = any>\(method: string, path: string, body: unknown, widens = true\): Promise<T> => \{/)
  assert.match(client, /if \(proofPlan\(platform, widens\) === 'plain'\) return plainRequest\(method, body\)/)
  assert.match(client, /this\.post<\{ nonce: string \}>\('\/api\/rules\/nonce'\)/)
  assert.match(client, /FaroSecure\.sign\(\{ message: proofMessage\(method, path, nonce, body\), lang \}\)/)
  // (The error names the base to pair again with: a Faro Server base, by the store's host.)
  assert.match(client, /catch \(e\) \{\n\s*throw biometricError\(e, this\.baseHost\?\.\(\)\)/)
  assert.match(read('../src/api/store.ts'), /c\.baseHost = \(\) => state\.host/)
  // …and so does it where Ajustes and a permission card sign by themselves (the store's host).
  assert.match(acts, /catch \(e\) \{\n\s*throw biometricError\(e, getState\(\)\.host\)/)
  assert.match(read('../src/api/approvals.ts'), /catch \(e\) \{\n\s*throw biometricError\(e, getState\(\)\.host\)/)
  assert.match(client, /return proofRequest\(method, body, \{ nonce, signature \}\)/)
  // `signed` and `signedBlob` (a file answer, never parsed) are the same proof sent two ways.
  assert.match(client, /const sent = await this\.proof\(method, path, body, widens\)\n\s*return this\.request<T>\(method, path, sent\.body, sent\.headers\)/)
  assert.match(client, /const sent = await this\.proof\(method, path, body, widens\)\n\s*return this\.request<Blob>\(method, path, sent\.body, sent\.headers, 'blob'\)/)
  // Nothing of a request is written anywhere on the way.
  assert.doesNotMatch(client, /console\.|localStorage|sessionStorage/)
  assert.match(acts, /export function signed<T = unknown>\(method: 'GET' \| 'POST' \| 'PUT' \| 'PATCH' \| 'DELETE', path: string, body: unknown, widens = true\): Promise<T> \{\n\s*return api\(\)\.signed<T>\(method, path, body, widens\)/)

  // Each caller, with what makes it a widening.
  const callers: [string, RegExp][] = [
    ['../src/ajustes/acts.ts', /signedBlob\('GET', '\/api\/export', undefined\)/],
    // On Android the app itself fetches it where she picks, with the same proof (api/keep-file.ts).
    ['../src/ajustes/acts.ts', /keepSignedNatively\(\(\) => api\(\)\.signedFileRequest\('\/api\/export'\), name, 'application\/json'\)/],
    ['../src/api/client.ts', /const sent = await this\.proof\('GET', path, undefined, true\)\n\s*return \{ url: await this\.url\(path\), headers: \{ authorization: `Bearer \$\{this\.conn\.token\}`, \.\.\.sent\.headers \} \}/],
    ['../src/ajustes/acts.ts', /signed<Provider>\('POST', `\/api\/providers\/\$\{id\}\/connect`, \{ apiKey \}\)/],
    ['../src/api/asks.ts', /api\(\)\.signed\('POST', ENDPOINTS\.answer\(id\), \{ \.\.\.c, vaultEditToken: renderedToken \}\)/],
    ['../src/ajustes/Cofre.tsx', /signed\('POST', '\/api\/vault\/cards', \{[^}]*\}\)/],
    ['../src/ajustes/Cofre.tsx', /signed\('POST', '\/api\/vault\/logins', \{[^}]*\}\)/],
    ['../src/ajustes/Modelo.tsx', /signed\('PUT', '\/api\/budget', \{ monthlyUsd: cap\.usd \}, capRaised\(b\.monthlyUsd, cap\.usd\)\)/],
    ['../src/ajustes/Modelo.tsx', /signed\('PUT', '\/api\/budget', c\.clear\)/],
  ]
  for (const [file, call] of callers) assert.match(read(file), call, `${file}: ${call.source.slice(0, 60)}`)
  // None of those routes is still called plainly from the new interface.
  const plain = /api\(\)\.(post|put|patch|del|get)(<[^>]*>)?\((['`])\/api\/(export|budget|vault\/(cards|logins))/
  for (const file of ['../src/ajustes/acts.ts', '../src/ajustes/Cofre.tsx', '../src/ajustes/Modelo.tsx', '../src/ajustes/Mac.tsx', '../src/views/Ajustes.tsx', '../src/ui/Notices.tsx', '../src/views/Quick.tsx']) {
    assert.doesNotMatch(read(file), plain, file)
  }
  // Her rule: Face ID is for money and for the Cofre, never for working with Faro. Using the Mac from the phone,
  // pausing and resuming, another model, more initiative and taking back one of her own instructions are plain requests.
  const live = read('../src/components/chat/live.ts')
  assert.match(live, /const takeMac = \(client: Pick<NativeClient, 'post'>, path: string\) => client\.post<ComputerStatus>\(`\$\{path\}\/take`\)/)
  assert.doesNotMatch(live, /signed/)
  const actsNow = read('../src/ajustes/acts.ts')
  assert.match(actsNow, /api\(\)\.post<\{ paused: boolean \}>\('\/api\/pause', \{ paused \}\)/)
  // A setting too, unless whoever calls says that this one lets Faro spend more.
  assert.match(actsNow, /export function saveSetting\(patch: Record<string, unknown>, widens = false\)/)
  assert.match(actsNow, /client\.signed<Record<string, unknown>>\('PATCH', '\/api\/settings', patch, widens\)/)
  assert.match(actsNow, /api\(\)\.patch<Agent>\(`\/api\/agents\/\$\{main\.id\}`, \{ provider, model \}\)/)
  assert.match(read('../src/views/Ajustes.tsx'), /api\(\)\.del\(`\/api\/preferences\/\$\{p\.id\}`\)/)
  // The secret fields stay out of React state.
  assert.doesNotMatch(read('../src/ajustes/Cofre.tsx'), /useState<[^>]*>\([^)]*\)[^\n]*(password|cvc|number)/i)
})

test('the phone says in its own words what is signed: the same list on both systems, with everything the page signs and nothing else', () => {
  const list = (file: string) => [...read(`../../mobile/${file}`).matchAll(/[({]"(faro-[^"]+|[A-Z]+ \/api\/[^"]+)", "([^"]+)", "([^"]+)"[)}]/g)].map((row) => row.slice(1))
  const said = list('plugins/faro-secure/ios/Sources/FaroSecureCore/SigningReason.swift')
  assert.deepEqual(list('android/app/src/main/java/com/faro/mobile/SigningReason.java'), said)

  const src = new URL('../src/', import.meta.url)
  const signed = new Set<string>()
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))) {
    const text = readFileSync(new URL(file, src), 'utf8')
    for (const [, method, path] of text.matchAll(/\bsigned(?:Blob)?(?:<\w+>)?\(\s*'([A-Z]+)',\s*([^,]+)/g)) {
      const named = /^ENDPOINTS\.(\w+)/.exec(path!)?.[1]
      const written = named ? new RegExp(`${named}: \\(id: string\\) => (.+),`).exec(text)![1]! : path!
      signed.add(`${method} ${written.replace(/\$\{.*?\}/g, '*').slice(1, -1)}`)
    }
    for (const [, path] of text.matchAll(/\bsignedFileRequest\('([^']+)'/g)) signed.add(`GET ${path}`)
    // (A permission card is said with what it approves, not from the list.)
    for (const [, act] of text.matchAll(/`(faro-[a-z-]+:v\d+:)/g)) if (act !== 'faro-approval:v2:') signed.add(act!)
  }
  assert.deepEqual([...signed].sort(), said.map(([what]) => what).sort())
})
