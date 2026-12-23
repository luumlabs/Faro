import { endpointUrl, mobileOS, FaroWriting, FaroSecure, FaroTailscale, savePairing, storedDeviceToken, waitForPairingChanges, tailnetEndpoint, tokenHash, type Endpoint } from '../api/platform.ts'
import { pairingFor, pairRequest, tailnetStage, type PairingCode, type TailnetStage } from './code.ts'
import { tailnetErrorKey } from '../api/tailnet-error.ts'
import { t } from '../i18n/index.ts'

/*
 * Joining this phone to the computer Faro lives on, step by step:
 *   1. enter the private network and wait until it is on (signing in to Tailscale if that is missing);
 *   2. make this phone's new key, on hold: the one it may already have stays good until that computer accepts;
 *   3. trade the code for a token there (`POST /api/pair/complete`, with no Authorization);
 *   4. keep the link and the token, and take the new key for good.
 * What fails or is left half-way throws away the key on hold, and the link there was stays as it was.
 *
 * There are no sentences here: every stage and every failure has a name, and the screen (views/Pair.tsx) tells them.
 */

export type Stage = TailnetStage | 'key' | 'mac'

/**
 * Why it could not be: it was left (cancelled); the private network took too long (timeout) or did not start (network);
 * the code is the simulator's (simulator); the key could not be made (key); that computer is not reached (unreachable);
 * it does not take this code, spent or late (code), or says no for something else (refused), both with its sentence; or
 * this phone could not keep the link (save).
 */
export type PairFailure = 'cancelled' | 'timeout' | 'network' | 'simulator' | 'key' | 'unreachable' | 'code' | 'refused' | 'save'

export class PairError extends Error {
  kind: PairFailure
  /** La frase del servidor, cuando la dio. */
  said?: string
  constructor(kind: PairFailure, said?: string) {
    super(said ?? `pairing: ${kind}`)
    this.kind = kind
    this.said = said
  }
}

export interface PairHooks {
  /** El nombre de este iPhone, como lo verá en la Mac. */
  deviceName: string
  stage(stage: Stage, info?: { authURL?: string }): void
  /** Aborted when somebody leaves: what is under way stops there. */
  signal: AbortSignal
  /** Un código directo nombra un servidor: ella confirma cuál antes de mandarle nada. */
  confirmDirect(host: string): Promise<boolean>
}

const LOGIN_WAIT_MS = 10 * 60_000
/** That computer answers in an instant when it is there; past this it is not. */
const ANSWER_MS = 30_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The attempt that has a key on hold. The next one makes its own once that one is put away: there is a single place. */
let holding: Promise<unknown> = Promise.resolve()

export async function pairWithMac(code: PairingCode, hooks: PairHooks): Promise<void> {
  const { signal } = hooks
  const left = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new PairError('cancelled')), { once: true }))
  left.catch(() => undefined)
  /** What cannot be stopped is waited for only while somebody is there. */
  const here = <T>(work: Promise<T>) => Promise.race([work, left])

  await here(waitForPairingChanges())
  let endpoint: () => Promise<Endpoint>
  if (code.mode === 'tailscale') {
    hooks.stage('network')
    let authURL: string | undefined
    const tell = (s: { state?: string; authURL?: string }) => {
      if (s.authURL) authURL = s.authURL
      hooks.stage(tailnetStage(s.state, authURL), { authURL })
    }
    const sub = await FaroTailscale.addListener('status', tell).catch(() => undefined)
    try {
      let status: { state: string; authURL?: string }
      try {
        status = await here(FaroTailscale.start())
      } catch (e) {
        throw e instanceof PairError ? e : new PairError('network')
      }
      const deadline = Date.now() + LOGIN_WAIT_MS
      while (status.state !== 'running') {
        if (Date.now() > deadline) throw new PairError('timeout')
        if (status.state === 'error') throw new PairError('network')
        tell(status)
        await here(sleep(1500))
        status = await here(FaroTailscale.status().catch(() => status))
      }
    } finally {
      void sub?.remove()
    }
    endpoint = () => tailnetEndpoint(code.host, code.port)
  } else {
    // Un código directo es el del simulador: apunta al 127.0.0.1 de la Mac, que en un iPhone de verdad es el propio
    // teléfono (cualquier app podría contestar ahí).
    const { simulator } = await FaroSecure.deviceName().catch(() => ({ simulator: false }))
    if (!simulator) throw new PairError('simulator')
    if (!(await here(hooks.confirmDirect(code.host)))) throw new PairError('cancelled')
    endpoint = async () => ({ baseUrl: code.origin })
  }

  hooks.stage('key')
  await here(holding)
  const redeeming = redeem(code, hooks, () => here(endpoint()))
  holding = redeeming.catch(() => undefined)
  await redeeming
}

/** Steps 2 to 4, with the new key on hold until its token is kept. */
async function redeem(code: PairingCode, { signal, stage, deviceName }: PairHooks, endpoint: () => Promise<Endpoint>): Promise<void> {
  // El token que este iPhone tenía (un enlace que se reemplaza): la Mac lo retira cuando el nuevo ya está en uso.
  const previous = await storedDeviceToken()
  const previousTokenHash = previous ? await tokenHash(previous) : undefined
  let key: { publicKey: string; secureEnclave: boolean }
  try {
    key = await FaroSecure.createKey({ pending: true })
  } catch {
    throw new PairError('key')
  }
  try {
    if (signal.aborted) throw new PairError('cancelled')
    stage('mac')
    let status: number
    let body: { token?: unknown; error?: unknown; code?: unknown; calendarStoreId?: unknown }
    try {
      const store = mobileOS() === 'ios' && (await FaroWriting.status()).store
      const res = await fetch(endpointUrl(await endpoint(), store ? '/api/pair/store' : '/api/pair/complete'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(pairRequest(code, { name: deviceName, platform: mobileOS(), publicKey: key.publicKey, secureEnclave: key.secureEnclave, previousTokenHash })),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]),
      })
      status = res.status
      body = await res.json().catch((e) => {
        // What is not JSON says nothing; an answer cut half-way is no answer.
        if (e instanceof SyntaxError) return {}
        throw e
      })
    } catch {
      throw new PairError(signal.aborted ? 'cancelled' : 'unreachable')
    }
    if (status === 404) throw new PairError('code', t('bienvenida.actualizarBase'))
    const refusal = tailnetErrorKey(body.code)
    if (typeof body.token !== 'string') throw new PairError(status === 401 ? 'code' : 'refused', refusal ? t(refusal) : typeof body.error === 'string' ? body.error : undefined)
    try {
      await savePairing(pairingFor(code, { publicKey: key.publicKey, calendarStoreId: body.calendarStoreId }), body.token)
    } catch {
      throw new PairError('save')
    }
  } catch (e) {
    await FaroSecure.discardKey().catch(() => undefined)
    throw e
  }
  // Si esto falla, el siguiente arranque lo termina (resolveConnection: el enlace nombra su llave).
  await FaroSecure.commitKey({ publicKey: key.publicKey }).catch(() => undefined)
}
