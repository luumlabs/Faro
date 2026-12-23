// Los rótulos del corto, como datos: el mismo corte en los dos idiomas (render.ts --lang en | es).
import type { CapId } from './timing.ts'

export type Lang = 'en' | 'es'

export interface Words {
  /** La noche. */
  night: string
  /** El haz. */
  light: string
  /** El amanecer: lo mismo que dice la Bitácora de la app cuando no hay nada que te espere. */
  calm: string
  /** El faro llega a la app. */
  home: string
  /** Los momentos de la app. */
  beats: Record<CapId, string>
  /** El cierre: la línea bajo el nombre y dónde vive. */
  line: string
  where: string
  /** La tarjeta del corte corto (render.ts --cut … --title-card): lo primero que se ve del recorrido del README. */
  tour: string
  /** Los tres botones dibujados de la cabecera del README (render.ts --buttons). */
  buttons: { mac: string; iphone: string; film: string }
  /** La imagen para compartir el repositorio (render.ts --social): una línea bajo el nombre y dónde vive. */
  social: { line: string; where: string }
  /** El pequeño momento pintado de la Mac (mac): lo que dice la píldora de Faro (native/macctl OverlayText.swift
   *  pillTitle y pillStop) y la cabecera de la hoja de cálculo que rellena, sin marca de nadie. */
  mac: { pill: string; stop: string; sheet: string; cols: [string, string, string] }
  /** La pantalla de bloqueo del iPhone que pinta el corto (codigo): «ahora», sobre el aviso de Faro. Las palabras del
   *  aviso y el día son los de la captura (shots/capture.mjs, meta['ph-codigo-a'].notice). */
  lock: { now: string }
}

export const WORDS: Record<Lang, Words> = {
  en: {
    night: 'Too much to keep afloat.',
    light: 'A light that works for you.',
    calm: 'All calm.',
    home: 'This is Faro. It lives on your Mac.',
    beats: {
      dia: 'It knows what your day holds.',
      hecho: 'And it logs what it has already done.',
      vivo: 'It browses for you, and you can watch.',
      articulos: 'What it finds, you read right here.',
      grafica: 'Your numbers, drawn so you can read them.',
      laminas: 'When slides say it better, you choose on them.',
      mac: "It uses your Mac's apps. Esc twice stops it.",
      prueba: 'And it shows you, step by step, how it went.',
      aparte: 'Faro suggests a new chat. You decide.',
      recuerda: 'It remembers what matters to you.',
      bolsillo: 'On your Mac. In your pocket.',
      archivos: 'It brings you anything from your Mac.',
      codigo: 'It asks for a code when only you have it.',
      pregunta: 'When it isn’t sure, it asks. You just tap.',
      compra: 'It finds what you need.',
      pagar: 'And it pays only with your Face ID.',
      encargo: 'Your yes can wait for the right price.',
      significado: 'It searches your memories by meaning, on your Mac.',
      cofre: 'And your secrets stay yours.',
    },
    line: 'A quiet light for everything you carry.',
    where: 'Mac · iPhone · iPad',
    tour: 'Faro, in a minute',
    buttons: { mac: 'Faro for Mac', iphone: 'iPhone & iPad', film: 'Watch the film' },
    social: { line: 'Hand it an errand. It does it on your Mac.', where: 'Mac · iPhone · iPad · open source' },
    mac: { pill: 'Faro is using your Mac · Esc twice to stop', stop: 'Stop', sheet: 'Expenses 2026 · October', cols: ['Date', 'Supplier', 'Amount'] },
    lock: { now: 'now' },
  },
  es: {
    night: 'Demasiado que mantener a flote.',
    light: 'Una luz que trabaja por ti.',
    calm: 'Todo en calma.',
    home: 'Esto es Faro. Vive en tu Mac.',
    beats: {
      dia: 'Sabe lo que trae tu día.',
      hecho: 'Y apunta lo que ya hizo por ti.',
      vivo: 'Navega por ti, y puedes mirar.',
      articulos: 'Lo que encuentra lo lees aquí mismo.',
      grafica: 'Tus números, dibujados para que se entiendan.',
      laminas: 'Si se entiende mejor en láminas, eliges ahí mismo.',
      mac: 'Usa las apps de tu Mac. Esc dos veces lo para.',
      prueba: 'Y te enseña, paso a paso, cómo quedó.',
      aparte: 'Faro propone otra sesión. Tú decides.',
      recuerda: 'Recuerda lo que te importa.',
      bolsillo: 'En tu Mac. En tu bolsillo.',
      archivos: 'Te trae lo que tengas en tu Mac.',
      codigo: 'Si solo tú tienes el código, te lo pide.',
      pregunta: 'Si duda, te pregunta. Tú solo tocas.',
      compra: 'Te busca lo que necesitas.',
      pagar: 'Y solo paga con tu Face ID.',
      encargo: 'Tu sí puede esperar al precio justo.',
      significado: 'Busca en tus recuerdos por su sentido, en tu Mac.',
      cofre: 'Y tus secretos siguen siendo tuyos.',
    },
    line: 'Una luz tranquila para todo lo que llevas.',
    where: 'Mac · iPhone · iPad',
    tour: 'Faro, en un minuto',
    buttons: { mac: 'Faro para Mac', iphone: 'iPhone y iPad', film: 'Ver el corto' },
    social: { line: 'Dale un encargo. Lo hace en tu Mac.', where: 'Mac · iPhone · iPad · código abierto' },
    mac: { pill: 'Faro está usando tu Mac · Esc dos veces para parar', stop: 'Parar', sheet: 'Gastos 2026 · Octubre', cols: ['Fecha', 'Proveedor', 'Importe'] },
    lock: { now: 'ahora' },
  },
}
