/**
 * A view releases its own subscription, never another view's stream. The server hears one aggregate per window, and
 * only when it changes: the same said again would restart the window's stream (its picture dropped, «opening» again),
 * so a view that was asked for twice never finished opening. A view that joins, or asks afresh (`again`: «Actualizar»),
 * gets the picture as it is now.
 */
export class LiveWatches {
  private entries = new Map<string, Map<string, { drive: boolean; privateView: boolean }>>()
  /** What the server was last told for each window that is on (one never told, or told off, is off to it). */
  private said = new Map<string, string>()
  private send: (message: unknown) => void
  private type: 'watch' | 'computer.watch'
  constructor(send: (message: unknown) => void, type: 'watch' | 'computer.watch') { this.send = send; this.type = type }
  set(key: string, owner: string, on: boolean, drive = false, privateView = false, again = false) {
    const views = this.entries.get(key) ?? new Map()
    const joined = on && !views.has(owner)
    if (on) views.set(owner, { drive, privateView })
    else views.delete(owner)
    if (views.size) this.entries.set(key, views)
    else this.entries.delete(key)
    this.publish(key, on && (again || joined))
  }
  private publish(key: string, again = false, force = false) {
    const views = [...(this.entries.get(key)?.values() ?? [])]
    const message = { type: this.type, sessionKey: key, on: views.length > 0, drive: views.some(v => v.drive), private: views.some(v => v.privateView) }
    const text = JSON.stringify(message)
    // A connection starts with every window off: nothing said is off, and a window turned off is forgotten here.
    const before = this.said.get(key) ?? JSON.stringify({ ...message, on: false, drive: false, private: false })
    if (!force && !again && before === text) return
    if (message.on) this.said.set(key, text)
    else this.said.delete(key)
    this.send(again && message.on ? { ...message, again: true } : message)
  }
  /** A new connection: the server knows nothing of what was said before. */
  replay() {
    this.said.clear()
    for (const key of this.entries.keys()) this.publish(key, false, true)
  }
  clear() { this.entries.clear(); this.said.clear() }
}
