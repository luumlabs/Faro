import { say } from '../i18n/index.ts'
import { TITLE_MAX } from '../agents/titles.ts'
import { defineTool, obj, str, type Tool } from './types.ts'

const conversationTitle = defineTool<{ titulo: string }>({
  name: 'conversation_title',
  group: 'memory',
  description:
    'Pone o cambia el nombre de esta conversación en la lista de tu persona: de 2 a 5 palabras sobre de qué trata (por ejemplo «Vuelo a Madrid en marzo»). Mantén el tema central aunque haya incisos. «Faro» se llama siempre así, y un nombre que le puso ella no se cambia.',
  parameters: obj({ titulo: str(`El nombre, de 2 a 5 palabras (como mucho ${TITLE_MAX} caracteres), sin comillas ni punto final`) }, ['titulo']),
  describe: () => ({ tool: 'conversation_title', category: 'memory', tier: 0, title: say('http.nombrarConversacion'), details: {} }),
  async run(a, ctx) {
    if (ctx.incognito) return { content: 'Esta conversación no lleva nombre en su lista.', effect: 'none' }
    const r = ctx.app.titles.fromFaro(ctx.conversationId, String(a.titulo ?? ''), { outside: ctx.tainted || !!ctx.readOutside })
    switch (r.done) {
      case 'named':
        return { content: `Listo: en su lista se llama «${r.title}».`, effect: 'observed' }
      case 'later':
        return { content: 'Esta conversación lleva palabras de una conversación efímera: su nombre lo saco de lo que ella dijo después, en cuanto acabe este trabajo. No hace falta que hagas nada más.', effect: 'none' }
      case 'same':
        return { content: `Ya se llama «${r.title}».`, effect: 'none' }
      case 'hers':
        return { content: `Ella le puso nombre («${r.title}»): se queda así.`, effect: 'none' }
      case 'unusable':
        return { content: 'Ese nombre no sirve (no dice nada, o lleva un secreto o algo que ella pidió olvidar). Prueba con otro.', effect: 'none' }
      default:
        return { content: 'Esta conversación no lleva un nombre que pongas tú: «Faro» se llama siempre así, y una efímera o la de una tarea tampoco.', effect: 'none' }
    }
  },
})

export const conversationTools: Tool[] = [conversationTitle]
