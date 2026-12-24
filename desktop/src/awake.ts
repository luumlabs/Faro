import { powerMonitor, powerSaveBlocker } from 'electron'
import WebSocket from 'ws'
import { KeepAwakeController } from './keep-awake.mts'

/** Production adapter: the controller owns only Faro's assertion and its authenticated server connection. */
export class KeepAwake extends KeepAwakeController {
  constructor(url: string, token: string | (() => string), ready: () => boolean = () => true, dial?: (path: string) => Promise<WebSocket>) {
    super({ token: typeof token === 'function' ? token : () => token, ready,
      dial: dial ?? (async path => new WebSocket(`${url.replace(/^http/, 'ws')}${path}`)),
      blocker: powerSaveBlocker, monitor: powerMonitor })
  }
}
