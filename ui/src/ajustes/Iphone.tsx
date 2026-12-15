import { useEffect, useState, type FormEvent } from 'react'
import { forgetPairing, mobileOS, openExternal, platform, savedPairing } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { checkLockScreenNow, lockScreenHealth } from '../api/notices/iphone.ts'
import { t } from '../i18n/index.ts'
import { encodePairingCode, macPairingPayload, pairingHost, pairingMode } from '../pairing/code.ts'
import { qrPath } from '../pairing/qr.ts'
import { useAct, useLoad } from './acts.ts'
import { SureWords, useSure } from './extra.tsx'
import { baseLoginUrl, deviceNoticeNote, deviceSeen, expiryWords, noticeHealthLine, offerApplePushKey, pushKeyLine, tailnetHasSession, tailnetWords, type Device, type NoticeHealth, type PushDevice, type PushKey, type Tailnet } from './logic.ts'
import { Fail, Faint, Go, Line, Remove, Word } from './parts.tsx'

/*
 * Tu iPhone o iPad, desde la Mac: qué aparatos están unidos, cómo está la red privada por la que llegan (y cómo
 * cerrar su sesión en esta Mac) y el código para unir otro. Y, desde el aparato, lo contrario: con qué Mac está
 * unido y cómo dejar de estarlo.
 */

/** El escritorio sigue la red de su base. Una pestaña de desarrollo usa la última instantánea. */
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
  const { busy, failed: removeFailed, run } = useAct()
  const login = useAct()
  const logout = useAct()
  /** Cerrar la sesión de la red privada deja al iPhone sin camino hasta la Mac: se pregunta, diciéndolo. */
  const closing = useSure()
  const bridge = window.faroDesktop
  const devices = (data ?? []).filter((d) => !d.revoked)
  // What the Mac knows of each phone's lock-screen notices: Apple's rejection of a token shows next to the phone.
  const pushed = useLoad<{ apns?: PushKey; devices?: PushDevice[] }>('/api/push/status', ['devices.updated'])
  return (
    <>
      {devices.map((d) => (
        <Line key={d.id} label={d.name} detail={[deviceSeen(d), deviceNoticeNote(pushed.data?.devices?.find((p) => p.id === d.id))].filter(Boolean).join(' · ')}>
          <Remove busy={busy} onRemove={() => void run(() => api().del(`/api/devices/${d.id}`)).then(reload)} />
        </Line>
      ))}
      <Fail>{failed || removeFailed}</Fail>
      <Line label={<span className="aj-quiet">{words.line}</span>} detail={closing.asking ? t('ajustes.redCerrarQue') : undefined}>
        {words.login && signIn ? (
          <Word onClick={() => void login.run(signIn)}>{t('ajustes.iniciarSesion')}</Word>
        ) : tailnetHasSession(net) && bridge?.tailnetLogout ? (
          <SureWords sure={closing} label={t('ajustes.redCerrar')} yes={t('ajustes.siCerrar')} busy={logout.busy} onYes={() => void logout.run(() => bridge.tailnetLogout!())} />
        ) : null}
      </Line>
      <Fail>{login.failed || logout.failed}</Fail>
      <Go label={t('ajustes.conectarIphone')} onClick={onPair} />
      {pushed.data && offerApplePushKey(devices, pushed.data.apns) && <PushKeyLine apns={pushed.data.apns} reload={pushed.reload} />}
    </>
  )
}

/**
 * Avisos con el iPhone cerrado: la llave de avisos de su cuenta de desarrollador de Apple (un archivo .p8, con su
 * Team ID y su Key ID). Solo en la Mac, y solo cuando ya hay un iPhone unido. La llave es un secreto: sus campos no
 * pasan por el estado de React, van una sola vez a su ruta y se vacían al terminar el envío, salga bien o no.
 */
function PushKeyLine({ apns, reload }: { apns?: PushKey; reload: () => void }) {
  const [open, setOpen] = useState(false)
  const save = useAct()
  const remove = useAct()
  const line = pushKeyLine(apns)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const f = Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '']))
    void save.run(() => api().put('/api/push/apns', { teamId: (f.teamId ?? '').trim(), keyId: (f.keyId ?? '').trim(), p8: f.p8 ?? '' })).then((ok) => {
      for (const el of Array.from(form.elements)) if (el instanceof HTMLTextAreaElement) el.value = ''
      if (!ok) return
      setOpen(false)
      reload()
    })
  }
  return (
    <>
      <Line label={t('ajustes.pushTitulo')} detail={line.words}>
        {!open && <Word onClick={() => setOpen(true)}>{t(line.act === 'add' ? 'ajustes.pushPoner' : 'ajustes.pushCambiar')}</Word>}
        {line.removable && !open && <Remove busy={remove.busy} onRemove={() => void remove.run(() => api().del('/api/push/apns')).then(reload)} />}
      </Line>
      <Fail>{remove.failed}</Fail>
      {open && (
        <form className="aj-form" autoComplete="off" noValidate onSubmit={submit}>
          <fieldset disabled={save.busy}>
            <label className="aj-field">
              <span>{t('ajustes.pushEquipo')}</span>
              <input name="teamId" type="text" maxLength={10} defaultValue={apns?.teamId ?? ''} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} data-1p-ignore="" data-lpignore="true" />
            </label>
            <label className="aj-field">
              <span>{t('ajustes.pushClave')}</span>
              <input name="keyId" type="text" maxLength={10} defaultValue={apns?.keyId ?? ''} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} data-1p-ignore="" data-lpignore="true" />
            </label>
            <label className="aj-field wide">
              <span>{t('ajustes.pushArchivo')}</span>
              <textarea name="p8" rows={4} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} data-1p-ignore="" data-lpignore="true" />
            </label>
          </fieldset>
          <div className="aj-form-do">
            <button type="submit" className="btn primary" disabled={save.busy}>
              {save.busy ? t('ajustes.guardando') : t('ajustes.pushGuardar')}
            </button>
            <button type="button" className="btn quiet" onClick={() => setOpen(false)}>
              {t('ajustes.cancelar')}
            </button>
          </div>
          <Fail>{save.failed}</Fail>
        </form>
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

/** El código para unir un iPhone: el QR, el mismo código como texto para copiar, y cuánto le queda. */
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
  const [copied, setCopied] = useState<string | null>(null)
  const { busy, failed, run } = useAct()
  // Recheck when the code becomes visible, on reconnect and on device events.
  // A first scan can finish before the initial list of devices ever arrives.
  const { data: used } = useLoad<string[]>(code ? '/api/pair/used' : null, ['devices.updated'])
  const paired = !!code?.receipt && Array.isArray(used) && used.includes(code.receipt)

  const make = () =>
    run(async () => {
      const r = await api().post<{ secret: string; receipt: string; expiresAt: string }>('/api/pair/start', { mode })
      const payload = macPairingPayload(net, window.faroDesktop?.serverUrl ?? api().conn.baseUrl, r.secret)
      if (!payload) throw new Error(t(server ? 'ajustes.noSeLaDireccionDeEsteEquipo' : 'ajustes.sinDireccion'))
      const text = encodePairingCode(payload)
      // El dibujante de QR solo se carga cuando hace falta un código.
      const mod = await import('qrcode')
      const create = mod.create ?? (mod as unknown as { default: typeof mod }).default.create
      const qr = create(text, { errorCorrectionLevel: 'M' })
      const expiresAt = Date.parse(r.expiresAt)
      setLeft(expiresAt - Date.now())
      setCode({ text, receipt: r.receipt, path: qrPath(qr.modules.size, qr.modules.data), size: qr.modules.size, expiresAt })
      setCopied(null)
    })

  // Al cambiar el destino se monta otra pantalla y se descarta el código que aún se esté generando.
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
                void navigator.clipboard?.writeText(code.text).then(() => setCopied(code.receipt)).catch(() => undefined)
              }}
            >
              {copied === code.receipt ? t('ajustes.copiado') : t('ajustes.copiarCodigo')}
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

/** En el iPhone: con qué Mac está unido, y cómo dejar de estarlo. */
export function ThisConnection() {
  const pairing = savedPairing()
  const { busy, failed, run } = useAct()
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
        <Line label={<span className="aj-quiet">{t('ajustes.desconectarQue')}</span>}>
          <Remove
            label={t('ajustes.desconectar')}
            yes={t('ajustes.siDesconectar')}
            busy={busy}
            onRemove={() =>
              void run(async () => {
                // Asked of the Mac briefly, never waited on: one that is gone, off or renamed in the tailnet never
                // answers, and this device stayed paired to it for good (the pairing screen only comes with none
                // saved). Once its Keychain copy is gone the token is of no use to anyone.
                const forgot = Promise.resolve().then(() => api().post('/api/devices/me/forget')).then(() => true, () => false)
                const heard = await Promise.race([forgot, new Promise<boolean>((r) => setTimeout(() => r(false), FORGET_MS))])
                await forgetPairing()
                if (heard) location.reload()
                else setUnheard(true)
              })
            }
          />
        </Line>
      )}
      <Fail>{failed}</Fail>
    </>
  )
}

/** En el iPhone: si los avisos pueden llegar con Faro cerrado, y probarlo sin esperar a iOS. */
function ClosedAppLine() {
  const [health, setHealth] = useState<NoticeHealth | null>(null)
  const check = useAct()
  const look = () => lockScreenHealth().then(setHealth, () => undefined)
  const host = useStore((s) => s.host)
  useEffect(() => {
    void look()
    // De vuelta de los Ajustes del iPhone: lo que cambió allí se ve al momento.
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [])
  if (!health) return null
  return (
    <>
      <Line label={<span className="aj-quiet">{noticeHealthLine(health, host)}</span>}>
        {health.configured && (
          <Word
            disabled={check.busy}
            onClick={() =>
              void check
                .run(async () => {
                  const ok = await checkLockScreenNow()
                  if (!ok) throw new Error(t(host === 'server' ? 'ajustes.noPudeLlegarATuBase' : 'ajustes.avisosSinMac'))
                })
                .then(look)
            }
          >
            {t('ajustes.avisosComprobarAhora')}
          </Word>
        )}
      </Line>
      <Fail>{check.failed}</Fail>
    </>
  )
}
