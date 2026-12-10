/**
 * Creacion de tickets.
 *
 * Un ticket puede entrar por tres puertas: correo, formulario o API. Las tres
 * terminan en la misma fila de la tabla `ticket`, pero cada una tiene su propia
 * forma de recibir los datos y sus propias reglas de validacion. Todo lo que
 * llega se normaliza antes de tocar la base: sin espacios de sobra, sin correos
 * en mayusculas y sin campos obligatorios en blanco.
 */

import { CANALES, PRIORIDADES } from "./esquema.js";
import { ErrorValidacion } from "./errores.js";
import { calcularVencimiento } from "./sla.js";

/** Canales que aceptan creacion directa de tickets. */
export { CANALES };
export { ErrorValidacion };

/**
 * Patron de correo. No pretende cubrir el RFC completo: descarta lo que en la
 * practica llega mal escrito (sin arroba, sin dominio, con espacios).
 */
const PATRON_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Recorta un texto y devuelve cadena vacia si no vino nada. */
function texto(valor) {
  if (valor === undefined || valor === null) {
    return "";
  }
  return String(valor).trim();
}

/**
 * Normaliza un correo: recorta y pasa a minusculas. Devuelve `null` cuando no
 * hay correo, para que el campo quede vacio en la base en lugar de con basura.
 */
export function normalizarCorreo(valor) {
  const correo = texto(valor).toLowerCase();
  return correo === "" ? null : correo;
}

/** Exige un correo con forma valida o lanza un error de validacion. */
function exigirCorreo(valor, campo = "correo") {
  const correo = normalizarCorreo(valor);
  if (correo === null) {
    throw new ErrorValidacion("El correo es obligatorio.", campo);
  }
  if (!PATRON_CORREO.test(correo)) {
    throw new ErrorValidacion(`El correo "${correo}" no tiene un formato valido.`, campo);
  }
  return correo;
}

/** Exige un texto no vacio. */
function exigirTexto(valor, mensaje, campo) {
  const limpio = texto(valor);
  if (limpio === "") {
    throw new ErrorValidacion(mensaje, campo);
  }
  return limpio;
}

/**
 * Acepta un remitente con dos formas: solo el correo (`ana@ejemplo.com`) o el
 * formato de cabecera (`Ana Torres <ana@ejemplo.com>`). Devuelve el nombre y el
 * correo ya normalizados.
 */
export function separarRemitente(valor) {
  const original = texto(valor);
  if (original === "") {
    throw new ErrorValidacion("El remitente del correo es obligatorio.", "de");
  }

  const conNombre = original.match(/^(.*?)<([^>]+)>$/);
  if (conNombre) {
    const nombre = conNombre[1].replace(/^["']|["']$/g, "").trim();
    const correo = exigirCorreo(conNombre[2], "de");
    return { nombre: nombre === "" ? correo : nombre, correo };
  }

  const correo = exigirCorreo(original, "de");
  // Sin nombre visible se usa la parte local del correo como solicitante.
  return { nombre: correo.split("@")[0], correo };
}

/** Valida la prioridad contra la lista del esquema. */
function normalizarPrioridad(valor, porDefecto = "media") {
  const prioridad = texto(valor).toLowerCase();
  if (prioridad === "") {
    return porDefecto;
  }
  if (!PRIORIDADES.includes(prioridad)) {
    throw new ErrorValidacion(
      `La prioridad "${prioridad}" no es valida. Use una de: ${PRIORIDADES.join(", ")}.`,
      "prioridad",
    );
  }
  return prioridad;
}

/** Valida el canal contra la lista del esquema. */
function normalizarCanal(valor, porDefecto) {
  const canal = texto(valor).toLowerCase() || porDefecto;
  if (!CANALES.includes(canal)) {
    throw new ErrorValidacion(
      `El canal "${canal}" no es valido. Use uno de: ${CANALES.join(", ")}.`,
      "canal",
    );
  }
  return canal;
}

/**
 * Inserta el ticket con los datos ya normalizados y deja el renglon de creacion
 * en el historial. Devuelve el ticket completo tal como quedo guardado.
 */
export function crearTicket(conexion, datos = {}) {
  const asunto = exigirTexto(datos.asunto, "El asunto es obligatorio.", "asunto");
  const solicitante = exigirTexto(
    datos.solicitante,
    "El solicitante es obligatorio.",
    "solicitante",
  );
  const canal = normalizarCanal(datos.canal, "api");
  const prioridad = normalizarPrioridad(datos.prioridad);
  const descripcion = texto(datos.descripcion);
  const correo = normalizarCorreo(datos.correoSolicitante);
  if (correo !== null && !PATRON_CORREO.test(correo)) {
    throw new ErrorValidacion(
      `El correo "${correo}" no tiene un formato valido.`,
      "correoSolicitante",
    );
  }
  const agente = texto(datos.agente) || null;

  const fila = conexion
    .prepare(
      `INSERT INTO ticket (asunto, descripcion, solicitante, correo_solicitante,
                           canal, prioridad, agente)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
    )
    .get(asunto, descripcion, solicitante, correo, canal, prioridad, agente);

  conexion
    .prepare(
      `INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor)
       VALUES (?, 'creacion', NULL, NULL, ?, ?)`,
    )
    .run(fila.id, canal, solicitante);

  // Cada ticket nace con su vencimiento de SLA calculado segun la prioridad.
  calcularVencimiento(conexion, fila.id);

  return conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(fila.id);
}

/**
 * Ticket que llega por correo. El remitente viene en la cabecera `de`; si el
 * asunto viene vacio se usa un texto fijo para que la cola no muestre filas en
 * blanco. El cuerpo del mensaje pasa a la descripcion.
 */
export function crearDesdeCorreo(conexion, mensaje = {}) {
  const remitente = separarRemitente(mensaje.de);
  const asunto = texto(mensaje.asunto) || "(sin asunto)";
  return crearTicket(conexion, {
    asunto,
    descripcion: mensaje.cuerpo,
    solicitante: remitente.nombre,
    correoSolicitante: remitente.correo,
    canal: "correo",
    prioridad: mensaje.prioridad,
  });
}

/**
 * Ticket que llega por el formulario publico. Nombre, correo, asunto y mensaje
 * son obligatorios: el formulario no deja crear casos anonimos.
 */
export function crearDesdeFormulario(conexion, datos = {}) {
  const solicitante = exigirTexto(datos.nombre, "El nombre es obligatorio.", "nombre");
  const correo = exigirCorreo(datos.correo);
  const asunto = exigirTexto(datos.asunto, "El asunto es obligatorio.", "asunto");
  const descripcion = exigirTexto(datos.mensaje, "El mensaje es obligatorio.", "mensaje");
  return crearTicket(conexion, {
    asunto,
    descripcion,
    solicitante,
    correoSolicitante: correo,
    canal: "formulario",
    prioridad: datos.prioridad,
  });
}

/**
 * Ticket que entra por la API. Es la puerta mas flexible: el correo es
 * opcional, pero el solicitante y el asunto siguen siendo obligatorios.
 */
export function crearDesdeApi(conexion, datos = {}) {
  return crearTicket(conexion, {
    ...datos,
    canal: "api",
  });
}
