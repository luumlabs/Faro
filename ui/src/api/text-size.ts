/*
 * The text size she chose in iOS (its settings, or Control Center). WebKit gives it as the size of the system's own
 * body font: 17 px, the way an iPhone comes. Everything here is measured in `rem`, so the root takes the same
 * proportion and the whole page follows it together: Faro's answers, her words, the lists, a table inside an answer.
 */

const USUAL = 17
/** Past this a page as narrow as a phone's loses its shape; under the usual size its smallest labels cannot be read. */
const MOST = 1.5

/** On iOS: the page in the size she chose, from now on. */
export function followTextSize() {
  const letter = document.createElement('i')
  letter.style.cssText = 'font: -apple-system-body; position: fixed; width: 1em; height: 1em; visibility: hidden; pointer-events: none'
  document.body.append(letter)
  const follow = () => {
    const chosen = parseFloat(getComputedStyle(letter).fontSize) || USUAL
    document.documentElement.style.fontSize = `${100 * Math.min(MOST, Math.max(1, chosen / USUAL))}%`
  }
  follow()
  // Its box is as big as the letter, so it changes with it, also while Faro is on screen.
  new ResizeObserver(follow).observe(letter)
}
