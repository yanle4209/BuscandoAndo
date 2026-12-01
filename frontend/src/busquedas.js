/**
 * Busquedas del propio visitante: historial y utilidades de texto.
 *
 * El historial vive en el localStorage del DISPOSITIVO y no sale de
 * ahi: el backend solo guarda contadores agregados por dia (uso.
 * TerminoDia), nunca que tecleo cada quien. Por eso este modulo es
 * tambien la linea roja del desplegable: lo que se enseña como
 * "tus busquedas recientes" es solo lo que hay en este almacenamiento.
 *
 * Dos reglas de formato que se cuidan aqui:
 *
 * * lo que se guarda es lo que se tecleo, con sus tildes y su caja,
 *   porque es como lo volvera a reconocer;
 * * el DESDUPE si normaliza (minusculas y sin tildes): "Panadería",
 *   "panaderia" y "PANADERIA" son la misma busqueda y no deben
 *   aparecer tres veces.
 */

const CLAVE = 'buscandoando.recientes';

// Tope del historial: mas de ocho y el desplegable deja de leerse de
// un vistazo (y en movil ocupa mas que la propia barra).
const TOPE = 8;

/** Minusculas y sin tildes: la clave con la que se compara. */
export function normalizar(valor) {
  return (valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('es');
}

/** Las busquedas guardadas, de la mas reciente a la mas antigua. */
export function recientes() {
  try {
    const crudo = JSON.parse(localStorage.getItem(CLAVE) || '[]');
    if (!Array.isArray(crudo)) return [];
    return crudo.filter((t) => typeof t === 'string' && t.trim());
  } catch {
    // localStorage bloqueado (modo privado) o dato corrompido: sin
    // historial, pero tampoco error.
    return [];
  }
}

/**
 * Apunta `texto` como la ULTIMA busqueda y devuelve el historial.
 *
 * Se guarda al lanzar la busqueda (y no mientras se teclea): un
 * borrador que nadie envio no es una busqueda. El tope recorta por
 * el final, que es lo mas viejo.
 */
export function guardarReciente(texto) {
  const limpio = (texto || '').replace(/\s+/g, ' ').trim();
  if (!limpio) return recientes();
  const clave = normalizar(limpio);
  if (!clave) return recientes();
  const resto = recientes().filter((t) => normalizar(t) !== clave);
  const lista = [limpio, ...resto].slice(0, TOPE);
  try {
    localStorage.setItem(CLAVE, JSON.stringify(lista));
  } catch {
    // Sin almacenamiento no hay historial que guardar.
  }
  return lista;
}

/** Borra el historial entero (boton "Borrar" del desplegable). */
export function borrarRecientes() {
  try {
    localStorage.removeItem(CLAVE);
  } catch {
    // Nada que hacer sin almacenamiento.
  }
  return [];
}
