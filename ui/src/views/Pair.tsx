import { Writing } from './Writing.tsx'
import { useEffect, useRef, useState } from 'react'
import { useBack } from '../api/back.ts'
import { FaroSecure, haptic, openExternal, platform } from '../api/platform.ts'
import { PrivacyNotice } from '../ajustes/PrivacyNotice.tsx'
import { Lighthouse } from '../art/Lighthouse.tsx'
import { Wash } from '../art/Wash.tsx'
import { device, t, type Key } from '../i18n/index.ts'
import { decodePairingCode, looksLikeFaroCode, PairingCodeError, type PairingCode } from '../pairing/code.ts'
import { PairError, pairWithMac, type PairFailure, type Stage } from '../pairing/flow.ts'
import { useGlide } from './glide.ts'
import '../styles/welcome.css'

/*
 * A phone that is not joined yet: a single screen. The lighthouse, what to do and where the code is, and two ways to
 * give it: the camera or pasting it. Then each stage is a quiet sentence under the lighthouse, and can be left; each
 * failure is a sentence with what can be done next.
 */

type Step = 'start' | 'scan' | 'paste' | 'working' | 'failed'

const FAILURE: Record<Exclude<PairFailure, 'cancelled' | 'code' | 'refused'>, Key> = {
  timeout: 'bienvenida.falloTiempo',
  network: 'bienvenida.falloRed',
  simulator: 'bienvenida.codigoSimulador',
  key: 'bienvenida.falloLlave',
  unreachable: 'bienvenida.falloMac',
  save: 'bienvenida.fallo',
}
const STAGE: Record<Stage, Key> = {
  network: 'bienvenida.etapaRed',
  login: 'bienvenida.etapaSesion',
  approve: 'bienvenida.etapaAprobar',
  key: 'bienvenida.etapaLlave',
  mac: 'bienvenida.etapaMac',
}

export function Pair({ onPaired }: { onPaired: () => void }) {
  const [step, setStep] = useState<Step>('start')
  const [stage, setStage] = useState<Stage>('network')
  const [authURL, setAuthURL] = useState<string>()
  /** What went wrong, and the code that can still be tried again: one that is spent, or not for this phone, cannot. */
  const [failure, setFailure] = useState<{ said: string; again?: PairingCode }>()
  const [note, setNote] = useState('')
  const [typed, setTyped] = useState('')
  const [ask, setAsk] = useState<{ host: string; answer: (ok: boolean) => void } | null>(null)
  const setup = useRef<HTMLDialogElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  /** The attempt under way: leaving it stops that one, not the next. */
  const attempt = useRef<AbortController | null>(null)
  const deviceName = useRef<string>(device)

  // El nombre del propio aparato («iPad de Ana») es mejor que uno genérico.
  useEffect(() => {
    if (platform !== 'mobile') return
    void FaroSecure.deviceName()
      .then(({ name }) => {
        if (name.trim()) deviceName.current = name
      })
      .catch(() => undefined)
  }, [])

  const pair = async (code: PairingCode) => {
    const mine = new AbortController()
    attempt.current = mine
    setAuthURL(undefined)
    setStage(code.mode === 'tailscale' ? 'network' : 'key')
    setStep('working')
    try {
      await pairWithMac(code, {
        deviceName: deviceName.current,
        signal: mine.signal,
        stage: (s, info) => {
          if (attempt.current !== mine) return
          setStage(s)
          if (info?.authURL) setAuthURL(info.authURL)
        },
        confirmDirect: (host) =>
          new Promise<boolean>((resolve) =>
            setAsk({
              host,
              answer: (ok) => {
                setAsk(null)
                resolve(ok)
              },
            }),
          ),
      })
      void haptic('success')
      onPaired()
    } catch (e) {
      // An attempt that was left no longer decides what is seen.
      if (attempt.current !== mine) return
      const kind = e instanceof PairError ? e.kind : 'save'
      if (kind === 'cancelled') return setStep('start')
      void haptic('error')
      const spent = kind === 'code' || kind === 'simulator'
      if (spent) setTyped('')
      setFailure({
        said: kind === 'code' || kind === 'refused' ? (e as PairError).said || t('bienvenida.fallo') : t(FAILURE[kind]),
        again: spent ? undefined : code,
      })
      setStep('failed')
    }
  }

  /** Un código leído o pegado: si no vale, se dice por qué sin salir de donde está. */
  const take = (raw: string): boolean => {
    try {
      void pair(decodePairingCode(raw))
      return true
    } catch (e) {
      setNote(t(e instanceof PairingCodeError && e.problem === 'insecure' ? 'bienvenida.codigoInseguro' : 'bienvenida.codigoMalo'))
      void haptic('warning')
      return false
    }
  }

  // La cámara, solo mientras se escanea. El lector de QR se carga en ese momento.
  useEffect(() => {
    if (step !== 'scan') return
    let stream: MediaStream | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let alive = true
    const stop = () => stream?.getTracks().forEach((track) => track.stop())
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const reader = import('jsqr').then((m) => m.default)
    const media = navigator.mediaDevices
    if (!media?.getUserMedia || !ctx) {
      setNote(t('bienvenida.sinCamara'))
      setStep('paste')
      return
    }
    media
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then(async (s) => {
        stream = s
        if (!alive) return stop()
        const v = video.current
        if (!v) return stop()
        v.srcObject = s
        void v.play().catch(() => undefined)
        const jsQR = await reader
        const tick = () => {
          if (!alive) return
          if (v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth) {
            const scale = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight))
            const width = Math.round(v.videoWidth * scale)
            const height = Math.round(v.videoHeight * scale)
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width
              canvas.height = height
            }
            ctx.drawImage(v, 0, 0, width, height)
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
            const found = jsQR(img.data, img.width, img.height)
            if (found?.data && looksLikeFaroCode(found.data)) {
              v.pause()
              stop()
              void haptic('success')
              // Un QR de Faro que no vale lleva a pegarlo, con su frase.
              if (!take(found.data)) setStep('paste')
              return
            }
          }
          timer = setTimeout(tick, 120)
        }
        tick()
      })
      .catch(() => {
        if (!alive) return
        setNote(t('bienvenida.sinCamara'))
        setStep('paste')
      })
    return () => {
      alive = false
      clearTimeout(timer)
      stop()
    }
  }, [step])

  const fromClipboard = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (text) {
        setTyped(text)
        setNote('')
      }
    } catch {
      setNote(t('bienvenida.sinPortapapeles'))
    }
  }
  const leave = () => {
    attempt.current?.abort()
    attempt.current = null
    setAsk(null)
    setStep('start')
  }
  const go = (next: Step) => {
    setNote('')
    setStep(next)
  }
  // Android's back does what the last button of each step does.
  useBack(() => {
    if (step === 'start') return false
    if (ask) ask.answer(false)
    else if (step === 'working') leave()
    else go('start')
    return true
  })

  const column = useGlide()
  return (
    <div className={`wl wl-pair${step === 'paste' ? ' typing' : ''}`}>
      <div className="wl-column" ref={column}>
        <Wash scene="still" seed={9} />
        {step === 'scan' || step === 'paste' ? null : (
          <div className="wl-lamp">
            <Lighthouse className="wl-light" size={132} lit={step !== 'failed'} working={step === 'working'} />
          </div>
        )}
        <div key={step} className="wl-step">
          {step === 'start' ? (
            <>
              <h1 className="wl-title small">{t('bienvenida.conecta')}</h1>
              <p className="wl-say">{t('bienvenida.dondeCodigo')}</p>
              <div className="wl-buttons">
                <button type="button" className="btn primary wl-go" onClick={() => go('scan')}>
                  {t('bienvenida.escanear')}
                </button>
                <button type="button" className="btn wl-go" onClick={() => go('paste')}>
                  {t('bienvenida.pegar')}
                </button>
              </div>
              <Writing />
              <button type="button" className="link" aria-haspopup="dialog" onClick={() => setup.current?.showModal()}>
                {t('bienvenida.comoCodigo')}
              </button>
              <dialog ref={setup} className="over-page wl-setup" aria-labelledby="pair-setup-title">
                <h2 id="pair-setup-title" className="wl-title small">{t('bienvenida.comoCodigo')}</h2>
                <ol className="wl-base-steps">
                  <li>{t('bienvenida.instalaFaro')}</li>
                  <li>{t('bienvenida.enciendeRed')}</li>
                  <li>{t('bienvenida.pideCodigo')}</li>
                </ol>
                <p>{t('bienvenida.enLinux')}</p>
                <button type="button" className="btn primary wl-go" onClick={() => setup.current?.close()}>
                  {t('bienvenida.tengoCodigo')}
                </button>
              </dialog>
              <PrivacyNotice />
            </>
          ) : step === 'scan' ? (
            <>
              <div className="wl-frame" aria-label={t('bienvenida.visor')}>
                <video ref={video} playsInline muted />
              </div>
              <p className="wl-say">{t('bienvenida.apunta')}</p>
              <button type="button" className="btn wl-go" onClick={() => go('start')}>
                {t('bienvenida.cancelar')}
              </button>
            </>
          ) : step === 'paste' ? (
            <form
              className="wl-form"
              onSubmit={(e) => {
                e.preventDefault()
                if (typed.trim()) take(typed)
              }}
            >
              <h1 className="wl-title small">{t('bienvenida.pegaAqui')}</h1>
              <textarea className="wl-code" value={typed} onChange={(e) => (setTyped(e.target.value), setNote(''))} placeholder="faro://pair?d=…" aria-label={t('bienvenida.elCodigo')} aria-invalid={!!note} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} rows={3} />
              {note ? (
                <p className="wl-fail" role="alert">
                  {note}
                </p>
              ) : !typed ? (
                <button type="button" className="link" onClick={() => void fromClipboard()}>
                  {t('bienvenida.pegarCopiado')}
                </button>
              ) : null}
              <div className="wl-buttons">
                <button type="submit" className="btn primary wl-go" disabled={!typed.trim()}>
                  {t('bienvenida.conectar')}
                </button>
                <button type="button" className="btn quiet" onClick={() => go('start')}>
                  {t('bienvenida.volver')}
                </button>
              </div>
            </form>
          ) : step === 'working' ? (
            ask ? (
              <>
                <p className="wl-say">{t('bienvenida.directoPregunta', { host: ask.host })}</p>
                <div className="wl-buttons">
                  <button type="button" className="btn primary wl-go" onClick={() => ask.answer(true)}>
                    {t('bienvenida.siSeguir')}
                  </button>
                  <button type="button" className="btn quiet" onClick={() => ask.answer(false)}>
                    {t('bienvenida.no')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="wl-say" aria-live="polite">
                  {t(STAGE[stage])}
                </p>
                <div className="wl-buttons">
                  {stage === 'login' && authURL ? (
                    <button type="button" className="btn primary wl-go" onClick={() => openExternal(authURL)}>
                      {t('bienvenida.iniciarSesion')}
                    </button>
                  ) : null}
                  <button type="button" className="btn quiet" onClick={leave}>
                    {t('bienvenida.cancelar')}
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              <p className="wl-say" role="alert">
                {failure?.said}
              </p>
              <div className="wl-buttons">
                {failure?.again && (
                  <button type="button" className="btn primary wl-go" onClick={() => void pair(failure.again!)}>
                    {t('bienvenida.reintentar')}
                  </button>
                )}
                <button type="button" className={failure?.again ? 'btn quiet' : 'btn primary wl-go'} onClick={() => go('start')}>
                  {t('bienvenida.otroCodigo')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
