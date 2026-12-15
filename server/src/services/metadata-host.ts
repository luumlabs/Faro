const metadata = new Set(['metadata.google.internal', '169.254.169.254', '100.100.100.200',
  'fd00:ec2::254', 'fd20:ce::254', 'fd00:c1::a9fe:a9fe', '::ffff:a9fe:a9fe', '::ffff:6464:64c8'])

export function isMetadataHost(hostname: string): boolean {
  let host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  // DNS can return an expanded IPv6 address or a mapped IPv4 address in dotted form.
  if (host.includes(':')) host = new URL(`http://[${host.split('%')[0]}]`).hostname.slice(1, -1)
  return metadata.has(host)
}
