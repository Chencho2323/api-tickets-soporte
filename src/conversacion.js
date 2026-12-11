/**
 * Comentarios y etiquetas de un ticket.
 *
 * Los comentarios son la conversacion con el solicitante (o una nota interna,
 * si se marcan como tal) y las etiquetas clasifican el caso para encontrarlo
 * despues. Cada uno deja su renglon en el historial para que la trazabilidad
 * del ticket no dependa de nadie.
 */

import { ErrorValidacion } from "./errores.js";
import { obtenerTicket } from "./asignacion.js";

/** Recorta un texto y devuelve cadena vacia si no vino nada. */
function texto(valor) {
  if (valor === undefined || valor === null) {
    return "";
  }
  return String(valor).trim();
}

/** Anota un cambio en el historial con el autor que lo hizo. */
function anotar(conexion, ticketId, tipo, campo, anterior, nuevo, autor) {
  conexion
    .prepare(
      `INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(ticketId, tipo, campo, anterior, nuevo, autor);
}

/**
 * Agrega un comentario al ticket. El cuerpo es obligatorio; `interno` decide si
 * el solicitante lo ve o si es una nota solo para el equipo. La primera nota de
 * un ticket en `nuevo` marca la fecha de primera respuesta del SLA.
 */
export function agregarComentario(conexion, id, datos = {}) {
  const ticket = obtenerTicket(conexion, id);
  const autor = texto(datos.autor);
  if (autor === "") {
    throw new ErrorValidacion("El autor del comentario es obligatorio.", "autor");
  }
  const cuerpo = texto(datos.cuerpo);
  if (cuerpo === "") {
    throw new ErrorValidacion("El comentario no puede estar vacio.", "cuerpo");
  }
  const interno = datos.interno === true || datos.interno === 1 ? 1 : 0;

  const fila = conexion
    .prepare("INSERT INTO comentario (ticket_id, autor, cuerpo, interno) VALUES (?, ?, ?, ?) RETURNING id")
    .get(ticket.id, autor, cuerpo, interno);

  anotar(conexion, ticket.id, "comentario", "cuerpo", null, interno ? "nota interna" : "respuesta", autor);

  // La primera respuesta publica cierra el reloj de la primera respuesta.
  if (interno === 0 && !ticket.fecha_primera_respuesta) {
    conexion
      .prepare(
        `UPDATE ticket
            SET fecha_primera_respuesta = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                fecha_actualizacion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?`,
      )
      .run(ticket.id);
  }

  return conexion.prepare("SELECT * FROM comentario WHERE id = ?").get(fila.id);
}

/**
 * Lista los comentarios del ticket en orden de llegada. Con `incluirInternos`
 * en falso se ocultan las notas internas, que es lo que veria el solicitante.
 */
export function listarComentarios(conexion, id, filtros = {}) {
  const ticket = obtenerTicket(conexion, id);
  const soloPublicos = filtros.incluirInternos ? "" : " AND interno = 0";
  return conexion
    .prepare(`SELECT * FROM comentario WHERE ticket_id = ?${soloPublicos} ORDER BY fecha_creacion, id`)
    .all(ticket.id);
}

/** Normaliza el nombre de una etiqueta: recorta, pasa a minusculas y une espacios. */
function normalizarEtiqueta(valor) {
  return texto(valor).toLowerCase().replace(/\s+/g, " ");
}

/**
 * Pone una etiqueta al ticket. Si la etiqueta no existe se crea; si ya estaba
 * puesta no se duplica. Devuelve la etiqueta tal como quedo guardada.
 */
export function etiquetar(conexion, id, nombre, autor = "sistema") {
  const ticket = obtenerTicket(conexion, id);
  const limpio = normalizarEtiqueta(nombre);
  if (limpio === "") {
    throw new ErrorValidacion("El nombre de la etiqueta es obligatorio.", "nombre");
  }

  let etiqueta = conexion.prepare("SELECT * FROM etiqueta WHERE nombre = ?").get(limpio);
  if (!etiqueta) {
    const fila = conexion
      .prepare("INSERT INTO etiqueta (nombre) VALUES (?) RETURNING id")
      .get(limpio);
    etiqueta = conexion.prepare("SELECT * FROM etiqueta WHERE id = ?").get(fila.id);
  }

  const yaPuesta = conexion
    .prepare("SELECT 1 AS existe FROM ticket_etiqueta WHERE ticket_id = ? AND etiqueta_id = ?")
    .get(ticket.id, etiqueta.id);
  if (yaPuesta) {
    return etiqueta;
  }

  conexion
    .prepare("INSERT INTO ticket_etiqueta (ticket_id, etiqueta_id) VALUES (?, ?)")
    .run(ticket.id, etiqueta.id);
  anotar(conexion, ticket.id, "etiqueta", "etiqueta", null, etiqueta.nombre, texto(autor) || "sistema");
  return etiqueta;
}

/** Lista las etiquetas puestas a un ticket, en orden alfabetico. */
export function listarEtiquetas(conexion, id) {
  const ticket = obtenerTicket(conexion, id);
  return conexion
    .prepare(
      `SELECT e.* FROM etiqueta e
         JOIN ticket_etiqueta te ON te.etiqueta_id = e.id
        WHERE te.ticket_id = ?
        ORDER BY e.nombre`,
    )
    .all(ticket.id);
}

/** Quita una etiqueta del ticket. Devuelve `true` si estaba puesta. */
export function quitarEtiqueta(conexion, id, nombre, autor = "sistema") {
  const ticket = obtenerTicket(conexion, id);
  const limpio = normalizarEtiqueta(nombre);
  const etiqueta = conexion.prepare("SELECT * FROM etiqueta WHERE nombre = ?").get(limpio);
  if (!etiqueta) {
    return false;
  }
  const resultado = conexion
    .prepare("DELETE FROM ticket_etiqueta WHERE ticket_id = ? AND etiqueta_id = ?")
    .run(ticket.id, etiqueta.id);
  if (resultado.changes === 0) {
    return false;
  }
  anotar(conexion, ticket.id, "etiqueta", "etiqueta", etiqueta.nombre, null, texto(autor) || "sistema");
  return true;
}

/** Historial completo del ticket, del cambio mas viejo al mas reciente. */
export function listarHistorial(conexion, id) {
  const ticket = obtenerTicket(conexion, id);
  return conexion
    .prepare("SELECT * FROM historial WHERE ticket_id = ? ORDER BY fecha, id")
    .all(ticket.id);
}
