/** The server refused a request. Its sentence is for the person, in their language: `status` and `code` say what happened. */
export class ServerRefusal extends Error {
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ServerRefusal'
    this.status = status
    this.code = code
  }
}

/** The data of a server's answer (null when it carries none), or the ServerRefusal it stands for. */
export function readAnswer(status: number, text: string): any {
  let data: any = null
  try {
    data = JSON.parse(text)
  } catch {}
  if (status >= 200 && status < 300) return data
  throw new ServerRefusal(data?.error ?? `HTTP ${status}`, status, typeof data?.code === 'string' ? data.code : undefined)
}
