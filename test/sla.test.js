import { test } from "node:test";
import assert from "node:assert/strict";

import { abrirBaseDatos } from "../src/esquema.js";
import { ErrorValidacion, crearDesdeApi } from "../src/creacion.js";
import { cambiarEstado, cambiarPrioridad } from "../src/asignacion.js";
import {
  ESCALAMIENTO,
  HORARIO_ATENCION,
  POLITICA_SLA,
  avanzarHorasHabiles,
  calcularVencimiento,
  estadoSla,
  politicaDe,
  prioridadEscalada,
  revisarSla,
} from "../src/sla.js";

/**
 * Base en memoria con un ticket creado a una fecha conocida. La fecha se fuerza
 * con un UPDATE para que el SLA no dependa del reloj de la maquina: un lunes a
 * las 9 de la manana, ya dentro del horario de atencion.
 */
function conTicket(datos = {}, creado = "2026-12-07T14:00:00.000Z") {
  const conexion = abrirBaseDatos();
  const ticket = crearDesdeApi(conexion, {
    asunto: "La factura no cuadra",
    solicitante: "Ana Torres",
    correoSolicitante: "ana@ejemplo.com",
    prioridad: "media",
    ...datos,
  });
  conexion.prepare("UPDATE ticket SET fecha_creacion = ? WHERE id = ?").run(creado, ticket.id);
  const actualizado = calcularVencimiento(conexion, ticket.id, { ZONA_HORARIA: "America/Bogota" });
  return { conexion, ticket: actualizado };
}

test("cada prioridad tiene politica de primera respuesta y de resolucion", () => {
  for (const prioridad of ["baja", "media", "alta", "urgente"]) {
    const politica = politicaDe(prioridad);
    assert.ok(politica.primeraRespuesta > 0);
    assert.ok(politica.resolucion >= politica.primeraRespuesta);
  }
  assert.ok(POLITICA_SLA.urgente.resolucion < POLITICA_SLA.baja.resolucion);
  assert.equal(politicaDe(" URGENTE "), POLITICA_SLA.urgente);
});

test("una prioridad sin politica se rechaza con un mensaje claro", () => {
  assert.throws(() => politicaDe("critica"), (error) => {
    assert.ok(error instanceof ErrorValidacion);
    assert.equal(error.campo, "prioridad");
    assert.match(error.message, /no tiene politica de SLA/);
    return true;
  });
});

test("crear un ticket deja el vencimiento de SLA calculado", () => {
  const { conexion, ticket } = conTicket();

  assert.ok(ticket.fecha_vencimiento_sla);
  assert.equal(ticket.sla_incumplido, 0);
  const vence = new Date(ticket.fecha_vencimiento_sla);
  const creo = new Date(ticket.fecha_creacion);
  assert.ok(vence.getTime() > creo.getTime());
  conexion.close();
});

test("el reloj solo corre en horario de atencion: viernes en la noche pasa al lunes", () => {
  // Viernes 11 de diciembre de 2026, 6 de la tarde en Bogota (UTC-5) => 23:00Z.
  const viernesNoche = "2026-12-11T23:00:00.000Z";
  // 60 minutos habiles: el lunes 14 a las 9:00 de la manana (14:00Z).
  const vence = avanzarHorasHabiles(new Date(viernesNoche), 60, "America/Bogota");
  assert.equal(vence.toISOString(), "2026-12-14T14:00:00.000Z");
});

test("un plazo largo cruza la noche y sigue al dia siguiente", () => {
  // Lunes 7 de diciembre de 2026, 5 de la tarde en Bogota (22:00Z).
  const lunesTarde = new Date("2026-12-07T22:00:00.000Z");
  // Queda una hora hasta las 18:00; las dos siguientes son el martes de 8 a 10.
  const vence = avanzarHorasHabiles(lunesTarde, 180, "America/Bogota");
  assert.equal(vence.toISOString(), "2026-12-08T15:00:00.000Z");
});

test("avanzar cero minutos deja el instante ya alineado al horario", () => {
  const dentro = new Date("2026-12-07T15:00:00.000Z");
  assert.equal(avanzarHorasHabiles(dentro, 0, "America/Bogota").toISOString(), dentro.toISOString());
});

test("estadoSla cuenta lo que falta sin tocar la base", () => {
  const { conexion, ticket } = conTicket({ prioridad: "urgente" });

  const estado = estadoSla(ticket, new Date("2026-12-07T14:05:00.000Z"));

  assert.equal(estado.prioridad, "urgente");
  assert.equal(estado.incumplido, false);
  assert.equal(estado.minutosRestantesRespuesta, 10);
  assert.ok(estado.minutosRestantesResolucion > 0);
  conexion.close();
});

test("pasado el limite de primera respuesta el reloj queda vencido", () => {
  const { conexion, ticket } = conTicket({ prioridad: "urgente" });

  const estado = estadoSla(ticket, new Date("2026-12-07T14:30:00.000Z"));

  assert.equal(estado.respuestaVencida, true);
  assert.equal(estado.incumplido, true);
  assert.equal(estado.minutosRestantesRespuesta, -15);
  conexion.close();
});

test("cambiar de prioridad recalcula el vencimiento", () => {
  const { conexion, ticket } = conTicket({ prioridad: "baja" });
  const antes = ticket.fecha_vencimiento_sla;

  const actualizado = cambiarPrioridad(conexion, ticket.id, "urgente", "coordinador");

  assert.equal(actualizado.prioridad, "urgente");
  assert.ok(new Date(actualizado.fecha_vencimiento_sla) < new Date(antes));
  conexion.close();
});

test("escalar sube un nivel y se detiene en urgente", () => {
  assert.equal(prioridadEscalada("baja"), "media");
  assert.equal(prioridadEscalada("media"), "alta");
  assert.equal(prioridadEscalada("alta"), "urgente");
  assert.equal(prioridadEscalada("urgente"), null);
  assert.equal(ESCALAMIENTO.prioridadMaxima, "urgente");
  assert.throws(() => prioridadEscalada("inventada"), ErrorValidacion);
});

test("revisarSla marca el incumplido y escala la prioridad una sola vez", () => {
  const { conexion, ticket } = conTicket({ prioridad: "media" });
  // Muy despues del vencimiento: dos semanas mas.
  const ahora = new Date("2026-12-21T15:00:00.000Z");

  const primera = revisarSla(conexion, ahora, { ZONA_HORARIA: "America/Bogota" });

  assert.deepEqual(primera.incumplidos, [ticket.id]);
  assert.deepEqual(primera.escalados, [{ id: ticket.id, de: "media", a: "alta" }]);
  const marcado = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
  assert.equal(marcado.sla_incumplido, 1);
  assert.equal(marcado.prioridad, "alta");

  const segunda = revisarSla(conexion, ahora, { ZONA_HORARIA: "America/Bogota" });
  assert.deepEqual(segunda.incumplidos, []);
  assert.deepEqual(segunda.escalados, []);
  assert.equal(conexion.prepare("SELECT prioridad FROM ticket WHERE id = ?").get(ticket.id).prioridad, "alta");
  conexion.close();
});

test("revisarSla deja en paz lo que esta dentro del plazo", () => {
  const { conexion, ticket } = conTicket({ prioridad: "media" });

  const resultado = revisarSla(conexion, new Date("2026-12-07T14:10:00.000Z"), {
    ZONA_HORARIA: "America/Bogota",
  });

  assert.equal(resultado.revisados, 1);
  assert.deepEqual(resultado.incumplidos, []);
  assert.deepEqual(resultado.escalados, []);
  assert.equal(conexion.prepare("SELECT prioridad FROM ticket WHERE id = ?").get(ticket.id).prioridad, "media");
  conexion.close();
});

test("un ticket resuelto sale del barrido aunque haya pasado el plazo", () => {
  const { conexion, ticket } = conTicket({ prioridad: "urgente", agente: "Laura Rios" });
  cambiarEstado(conexion, ticket.id, "abierto", "Laura Rios");
  cambiarEstado(conexion, ticket.id, "en_progreso", "Laura Rios");
  cambiarEstado(conexion, ticket.id, "resuelto", "Laura Rios");

  const resultado = revisarSla(conexion, new Date("2026-12-21T15:00:00.000Z"), {
    ZONA_HORARIA: "America/Bogota",
  });

  assert.equal(resultado.revisados, 0);
  assert.deepEqual(resultado.escalados, []);
  conexion.close();
});

test("el historial guarda el incumplimiento y el escalamiento", () => {
  const { conexion, ticket } = conTicket({ prioridad: "alta" });

  revisarSla(conexion, new Date("2026-12-21T15:00:00.000Z"), { ZONA_HORARIA: "America/Bogota" });

  const filas = conexion
    .prepare("SELECT * FROM historial WHERE ticket_id = ? AND tipo = 'sla' ORDER BY id")
    .all(ticket.id);
  assert.equal(filas.length, 2);
  assert.equal(filas[0].campo, "sla_incumplido");
  assert.equal(filas[0].valor_nuevo, "1");
  assert.equal(filas[1].campo, "prioridad");
  assert.equal(filas[1].valor_anterior, "alta");
  assert.equal(filas[1].valor_nuevo, "urgente");
  assert.equal(filas[1].autor, "sistema");
  conexion.close();
});

test("el horario de atencion es de lunes a viernes", () => {
  assert.deepEqual(HORARIO_ATENCION.diasHabiles, [1, 2, 3, 4, 5]);
  assert.ok(HORARIO_ATENCION.horaInicio < HORARIO_ATENCION.horaFin);
});

test("calcularVencimiento valida el id del ticket", () => {
  const conexion = abrirBaseDatos();
  assert.throws(() => calcularVencimiento(conexion, 0), ErrorValidacion);
  assert.throws(() => calcularVencimiento(conexion, 999), /no existe/);
  conexion.close();
});
