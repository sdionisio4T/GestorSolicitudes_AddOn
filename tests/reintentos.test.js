// Ronda siguiente de los envios en curso: como se programa el activador
// de reintentos y que muestra la tarjeta de estado.

const test = require('node:test');
const assert = require('node:assert');
const { cargarGs } = require('./cargar-gs');

const gs = cargarGs({ console: { log() {}, warn() {}, error() {} } });
const hora = (ms) => 'H' + ms;
const C = gs.REINTENTOS_CONFIG;

// ScriptApp y PropertiesService minimos. rechazos: mensajes de error que
// Google devuelve en cada create(), en orden (null = acepta).
function dobles(rechazos = [], triggersPrevios = []) {
  const props = {};
  const creados = [];
  const triggers = triggersPrevios.slice();
  let i = 0;
  gs.PropertiesService = {
    getUserProperties: () => ({
      getProperty: (k) => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = v; },
      deleteProperty: (k) => { delete props[k]; }
    })
  };
  gs.ScriptApp = {
    EventType: { CLOCK: 'CLOCK' },
    getProjectTriggers: () => triggers,
    deleteTrigger: (t) => { triggers.splice(triggers.indexOf(t), 1); },
    newTrigger: (handler) => {
      const t = { handler, ms: null };
      const b = {
        timeBased: () => b,
        after: (ms) => { t.ms = ms; return b; },
        create: () => {
          const err = rechazos[i++];
          if (err) throw new Error(err);
          creados.push(t);
          triggers.push({ getHandlerFunction: () => handler, getEventType: () => 'CLOCK' });
        }
      };
      return b;
    }
  };
  return { props, creados, activador: () => JSON.parse(props[C.CLAVE_ACTIVADOR]) };
}

test('programa la ronda siguiente y lo anota', () => {
  const d = dobles();
  const r = gs.crearTriggerReintento('activador');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(d.creados[0].ms, C.DELAY_TRIGGER_MS);
  assert.strictEqual(d.activador().estado, 'programado');
  assert.strictEqual(d.activador().desde, 'activador');
});

test('si Google pide una hora, la deja para dentro de una hora', () => {
  const d = dobles(['Clock events must be scheduled at least 1 hour(s) apart']);
  const r = gs.crearTriggerReintento('activador');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.motivo, 'a_la_hora');
  assert.strictEqual(d.creados[0].ms, C.ESPERA_HORA_MS);
  assert.strictEqual(d.activador().estado, 'a_la_hora');
});

test('otro rechazo de Google queda anotado como error', () => {
  const d = dobles(['Service unavailable']);
  const r = gs.crearTriggerReintento('activador');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(d.creados.length, 0);
  assert.strictEqual(d.activador().estado, 'error');
  assert.strictEqual(d.activador().detalle, 'Service unavailable');
});

test('si ya hay un activador no crea otro ni cambia lo anotado', () => {
  const previo = { getHandlerFunction: () => 'reintentarCopiaPendiente', getEventType: () => 'CLOCK' };
  const d = dobles([], [previo]);
  const r = gs.crearTriggerReintento('envío');
  assert.strictEqual(r.motivo, 'ya_hay_uno');
  assert.strictEqual(d.creados.length, 0);
  assert.strictEqual(d.props[C.CLAVE_ACTIVADOR], undefined);
});

test('tarjeta: corriendo o recien programado sigue solo', () => {
  const ahora = 10000000;
  let r = gs.textoRondaSiguiente_({ estado: 'corriendo', en: ahora - 60000 }, false, ahora, hora);
  assert.strictEqual(r.continuar, false);
  r = gs.textoRondaSiguiente_({ estado: 'programado', en: ahora - 5000 }, true, ahora, hora);
  assert.strictEqual(r.continuar, false);
});

test('tarjeta: a la hora, cortado, error o sin activador piden reanudar', () => {
  const ahora = 10000000;
  const casos = [
    [{ estado: 'a_la_hora', en: ahora + 3600000 }, true, /para las H/],
    [{ estado: 'programado', en: ahora - C.PROGRAMADO_MAX_MS - 1 }, true, /no arrancó/],
    [{ estado: 'corriendo', en: ahora - C.CORRIENDO_MAX_MS - 1 }, false, /se cortó/],
    [{ estado: 'sin_cupo', en: ahora, detalle: 'ya hay 15' }, false, /demasiadas tareas/],
    [{ estado: 'error', en: ahora, detalle: 'x' }, false, /no dejó programar/],
    [null, false, /No hay ronda/]
  ];
  for (const [act, hay, texto] of casos) {
    const r = gs.textoRondaSiguiente_(act, hay, ahora, hora);
    assert.strictEqual(r.continuar, true, JSON.stringify(act));
    assert.match(r.texto, texto);
  }
});

test('mientras una ronda copia, Actualizar deja lista la siguiente una sola vez', () => {
  const ahora = 10000000;
  const corriendo = { estado: 'corriendo', en: ahora - 60000 };
  assert.strictEqual(gs.debeAdelantarReintento_(corriendo, false, ahora), true);
  assert.strictEqual(gs.debeAdelantarReintento_(corriendo, true, ahora), false);
  assert.strictEqual(gs.debeAdelantarReintento_({ ...corriendo, siguienteEn: ahora + 1000 }, false, ahora), false);
  assert.strictEqual(gs.debeAdelantarReintento_({ ...corriendo, siguienteEn: -1 }, false, ahora), false);
  assert.strictEqual(gs.debeAdelantarReintento_({ estado: 'corriendo', en: ahora - C.CORRIENDO_MAX_MS }, false, ahora), false);
  assert.strictEqual(gs.debeAdelantarReintento_({ estado: 'programado', en: ahora }, false, ahora), false);
  assert.strictEqual(gs.debeAdelantarReintento_(null, false, ahora), false);
});

test('la ronda siguiente se programa para cuando termina la que copia', () => {
  const ahora = 10000000;
  const r = gs.retrasoAdelantoReintento_({ en: ahora - 60000 }, ahora);
  assert.strictEqual(r, C.PRESUPUESTO_POR_TRIGGER_MS + C.MARGEN_FIN_MS - 60000);
  assert.strictEqual(gs.retrasoAdelantoReintento_({ en: ahora - 3600000 }, ahora), C.DELAY_TRIGGER_MS);
  const t = gs.textoRondaSiguiente_({ estado: 'corriendo', en: ahora - 60000, siguienteEn: ahora + r }, true, ahora, hora);
  assert.strictEqual(t.continuar, false);
  assert.match(t.texto, /ya está lista/);
});

test('programar con retraso lo pasa a Google', () => {
  const d = dobles();
  gs.crearTriggerReintento('panel', 200000);
  assert.strictEqual(d.creados[0].ms, 200000);
});

test('con un clic, la ronda dejada para la hora se reemplaza por una ya', () => {
  const previo = { getHandlerFunction: () => 'reintentarCopiaPendiente', getEventType: () => 'CLOCK' };
  const d = dobles([], [previo]);
  d.props[C.CLAVE_ACTIVADOR] = JSON.stringify({ estado: 'a_la_hora', en: 1 });
  const r = gs.crearTriggerReintento('envío');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.motivo, undefined);
  assert.strictEqual(d.creados[0].ms, C.DELAY_TRIGGER_MS);
  assert.strictEqual(d.activador().estado, 'programado');
});

test('desde el activador no se toca la ronda dejada para la hora', () => {
  const previo = { getHandlerFunction: () => 'reintentarCopiaPendiente', getEventType: () => 'CLOCK' };
  const d = dobles([], [previo]);
  d.props[C.CLAVE_ACTIVADOR] = JSON.stringify({ estado: 'a_la_hora', en: 1 });
  assert.strictEqual(gs.crearTriggerReintento('activador').motivo, 'ya_hay_uno');
  assert.strictEqual(d.creados.length, 0);
});
