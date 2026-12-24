// The scene of Faro on Screen: a Mac with a spreadsheet, the panel as the app has it (its own page, with a made Mac
// behind) and the light it draws. story.ts says what happens in it.
import { lightOn, type Spot } from './light.ts'
import './desk.css'

/** The panel's sheet on this screen, and its lantern (desktop/src/companion-place.ts). */
const SHEET = { x: 260, y: 24 }, LAMP = { x: 480, y: 50 }

export interface Words { menu: string[]; key: string; time: string; name: string; tools: string[]; title: string; heads: [string, string]; months: string[]; kinds: string[] }
interface Panel extends Window { hearPanel: (event: object) => void; voice?: { value: number } }

export async function desk({ dark, scale, words, values }: { dark: boolean; scale: number; words: Words; values: number[] }): Promise<void> {
  document.body.className = dark ? 'dark' : 'light'
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  const x = (i: number) => 40 + i * 45, y = (n: number) => 300 - (n / 350) * 290
  const button = (one: string) => `<button>${one}</button>`
  document.body.innerHTML = `<div class="desk">
    <header><b>${words.menu[0]}</b>${words.menu.slice(1).map((one) => `<span>${one}</span>`).join('')}<time>${words.time}</time></header>
    <section class="bills">
      <div class="tools"><i></i><i></i><i></i><b>${words.name}</b>${words.tools.map(button).join('')}</div>
      <h2>${words.title}</h2>
      <table><tr>${words.heads.map((one) => `<th>${one}</th>`).join('')}</tr>${words.months.map((month, i) => `<tr><td>${month}</td><td>${i < 10 ? values[i] : ''}</td></tr>`).join('')}</table>
      <svg data-as="bars">
        ${[0, 100, 200, 300].map((n) => `<line class="grid" x1="26" x2="526" y1="${y(n)}" y2="${y(n)}"/><text x="18" y="${y(n) + 4}" text-anchor="end">${n}</text>`).join('')}
        ${words.months.map((month, i) => `<text x="${x(i)}" y="320" text-anchor="middle">${month.slice(0, 3)}</text>`).join('')}
        <g class="bars">${values.slice(0, 10).map((n, i) => `<rect x="${x(i) - 14}" y="${y(n)}" width="28" height="${300 - y(n)}" rx="2.5"/>`).join('')}</g>
        <g class="line"><path/>${values.map((n, i) => `<circle cx="${x(i)}" cy="${y(n)}" r="3.6"/>`).join('')}</g>
      </svg>
      <menu>${words.kinds.map(button).join('')}</menu>
    </section>
    <iframe src="/#companion"></iframe>
    <div class="keys"><kbd>control</kbd><kbd>${words.key}</kbd></div>
    <canvas></canvas>
  </div>`
  const $ = <T extends Element = HTMLElement>(what: string) => document.querySelector<T>(`.desk ${what}`)!
  const canvas = $<HTMLCanvasElement>('canvas'), chart = $<SVGSVGElement>('svg'), last = values.length - 1
  Object.assign(canvas, { width: 960 * scale, height: 600 * scale })
  const light = lightOn(canvas, scale, LAMP)
  const frame = $<HTMLIFrameElement>('iframe'), panel = () => frame.contentWindow as Panel
  while (!panel().hearPanel) await new Promise((done) => setTimeout(done, 50))
  panel().document.documentElement.dataset.theme = dark ? 'dark' : 'light'

  const cell = () => $(`tr:nth-child(${last + 2}) td + td`)
  const draws = (upTo: number) => {
    $('path').setAttribute('d', values.slice(0, upTo).map((n, i) => `${i ? 'L' : 'M'}${x(i)} ${y(n)}`).join(''))
    chart.querySelectorAll('circle').forEach((dot, i) => { dot.style.opacity = i < upTo ? '1' : '0' })
  }
  draws(last)
  const places = { chart: () => $('.tools button:nth-of-type(2)'), line: () => $('menu button:nth-child(2)'), cell }
  const on = (one: Element, is: boolean) => one.toggleAttribute('data-on', is)
  Object.assign(window, {
    /** What the Mac app tells the panel. */
    tell: (event: object) => panel().hearPanel(event),
    voice: (level: number) => { const mine = panel().voice; if (mine) mine.value = level },
    /** Where something is, for the panel: its lighthouse looks at it. */
    spot(place: keyof typeof places): Spot {
      const at = places[place]().getBoundingClientRect()
      return { x: at.x - SHEET.x, y: at.y - SHEET.y, w: at.width, h: at.height }
    },
    light: (at?: Spot, quick = false) => light.go(at && { ...at, x: at.x + SHEET.x, y: at.y + SHEET.y }, quick),
    keys: (are: boolean) => on($('.keys'), are),
    press(place: keyof typeof places) {
      light.press()
      if (place === 'chart') on($('menu'), true)
      else if (place === 'line') {
        on($('menu'), false)
        chart.dataset.as = 'line'
      } else on(cell(), true)
    },
    type(text: string) { cell().textContent = text },
    entered() {
      on(cell(), false)
      draws(last + 1)
    },
    /** As it was at the beginning, coming up over how it ended. */
    async again(first: string) {
      const image = Object.assign(new Image(), { src: first, className: 'again' })
      await image.decode()
      image.style.opacity = '0'
      image.style.width = '100%'
      $('').append(image)
      image.getBoundingClientRect()
      image.style.opacity = '1'
    },
  })
}
