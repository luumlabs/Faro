const rates = new Map([
  ['g', ['kg', 0.001]], ['kg', ['kg', 1]], ['oz', ['kg', 0.028349523125]], ['lb', ['kg', 0.45359237]],
  ['ml', ['l', 0.001]], ['l', ['l', 1]], ['fl oz US', ['l', 0.0295735295625]], ['unit', ['unit', 1]],
])
export default function compare({ items }) {
  if (!Array.isArray(items) || items.length < 2 || items.length > 20) throw Error('Indica entre 2 y 20 productos.')
  const rows = items.map(({ name, price, currency, amount, count = 1, unit }) => {
    const spec = rates.get(unit)
    if (!spec || typeof name !== 'string' || !name.trim() || name.length > 200 || typeof currency !== 'string' ||
        !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(price) || price < 0 || !Number.isFinite(amount) || amount <= 0 ||
        !Number.isSafeInteger(count) || count < 1 || (unit === 'unit' && !Number.isSafeInteger(amount))) throw Error('Revisa precio, moneda y cantidad.')
    const quantity = amount * count * spec[1]
    const cost = price / quantity
    if (!Number.isFinite(cost) || !Number.isFinite(quantity)) throw Error('Cantidad fuera de rango.')
    return { name, currency, price, quantity, per: spec[0], cost }
  })
  if (rows.some(r => r.per !== rows[0].per || r.currency !== rows[0].currency)) throw Error('Solo se pueden comparar unidades equivalentes en la misma moneda.')
  return rows.sort((a,b) => a.cost - b.cost).map(r => ({ ...r, cost: Number(r.cost.toPrecision(8)) }))
}
