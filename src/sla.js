/**
 * Acuerdo de nivel de servicio (SLA).
 *
 * Cada prioridad tiene dos relojes: el de la primera respuesta y el de la
 * resolucion. Cuando entra un ticket se fija el vencimiento segun su prioridad;
 * si el ticket sigue sin resolverse pasado ese momento, queda incumplido y
 * sube de nivel para que no se pierda en el fondo de la cola.
 *
 * Las fechas se guardan en UTC con el mismo formato que usa el esquema
 * (`YYYY-MM-DDTHH:MM:SS.mmmZ`). Las horas de atencion y la zona horaria solo
 * sirven para interpretar cuando empieza y cuando termina la jornada; el
 * calculo del plazo se hace en milisegundos sobre el instante exacto.
 */

import { ErrorValidacion } from "./errores.js";
import { PRIORIDADES } from "./esquema.js";
import { cargarConfiguracion } from "./configuracion.js";

/**
 * Politica por prioridad, en minutos de reloj desde la creacion del ticket.
 *
 * - `primeraRespuesta`: cuanto puede pasar antes de que alguien conteste.
 * - `resolucion`: cuanto puede pasar antes de que el ticket quede resuelto.
 *
 * Los numeros son deliberadamente conservadores: un SLA que nunca se cumple no
 * sirve de nada, y uno demasiado holgado tampoco aprieta a nadie.
 */
export const POLITICA_SLA = {
  urgente: { primeraRespuesta: 15, resolucion: 240 },
  alta: { primeraRespuesta: 30, resolucion: 480 },
  media: { primeraRespuesta: 120, resolucion: 1440 },
  baja: { primeraRespuesta: 480, resolucion: 2880 },
};

/**
 * Horario de atencion de la mesa. Fuera de estas horas el reloj del SLA no
 * corre: un ticket que entra un viernes a las 7 de la noche empieza a contar el
 * lunes a las 8, no esa misma noche.
 */
export const HORARIO_ATENCION = {
  diasHabiles: [1, 2, 3, 4, 5], // lunes a viernes, como los devuelve getUTCDay
  horaInicio: 8,
  horaFin: 18,
};

/**
 * Escalamiento por incumplimiento. Si el ticket se pasa de su vencimiento sube
 * un nivel de prioridad, como maximo hasta `urgente`. Se aplica una sola vez
 * por ticket para no inflar la prioridad en cada barrido.
 */
export const ESCALAMIENTO = {
  prioridadMaxima: "urgente",
  motivo: "sla_incumplido",
};

/** Estados que todavia consumen reloj de SLA. */
const ESTADOS_ABIERTOS = ["nuevo", "abierto", "en_progreso", "pendiente"];

/** Partes de una fecha en una zona horaria concreta. */
function partesEnZona(instante, zonaHoraria) {
  const formateador = new Intl.DateTimeFormat("en-US", {
    timeZone: zonaHoraria,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const partes = {};
  for (const parte of formateador.formatToParts(instante)) {
    if (parte.type !== "literal") {
      partes[parte.type] = Number(parte.value);
    }
  }
  // Intl devuelve 24 en lugar de 0 para la medianoche en algunos entornos.
  if (partes.hour === 24) {
    partes.hour = 0;
  }
  return partes;
}

/** Desplazamiento de la zona respecto de UTC, en milisegundos, para un instante. */
function desplazamientoZona(instante, zonaHoraria) {
  const partes = partesEnZona(instante, zonaHoraria);
  const comoUtc = Date.UTC(
    partes.year,
    partes.month - 1,
    partes.day,
    partes.hour,
    partes.minute,
    partes.second,
  );
  return comoUtc - instante.getTime() + instante.getMilliseconds();
}

/** Instante UTC que corresponde a una hora de pared en la zona indicada. */
function instanteDesdeZona(anio, mes, dia, hora, zonaHoraria) {
  const estimado = Date.UTC(anio, mes - 1, dia, hora, 0, 0, 0);
  let desplazamiento = desplazamientoZona(new Date(estimado), zonaHoraria);
  let resultado = estimado - desplazamiento;
  // Segunda pasada para cubrir el cambio de horario de verano, si lo hubiera.
  desplazamiento = desplazamientoZona(new Date(resultado), zonaHoraria);
  resultado = estimado - desplazamiento;
  return new Date(resultado);
}

/** Convierte texto ISO o Date en un Date valido; lanza si no se entiende. */
export function aFecha(valor, campo = "fecha") {
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) {
      throw new ErrorValidacion(`La fecha de "${campo}" no es valida.`, campo);
    }
    return new Date(valor.getTime());
  }
  const fecha = new Date(String(valor));
  if (Number.isNaN(fecha.getTime())) {
    throw new ErrorValidacion(`La fecha de "${campo}" no es valida.`, campo);
  }
  return fecha;
}

/** Formatea un instante con el mismo formato que graba el esquema. */
export function formatearFecha(fecha) {
  return aFecha(fecha).toISOString();
}

/** Suma minutos a un instante. */
function sumarMinutos(fecha, minutos) {
  return new Date(fecha.getTime() + minutos * 60_000);
}

/**
 * Primer minuto habil en o despues del instante dado. Si cae un sabado, domingo
 * o fuera de horario, avanza hasta la proxima apertura.
 */
function alinearAApertura(instante, zonaHoraria) {
  let actual = new Date(instante.getTime());
  // Un ano de margen es mas que suficiente: el horario se repite cada semana.
  for (let vuelta = 0; vuelta < 400; vuelta += 1) {
    const partes = partesEnZona(actual, zonaHoraria);
    const dia = new Date(
      Date.UTC(partes.year, partes.month - 1, partes.day, 12, 0, 0),
    ).getUTCDay();
    const esHabil = HORARIO_ATENCION.diasHabiles.includes(dia);

    if (!esHabil) {
      actual = instanteDesdeZona(partes.year, partes.month, partes.day + 1, HORARIO_ATENCION.horaInicio, zonaHoraria);
      continue;
    }
    if (partes.hour < HORARIO_ATENCION.horaInicio) {
      return instanteDesdeZona(partes.year, partes.month, partes.day, HORARIO_ATENCION.horaInicio, zonaHoraria);
    }
    if (partes.hour >= HORARIO_ATENCION.horaFin) {
      actual = instanteDesdeZona(partes.year, partes.month, partes.day + 1, HORARIO_ATENCION.horaInicio, zonaHoraria);
      continue;
    }
    return actual;
  }
  // Si el horario estuviera mal configurado, se devuelve el instante original
  // antes que quedarse en un ciclo infinito.
  return new Date(instante.getTime());
}

/**
 * Avanza el reloj de atencion: devuelve el instante de fin de plazo que resulta
 * de consumir `minutos` de tiempo habil a partir de `inicio`.
 */
export function avanzarHorasHabiles(inicio, minutos, zonaHoraria = "America/Bogota") {
  let restantes = Math.max(0, Math.round(Number(minutos) || 0));
  let cursor = alinearAApertura(inicio, zonaHoraria);

  while (restantes > 0) {
    const partes = partesEnZona(cursor, zonaHoraria);
    const finJornada = instanteDesdeZona(
      partes.year,
      partes.month,
      partes.day,
      HORARIO_ATENCION.horaFin,
      zonaHoraria,
    );
    const disponibles = Math.floor((finJornada.getTime() - cursor.getTime()) / 60_000);

    if (restantes <= disponibles) {
      return sumarMinutos(cursor, restantes);
    }
    restantes -= disponibles;
    const diaSiguiente = instanteDesdeZona(
      partes.year,
      partes.month,
      partes.day + 1,
      HORARIO_ATENCION.horaInicio,
      zonaHoraria,
    );
    cursor = alinearAApertura(diaSiguiente, zonaHoraria);
  }
  return cursor;
}

/** Politica de una prioridad concreta. Lanza si la prioridad no existe. */
export function politicaDe(prioridad) {
  const clave = String(prioridad ?? "").trim().toLowerCase();
  const politica = POLITICA_SLA[clave];
  if (!politica) {
    throw new ErrorValidacion(
      `La prioridad "${prioridad}" no tiene politica de SLA. Use una de: ${Object.keys(POLITICA_SLA).join(", ")}.`,
      "prioridad",
    );
  }
  return politica;
}

/**
 * Calcula el vencimiento de SLA del ticket y lo guarda en la base. El reloj
 * arranca en la fecha de creacion y se cuenta solo en horario de atencion.
 * Devuelve el ticket actualizado.
 */
export function calcularVencimiento(conexion, id, entorno = process.env) {
  const ticketId = Number(id);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    throw new ErrorValidacion(`El ticket "${id}" no es un id valido.`, "id");
  }
  const ticket = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticketId);
  if (!ticket) {
    throw new ErrorValidacion(`El ticket ${ticketId} no existe.`, "id");
  }

  const { zonaHoraria } = cargarConfiguracion(entorno);
  const politica = politicaDe(ticket.prioridad);
  const creado = aFecha(ticket.fecha_creacion, "fecha_creacion");
  const vence = avanzarHorasHabiles(creado, politica.resolucion, zonaHoraria);

  conexion
    .prepare("UPDATE ticket SET fecha_vencimiento_sla = ? WHERE id = ?")
    .run(formatearFecha(vence), ticket.id);

  return conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
}

/**
 * Estado del reloj de un ticket en un instante dado: cuanto falta o cuanto se
 * paso, en minutos, y si ya hay incumplimiento. Es puro: no toca la base.
 */
export function estadoSla(ticket, ahora = new Date()) {
  const momento = aFecha(ahora, "ahora");
  const politica = politicaDe(ticket.prioridad);
  const creado = aFecha(ticket.fecha_creacion, "fecha_creacion");

  const limiteRespuesta = sumarMinutos(creado, politica.primeraRespuesta);
  const limiteResolucion = ticket.fecha_vencimiento_sla
    ? aFecha(ticket.fecha_vencimiento_sla, "fecha_vencimiento_sla")
    : sumarMinutos(creado, politica.resolucion);

  const respondido = Boolean(ticket.fecha_primera_respuesta);
  const resuelto = Boolean(ticket.fecha_resolucion);

  const minutosRestantesRespuesta = Math.floor(
    (limiteRespuesta.getTime() - momento.getTime()) / 60_000,
  );
  const minutosRestantesResolucion = Math.floor(
    (limiteResolucion.getTime() - momento.getTime()) / 60_000,
  );

  const respuestaVencida = !respondido && !resuelto && minutosRestantesRespuesta < 0;
  const resolucionVencida = !resuelto && minutosRestantesResolucion < 0;

  return {
    prioridad: ticket.prioridad,
    politica,
    limiteRespuesta: formatearFecha(limiteRespuesta),
    limiteResolucion: formatearFecha(limiteResolucion),
    respondido,
    resuelto,
    minutosRestantesRespuesta,
    minutosRestantesResolucion,
    respuestaVencida,
    resolucionVencida,
    incumplido: Boolean(ticket.sla_incumplido) || respuestaVencida || resolucionVencida,
  };
}

/** Siguiente prioridad al escalar, o `null` si ya esta en el tope. */
export function prioridadEscalada(prioridad) {
  const actual = String(prioridad ?? "").trim().toLowerCase();
  const indice = PRIORIDADES.indexOf(actual);
  if (indice === -1) {
    throw new ErrorValidacion(`La prioridad "${prioridad}" no es valida.`, "prioridad");
  }
  const tope = PRIORIDADES.indexOf(ESCALAMIENTO.prioridadMaxima);
  if (indice >= tope) {
    return null;
  }
  return PRIORIDADES[indice + 1];
}

/**
 * Barrido de la cola: recalcula el estado de cada ticket abierto contra el
 * reloj, marca los incumplidos y sube de prioridad a los que se pasaron. Se
 * puede correr las veces que haga falta; un ticket ya marcado no vuelve a
 * escalar, asi la prioridad no se dispara sola en cada barrido.
 *
 * Devuelve el resumen de lo que encontro.
 */
export function revisarSla(conexion, ahora = new Date(), entorno = process.env) {
  const momento = aFecha(ahora, "ahora");
  const { zonaHoraria } = cargarConfiguracion(entorno);
  const marcadores = ESTADOS_ABIERTOS.map(() => "?").join(", ");
  const abiertos = conexion
    .prepare(`SELECT * FROM ticket WHERE estado IN (${marcadores}) ORDER BY id`)
    .all(...ESTADOS_ABIERTOS);

  const incumplidos = [];
  const escalados = [];

  for (const ticket of abiertos) {
    const politica = politicaDe(ticket.prioridad);
    const vence = ticket.fecha_vencimiento_sla
      ? aFecha(ticket.fecha_vencimiento_sla, "fecha_vencimiento_sla")
      : avanzarHorasHabiles(aFecha(ticket.fecha_creacion, "fecha_creacion"), politica.resolucion, zonaHoraria);

    const limiteRespuesta = sumarMinutos(aFecha(ticket.fecha_creacion, "fecha_creacion"), politica.primeraRespuesta);
    const sePaso = momento.getTime() > vence.getTime();
    const sinRespuesta = !ticket.fecha_primera_respuesta && momento.getTime() > limiteRespuesta.getTime();

    if (!sePaso && !sinRespuesta) {
      continue;
    }

    if (!ticket.sla_incumplido || !ticket.fecha_vencimiento_sla) {
      conexion
        .prepare(
          `UPDATE ticket
              SET sla_incumplido = 1,
                  fecha_vencimiento_sla = COALESCE(fecha_vencimiento_sla, ?),
                  fecha_actualizacion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?`,
        )
        .run(formatearFecha(vence), ticket.id);
      conexion
        .prepare(
          `INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor, fecha)
           VALUES (?, 'sla', 'sla_incumplido', ?, ?, 'sistema', ?)`,
        )
        .run(ticket.id, String(ticket.sla_incumplido), "1", formatearFecha(momento));
      incumplidos.push(ticket.id);
    }

    if (ticket.sla_incumplido) {
      // Ya marcado antes: no se vuelve a escalar en este barrido.
      continue;
    }

    const siguiente = prioridadEscalada(ticket.prioridad);
    if (!siguiente) {
      continue;
    }
    conexion
      .prepare(
        `UPDATE ticket
            SET prioridad = ?,
                fecha_actualizacion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?`,
      )
      .run(siguiente, ticket.id);
    conexion
      .prepare(
        `INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor, fecha)
         VALUES (?, 'sla', 'prioridad', ?, ?, 'sistema', ?)`,
      )
      .run(ticket.id, ticket.prioridad, siguiente, formatearFecha(momento));
    escalados.push({ id: ticket.id, de: ticket.prioridad, a: siguiente });
  }

  return { revisados: abiertos.length, incumplidos, escalados };
}
