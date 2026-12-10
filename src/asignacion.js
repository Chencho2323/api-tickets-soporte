/**
 * Asignacion, prioridad y estados de un ticket.
 *
 * Estas tres operaciones son las que mueven la cola de la mesa de ayuda: a
 * quien le toca el caso, que tan urgente es y en que punto del ciclo va. Cada
 * cambio deja su renglon en el historial, con el autor, para que la trazabilidad
 * no dependa de la memoria de nadie.
 *
 * Las reglas de transicion viven aca y no en la base: la base solo admite los
 * valores conocidos, la logica decide cuales combinaciones tienen sentido.
 */

import { ESTADOS, PRIORIDADES } from "./esquema.js";
import { ErrorValidacion } from "./errores.js";
import { calcularVencimiento } from "./sla.js";

/** Peso de cada prioridad para ordenar la cola. Mayor numero, mas urgente. */
export const PESO_PRIORIDAD = {
  baja: 1,
  media: 2,
  alta: 3,
  urgente: 4,
};

/** Peso de cada estado segun el avance del ciclo de vida. */
export const PESO_ESTADO = {
  nuevo: 1,
  abierto: 2,
  en_progreso: 3,
  pendiente: 4,
  resuelto: 5,
  cerrado: 6,
};

/**
 * Transiciones permitidas. Un ticket no salta de `nuevo` a `resuelto` sin
 * pasar por trabajo real, y uno cerrado solo se reabre a `abierto`.
 */
export const TRANSICIONES = {
  nuevo: ["abierto", "cerrado"],
  abierto: ["en_progreso", "pendiente", "cerrado"],
  en_progreso: ["pendiente", "resuelto", "abierto"],
  pendiente: ["en_progreso", "resuelto", "cerrado"],
  resuelto: ["cerrado", "abierto"],
  cerrado: ["abierto"],
};

/** Estados que exigen un agente asignado antes de entrar. */
const ESTADOS_CON_AGENTE = ["en_progreso", "resuelto"];

/** Estados que marcan la resolucion y por tanto cierran el reloj del SLA. */
const ESTADOS_RESUELTOS = ["resuelto", "cerrado"];

/** Recorta un texto y devuelve cadena vacia si no vino nada. */
function texto(valor) {
  if (valor === undefined || valor === null) {
    return "";
  }
  return String(valor).trim();
}

/** Exige una prioridad conocida y la devuelve en minusculas. */
function validarPrioridad(valor) {
  const prioridad = texto(valor).toLowerCase();
  if (prioridad === "") {
    throw new ErrorValidacion("La prioridad es obligatoria.", "prioridad");
  }
  if (!PRIORIDADES.includes(prioridad)) {
    throw new ErrorValidacion(
      `La prioridad "${prioridad}" no es valida. Use una de: ${PRIORIDADES.join(", ")}.`,
      "prioridad",
    );
  }
  return prioridad;
}

/** Exige un estado conocido y lo devuelve en minusculas. */
function validarEstado(valor) {
  const estado = texto(valor).toLowerCase();
  if (estado === "") {
    throw new ErrorValidacion("El estado es obligatorio.", "estado");
  }
  if (!ESTADOS.includes(estado)) {
    throw new ErrorValidacion(
      `El estado "${estado}" no es valido. Use uno de: ${ESTADOS.join(", ")}.`,
      "estado",
    );
  }
  return estado;
}

/** Busca un ticket o lanza un error con el id, que es el dato util para quien llama. */
export function obtenerTicket(conexion, id) {
  const ticketId = Number(id);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    throw new ErrorValidacion(`El ticket "${id}" no es un id valido.`, "id");
  }
  const ticket = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticketId);
  if (!ticket) {
    throw new ErrorValidacion(`El ticket ${ticketId} no existe.`, "id");
  }
  return ticket;
}

/** Marca la fecha de actualizacion en el momento del cambio. */
function tocarActualizacion(conexion, ticketId) {
  conexion
    .prepare("UPDATE ticket SET fecha_actualizacion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
    .run(ticketId);
}

/**
 * Ultimo id del historial. Se toma antes de tocar el ticket porque los triggers
 * de estado y prioridad insertan su propio renglon en el mismo UPDATE.
 */
function marcaHistorial(conexion) {
  return conexion.prepare("SELECT COALESCE(MAX(id), 0) AS maximo FROM historial").get().maximo;
}

/**
 * Anota un cambio en el historial. Si la base ya lo escribio (los triggers de
 * estado y prioridad lo hacen), solo corrige el autor para no dejar dos
 * renglones del mismo cambio. `desde` es la marca tomada antes del UPDATE.
 */
function registrarCambio(conexion, ticketId, tipo, campo, anterior, nuevo, autor, desde) {
  const escritas = conexion
    .prepare("SELECT id FROM historial WHERE ticket_id = ? AND id > ? AND tipo = ? ORDER BY id")
    .all(ticketId, desde, tipo);

  if (escritas.length > 0) {
    conexion.prepare("UPDATE historial SET autor = ? WHERE id = ?").run(autor, escritas[0].id);
    return;
  }
  conexion
    .prepare(
      `INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(ticketId, tipo, campo, anterior, nuevo, autor);
}

/**
 * Asigna el ticket a un agente. Con `agente` vacio o `null` el ticket queda
 * libre para que otro lo tome. Devuelve el ticket actualizado.
 */
export function asignar(conexion, id, agente, autor = "sistema") {
  const ticket = obtenerTicket(conexion, id);
  const nuevoAgente = texto(agente) || null;
  const quien = texto(autor) || "sistema";

  if (nuevoAgente === ticket.agente) {
    return ticket;
  }

  conexion.prepare("UPDATE ticket SET agente = ? WHERE id = ?").run(nuevoAgente, ticket.id);
  registrarCambio(conexion, ticket.id, "asignacion", "agente", ticket.agente, nuevoAgente, quien, marcaHistorial(conexion));
  tocarActualizacion(conexion, ticket.id);
  return conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
}

/** Cambia la prioridad del ticket y lo deja anotado en el historial. */
export function cambiarPrioridad(conexion, id, prioridad, autor = "sistema") {
  const ticket = obtenerTicket(conexion, id);
  const nueva = validarPrioridad(prioridad);
  const quien = texto(autor) || "sistema";

  if (nueva === ticket.prioridad) {
    return ticket;
  }

  const marca = marcaHistorial(conexion);
  conexion.prepare("UPDATE ticket SET prioridad = ? WHERE id = ?").run(nueva, ticket.id);
  registrarCambio(conexion, ticket.id, "cambio_prioridad", "prioridad", ticket.prioridad, nueva, quien, marca);
  tocarActualizacion(conexion, ticket.id);
  // El vencimiento depende de la prioridad: se recalcula con la nueva.
  return calcularVencimiento(conexion, ticket.id);
}

/** Estados a los que puede pasar un ticket desde el estado en que esta. */
export function estadosPosibles(estado) {
  return [...(TRANSICIONES[estado] ?? [])];
}

/**
 * Cambia el estado respetando el ciclo de vida. Al pasar a resuelto o cerrado
 * se marca la fecha de resolucion; al reabrir un ticket resuelto esa fecha se
 * limpia para que el SLA no quede cerrado por error.
 */
export function cambiarEstado(conexion, id, estado, autor = "sistema") {
  const ticket = obtenerTicket(conexion, id);
  const nuevo = validarEstado(estado);
  const quien = texto(autor) || "sistema";

  if (nuevo === ticket.estado) {
    return ticket;
  }

  const permitidos = estadosPosibles(ticket.estado);
  if (!permitidos.includes(nuevo)) {
    const detalle =
      permitidos.length > 0
        ? `Desde "${ticket.estado}" solo se puede pasar a: ${permitidos.join(", ")}.`
        : `El estado "${ticket.estado}" no admite cambios.`;
    throw new ErrorValidacion(
      `El ticket ${ticket.id} no puede pasar de "${ticket.estado}" a "${nuevo}". ${detalle}`,
      "estado",
    );
  }

  if (ESTADOS_CON_AGENTE.includes(nuevo) && !ticket.agente) {
    throw new ErrorValidacion(
      `El ticket ${ticket.id} necesita un agente asignado antes de pasar a "${nuevo}".`,
      "agente",
    );
  }

  const marca = marcaHistorial(conexion);
  const primeraRespuesta =
    ticket.fecha_primera_respuesta === null && ticket.estado === "nuevo"
      ? ", fecha_primera_respuesta = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
      : "";

  if (ESTADOS_RESUELTOS.includes(nuevo) && !ticket.fecha_resolucion) {
    conexion
      .prepare(
        `UPDATE ticket
            SET estado = ?,
                fecha_resolucion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')${primeraRespuesta}
          WHERE id = ?`,
      )
      .run(nuevo, ticket.id);
  } else if (nuevo === "abierto") {
    conexion
      .prepare(`UPDATE ticket SET estado = ?, fecha_resolucion = NULL${primeraRespuesta} WHERE id = ?`)
      .run(nuevo, ticket.id);
  } else {
    conexion.prepare(`UPDATE ticket SET estado = ?${primeraRespuesta} WHERE id = ?`).run(nuevo, ticket.id);
  }

  registrarCambio(conexion, ticket.id, "cambio_estado", "estado", ticket.estado, nuevo, quien, marca);
  tocarActualizacion(conexion, ticket.id);
  return conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
}

/**
 * Cola de trabajo: primero lo mas urgente de lo menos avanzado, y entre iguales
 * el que lleva mas tiempo esperando. `estado` y `agente` filtran la lista;
 * `incluirCerrados` deja ver tambien lo que ya termino.
 */
export function listarCola(conexion, filtros = {}) {
  const condiciones = [];
  const parametros = [];

  if (filtros.estado) {
    condiciones.push("estado = ?");
    parametros.push(validarEstado(filtros.estado));
  }
  if (filtros.agente !== undefined && filtros.agente !== null) {
    const agente = texto(filtros.agente);
    if (agente === "") {
      condiciones.push("agente IS NULL");
    } else {
      condiciones.push("agente = ?");
      parametros.push(agente);
    }
  }
  if (!filtros.incluirCerrados) {
    condiciones.push("estado <> 'cerrado'");
  }
  if (filtros.prioridad) {
    condiciones.push("prioridad = ?");
    parametros.push(validarPrioridad(filtros.prioridad));
  }

  const donde = condiciones.length > 0 ? `WHERE ${condiciones.join(" AND ")}` : "";
  const casosPrioridad = Object.entries(PESO_PRIORIDAD)
    .map(([valor, peso]) => `WHEN '${valor}' THEN ${peso}`)
    .join(" ");
  const casosEstado = Object.entries(PESO_ESTADO)
    .map(([valor, peso]) => `WHEN '${valor}' THEN ${peso}`)
    .join(" ");

  return conexion
    .prepare(
      `SELECT * FROM ticket ${donde}
        ORDER BY CASE estado ${casosEstado} END,
                 CASE prioridad ${casosPrioridad} END DESC,
                 fecha_creacion ASC,
                 id ASC`,
    )
    .all(...parametros);
}

/** Cuenta tickets por estado y por prioridad. Es el tablero de la mesa. */
export function resumenCola(conexion) {
  const porEstado = Object.fromEntries(ESTADOS.map((estado) => [estado, 0]));
  const porPrioridad = Object.fromEntries(PRIORIDADES.map((prioridad) => [prioridad, 0]));
  let total = 0;

  for (const fila of conexion
    .prepare("SELECT estado, prioridad, COUNT(*) AS n FROM ticket GROUP BY estado, prioridad")
    .all()) {
    porEstado[fila.estado] += fila.n;
    porPrioridad[fila.prioridad] += fila.n;
    total += fila.n;
  }

  return { total, porEstado, porPrioridad };
}
