import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageGate } from '../src/tools/page-gate.ts'

const story = 'Fourteen new sets of bowls went on display at the open air market after the collection returned from the county museum. Two restorers recorded the maker of every bowl on a separate numbered card before carrying the pieces into the market hall.'

test('what a site sends in place of its page is recognised in Spanish and English', () => {
  for (const [gate, title, text] of [
    ['wall', 'La reforma de las pensiones', 'El Gobierno anunció ayer la reforma.\n\nPara seguir leyendo, hazte Premium. Suscríbete para seguir leyendo este artículo.'],
    ['wall', 'Pension reform', 'The government announced the reform.\n\nSubscribe to continue reading. Already a subscriber? Sign in.'],
    ['wall', 'Subscriber page', 'Subscribe to read this article. Sign in to see licensed content.'],
    ['wall', 'Subscriber page', 'Subscribe to continue reading\n' + 'Review your subscription and manage billing here. '.repeat(40)],
    ['wall', 'El taller', 'Este contenido es exclusivo para suscriptores.'],
    ['wall', 'Aviso de cookies', 'Para acceder a este contenido acepta las cookies o suscríbete.'],
    ['wall', 'Sign in to continue', 'Continue with your membership.'],
    ['check', 'Un momento…', 'Verifique que usted es un ser humano completando la acción a continuación. www.sitio.example necesita revisar la seguridad de su conexión antes de proceder.'],
    ['check', 'Just a moment...', 'Verify you are human by completing the action below.'],
    ['check', 'Attention Required! | Guard', 'Sorry, you have been blocked'],
    ['check', 'reddit.com', "You've been blocked by network security.\n\nTo continue, log in to your account"],
    ['script', 'App', 'You need to enable JavaScript to run this app.'],
    ['missing', 'Página no encontrada', 'Lo sentimos, la página que buscas no existe.'],
    ['missing', '404 Not Found', 'nginx'],
    ['missing', 'Museo del barro', 'Sorry, the page you are looking for does not exist.'],
  ] as const) assert.equal(pageGate(title, text), gate, title + ' · ' + text.slice(0, 60))
})

test('a page about those things, or one that ends asking for a subscription, is a page', () => {
  for (const [title, text] of [
    ['Market report', story + '\nSubscribe to read this article.'],
    ['The fair', 'Visitors can buy a subscription to the local fair. Members receive a full timetable.'],
    ['Access denied: how a village lost its beach', story.repeat(8)],
    ['Un momento para recordar', story],
    ['Página no encontrada: por qué se rompen los enlaces', story.repeat(8)],
    ['How to verify a caller', 'Verify you are human checks are shown to visitors.\n' + story.repeat(8)],
    ['Enable JavaScript in your browser', 'Enable JavaScript from the settings of your browser.\n' + story.repeat(8)],
    ['Bowls', ''],
  ]) assert.equal(pageGate(title!, text!), undefined, title)
})
