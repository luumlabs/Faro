// What a step was for, said as something under way (src/components/chat/doing.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deed, underWay } from '../src/components/chat/doing.ts'

const all = (pairs: Record<string, string | undefined>) => {
  for (const [said, under] of Object.entries(pairs)) assert.equal(underWay(said), under, said)
}

test('a purpose in Spanish is said as under way, whatever its verb', () => {
  all({
    'Guardar la reserva': 'Guardando la reserva',
    'Ver las salidas del viernes': 'Viendo las salidas del viernes',
    'Elegir la salida de las 08:15': 'Eligiendo la salida de las 08:15',
    'Añadir a la cesta': 'Añadiendo a la cesta',
    'Pedir una copia': 'Pidiendo una copia',
    'Seguir': 'Siguiendo',
    'Conseguir el recibo': 'Consiguiendo el recibo',
    'Distinguir las dos tarifas': 'Distinguiendo las dos tarifas',
    'Leer el aviso': 'Leyendo el aviso',
    'Traer los datos': 'Trayendo los datos',
    'Incluir el equipaje': 'Incluyendo el equipaje',
    'Oír la grabación': 'Oyendo la grabación',
    'Sonreír a la cámara': 'Sonriendo a la cámara',
    'Ir a la caja': 'Yendo a la caja',
    'Venir de vuelta': 'Viniendo de vuelta',
    'Corregir el asunto': 'Corrigiendo el asunto',
    'Repetir la búsqueda': 'Repitiendo la búsqueda',
    'Sugerir otra hora': 'Sugiriendo otra hora',
    'Poder verlo todo': 'Pudiendo verlo todo',
    'Dormir la pantalla': 'Durmiendo la pantalla',
    'Permitir las cookies': 'Permitiendo las cookies',
    'Subir el vídeo': 'Subiendo el vídeo',
    'Enviar el formulario.': 'Enviando el formulario',
    'pagar': 'Pagando',
  })
})

test('what hangs from the verb, what stands before it and what is joined to it go with it', () => {
  all({
    'Verlo en grande': 'Viéndolo en grande',
    'Guardarla en favoritos': 'Guardándola en favoritos',
    'Darse de baja': 'Dándose de baja',
    'Primero: guardar el filtro': 'Guardando el filtro',
    'Después, abrir el correo': 'Abriendo el correo',
    'para ver el total': 'Viendo el total',
    'Rellenar y pagar el pedido': 'Rellenando y pagando el pedido',
    'Abrir el menú y elegir Pago': 'Abriendo el menú y eligiendo Pago',
    // What hangs from another verb stays as it was said.
    'Ver cómo entrar y salir': 'Viendo cómo entrar y salir',
    'Ir a la pantalla de revisión del pedido para ver el total antes de pagar': 'Yendo a la pantalla de revisión del pedido para ver el total antes de pagar',
    // A thing after «y» is a thing.
    'Elegir fecha y lugar': 'Eligiendo fecha y lugar',
  })
})

test('in English too', () => {
  all({
    'Read the article': 'Reading the article',
    'Open the editor': 'Opening the editor',
    'Save the booking': 'Saving the booking',
    'See the departures': 'Seeing the departures',
    'Choose the 8:15 sailing': 'Choosing the 8:15 sailing',
    'Submit the form': 'Submitting the form',
    'Get the receipt': 'Getting the receipt',
    'Reply to Marta': 'Replying to Marta',
    'to go back': 'Going back',
    'Clear the filters': 'Clearing the filters',
    'Fill and submit the form': 'Filling and submitting the form',
    'Open the menu and choose Payment': 'Opening the menu and choosing Payment',
    'Check price and order number': 'Checking price and order number',
  })
})

test('what is not a verb it knows is left as it is: nothing is made up', () => {
  for (const said of ['Pedido', 'Lugar de recogida', 'Mar en calma', 'Par de zapatos', 'Parte del jueves', 'Charla del viernes', 'Suerte', 'Alquiler del coche', 'Primer viernes', 'Cualquier hora', 'Líder', 'User menu', 'Her profile', 'Calendar view', 'Their page', 'Choisir une date', 'Réserver la table', '', 'x', '…', '確定'])
    assert.equal(underWay(said), undefined, said)
})

test('a deed to ask for: the sentence without what comes before its verb, and in which language', () => {
  assert.deepEqual(deed('Crear el evento «Cena»'), { words: 'crear el evento «Cena»', lang: 'es' })
  assert.deepEqual(deed('Primero: para enviar la reserva.'), { words: 'enviar la reserva', lang: 'es' })
  assert.deepEqual(deed('Pasarte el control del navegador'), { words: 'pasarte el control del navegador', lang: 'es' })
  assert.deepEqual(deed('Run the shortcut “Lights”'), { words: 'run the shortcut “Lights”', lang: 'en' })
  assert.deepEqual(deed('to forget a memory'), { words: 'forget a memory', lang: 'en' })
  for (const said of ['Tu día está listo', 'Comentario de Reddit', '3 pasos en la tienda', 'Réserver la table', '']) assert.equal(deed(said), undefined, said)
})
