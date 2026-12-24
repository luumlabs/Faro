// The screens photographed, each in its window or its phone, together on one picture.
import icon from '../../mobile/ios/App/App/Assets.xcassets/AppIconFaro.appiconset/AppIcon-512@2x.png'
import { coast, turning } from './coast.ts'

/** `width`: how wide it is on the picture; `css`: how wide its screen is for the app. */
type Layer =
  | { as: 'window'; src: string; x: number; y: number; width: number; height: number; css: number }
  | { as: 'phone'; src: string; x: number; y: number; width: number }
  | { as: 'locked'; x: number; y: number; width: number; day: string; hour: string; title: string; body: string; ago: string }
export interface Composition { width: number; height: number; dark: boolean; layers: Layer[] }

/** Signal, Wi-Fi and battery, as a phone draws them. */
const STATUS = `<svg class="status" viewBox="0 0 78 14"><rect y="8.5" width="3.2" height="5" rx="1"/><rect x="5" y="6" width="3.2" height="7.5" rx="1"/><rect x="10" y="3.4" width="3.2" height="10.1" rx="1"/><rect x="15" y=".6" width="3.2" height="12.9" rx="1"/><path d="M33 3.1c2.4 0 4.6.9 6.3 2.5l1.2-1.3A11 11 0 0 0 33 1.3a11 11 0 0 0-7.5 3l1.2 1.3A9 9 0 0 1 33 3.1Zm0 4.1c1.3 0 2.5.5 3.4 1.3l1.3-1.3A6.8 6.8 0 0 0 33 5.4c-1.8 0-3.4.7-4.7 1.8l1.3 1.3c.9-.8 2.1-1.3 3.4-1.3Zm0 6.2 2.1-2.2a3 3 0 0 0-4.2 0Z"/><rect x="47.5" y=".9" width="25" height="12.2" rx="4" fill="none" stroke="currentColor" opacity=".45"/><rect x="49.3" y="2.7" width="19" height="8.6" rx="2.4"/><path d="M74.2 5v4.1c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2.1Z" opacity=".5"/></svg>`

const add = (parent: Element, kind: string, className: string, inside = ''): HTMLElement => {
  const element = document.createElement(kind)
  element.className = className
  element.innerHTML = inside
  parent.append(element)
  return element
}
async function picture(parent: Element, src: string): Promise<void> {
  const image = new Image()
  image.src = src
  await image.decode()
  parent.prepend(image)
}

export async function compose({ width, height, dark, layers }: Composition): Promise<void> {
  document.body.className = dark ? 'composition dark' : 'composition'
  document.body.replaceChildren()
  document.body.style.cssText = `width: ${width}px; height: ${height}px`
  for (const layer of layers) {
    const box = add(document.body, 'div', layer.as === 'window' ? 'window' : 'phone')
    box.style.cssText = `left: ${layer.x}px; top: ${layer.y}px; --px: ${layer.width / (layer.as === 'window' ? layer.css : 424)}px`
    if (layer.as === 'window') {
      box.style.width = `${layer.width}px`
      box.style.height = `${layer.height}px`
      await picture(box, layer.src)
      for (let i = 0; i < 3; i++) add(box, 'i', '')
      continue
    }
    const screen = add(box, 'div', `screen ${layer.as === 'locked' ? 'locked' : ''}`)
    add(screen, 'div', 'island')
    screen.insertAdjacentHTML('beforeend', STATUS)
    if (layer.as === 'phone') {
      add(screen, 'div', 'clock', '8:12')
      await picture(screen, layer.src)
      continue
    }
    // The night coast of the Logbook, with its lantern out to sea.
    const wall = document.createElement('canvas'), size = { width: 1206, height: 2622 }
    Object.assign(wall, size)
    const g = wall.getContext('2d')!, sky = g.createLinearGradient(0, 0, 0, size.height)
    sky.addColorStop(0, '#0d0e12')
    sky.addColorStop(0.62, '#191b21')
    sky.addColorStop(1, '#0c0d10')
    g.fillStyle = sky
    g.fillRect(0, 0, size.width, size.height)
    const { paint } = await coast(wall, { ...size, scale: 2.5, right: -190, bottom: 860, dark: true })
    paint(turning(21))
    screen.prepend(wall)
    add(screen, 'div', 'day', layer.day)
    add(screen, 'div', 'hour', layer.hour)
    const notice = add(screen, 'div', 'notice', `<div><time>${layer.ago}</time><b>${layer.title}</b></div><div>${layer.body}</div>`)
    await picture(notice, icon)
  }
  await document.fonts.ready
}
