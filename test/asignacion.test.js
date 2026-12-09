import { test } from "node:test";
import assert from "node:assert/strict";

import { abrirBaseDatos } from "../src/esquema.js";
import { ErrorValidacion, crearDesdeApi } from "../src/creacion.js";
import {
  PESO_PRIORIDAD,
  TRANSICIONES,
  asignar,
  cambiarEstado,
  cambiarPrioridad,
  estadosPosibles,
  listarCola,
  obtenerTicket,
  resumenCola,
} from "../src/asignacion.js";

/** Base en memoria con un ticket listo para mover. */
function conTicket(datos = {}) {
  const conexion = abrirBaseDatos();
  const ticket = crearDesdeApi(conexion, {
    asunto: "No puedo entrar al portal",
    solicitante: "Ana Torres",
    correoSolicitante: "ana@ejemplo.com",
    ...datos,
  });
  return { conexion, ticket };
}

/** Renglones del historial de un ticket, en orden. */
function historial(conexion, id) {
  return conexion.prepare("SELECT * FROM historial WHERE ticket_id = ? ORDER BY id").all(id);
}

test("asignar deja el agente y el autor en el historial", () => {
  const { conexion, ticket } = conTicket();

  const actualizado = asignar(conexion, ticket.id, "  Laura Rios  ", "coordinador");

  assert.equal(actualizado.agente, "Laura Rios");
  const filas = historial(conexion, ticket.id).filter((f) => f.tipo === "asignacion");
  assert.equal(filas.length, 1);
  assert.equal(filas[0].valor_anterior, null);
  assert.equal(filas[0].valor_nuevo, "Laura Rios");
  assert.equal(filas[0].autor, "coordinador");
  conexion.close();
});

test("asignar el mismo agente dos veces no ensucia el historial", () => {
  const { conexion, ticket } = conTicket();
  asignar(conexion, ticket.id, "Laura");
  const total = historial(conexion, ticket.id).length;

  asignar(conexion, ticket.id, "Laura");

  assert.equal(historial(conexion, ticket.id).length, total);
  conexion.close();
});

test("liberar el ticket con agente vacio deja el campo en null", () => {
  const { conexion, ticket } = conTicket();
  asignar(conexion, ticket.id, "Laura");

  const libre = asignar(conexion, ticket.id, "   ");

  assert.equal(libre.agente, null);
  const ultimo = historial(conexion, ticket.id).filter((f) => f.tipo === "asignacion").pop();
  assert.equal(ultimo.valor_anterior, "Laura");
  assert.equal(ultimo.valor_nuevo, null);
  conexion.close();
});

test("un ticket que no existe responde con su id y no con un error raro", () => {
  const conexion = abrirBaseDatos();
  assert.throws(() => obtenerTicket(conexion, 404), (error) => {
    assert.ok(error instanceof ErrorValidacion);
    assert.equal(error.campo, "id");
    assert.match(error.message, /404/);
    return true;
  });
  conexion.close();
});

test("cambiar la prioridad la guarda y deja un solo renglon con el autor", () => {
  const { conexion, ticket } = conTicket();

  const actualizado = cambiarPrioridad(conexion, ticket.id, "URGENTE", "Laura");

  assert.equal(actualizado.prioridad, "urgente");
  const filas = historial(conexion, ticket.id).filter((f) => f.tipo === "cambio_prioridad");
  assert.equal(filas.length, 1);
  assert.equal(filas[0].valor_anterior, "media");
  assert.equal(filas[0].valor_nuevo, "urgente");
  assert.equal(filas[0].autor, "Laura");
  conexion.close();
});

test("una prioridad fuera de la lista se rechaza con las opciones validas", () => {
  const { conexion, ticket } = conTicket();
  assert.throws(() => cambiarPrioridad(conexion, ticket.id, "altisima"), (error) => {
    assert.ok(error instanceof ErrorValidacion);
    assert.equal(error.campo, "prioridad");
    assert.match(error.message, /baja, media, alta, urgente/);
    return true;
  });
  conexion.close();
});

test("el ciclo completo nuevo a cerrado avanza estado por estado", () => {
  const { conexion, ticket } = conTicket();
  asignar(conexion, ticket.id, "Laura");

  for (const estado of ["abierto", "en_progreso", "resuelto", "cerrado"]) {
    cambiarEstado(conexion, ticket.id, estado, "Laura");
  }

  const final = obtenerTicket(conexion, ticket.id);
  assert.equal(final.estado, "cerrado");
  assert.ok(final.fecha_resolucion, "el ticket resuelto debe guardar la fecha de resolucion");

  const cambios = historial(conexion, ticket.id).filter((f) => f.tipo === "cambio_estado");
  assert.deepEqual(
    cambios.map((f) => `${f.valor_anterior}->${f.valor_nuevo}`),
    ["nuevo->abierto", "abierto->en_progreso", "en_progreso->resuelto", "resuelto->cerrado"],
  );
  assert.equal(cambios[0].autor, "Laura");
  conexion.close();
});

test("un salto de estado que no existe en el ciclo se rechaza", () => {
  const { conexion, ticket } = conTicket();
  assert.throws(() => cambiarEstado(conexion, ticket.id, "resuelto"), (error) => {
    assert.ok(error instanceof ErrorValidacion);
    assert.equal(error.campo, "estado");
    assert.match(error.message, /no puede pasar de "nuevo" a "resuelto"/);
    return true;
  });
  conexion.close();
});

test("pasar a en progreso sin agente asignado se rechaza", () => {
  const { conexion, ticket } = conTicket();
  cambiarEstado(conexion, ticket.id, "abierto");
  assert.throws(() => cambiarEstado(conexion, ticket.id, "en_progreso"), (error) => {
    assert.equal(error.campo, "agente");
    assert.match(error.message, /necesita un agente asignado/);
    return true;
  });
  conexion.close();
});

test("reabrir un ticket resuelto limpia la fecha de resolucion", () => {
  const { conexion, ticket } = conTicket();
  asignar(conexion, ticket.id, "Laura");
  cambiarEstado(conexion, ticket.id, "abierto");
  cambiarEstado(conexion, ticket.id, "en_progreso");
  const resuelto = cambiarEstado(conexion, ticket.id, "resuelto");
  assert.ok(resuelto.fecha_resolucion);

  const reabierto = cambiarEstado(conexion, ticket.id, "abierto");

  assert.equal(reabierto.estado, "abierto");
  assert.equal(reabierto.fecha_resolucion, null);
  conexion.close();
});

test("estadosPosibles coincide con la tabla de transiciones", () => {
  assert.deepEqual(estadosPosibles("cerrado"), ["abierto"]);
  assert.deepEqual(estadosPosibles("nuevo"), TRANSICIONES.nuevo);
  assert.deepEqual(estadosPosibles("inexistente"), []);
});

test("la cola ordena por avance, luego urgencia y luego antiguedad", () => {
  const conexion = abrirBaseDatos();
  const base = { solicitante: "Ana" };
  const baja = crearDesdeApi(conexion, { ...base, asunto: "baja vieja", prioridad: "baja" });
  const urgente = crearDesdeApi(conexion, { ...base, asunto: "urgente nueva", prioridad: "urgente" });
  const media = crearDesdeApi(conexion, { ...base, asunto: "media", prioridad: "media" });
  const enCurso = crearDesdeApi(conexion, { ...base, asunto: "en curso", prioridad: "urgente" });
  asignar(conexion, enCurso.id, "Laura");
  cambiarEstado(conexion, enCurso.id, "abierto");
  cambiarEstado(conexion, enCurso.id, "en_progreso");

  const cola = listarCola(conexion);

  assert.deepEqual(
    cola.map((t) => t.id),
    [urgente.id, media.id, baja.id, enCurso.id],
  );
  assert.equal(PESO_PRIORIDAD.urgente > PESO_PRIORIDAD.alta, true);
  conexion.close();
});

test("la cola filtra por agente, prioridad y estado", () => {
  const conexion = abrirBaseDatos();
  const uno = crearDesdeApi(conexion, { asunto: "uno", solicitante: "Ana", prioridad: "alta" });
  const dos = crearDesdeApi(conexion, { asunto: "dos", solicitante: "Beto" });
  asignar(conexion, uno.id, "Laura");

  assert.deepEqual(listarCola(conexion, { agente: "Laura" }).map((t) => t.id), [uno.id]);
  assert.deepEqual(listarCola(conexion, { agente: "" }).map((t) => t.id), [dos.id]);
  assert.deepEqual(listarCola(conexion, { prioridad: "alta" }).map((t) => t.id), [uno.id]);
  assert.deepEqual(listarCola(conexion, { estado: "nuevo" }).length, 2);
  conexion.close();
});

test("un ticket cerrado sale de la cola salvo que se pida incluirlo", () => {
  const { conexion, ticket } = conTicket();
  cambiarEstado(conexion, ticket.id, "cerrado");

  assert.equal(listarCola(conexion).length, 0);
  assert.equal(listarCola(conexion, { incluirCerrados: true }).length, 1);
  conexion.close();
});

test("el resumen cuenta por estado y por prioridad", () => {
  const conexion = abrirBaseDatos();
  crearDesdeApi(conexion, { asunto: "uno", solicitante: "Ana", prioridad: "urgente" });
  const dos = crearDesdeApi(conexion, { asunto: "dos", solicitante: "Ana" });
  cambiarEstado(conexion, dos.id, "cerrado");

  const resumen = resumenCola(conexion);

  assert.equal(resumen.total, 2);
  assert.equal(resumen.porEstado.nuevo, 1);
  assert.equal(resumen.porEstado.cerrado, 1);
  assert.equal(resumen.porEstado.resuelto, 0);
  assert.equal(resumen.porPrioridad.urgente, 1);
  assert.equal(resumen.porPrioridad.media, 1);
  conexion.close();
});
