import type { AsideAnswer } from '../../src/tools/aside.ts'
import { redditReader } from '../../src/tools/reddit-session.ts'
import type { App } from '../../src/app.ts'
import type { Said } from './public-web.ts'

/*
 * Pages of a site like Reddit, made here: none is a copy of one of its own. Three ways of writing the same thread, so
 * that what reads them holds on to none.
 */

const page = (title: string, body: string) => `<!DOCTYPE html><html lang="es"><head><title>${title}</title><style>.a > .b { color: red }</style></head><body>
<header><a href="/">Portada</a><button>Iniciar sesión</button></header>${body}<script>var x = "<a href='/r/trampa/comments/zzz999/no/'>no</a> <div thingid='t1_zzz'>no</div>"</script></body></html>`
const at = (on = '2026-02-02') => on + 'T00:00:00.000000+0000'
const paragraphs = (text: string) => text.split('\n\n').map(one => `<p>${one}</p>`).join('\n')
const count = (said: Said[]): number => said.reduce((n, one) => n + 1 + count(one.answers ?? []), 0)

export interface Drawn { title?: string; text?: string; link?: string; community?: string; on?: string }

/** With elements of its own names, which say in their attributes what they are. */
export function drawnThread(post: string, said: Said[], { title = 'Vega en el balcón', text = '¿Alguien lo usa a diario?', link, community = 'telescopes', on = '2026-02-01' }: Drawn = {}): string {
  const path = `/r/${community}/comments/${post}`
  const one = ({ id, by = 'orilla', text, votes = 1, on, answers = [] }: Said, depth: number): string => `
<shreddit-comment author="${by}" thingid="t1_${id}" depth="${depth}" permalink="${path}/comment/${id}/" score="${votes}" postid="t3_${post}" created="${at(on)}" reload-url="/svc/x?a=1&amp;b=2">
  <div slot="commentMeta"><a href="/user/${by}/">${by}</a> <span>•</span> <a href="${path}/comment/${id}/"><faceplate-timeago ts="${at(on)}"><time datetime="${at(on)}" title="2 feb">hace unos días</time></faceplate-timeago></a></div>
  <div id="t1_${id}-comment-rtjson-content" class="md text-14" slot="comment"><div id="-post-rtjson-content" class="py-0">${paragraphs(text)}</div></div>
  <shreddit-comment-action-row score="${votes}" slot="actionRow"><button>Votar</button> Responder Compartir</shreddit-comment-action-row>
  ${answers.map(answer => one(answer, depth + 1)).join('')}
</shreddit-comment>`
  return page(`${title} : r/${community}`, `<main>
<shreddit-post id="t3_${post}" permalink="${path}/vega/" content-href="${link ?? `https://www.reddit.com${path}/vega/`}" comment-count="${count(said)}" score="312" created-timestamp="${at(on)}" post-title="${title}" subreddit-prefixed-name="r/${community}" author="nube">
  <h1 slot="title" id="post-title-t3_${post}">${title}</h1>
  ${text ? `<div slot="text-body"><div id="t3_${post}-post-rtjson-content" class="md">${paragraphs(text)}</div></div>` : ''}
</shreddit-post>
<shreddit-comment-tree id="comment-tree" post-id="t3_${post}">${said.map(one1 => one(one1, 0)).join('')}</shreddit-comment-tree></main>
<aside><h2>Normas de la comunidad</h2><p>Sé amable.</p></aside>`)
}

/** With plain boxes, their classes, and what each one is in its `data-`. */
export function boxedThread(post: string, said: Said[], { title = 'Vega en el balcón', text = '¿Alguien lo usa a diario?', community = 'telescopes', on = '2026-02-01' }: Drawn = {}): string {
  const path = `/r/${community}/comments/${post}/vega/`
  const one = ({ id, by = 'orilla', text, votes = 1, on, answers = [] }: Said): string => `
<div class="thing id-t1_${id} comment" id="thing_t1_${id}" data-fullname="t1_${id}" data-type="comment" data-author="${by}" data-permalink="${path}${id}/"><a name="${id}"></a>
  <div class="entry unvoted"><p class="tagline"><a href="https://old.reddit.com/user/${by}" class="author">${by}</a> <span class="score dislikes" title="${votes - 1}">${votes - 1} puntos</span><span class="score unvoted" title="${votes}">${votes} puntos</span> <time title="2 feb" datetime="${at(on)}">hace unos días</time></p>
  <form class="usertext"><input type="hidden" name="thing_id" value="t1_${id}"><div class="usertext-body"><div class="md">${paragraphs(text)}</div></div></form>
  <ul class="flat-list buttons"><li><a href="${path}${id}/">permalink</a></li></ul></div>
  <div class="child">${answers.length ? `<div class="sitetable listing">${answers.map(one).join('')}</div>` : ''}</div>
</div>`
  return page(`${title} : ${community}`, `<div class="content" role="main"><div class="sitetable linklisting">
<div class="thing id-t3_${post} link self" id="thing_t3_${post}" data-fullname="t3_${post}" data-author="nube" data-subreddit="${community}" data-url="${path}" data-score="312"><p class="title"><a class="title" href="${path}">${title}</a></p>
<p class="tagline">enviado <time datetime="${at(on)}">hace unos días</time></p><div class="expando"><form class="usertext"><div class="usertext-body"><div class="md">${paragraphs(text)}</div></div></form></div></div></div>
<div class="commentarea"><div class="sitetable nestedlisting">${said.map(one).join('')}</div></div></div>`)
}

/** In a way nobody has seen yet: only the names of its comments are left. */
export function newThread(post: string, said: Said[], { title = 'Vega en el balcón', text = '¿Alguien lo usa a diario?' }: Drawn = {}): string {
  const one = ({ id, by = 'orilla', text, on, answers = [] }: Said): string => `
<li><article id="t1_${id}"><header><a href="/u/${by}">${by}</a><time datetime="${at(on)}">feb</time></header>${paragraphs(text)}<footer><button>Responder</button></footer>
${answers.length ? `<ul>${answers.map(one).join('')}</ul>` : ''}</article></li>`
  return page(`${title} | Reddit`, `<section id="t3_${post}"><h1>${title}</h1>${paragraphs(text)}</section><ul>${said.map(one).join('')}</ul>`)
}

/** What its search answers. */
export function drawnSearch(rows: { post: string; title: string; text?: string; community?: string; on?: string }[]): string {
  return page('Búsqueda en Reddit', `<nav><a href="/r/popular/">Popular</a></nav><main><search-results>${rows.map(({ post, title, text = '', community = 'telescopes', on }) => {
    const path = `/r/${community}/comments/${post}/algo/`
    return `<div data-testid="search-post-unit"><a href="${path}" aria-label="${title}" data-testid="post-title"></a><div><a href="/r/${community}/">r/${community}</a> · <time datetime="${at(on)}">feb</time></div>
<a href="${path}?utm=1">${title}</a><a href="${path}"><p>${text}</p></a><div><span>41 votos</span> · <span>12 comentarios</span></div></div>`
  }).join('<hr>')}</search-results></main>`)
}

/** Faro's browser, as the base sees it: what it was asked to open and read, and each page as it draws it. */
export function browserOf(answer: (url: string, asked: Record<string, any>) => string | AsideAnswer | Promise<string | AsideAnswer>, { signedIn = true, connected = true } = {}) {
  const asked: Record<string, any>[] = []
  const seat: { signedIn: boolean; connected: boolean; at?: { url: string; title: string; documentId: string } } = { signedIn, connected }
  const bridge = {
    get connected() { return seat.connected },
    async call(op: string, params: Record<string, any>) {
      asked.push({ op, ...params })
      // Its window of a conversation: the page that is open there, which she is given and gives back.
      if (op === 'open') return (seat.at = { url: params.url, title: 'Reddit', documentId: 'entrada' })
      if (op === 'takeover') return { controlId: 'suyo' }
      if (op === 'text') return { url: seat.at?.url, text: '', password: true }
      if (op === 'location' || op === 'snapshot') return { ...seat.at, text: 'Entra en Reddit', elements: '[e1] textbox "Contraseña"' }
      if (op !== 'aside') return { ok: true }
      if (params.signedIn && (params.peek || !seat.signedIn)) return { signedIn: seat.signedIn }
      const page = await answer(params.url, params)
      return typeof page === 'string' ? { url: params.url, status: 200, html: page } : page
    },
  }
  return { asked, seat, bridge, opened: () => asked.filter(one => one.op === 'aside' && !one.peek).map(one => one.url as string) }
}

export const JAR = { agentId: 'main', legacy: true }
/** Reddit with her account, over that browser. */
export const sessionOf = (browser: ReturnType<typeof browserOf>, byItself = false) => redditReader({ bridge: browser.bridge } as unknown as App, JAR, { byItself })
