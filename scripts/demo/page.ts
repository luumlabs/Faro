import { join } from 'node:path'
import { createServer } from 'vite'

/** The only port whose page a base listens to while it is being developed (server/src/api/http.ts). */
const PORT = 5174

/** Serves Faro's page and says where. If whoever is working on it has it open already, that one will do. */
export async function servePage(): Promise<string> {
  try {
    await (await createServer({ root: join(import.meta.dirname, '../../ui'), logLevel: 'error', server: { host: '127.0.0.1', port: PORT, strictPort: true } })).listen()
  } catch (error) {
    if (!/already in use/.test(String(error))) throw error
  }
  return `http://127.0.0.1:${PORT}`
}
