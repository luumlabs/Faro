import { useEffect, useState } from 'react'
import { useReturn } from '../api/front.ts'
import { forgetPairing, mobileOS, openExternal, platform, savedPairing } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { checkLockScreenNow, lockScreenHealth } from '../api/notices/iphone.ts'
import { useCopy } from '../chat/copy.ts'
import { t } from '../i18n/index.ts'
import { encodePairingCode, macPairingPayload, pairingHost, pairingMode } from '../pairing/code.ts'
import { qrPath } from '../pairing/qr.ts'
import { useLoad } from './acts.ts'
import { useAct } from './doing.ts'
import { baseLoginUrl, deviceNoticeNote, deviceSeen, expiryWords, noticeHealthLine, offerApplePushKey, pushKeyLine, tailnetHasSession, tailnetWords, type Device, type NoticeHealth, type PushDevice, type PushKey, type Tailnet } from './logic.ts'
import { Fail, Faint, Go, Line, Remove, Retry, SureWords, useSure, Word } from './parts.tsx'
import { Field, PrivateForm, UNKEPT } from './PrivateForm.tsx'

/*
 * «Dispositivos móviles», where Faro runs: which devices are paired, how the private network they come by is (and how
 * to close its session on this computer), and the code to pair another. And, on the device, the other way round:
 * which Mac it is paired with, and how to stop being so.
 */

/**
 * How the private network is: on the Mac its app says it, live; on Linux, the server. A development tab has the last
 * the server sent.
 */
export function useTailnet(): Tailnet | null {
  const fromServer = useStore((s) => s.network as Tailnet | null)
  const linux = useLoad<Tailnet | null>(platform === 'linux' ? '/api/system/network' : null, ['network.updated'])
  const [live, setLive] = useState<Tailnet | null>(null)
  useEffect(() => {
    const bridge = window.faroDesktop
    if (!bridge?.tailnet) return
    let alive = true
    void bridge
      .tailnet()
      .then((s: Tailnet) => alive && setLive(s))
      .catch(() => undefined)
    const off = bridge.onTailnet?.((s: Tailnet) => alive && setLive(s))
    return () => {
      alive = false
      off?.()
    }
  }, [])
  return platform === 'linux' && linux.data !== undefined ? linux.data : live ?? fromServer
}

function networkLogin(net: Tailnet | null) {
  const bridge = window.faroDesktop
  if (bridge?.tailnetLogin) return () => bridge.tailnetLogin!()
  const url = platform === 'linux' && baseLoginUrl(net)
  if (url) return async () => { openExternal(url) }
}

export function Devices({ onPair }: { onPair: () => void }) {
  const { data, failed, reload } = useLoad<Device[]>('/api/devices', ['devices.updated'])
  const net = useTailnet()
  const host = useStore((s) => s.host)
  const words = tailnetWords(net, host)
  const signIn = networkLogin(net)
  /** Closing the private network's session leaves the iPhone with no way to the Mac: it asks first, and says so. */
  const closing = useSure()
  const bridge = window.faroDesktop
  const devices = (data ?? []).filter((d) => !d.revoked)
  // What the Mac knows of each phone's lock-screen notices: Apple's rejection of a token shows next to the phone.
  const pushed = useLoad<{ apns?: PushKey; devices?: PushDevice[] }>('/api/push/status', ['devices.updated'])
  return (
    <>
      {devices.map((d) => (
        <Line key={d.id} label={d.name} detail={[deviceSeen(d), deviceNoticeNote(pushed.data?.devices?.find((p) => p.id === d.id))].filter(Boolean).join(' · ')}>
          <Remove onRemove={() => api().del(`/api/devices/${d.id}`).finally(reload)} />
        </Line>
      ))}
      {!data && failed ? <Retry onRetry={reload}>{failed}</Retry> : null}
      <Line label={<span className="aj-quiet">{words.line}</span>} detail={closing.asking ? t('ajustes.redCerrarQue') : undefined}>
        {words.login && signIn ? (
          <Word onClick={signIn}>{t('ajustes.iniciarSesion')}</Word>
        ) : tailnetHasSession(net) && bridge?.tailnetLogout ? (
          <SureWords sure={closing} label={t('ajustes.redCerrar')} yes={t('ajustes.siCerrar')} onYes={() => bridge.tailnetLogout!()} />
        ) : null}
      </Line>
      <Go label={t('ajustes.conectarIphone')} onClick={onPair} />
      {pushed.data && offerApplePushKey(devices, pushed.data.apns) && <PushKeyLine apns={pushed.data.apns} reload={pushed.reload} />}
    </>
  )
}

/**
 * Notices with the iPhone closed: the key for notices of her Apple developer account (a .p8 file, with its Team ID and
 * its Key ID). Offered where Faro runs, with an iPhone or iPad paired (or a key already kept). The key is a secret: it
 * goes in the private form (PrivateForm.tsx).
 */
function PushKeyLine({ apns, reload }: { apns?: PushKey; reload: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const line = pushKeyLine(apns)
  return (
    <>
      <Line label={t('ajustes.pushTitulo')} detail={line.words}>
        {!open && <Word onClick={() => setOpen(true)}>{t(line.act === 'add' ? 'ajustes.pushPoner' : 'ajustes.pushCambiar')}</Word>}
        {line.removable && !open && <Remove onRemove={() => api().del('/api/push/apns').finally(reload)} />}
      </Line>
      {open && (
        <PrivateForm
          action={t('ajustes.pushGuardar')}
          send={(f) => api().put('/api/push/apns', { teamId: (f.teamId ?? '').trim(), keyId: (f.keyId ?? '').trim(), p8: f.p8 ?? '' })}
          onDone={() => {
            setOpen(false)
            void reload()
          }}
          onCancel={() => setOpen(false)}
        >
          <Field name="teamId" label={t('ajustes.pushEquipo')} value={apns?.teamId ?? ''} maxLength={10} autoCapitalize="characters" half />
          <Field name="keyId" label={t('ajustes.pushClave')} value={apns?.keyId ?? ''} maxLength={10} autoCapitalize="characters" half />
          <label className="aj-field wide">
            <span>{t('ajustes.pushArchivo')}</span>
            <textarea name="p8" rows={4} data-secret="" {...UNKEPT} />
          </label>
        </PrivateForm>
      )}
    </>
  )
}

interface Code {
  receipt: string
  text: string
  path: string
  size: number
  expiresAt: number
}

/**
 * The code to pair a phone: the QR, the same code as text to copy, and how long it has left; or, without the private
 * network, what is missing for it.
 */
export function PairCode({ onPaired }: { onPaired: () => void }) {
  const net = useTailnet()
  // Read at the base itself: on a Faro Server base, Base Faro, where the node is this computer.
  const baseHost = useStore((s) => s.host)
  const login = useAct()
  const mode = pairingMode(net)
  const host = pairingHost(net)
  if (host || (mode === 'direct' && import.meta.env.DEV)) {
    return <ReadyPairCode key={host ? 'tailscale:' + host : 'direct'} net={net} onPaired={onPaired} />
  }
  const words = tailnetWords(net, baseHost)
  const signIn = networkLogin(net)
  return (
    <>
      <p className="aj-lead">{words.line}</p>
      <Faint>{t(mode === 'tailscale' ? (baseHost === 'server' ? 'ajustes.noSeLaDireccionDeEsteEquipo' : 'ajustes.sinDireccion') : 'ajustes.codigoNecesitaRed')}</Faint>
      {words.login && signIn ? (
        <div className="aj-form-do">
          <button type="button" className="btn primary" disabled={login.busy} onClick={() => void login.run(signIn)}>
            {t('ajustes.iniciarSesion')}
          </button>
        </div>
      ) : null}
      <Fail>{login.failed}</Fail>
    </>
  )
}

function ReadyPairCode({ net, onPaired }: { net: Tailnet | null; onPaired: () => void }) {
  const mode = pairingMode(net)
  const server = useStore((s) => s.host === 'server')
  const [code, setCode] = useState<Code | null>(null)
  const [left, setLeft] = useState(0)
  const [copied, copy] = useCopy()
  const { busy, failed, run } = useAct()
  // Recheck when the code becomes visible, on reconnect and on device events.
  // A first scan can finish before the initial list of devices ever arrives.
  const { data: used } = useLoad<string[]>(code ? '/api/pair/used' : null, ['devices.updated'])
  const paired = !!code?.receipt && Array.isArray(used) && used.includes(code.receipt)

  const make = () =>
    run(async () => {
      const r = await api().post<{ secret: string; receipt: string; expiresAt: string }>('/api/pair/start', { mode })
      const payload = macPairingPayload(net, api().conn.baseUrl, r.secret)
      if (!payload) throw new Error(t(server ? 'ajustes.noSeLaDireccionDeEsteEquipo' : 'ajustes.sinDireccion'))
      const text = encodePairingCode(payload)
      // The QR drawer is only loaded when a code is needed.
      const mod = await import('qrcode')
      const create = mod.create ?? (mod as unknown as { default: typeof mod }).default.create
      const qr = create(text, { errorCorrectionLevel: 'M' })
      const expiresAt = Date.parse(r.expiresAt)
      setLeft(expiresAt - Date.now())
      setCode({ text, receipt: r.receipt, path: qrPath(qr.modules.size, qr.modules.data), size: qr.modules.size, expiresAt })
    })

  // When the target changes another screen is mounted, and a code still being made is dropped.
  useEffect(() => {
    void make()
  }, [])

  useEffect(() => {
    if (!code) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      clearTimeout(timer)
      const ms = code.expiresAt - Date.now()
      setLeft(ms)
      // Update only when the displayed minute changes or the code expires.
      if (ms > 0) timer = setTimeout(tick, ms % 60_000 || 60_000)
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [code])

  useEffect(() => {
    if (paired) onPaired()
  }, [paired, onPaired])

  if (paired) return null

  const expired = !!code && left <= 0
  return (
    <>
      <p className="aj-lead">{t('ajustes.codigoLead')}</p>
      <div className="aj-qr-wrap">
        {code && !expired ? (
          <div className="aj-qr rise" role="img" aria-label={t('ajustes.codigoQr')}>
            <svg viewBox={`0 0 ${code.size} ${code.size}`} shapeRendering="crispEdges">
              <path d={code.path} fill="currentColor" />
            </svg>
          </div>
        ) : (
          <div className="aj-qr empty" aria-hidden="true" />
        )}
      </div>
      {code && !expired ? (
        <>
          <p className="aj-center" aria-live="polite">
            {expiryWords(left)}
          </p>
          <div className="aj-center">
            <Word
              onClick={() => {
                if (Date.now() >= code.expiresAt) return setLeft(0)
                copy(code.text)
              }}
            >
              {copied === null ? t('ajustes.copiarCodigo') : t(copied ? 'chat.copiado' : 'chat.noPudeCopiar')}
            </Word>
          </div>
          {mode === 'direct' ? <Faint>{t('ajustes.codigoSimulador')}</Faint> : null}
        </>
      ) : (
        <div className="aj-center">
          {expired ? <p>{t('ajustes.codigoCaducado')}</p> : null}
          {expired || failed ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void make()}>
              {t('ajustes.otroCodigo')}
            </button>
          ) : (
            <Faint>{t('ajustes.preparandoCodigo')}</Faint>
          )}
        </div>
      )}
      <Fail>{failed}</Fail>
    </>
  )
}

/** How long «Desconectar» waits for the Mac to forget this device before it is forgotten here all the same. */
const FORGET_MS = 5000

/** On the iPhone: which Mac it is paired with, and how to stop being so. */
export function ThisConnection() {
  const pairing = savedPairing()
  // The Mac did not hear it: this device is unpaired here anyway, and she reads once that the Mac still lists it.
  const [unheard, setUnheard] = useState(false)
  const mac = pairing?.mode === 'tailscale' ? pairing.host.split('.')[0] : pairing?.url
  // A Faro Server base has no Mac app: it is removed in its own Ajustes (Base Faro) or with faro-server revoke.
  const server = useStore((s) => s.host === 'server')
  return (
    <>
      <Line label={mac ? t('ajustes.unidoA', { mac }) : t('ajustes.unido')} />
      {mobileOS() === 'android' ? <Faint>{t('ajustes.avisosAndroid')}</Faint> : <ClosedAppLine />}
      {unheard ? (
        <Line label={<span className="aj-quiet">{t(server ? 'ajustes.tuBaseNoRespondio' : 'ajustes.macNoSeEntero')}</span>}>
          <Word onClick={() => location.reload()}>{t('bienvenida.seguir')}</Word>
        </Line>
      ) : (
        <Line label={t('ajustes.desconectar')} detail={t('ajustes.desconectarQue')}>
          <Remove
            label={t('ajustes.desconectarlo')}
            yes={t('ajustes.siDesconectar')}
            onRemove={async () => {
              // Asked of the Mac briefly, never waited on: one that is gone, off or renamed in the tailnet never
              // answers, and this device stayed paired to it for good (the pairing screen only comes with none
              // saved). Once its Keychain copy is gone the token is of no use to anyone.
              const forgot = Promise.resolve().then(() => api().post('/api/devices/me/forget')).then(() => true, () => false)
              const heard = await Promise.race([forgot, new Promise<boolean>((r) => setTimeout(() => r(false), FORGET_MS))])
              await forgetPairing()
              if (heard) location.reload()
              else setUnheard(true)
            }}
          />
        </Line>
      )}
    </>
  )
}

/** On the iPhone: whether notices can arrive with Faro closed, and a try without waiting for iOS. */
function ClosedAppLine() {
  const [health, setHealth] = useState<NoticeHealth | null>(null)
  const look = () => lockScreenHealth().then(setHealth, () => undefined)
  const host = useStore((s) => s.host)
  useEffect(() => void look(), [])
  // Back from the phone's own Settings: what was changed there is seen at once.
  useReturn(look)
  if (!health) return null
  return (
    <Line label={<span className="aj-quiet">{noticeHealthLine(health, host)}</span>}>
      {health.configured && (
        <Word
          onClick={async () => {
            const ok = await checkLockScreenNow()
            await look()
            if (!ok) throw new Error(t(host === 'server' ? 'ajustes.noPudeLlegarATuBase' : 'ajustes.avisosSinMac'))
          }}
        >
          {t('ajustes.avisosComprobarAhora')}
        </Word>
      )}
    </Line>
  )
}
