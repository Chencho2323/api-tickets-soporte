import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  abrirBaseDatos,
  aplicarEsquema,
  columnasDe,
  listarTablas,
  versionEsquema,
  TABLAS,
  VERSION_ESQUEMA,
} from "../src/esquema.js";

/** Crea un ticket minimo valido y devuelve su id. */
function crearTicket(conexion, datos = {}) {
  const fila = conexion
    .prepare(
      `INSERT INTO ticket (asunto, solicitante, descripcion)
       VALUES (?, ?, ?)
       RETURNING id`,
    )
    .get(datos.asunto ?? "No puedo entrar al sistema", datos.solicitante ?? "Ana Torres", datos.descripcion ?? "");
  return fila.id;
}

test("el esquema crea las cinco tablas del modelo", () => {
  const conexion = abrirBaseDatos();
  const tablas = listarTablas(conexion);
  for (const tabla of TABLAS) {
    assert.ok(tablas.includes(tabla), `falta la tabla ${tabla}`);
  }
  assert.equal(versionEsquema(conexion), VERSION_ESQUEMA);
  conexion.close();
});

test("aplicar el esquema dos veces no borra ni duplica nada", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  aplicarEsquema(conexion);
  aplicarEsquema(conexion);
  const total = conexion.prepare("SELECT COUNT(*) AS n FROM ticket").get().n;
  assert.equal(total, 1);
  assert.equal(conexion.prepare("SELECT id FROM ticket").get().id, id);
  conexion.close();
});

test("el ticket guarda los valores por defecto", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  const ticket = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(id);
  assert.equal(ticket.estado, "nuevo");
  assert.equal(ticket.prioridad, "media");
  assert.equal(ticket.canal, "api");
  assert.equal(ticket.sla_incumplido, 0);
  assert.match(ticket.fecha_creacion, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(ticket.fecha_primera_respuesta, null);
  conexion.close();
});

test("la tabla ticket trae las columnas del modelo", () => {
  const conexion = abrirBaseDatos();
  const columnas = columnasDe(conexion, "ticket");
  for (const esperada of [
    "id",
    "asunto",
    "descripcion",
    "solicitante",
    "correo_solicitante",
    "canal",
    "estado",
    "prioridad",
    "agente",
    "fecha_creacion",
    "fecha_actualizacion",
    "fecha_primera_respuesta",
    "fecha_resolucion",
    "fecha_vencimiento_sla",
    "sla_incumplido",
  ]) {
    assert.ok(columnas.includes(esperada), `falta la columna ${esperada}`);
  }
  conexion.close();
});

test("rechaza una prioridad que no esta en la lista", () => {
  const conexion = abrirBaseDatos();
  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO ticket (asunto, solicitante, prioridad) VALUES (?, ?, ?)")
        .run("Caso", "Luis", "altisima"),
    /CHECK constraint failed/,
  );
  conexion.close();
});

test("rechaza un canal desconocido y un estado desconocido", () => {
  const conexion = abrirBaseDatos();
  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO ticket (asunto, solicitante, canal) VALUES (?, ?, ?)")
        .run("Caso", "Luis", "telegram"),
    /CHECK constraint failed/,
  );
  const id = crearTicket(conexion);
  assert.throws(
    () => conexion.prepare("UPDATE ticket SET estado = 'archivado' WHERE id = ?").run(id),
    /CHECK constraint failed/,
  );
  conexion.close();
});

test("el asunto y el solicitante no pueden quedar en blanco", () => {
  const conexion = abrirBaseDatos();
  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO ticket (asunto, solicitante) VALUES (?, ?)")
        .run("   ", "Luis"),
    /CHECK constraint failed/,
  );
  conexion.close();
});

test("un comentario exige cuerpo y actualiza la fecha del ticket", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  const antes = conexion.prepare("SELECT fecha_actualizacion FROM ticket WHERE id = ?").get(id)
    .fecha_actualizacion;

  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO comentario (ticket_id, autor, cuerpo) VALUES (?, ?, ?)")
        .run(id, "Ana", " "),
    /CHECK constraint failed/,
  );

  conexion
    .prepare("INSERT INTO comentario (ticket_id, autor, cuerpo, interno) VALUES (?, ?, ?, 1)")
    .run(id, "Soporte", "Revisando el acceso al portal");

  const comentarios = conexion
    .prepare("SELECT * FROM comentario WHERE ticket_id = ?")
    .all(id);
  assert.equal(comentarios.length, 1);
  assert.equal(comentarios[0].interno, 1);

  const despues = conexion.prepare("SELECT fecha_actualizacion FROM ticket WHERE id = ?").get(id)
    .fecha_actualizacion;
  assert.ok(despues >= antes);
  conexion.close();
});

test("el comentario no puede apuntar a un ticket inexistente", () => {
  const conexion = abrirBaseDatos();
  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO comentario (ticket_id, autor, cuerpo) VALUES (?, ?, ?)")
        .run(9999, "Ana", "Hola"),
    /FOREIGN KEY constraint failed/,
  );
  conexion.close();
});

test("la etiqueta es unica por nombre", () => {
  const conexion = abrirBaseDatos();
  conexion.prepare("INSERT INTO etiqueta (nombre) VALUES (?)").run("red");
  assert.throws(
    () => conexion.prepare("INSERT INTO etiqueta (nombre) VALUES (?)").run("red"),
    /UNIQUE constraint failed/,
  );
  conexion.close();
});

test("un ticket lleva varias etiquetas sin repetirlas", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  const red = conexion.prepare("INSERT INTO etiqueta (nombre) VALUES (?) RETURNING id").get("red").id;
  const urgente = conexion
    .prepare("INSERT INTO etiqueta (nombre, color) VALUES (?, ?) RETURNING id")
    .get("vip", "#EF4444").id;

  const enlazar = conexion.prepare(
    "INSERT INTO ticket_etiqueta (ticket_id, etiqueta_id) VALUES (?, ?)",
  );
  enlazar.run(id, red);
  enlazar.run(id, urgente);
  assert.throws(() => enlazar.run(id, red), /UNIQUE constraint failed/);

  const nombres = conexion
    .prepare(
      `SELECT e.nombre FROM etiqueta e
         JOIN ticket_etiqueta te ON te.etiqueta_id = e.id
        WHERE te.ticket_id = ?
        ORDER BY e.nombre`,
    )
    .all(id)
    .map((fila) => fila.nombre);
  assert.deepEqual(nombres, ["red", "vip"]);
  conexion.close();
});

test("el cambio de estado deja renglon en el historial", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  conexion.prepare("UPDATE ticket SET estado = 'en_progreso' WHERE id = ?").run(id);
  conexion.prepare("UPDATE ticket SET estado = 'resuelto' WHERE id = ?").run(id);

  const eventos = conexion
    .prepare("SELECT * FROM historial WHERE ticket_id = ? ORDER BY id")
    .all(id);
  assert.equal(eventos.length, 2);
  assert.equal(eventos[0].tipo, "cambio_estado");
  assert.equal(eventos[0].valor_anterior, "nuevo");
  assert.equal(eventos[0].valor_nuevo, "en_progreso");
  assert.equal(eventos[1].valor_nuevo, "resuelto");
  conexion.close();
});

test("el cambio de prioridad deja renglon en el historial", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  conexion.prepare("UPDATE ticket SET prioridad = 'urgente' WHERE id = ?").run(id);
  const evento = conexion
    .prepare("SELECT * FROM historial WHERE ticket_id = ? AND tipo = 'cambio_prioridad'")
    .get(id);
  assert.equal(evento.campo, "prioridad");
  assert.equal(evento.valor_anterior, "media");
  assert.equal(evento.valor_nuevo, "urgente");
  conexion.close();
});

test("actualizar un ticket sin cambiar el estado no ensucia el historial", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  conexion.prepare("UPDATE ticket SET agente = 'Marta' WHERE id = ?").run(id);
  const total = conexion.prepare("SELECT COUNT(*) AS n FROM historial WHERE ticket_id = ?").get(id).n;
  assert.equal(total, 0);
  conexion.close();
});

test("el historial exige un tipo conocido", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  assert.throws(
    () =>
      conexion
        .prepare("INSERT INTO historial (ticket_id, tipo) VALUES (?, ?)")
        .run(id, "magia"),
    /CHECK constraint failed/,
  );
  conexion.close();
});

test("borrar un ticket arrastra comentarios, etiquetas e historial", () => {
  const conexion = abrirBaseDatos();
  const id = crearTicket(conexion);
  const etiqueta = conexion.prepare("INSERT INTO etiqueta (nombre) VALUES (?) RETURNING id").get("red").id;
  conexion.prepare("INSERT INTO comentario (ticket_id, autor, cuerpo) VALUES (?, ?, ?)").run(id, "Ana", "Hola");
  conexion.prepare("INSERT INTO ticket_etiqueta (ticket_id, etiqueta_id) VALUES (?, ?)").run(id, etiqueta);
  conexion.prepare("UPDATE ticket SET estado = 'abierto' WHERE id = ?").run(id);

  conexion.prepare("DELETE FROM ticket WHERE id = ?").run(id);

  const contar = (tabla) =>
    conexion.prepare(`SELECT COUNT(*) AS n FROM ${tabla}`).get().n;
  assert.equal(contar("ticket"), 0);
  assert.equal(contar("comentario"), 0);
  assert.equal(contar("ticket_etiqueta"), 0);
  assert.equal(contar("historial"), 0);
  assert.equal(contar("etiqueta"), 1, "la etiqueta pertenece a otros tickets y no se borra");
  conexion.close();
});

test("abrir un archivo en disco crea la carpeta y conserva los datos", () => {
  const carpeta = mkdtempSync(join(tmpdir(), "tickets-"));
  const ruta = join(carpeta, "sub", "tickets.sqlite");
  try {
    const primera = abrirBaseDatos(ruta);
    crearTicket(primera);
    primera.close();

    const segunda = abrirBaseDatos(ruta);
    assert.equal(segunda.prepare("SELECT COUNT(*) AS n FROM ticket").get().n, 1);
    assert.equal(versionEsquema(segunda), VERSION_ESQUEMA);
    segunda.close();
  } finally {
    rmSync(carpeta, { recursive: true, force: true });
  }
});
