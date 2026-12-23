import { useEffect, useRef, useState } from 'react'
import { platform } from '../api/platform.ts'
import { api, useStore } from '../api/store.ts'
import { t } from '../i18n/index.ts'
import { readSessions, saveSetting, signed, useLoad } from './acts.ts'
import { browserProfilesToClear, expiryNote, lastUseWords, openSessions, parseExpiry, sentence, vaultBadges, vaultFilter, vaultWords, whereWords, whoWords, type BrowserProfile, type LedgerEntry, type VaultItem, type VaultKindFilter, type VaultUse } from './logic.ts'
import { Faint, Line, Remove, Retry, Says, Section, SureWords, Switch, useSure, Word, Words } from './parts.tsx'
import { Field, PrivateForm } from './PrivateForm.tsx'

/*
 * Contraseñas y tarjetas: lo que hay guardado (su nombre, dónde sirve, los cuatro últimos números; nunca el secreto),
 * con un toque más adentro para cada cosa (dónde sirve, cuándo la usé por última vez y para qué, y quitarla); dos
 * formularios privados para añadir; y los sitios donde mi navegador tiene la sesión iniciada, para cerrarla.
 *
 * Lo que se escribe no pasa por el estado de React y sale de la página con la petición (PrivateForm.tsx). Nada se repite
 * en pantalla, ni en un aviso, ni en un registro.
 *
 * Guardar algo que Faro podrá usar es darle más mano: desde el iPhone lo firma ella con Face ID (acts.ts `signed`).
 * La firma cubre una huella del cuerpo, no el secreto, que sigue yendo una sola vez y derecho a su ruta.
 *
 * Y los códigos de verificación que le llegan: si Faro puede buscarlos en sus Mensajes y su correo de la Mac y ponerlos
 * donde se piden (apagado mientras no diga lo contrario; se enciende aquí, en la Mac o en el iPhone, o diciéndoselo
 * en un chat). Ninguno se guarda.
 */

type Adding = 'card' | 'login' | null

function CardForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  return (
    <PrivateForm
      action={t('ajustes.guardarTarjeta')}
      onDone={onDone}
      onCancel={onCancel}
      send={(f) => {
        const expiry = parseExpiry(f.expiry ?? '')
        if (!expiry) return t('ajustes.fechaNoValida')
        if (!(f.name ?? '').trim()) return t('ajustes.faltaNombre')
        return signed('POST', '/api/vault/cards', { number: f.number ?? '', ...expiry, cvc: (f.cvc ?? '').trim(), name: (f.name ?? '').trim() })
      }}
    >
      <Field name="number" label={t('ajustes.numeroTarjeta')} secret inputMode="numeric" />
      <Field name="expiry" label={t('ajustes.caduca')} secret inputMode="numeric" half />
      <Field name="cvc" label={t('ajustes.cvc')} secret hidden inputMode="numeric" half />
      <Field name="name" label={t('ajustes.nombreTarjeta')} />
    </PrivateForm>
  )
}

type Method = 'password' | 'email_code'

/** How a site lets its people in: with a password, or with a code it sends by email. */
function HowItEnters({ method, choose }: { method: Method; choose: (method: Method) => void }) {
  return (
    <div className="aj-field wide">
      <span>{t('chat.cuentaComoSeEntra')}</span>
      <Words
        label={t('chat.cuentaComoSeEntra')}
        value={method}
        options={[
          { value: 'password', label: t('chat.cuentaConContrasena') },
          { value: 'email_code', label: t('chat.cuentaConCodigo') },
        ]}
        onChange={choose}
      />
    </div>
  )
}

/**
 * A saved account is her user and its password, or her email alone for the sites that let her in with a code sent to
 * it (the same two ways the form in the chat offers: chat/Private.tsx). With the email alone there is no secret to
 * keep: Faro writes the email and she types the code on the page each time.
 */
function LoginForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [method, setMethod] = useState<Method>('password')
  return (
    <PrivateForm
      action={method === 'email_code' ? t('chat.cuentaGuardar') : t('ajustes.guardarContrasena')}
      onDone={onDone}
      onCancel={onCancel}
      // With the email alone no password travels at all (an undefined field is left out of what is sent and signed).
      send={(f) => signed('POST', '/api/vault/logins', { domain: (f.domain ?? '').trim(), username: (f.username ?? '').trim(), authMethod: method, password: method === 'password' ? (f.password ?? '') : undefined })}
    >
      <Field name="domain" label={t('ajustes.sitio')} />
      <HowItEnters method={method} choose={setMethod} />
      <Field name="username" label={method === 'email_code' ? t('chat.cuentaCorreo') : t('ajustes.usuario')} />
      {/* Leaving the password way takes its field out of the page, and what it held with it. */}
      {method === 'password' && <Field name="password" label={t('ajustes.contrasena')} secret hidden />}
      {method === 'email_code' && <Faint>{t('chat.cuentaCodigoLuego')}</Faint>}
    </PrivateForm>
  )
}

/**
 * Edición segura de una cuenta guardada: nombre, sitios, usuario, método, quién puede usarla y rotación opcional de
 * contraseña (campo no controlado `data-secret`, vacío conserva la actual). Firmado con Face ID en iPhone.
 */
function EditLoginForm({ item, onSaved, onCancel }: { item: VaultItem; onSaved: () => void; onCancel: () => void }) {
  const agents = useStore((s) => s.agents)
  const canEditAgents = platform !== 'mobile' && agents.length > 0
  const isPass = item.brand === 'Proton Pass'
  const prevMethod: Method = item.authMethod === 'email_code' ? 'email_code' : 'password'
  const [method, setMethod] = useState<Method>(prevMethod)
  const [selectedAgents, setSelectedAgents] = useState<string[]>(() => item.agents ?? [])
  const toggleAgent = (agentId: string) =>
    setSelectedAgents((cur) => (cur.includes(agentId) ? cur.filter((id) => id !== agentId) : [...cur, agentId]))
  return (
    <PrivateForm
      action={t('ajustes.guardarCambios')}
      onDone={onSaved}
      onCancel={onCancel}
      send={(f) => {
        const rotated = method === 'password' && !isPass ? (f.password ?? '') : ''
        return signed(
          'PATCH',
          `/api/vault/${encodeURIComponent(item.id)}`,
          {
            label: (f.label ?? '').trim(),
            domain: (f.domain ?? '').trim(),
            username: (f.username ?? '').trim(),
            authMethod: isPass ? undefined : method,
            agents: canEditAgents ? selectedAgents : undefined,
            password: rotated || undefined,
          },
        )
      }}
    >
      <Field name="label" label={t('ajustes.nombreCuenta')} value={item.label} />
      <Field name="domain" label={t('ajustes.sitiosCuenta')} value={item.domains.join(', ')} />
      {!isPass && <HowItEnters method={method} choose={setMethod} />}
      <Field name="username" label={method === 'email_code' ? t('chat.cuentaCorreo') : t('ajustes.usuario')} value={item.username ?? ''} />
      {!isPass && method === 'password' && (
        <Field
          name="password"
          label={t('ajustes.contrasenaOpcional')}
          placeholder={prevMethod === 'email_code' ? t('ajustes.contrasenaNueva') : t('ajustes.contrasenaDejarVacia')}
          secret
          hidden
        />
      )}
      {isPass && <Faint>{t('ajustes.protonPassNotaEditar')}</Faint>}
      {!isPass && method === 'email_code' && <Faint>{t('chat.cuentaCodigoLuego')}</Faint>}
      {canEditAgents && (
        <div className="aj-field wide">
          <span>{t('ajustes.quienLaUsa')}</span>
          <div className="aj-agents-pick" role="group" aria-label={t('ajustes.quienLaUsa')}>
            {agents.map((ag) => {
              const on = selectedAgents.includes(ag.id)
              return (
                <button key={ag.id} type="button" className="aj-agent-chip" aria-pressed={on} onClick={() => toggleAgent(ag.id)}>
                  {ag.name}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </PrivateForm>
  )
}

/**
 * Una cosa guardada, un toque más adentro: dónde sirve, cuándo la usé por última vez y para qué, «Editar» (en
 * cuentas) y «Quitar». Solo nombres, sitios y el rastro de usos: el secreto no se pide nunca para enseñarlo.
 */
function ItemDetail({ item, ledger, ledgerFailed, onChanged }: { item: VaultItem; ledger: LedgerEntry[] | undefined; ledgerFailed: boolean; onChanged: () => Promise<void> }) {
  const agents = useStore((s) => s.agents)
  const uses = useLoad<VaultUse[]>(`/api/vault/uses?item=${encodeURIComponent(item.id)}&limit=20`)
  const [editing, setEditing] = useState(false)
  // Lo que la pantalla no debe callar: si está guardada para otro agente o para nadie, o si caducó.
  const notes = [whoWords(item, agents), expiryNote(item)].filter(Boolean)
  // De una tarjeta habla el libro de pagos; si no se pudo leer, queda su rastro de usos (cuándo, sin el importe).
  const waiting = !uses.data || (item.kind === 'card' && !ledger && !ledgerFailed)
  if (editing && item.kind === 'login') {
    return (
      <EditLoginForm
        item={item}
        onSaved={() => {
          setEditing(false)
          void onChanged()
        }}
        onCancel={() => setEditing(false)}
      />
    )
  }
  return (
    <>
      <p className="aj-say">{whereWords(item)}</p>
      {notes.map((note) => (
        <p key={note} className="aj-say">
          {note}
        </p>
      ))}
      {!uses.data && uses.failed ? <Retry onRetry={uses.reload}>{uses.failed}</Retry> : waiting ? <Faint>{t('ajustes.leyendo')}</Faint> : <p className="aj-say">{lastUseWords(item, uses.data ?? [], ledger ?? [])}</p>}
      <Says>
        <div className="aj-acts">
          {item.kind === 'login' ? <Word onClick={() => setEditing(true)}>{t('ajustes.editarCuenta')}</Word> : <span />}
          {/* Solo deja de verse cuando el servidor la ha quitado. */}
          <Remove onRemove={() => signed('DELETE', `/api/vault/${encodeURIComponent(item.id)}`, undefined).finally(onChanged)} />
        </div>
      </Says>
    </>
  )
}

/**
 * Sesiones abiertas: los sitios donde mi navegador (el de la app de la Mac) tiene la sesión iniciada. Cada una se
 * puede cerrar, y todas de una vez (eso vacía el navegador entero: se dice al preguntar).
 */
function Sessions() {
  const agents = useStore((s) => s.agents)
  const epoch = useStore((s) => s.connectionEpoch)
  // El navegador va y viene con la app de la Mac: se vuelve a leer cuando aparece.
  const live = useStore((s) => s.browser.connected)
  const ids = agents.map((a) => a.id).join(' ')
  const [profiles, setProfiles] = useState<{ agentId: string; profile: BrowserProfile }[]>()
  const [failed, setFailed] = useState('')
  const again = useRef(async () => {})
  const all = useSure()
  useEffect(() => {
    if (!ids) return
    let alive = true
    const read = (again.current = () =>
      readSessions(ids.split(' '))
        .then((p) => void (alive && (setProfiles(p), setFailed(''))))
        .catch((e) => void (alive && setFailed(sentence(e)))))
    void read()
    return () => {
      alive = false
    }
  }, [ids, epoch, live])
  const reload = () => again.current()
  const sessions = profiles ? openSessions(profiles, agents) : undefined
  return (
    <Section label={t('ajustes.sesiones')}>
      {!sessions ? (
        failed ? (
          <Retry onRetry={reload}>{failed}</Retry>
        ) : (
          <Faint>{t('ajustes.leyendo')}</Faint>
        )
      ) : !sessions.connected ? (
        <Faint>{t('ajustes.sesionesSinMac')}</Faint>
      ) : (
        <>
          {!sessions.list.length && <Faint>{t('ajustes.sesionesNinguna')}</Faint>}
          <Faint>{t('ajustes.sesionesCobertura')}</Faint>
          {sessions.list.map((s) => (
            <Line key={s.key} label={s.label} detail={s.who ? t('ajustes.sesionDe', { name: s.who }) : undefined}>
              <Remove
                label={t('ajustes.cerrarSesion')}
                yes={t('ajustes.siCerrar')}
                onRemove={() => api().post(`/api/agents/${s.agentId}/browser/sign-out`, { site: s.site }).finally(reload)}
              />
            </Line>
          ))}
          <Says>
            <div className="aj-acts">
              {all.asking ? <span className="aj-acts-say">{t('ajustes.cerrarTodasQue')}</span> : <span />}
              <SureWords
                sure={all}
                label={t('ajustes.cerrarTodas')}
                yes={t('ajustes.siCerrarTodas')}
                onYes={async () => {
                  for (const agentId of browserProfilesToClear(profiles ?? [])) await api().del(`/api/agents/${agentId}/browser`).finally(reload)
                }}
              />
            </div>
          </Says>
        </>
      )}
    </Section>
  )
}

/** ¿Puede Faro usar los códigos de verificación que le lleguen? Su interruptor (services/codes.ts del servidor). */
function Codigos() {
  const settings = useStore((s) => s.settings ?? {})
  if (settings.macAppSandbox) return null
  const auto = settings.autonomy === 'auto'
  return (
    <Section label={t('ajustes.codigosDeVerificacion')}>
      <Line label={t('ajustes.usarCodigos')} detail={auto ? `${t('ajustes.usarCodigosQue')} ${t('ajustes.usarCodigosEnAuto')}` : t('ajustes.usarCodigosQue')}>
        {auto ? <span className="aj-state">{t('ajustes.codigosActivos')}</span> : <Switch label={t('ajustes.usarCodigos')} on={settings.useCodes === true} onChange={(on) => saveSetting({ useCodes: on })} />}
      </Line>
    </Section>
  )
}

export function Cofre() {
  const { data, failed, reload } = useLoad<VaultItem[]>('/api/vault', ['vault.updated'])
  // Una base Faro Server no tiene navegador ni Mac: ni sesiones abiertas ni dónde poner un código.
  const server = useStore((s) => s.host === 'server')
  const hasCard = !!data?.some((i) => i.kind === 'card')
  const ledger = useLoad<LedgerEntry[]>(hasCard ? '/api/ledger' : null, ['ledger.updated'])
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState<Adding>(null)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<VaultKindFilter>('all')
  const done = () => {
    setAdding(null)
    void reload()
  }
  const showFilter = (data?.length ?? 0) >= 2
  const kindsPresent = data ? new Set(data.map((i) => (i.kind === 'card' ? 'card' : i.authMethod === 'email_code' ? 'email_code' : 'password'))) : new Set<string>()
  // A kind with nothing left is no filter: its chip is gone, and so would be the way to let go of it.
  const shownKind = kind === 'all' || kindsPresent.has(kind) ? kind : 'all'
  // And it is let go of for good: kept, it would come back by itself with the next item of that kind and hide the rest.
  const gone = !!data && kind !== shownKind
  useEffect(() => {
    if (gone) setKind('all')
  }, [gone])
  const visibleItems = data ? (showFilter ? vaultFilter(data, query, shownKind) : data) : undefined
  const kindChoices: { id: VaultKindFilter; label: string }[] = [
    { id: 'all', label: t('ajustes.filtroTodas') },
    { id: 'password', label: t('ajustes.etiquetaContrasena') },
    { id: 'email_code', label: t('ajustes.etiquetaCodigo') },
    { id: 'card', label: t('ajustes.etiquetaTarjeta') },
  ]
  return (
    <>
      <p className="aj-lead">{t('ajustes.cofreLead')}</p>
      <Section label={t('ajustes.guardado')}>
        {showFilter && (
          <div className="aj-cofre-tools">
            <input
              type="search"
              className="aj-filter"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ajustes.buscarCofre')}
              aria-label={t('ajustes.buscarCofre')}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
            {kindsPresent.size >= 2 && (
              <div className="aj-cofre-kinds" role="group" aria-label={t('ajustes.buscarCofre')}>
                {kindChoices
                  .filter((c) => c.id === 'all' || kindsPresent.has(c.id))
                  .map((c) => (
                    <button key={c.id} type="button" aria-pressed={shownKind === c.id} className="aj-word" onClick={() => setKind(c.id)}>
                      {c.label}
                    </button>
                  ))}
              </div>
            )}
          </div>
        )}
        {visibleItems?.length ? (
          visibleItems.map((item) => {
            const w = vaultWords(item)
            const badges = vaultBadges(item)
            const on = open === item.id
            return (
              <div key={item.id} className={`aj-provider${on ? ' open' : ''}`}>
                <button type="button" className="aj-line aj-go" aria-expanded={on} onClick={() => setOpen(on ? null : item.id)}>
                  <span className="aj-line-what">
                    <span>{w.name}</span>
                    {w.detail ? <small>{w.detail}</small> : null}
                    <span className="aj-tags">
                      {badges.map((b) => (
                        <span key={b.text} className={`aj-tag${b.tone !== 'neutral' ? ` ${b.tone}` : ''}`}>
                          {b.text}
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
                {on ? (
                  <div className="aj-inside rise">
                    <ItemDetail item={item} ledger={ledger.data} ledgerFailed={!!ledger.failed} onChanged={reload} />
                  </div>
                ) : null}
              </div>
            )
          })
        ) : data?.length ? (
          <Faint>{t('ajustes.cofreSinResultados')}</Faint>
        ) : data ? (
          <Faint>{t('ajustes.cofreVacio')}</Faint>
        ) : failed ? (
          <Retry onRetry={reload}>{failed}</Retry>
        ) : (
          <Faint>{t('ajustes.leyendo')}</Faint>
        )}
      </Section>
      <Section label={t('ajustes.anadir')}>
        {adding === 'card' ? (
          <CardForm onDone={done} onCancel={() => setAdding(null)} />
        ) : adding === 'login' ? (
          <LoginForm onDone={done} onCancel={() => setAdding(null)} />
        ) : (
          <div className="aj-form-do">
            <button type="button" className="btn" onClick={() => setAdding('card')}>
              {t('ajustes.anadirTarjeta')}
            </button>
            <button type="button" className="btn" onClick={() => setAdding('login')}>
              {t('ajustes.anadirContrasena')}
            </button>
          </div>
        )}
      </Section>
      {server ? null : (
        <>
          <Codigos />
          <Sessions />
        </>
      )}
    </>
  )
}
