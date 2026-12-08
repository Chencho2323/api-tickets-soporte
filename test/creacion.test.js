import { test } from "node:test";
import assert from "node:assert/strict";

import { abrirBaseDatos } from "../src/esquema.js";
import {
  ErrorValidacion,
  crearTicket,
  crearDesdeApi,
  crearDesdeCorreo,
  crearDesdeFormulario,
  normalizarCorreo,
  separarRemitente,
} from "../src/creacion.js";

/** Abre una base en memoria por cada prueba. */
function base() {
  return abrirBaseDatos();
}

test("crear un ticket por API guarda los datos y el canal api", () => {
  const conexion = base();
  const ticket = crearDesdeApi(conexion, {
    asunto: "No puedo entrar al portal",
    descripcion: "La clave no funciona desde ayer",
    solicitante: "Ana Torres",
    correoSolicitante: "ANA@Ejemplo.com",
  });

  assert.equal(ticket.asunto, "No puedo entrar al portal");
  assert.equal(ticket.canal, "api");
  assert.equal(ticket.solicitante, "Ana Torres");
  assert.equal(ticket.correo_solicitante, "ana@ejemplo.com");
  assert.equal(ticket.estado, "nuevo");
  assert.equal(ticket.prioridad, "media");
  conexion.close();
});

test("el ticket de correo toma el remitente con formato de cabecera", () => {
  const conexion = base();
  const ticket = crearDesdeCorreo(conexion, {
    de: "Ana Torres <ana@ejemplo.com>",
    asunto: "Factura duplicada",
    cuerpo: "Me cobraron dos veces la factura de noviembre",
  });

  assert.equal(ticket.solicitante, "Ana Torres");
  assert.equal(ticket.correo_solicitante, "ana@ejemplo.com");
  assert.equal(ticket.canal, "correo");
  assert.equal(ticket.asunto, "Factura duplicada");
  assert.equal(ticket.descripcion, "Me cobraron dos veces la factura de noviembre");
  conexion.close();
});

test("el correo sin nombre visible usa la parte local como solicitante", () => {
  const conexion = base();
  const ticket = crearDesdeCorreo(conexion, {
    de: "pedro.gomez@ejemplo.com",
    asunto: "Consulta",
    cuerpo: "Necesito el certificado",
  });
  assert.equal(ticket.solicitante, "pedro.gomez");
  assert.equal(ticket.correo_solicitante, "pedro.gomez@ejemplo.com");
  conexion.close();
});

test("un correo sin asunto no deja el ticket en blanco", () => {
  const conexion = base();
  const ticket = crearDesdeCorreo(conexion, {
    de: "Ana <ana@ejemplo.com>",
    asunto: "   ",
    cuerpo: "Hola",
  });
  assert.equal(ticket.asunto, "(sin asunto)");
  conexion.close();
});

test("el formulario exige nombre, correo, asunto y mensaje", () => {
  const conexion = base();
  const completo = crearDesdeFormulario(conexion, {
    nombre: "Luis Prada",
    correo: "luis@ejemplo.com",
    asunto: "Error en el pago",
    mensaje: "La pasarela rechaza la tarjeta",
  });
  assert.equal(completo.canal, "formulario");
  assert.equal(completo.correo_solicitante, "luis@ejemplo.com");

  assert.throws(
    () => crearDesdeFormulario(conexion, { correo: "luis@ejemplo.com", asunto: "x", mensaje: "y" }),
    /El nombre es obligatorio/,
  );
  assert.throws(
    () => crearDesdeFormulario(conexion, { nombre: "Luis", correo: "", asunto: "x", mensaje: "y" }),
    /El correo es obligatorio/,
  );
  assert.throws(
    () =>
      crearDesdeFormulario(conexion, {
        nombre: "Luis",
        correo: "luis@ejemplo.com",
        asunto: "x",
        mensaje: "   ",
      }),
    /El mensaje es obligatorio/,
  );
  conexion.close();
});

test("rechaza un correo mal formado con un error de validacion", () => {
  const conexion = base();
  assert.throws(
    () =>
      crearDesdeFormulario(conexion, {
        nombre: "Luis",
        correo: "luis-arroba-ejemplo",
        asunto: "x",
        mensaje: "y",
      }),
    (error) => error instanceof ErrorValidacion && error.campo === "correo",
  );
  conexion.close();
});

test("rechaza un canal y una prioridad que no existen", () => {
  const conexion = base();
  assert.throws(
    () => crearTicket(conexion, { asunto: "x", solicitante: "y", canal: "telegram" }),
    /El canal "telegram" no es valido/,
  );
  assert.throws(
    () => crearTicket(conexion, { asunto: "x", solicitante: "y", prioridad: "altisima" }),
    /La prioridad "altisima" no es valida/,
  );
  conexion.close();
});

test("crear un ticket deja el renglon de creacion en el historial", () => {
  const conexion = base();
  const ticket = crearDesdeApi(conexion, { asunto: "Alta de usuario", solicitante: "Marta" });
  const eventos = conexion
    .prepare("SELECT * FROM historial WHERE ticket_id = ?")
    .all(ticket.id);
  assert.equal(eventos.length, 1);
  assert.equal(eventos[0].tipo, "creacion");
  assert.equal(eventos[0].valor_nuevo, "api");
  assert.equal(eventos[0].autor, "Marta");
  conexion.close();
});

test("los espacios de sobra se recortan antes de guardar", () => {
  const conexion = base();
  const ticket = crearDesdeApi(conexion, {
    asunto: "   Reinicio del servidor   ",
    solicitante: "  Ana  ",
    descripcion: "  urgente  ",
  });
  assert.equal(ticket.asunto, "Reinicio del servidor");
  assert.equal(ticket.solicitante, "Ana");
  assert.equal(ticket.descripcion, "urgente");
  conexion.close();
});

test("normalizarCorreo devuelve null cuando no hay valor", () => {
  assert.equal(normalizarCorreo(undefined), null);
  assert.equal(normalizarCorreo("   "), null);
  assert.equal(normalizarCorreo("  Ana@Ejemplo.COM "), "ana@ejemplo.com");
});

test("separarRemitente acepta las dos formas de remitente", () => {
  assert.deepEqual(separarRemitente("Ana Torres <ana@ejemplo.com>"), {
    nombre: "Ana Torres",
    correo: "ana@ejemplo.com",
  });
  assert.deepEqual(separarRemitente("ana@ejemplo.com"), {
    nombre: "ana",
    correo: "ana@ejemplo.com",
  });
  assert.throws(() => separarRemitente(""), /El remitente del correo es obligatorio/);
});
