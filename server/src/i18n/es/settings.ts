// What she reads when a change of a setting is refused, and when one of hers is put to her (settings/registry.ts).
export default {
  unknown: 'No conozco el ajuste «{name}».',
  invalid: 'Ese valor no vale para «{name}».',
  ownRoute: '«{name}» no se cambia aquí: tiene su propio paso, con su propia comprobación.',
  notFromChat: '«{name}» no se cambia desde el chat.',
  si: 'Sí',
  no: 'No',
  preguntaMirar: '¿Miro en {names} cuando trabajo por mi cuenta? Solo para leer.',
  preguntaTope: '¿Subo a {cuanto} al día lo que puedo gastar trabajando por mi cuenta? Ahora son {antes}.',
  preguntaSinTope: '¿Quito el tope de lo que puedo gastar al día trabajando por mi cuenta? Ahora son {antes}.',
  preguntaRepaso: { one: '¿Repaso tu correo, tu agenda y tus pendientes cada hora? Ahora, cada {antes} horas.', other: '¿Repaso tu correo, tu agenda y tus pendientes cada {n} horas? Ahora, cada {antes} horas.' },
  preguntaRepasoApagado: { one: '¿Repaso tu correo, tu agenda y tus pendientes cada hora?', other: '¿Repaso tu correo, tu agenda y tus pendientes cada {n} horas?' },
  preguntaMemoria: '¿Dejo que {model}, de {provider}, lea tus conversaciones para recordarlas?',
  preguntaBuscadores: '¿Vuelvo a buscar en todos los buscadores, y no solo en DuckDuckGo?',
  preguntaBloqueada: '¿Sigo usando tus apps en segundo plano cuando la pantalla está bloqueada?',
  preguntaPantalla: '¿Dejo la pantalla de tu Mac siempre encendida? Así no se bloquea sola.',
  preguntaCodigos: '¿Leo los códigos que te lleguen por Mensajes y correo, para ponerlos donde los pidan?',
}
