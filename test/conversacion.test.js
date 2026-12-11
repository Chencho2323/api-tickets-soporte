import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { abrirBaseDatos } from "../src/esquema.js";
import { crearTicket } from "../src/creacion.js";
import { asignar, cambiarEstado } from "../src/asignacion.js";
import {
  agregarComentario,
  etiquetar,
  listarComentarios,
  listarEtiquetas,
  listarHistorial,
  quitarEtiqueta,
} from "../src/conversacion.js";

let conexion;
let ticket;

beforeEach(() => {
  conexion = abrirBaseDatos(":memory:");
  ticket = crearTicket(conexion, { asunto: "Prueba", solicitante: "Ana" });
});

test("un comentario guarda autor, cuerpo y su caracter publico", () => {
  const comentario = agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: " Vamos a revisar " });
  assert.equal(comentario.autor, "camilo");
  assert.equal(comentario.cuerpo, "Vamos a revisar");
  assert.equal(comentario.interno, 0);
});

test("el comentario exige autor y cuerpo con su campo", () => {
  assert.throws(
    () => agregarComentario(conexion, ticket.id, { cuerpo: "Sin autor" }),
    (error) => error.campo === "autor",
  );
  assert.throws(
    () => agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "   " }),
    (error) => error.campo === "cuerpo",
  );
});

test("la primera respuesta publica marca la fecha; la nota interna no", () => {
  agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "Nota", interno: true });
  let actual = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
  assert.equal(actual.fecha_primera_respuesta, null);

  agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "Respuesta" });
  actual = conexion.prepare("SELECT * FROM ticket WHERE id = ?").get(ticket.id);
  assert.ok(actual.fecha_primera_respuesta);
});

test("las notas internas se ocultan salvo que se pidan", () => {
  agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "Publico" });
  agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "Interno", interno: true });
  assert.equal(listarComentarios(conexion, ticket.id).length, 1);
  assert.equal(listarComentarios(conexion, ticket.id, { incluirInternos: true }).length, 2);
});

test("la etiqueta se crea una vez y no se duplica en el ticket", () => {
  const primera = etiquetar(conexion, ticket.id, "Facturacion");
  const segunda = etiquetar(conexion, ticket.id, "  facturacion ");
  assert.equal(primera.id, segunda.id);
  assert.equal(listarEtiquetas(conexion, ticket.id).length, 1);
});

test("quitar una etiqueta que estaba puesta devuelve true", () => {
  etiquetar(conexion, ticket.id, "pagos");
  assert.equal(quitarEtiqueta(conexion, ticket.id, "Pagos"), true);
  assert.equal(quitarEtiqueta(conexion, ticket.id, "pagos"), false);
  assert.equal(listarEtiquetas(conexion, ticket.id).length, 0);
});

test("el historial guarda comentarios y etiquetas en orden", () => {
  agregarComentario(conexion, ticket.id, { autor: "camilo", cuerpo: "Hola" });
  etiquetar(conexion, ticket.id, "urgente");
  const tipos = listarHistorial(conexion, ticket.id).map((renglon) => renglon.tipo);
  assert.deepEqual(tipos, ["creacion", "comentario", "etiqueta"]);
});

test("asignar y cambiar estado tambien dejan rastro", () => {
  asignar(conexion, ticket.id, "camilo", "camilo");
  cambiarEstado(conexion, ticket.id, "abierto", "camilo");
  const autores = listarHistorial(conexion, ticket.id)
    .filter((renglon) => renglon.tipo !== "creacion")
    .map((renglon) => renglon.autor);
  assert.deepEqual(autores, ["camilo", "camilo"]);
});
