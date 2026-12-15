const KEY = 'faro.mobile.chat'

interface ChatRoute {
  deviceId: string
  agentId: string
  conversationId: string
}

/** The authenticated device from /api/state, never an address or a locally cached pairing. */
export function chatDevice(me: unknown): string | undefined {
  const identity = me as { kind?: string; id?: string } | null | undefined
  return identity?.kind === 'device' && typeof identity.id === 'string' && identity.id ? identity.id : undefined
}

function storedRoute(): ChatRoute | null {
  try {
    const route = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (typeof route?.deviceId === 'string' && route.deviceId && typeof route.agentId === 'string' && route.agentId &&
        typeof route.conversationId === 'string' && route.conversationId) {
      return { deviceId: route.deviceId, agentId: route.agentId, conversationId: route.conversationId }
    }
  } catch {}
  return null
}

function clearLegacyRoute() {
  // Earlier versions kept the whole conversation here, without an authenticated device binding.
  try { sessionStorage.removeItem(KEY) } catch {}
}

/** Only a pointer survives WebKit process loss. The conversation is loaded again from the authenticated base. */
export function readMobileChat(deviceId: string | undefined): ChatRoute | null {
  if (!deviceId) return null
  clearLegacyRoute()
  const route = storedRoute()
  return route?.deviceId === deviceId ? route : null
}

export function rememberMobileChat(deviceId: string | undefined, agentId: string, conversationId: string) {
  if (!deviceId) return
  try { localStorage.setItem(KEY, JSON.stringify({ deviceId, agentId, conversationId })) } catch {}
}

/** A deletion clears only the route it names. Disconnecting or entering an ephemeral chat clears the route. */
export function forgetMobileChat(conversationId?: string) {
  try {
    if (!conversationId || storedRoute()?.conversationId === conversationId) localStorage.removeItem(KEY)
  } catch {}
  clearLegacyRoute()
}
