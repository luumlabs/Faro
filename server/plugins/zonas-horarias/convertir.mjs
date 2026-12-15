// A local wall time can occur twice. Require an offset for historical or future instants.
export default function convert({ instant, zones }) {
  if (!Array.isArray(zones) || !zones.length || zones.length > 12) throw Error('Indica de 1 a 12 zonas horarias.')
  if (instant !== undefined) {
    if (typeof instant !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(instant))
      throw Error('Falta un instante ISO con Z o desplazamiento UTC.')
    const day = instant.slice(0, 10)
    if (!Number.isFinite(Date.parse(instant)) || new Date(day).toISOString().slice(0, 10) !== day) throw Error('Fecha no válida.')
  }
  const date = instant === undefined ? new Date() : new Date(instant)
  return { instant: date.toISOString(), local: [...new Set(zones)].map(zone => {
    if (typeof zone !== 'string' || !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(zone) || zone.length > 64) throw Error('Usa una zona IANA.')
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
    })
    const p = Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]))
    return { zone, date: [p.year, p.month, p.day].join('-'), time: p.hour + ':' + p.minute, offset: p.timeZoneName }
  }) }
}
