import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'

/** A new local TLS identity for each fake Bridge, with no key file on disk. */
export function bridgeCertificate(): { cert: string; key: string } {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  // Node supplies a socket as stdin on Linux. OpenSSL reopens /dev/stdin and needs a pipe or a regular file.
  const cert = execFileSync('/bin/sh', ['-c', 'cat | openssl "$@"', 'sh',
    'req', '-new', '-x509', '-key', '/dev/stdin', '-days', '2', '-sha256',
    '-subj', '/C=CH/O=Proton AG/OU=Proton Mail/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:TRUE',
  ], { input: key, encoding: 'utf8', timeout: 10_000 })
  return { cert, key }
}
