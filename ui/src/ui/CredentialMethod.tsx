import { useId } from 'react'
import { t } from '../i18n/index.ts'
import '../styles/credentials.css'

type Method = 'password' | 'email_code'

export function CredentialMethod({ method, choose }: { method: Method; choose: (method: Method) => void }) {
  const name = useId()
  return (
    <fieldset className="private-method">
      <legend>{t('chat.cuentaComoSeEntra')}</legend>
      <div className="private-how">
        {(['password', 'email_code'] as const).map((option) => (
          <label key={option} className="private-word">
            <input type="radio" name={name} checked={option === method} onChange={() => choose(option)} />
            <span>{option === 'password' ? t('chat.cuentaConContrasena') : t('chat.cuentaConCodigo')}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
