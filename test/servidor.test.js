import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";

import { abrirBaseDatos } from "../src/esquema.js";
import { crearServidor, escuchar } from "../src/servidor.js";

let conexion;
let servidor;

before(async () => {
  conexion = abrirBaseDatos(":memory:");
  servidor = crearServidor(conexion, { version: "9.9.9", zonaHoraria: "America/Bogota" });
  await escuchar(servidor, 0);
});

after(() => {
  return new Promise((resolver) => {
    servidor.close(() => {
      conexion.close();
      resolver();
    });
  });
});

/**
 * Lanza una peticion con `node:http` y devuelve el codigo y el cuerpo ya
 * interpretado. Se evita `fetch` a proposito: hereda los proxies del entorno
 * y una peticion a 127.0.0.1 terminaria saliendo por el proxy.
 */
function pedir(ruta, opciones = {}) {
  const { port } = servidor.address();
  const cuerpo = opciones.cuerpo === undefined ? null : JSON.stringify(opciones.cuerpo);
  const cabeceras = cuerpo === null ? {} : { "content-type": "application/json" };
  if (cuerpo !== null) {
    cabeceras["content-length"] = Buffer.byteLength(cuerpo);
  }

  return new Promise((resolver, rechazar) => {
    const peticion = request(
      { host: "127.0.0.1", port, path: ruta, method: opciones.metodo ?? "GET", headers: cabeceras },
      (respuesta) => {
        const trozos = [];
        respuesta.on("data", (trozo) => trozos.push(trozo));
        respuesta.on("end", () => {
          const texto = Buffer.concat(trozos).toString("utf8");
          resolver({
            codigo: respuesta.statusCode,
            cuerpo: texto === "" ? null : JSON.parse(texto),
            cabeceras: respuesta.headers,
          });
        });
      },
    );
    peticion.on("error", rechazar);
    if (cuerpo !== null) {
      peticion.write(cuerpo);
    }
    peticion.end();
  });
}

/** Crea un ticket de prueba y devuelve la fila guardada. */
async function crear(datos = {}) {
  const respuesta = await pedir("/tickets", {
    metodo: "POST",
    cuerpo: {
      asunto: "No abre la factura",
      solicitante: "Ana Torres",
      correoSolicitante: "ana@ejemplo.com",
      descripcion: "El boton de pago no responde.",
      ...datos,
    },
  });
  assert.equal(respuesta.codigo, 201);
  return respuesta.cuerpo;
}

test("la salud responde sin tocar la base", async () => {
  const respuesta = await pedir("/salud");
  assert.equal(respuesta.codigo, 200);
  assert.equal(respuesta.cuerpo.estado, "ok");
  assert.equal(respuesta.cuerpo.version, "9.9.9");
  assert.match(respuesta.cabeceras["content-type"], /application\/json/);
});

test("crear un ticket devuelve 201 y el SLA calculado", async () => {
  const ticket = await crear();
  assert.equal(ticket.asunto, "No abre la factura");
  assert.equal(ticket.canal, "api");
  assert.equal(ticket.estado, "nuevo");
  assert.ok(ticket.fecha_vencimiento_sla);
});

test("un ticket sin asunto responde 400 con el campo", async () => {
  const respuesta = await pedir("/tickets", {
    metodo: "POST",
    cuerpo: { solicitante: "Sin asunto" },
  });
  assert.equal(respuesta.codigo, 400);
  assert.equal(respuesta.cuerpo.campo, "asunto");
});

test("un cuerpo que no es JSON responde 400", async () => {
  const { port } = servidor.address();
  const respuesta = await new Promise((resolver, rechazar) => {
    const peticion = request(
      {
        host: "127.0.0.1",
        port,
        path: "/tickets",
        method: "POST",
        headers: { "content-type": "application/json" },
      },
      (res) => {
        const trozos = [];
        res.on("data", (trozo) => trozos.push(trozo));
        res.on("end", () => resolver({ codigo: res.statusCode, texto: Buffer.concat(trozos).toString("utf8") }));
      },
    );
    peticion.on("error", rechazar);
    peticion.end("{ esto no es json");
  });
  assert.equal(respuesta.codigo, 400);
  assert.match(JSON.parse(respuesta.texto).error, /JSON/);
});

test("la cola lista los tickets abiertos y filtra por estado", async () => {
  const creado = await crear({ asunto: "Filtro por estado", prioridad: "alta" });
  const lista = await pedir("/tickets?estado=nuevo");
  assert.equal(lista.codigo, 200);
  assert.ok(lista.cuerpo.some((t) => t.id === creado.id));

  const conEstadoInvalido = await pedir("/tickets?estado=inventado");
  assert.equal(conEstadoInvalido.codigo, 400);
  assert.equal(conEstadoInvalido.cuerpo.campo, "estado");
});

test("consultar un ticket trae su estado de SLA", async () => {
  const creado = await crear({ asunto: "Consulta de SLA" });
  const respuesta = await pedir(`/tickets/${creado.id}`);
  assert.equal(respuesta.codigo, 200);
  assert.equal(respuesta.cuerpo.id, creado.id);
  assert.ok(respuesta.cuerpo.sla);
  assert.equal(respuesta.cuerpo.sla.prioridad, "media");
});

test("un ticket inexistente responde 404", async () => {
  const respuesta = await pedir("/tickets/999999");
  assert.equal(respuesta.codigo, 404);
  assert.match(respuesta.cuerpo.error, /no existe/);
});

test("un id que no es numero responde 400", async () => {
  const respuesta = await pedir("/tickets/abc");
  assert.equal(respuesta.codigo, 400);
  assert.equal(respuesta.cuerpo.campo, "id");
});

test("PATCH asigna, prioriza y cambia de estado", async () => {
  const creado = await crear({ asunto: "Cambio completo" });
  const respuesta = await pedir(`/tickets/${creado.id}`, {
    metodo: "PATCH",
    cuerpo: { agente: "camilo", prioridad: "urgente", estado: "abierto", autor: "camilo" },
  });
  assert.equal(respuesta.codigo, 200);
  assert.equal(respuesta.cuerpo.agente, "camilo");
  assert.equal(respuesta.cuerpo.prioridad, "urgente");
  assert.equal(respuesta.cuerpo.estado, "abierto");

  // Con un agente asignado, el siguiente paso del ciclo ya es valido.
  const avance = await pedir(`/tickets/${creado.id}`, {
    metodo: "PATCH",
    cuerpo: { estado: "en_progreso", autor: "camilo" },
  });
  assert.equal(avance.codigo, 200);
  assert.equal(avance.cuerpo.estado, "en_progreso");
});

test("PATCH rechaza un estado que no sigue el ciclo", async () => {
  const creado = await crear({ asunto: "Transicion invalida" });
  const respuesta = await pedir(`/tickets/${creado.id}`, {
    metodo: "PATCH",
    cuerpo: { estado: "resuelto" },
  });
  assert.equal(respuesta.codigo, 400);
  assert.equal(respuesta.cuerpo.campo, "estado");
});

test("los comentarios se crean y la primera respuesta queda registrada", async () => {
  const creado = await crear({ asunto: "Conversacion" });
  const respuesta = await pedir(`/tickets/${creado.id}/comentarios`, {
    metodo: "POST",
    cuerpo: { autor: "camilo", cuerpo: "Estamos revisando el caso." },
  });
  assert.equal(respuesta.codigo, 201);
  assert.equal(respuesta.cuerpo.autor, "camilo");

  const lista = await pedir(`/tickets/${creado.id}/comentarios`);
  assert.equal(lista.codigo, 200);
  assert.equal(lista.cuerpo.length, 1);

  const detalle = await pedir(`/tickets/${creado.id}`);
  assert.ok(detalle.cuerpo.fecha_primera_respuesta);
});

test("las notas internas no salen al solicitante", async () => {
  const creado = await crear({ asunto: "Nota interna" });
  await pedir(`/tickets/${creado.id}/comentarios`, {
    metodo: "POST",
    cuerpo: { autor: "camilo", cuerpo: "Cliente moroso.", interno: true },
  });
  const publicos = await pedir(`/tickets/${creado.id}/comentarios`);
  assert.equal(publicos.cuerpo.length, 0);
  const todos = await pedir(`/tickets/${creado.id}/comentarios?incluirInternos=1`);
  assert.equal(todos.cuerpo.length, 1);
  assert.equal(todos.cuerpo[0].interno, 1);
});

test("las etiquetas se ponen, listan y quitan", async () => {
  const creado = await crear({ asunto: "Etiquetas" });
  const puesta = await pedir(`/tickets/${creado.id}/etiquetas`, {
    metodo: "POST",
    cuerpo: { nombre: "Facturacion" },
  });
  assert.equal(puesta.codigo, 201);
  assert.equal(puesta.cuerpo.nombre, "facturacion");

  const lista = await pedir(`/tickets/${creado.id}/etiquetas`);
  assert.equal(lista.cuerpo.length, 1);

  const borrada = await pedir(`/tickets/${creado.id}/etiquetas/facturacion`, { metodo: "DELETE" });
  assert.equal(borrada.codigo, 204);

  const vacia = await pedir(`/tickets/${creado.id}/etiquetas`);
  assert.equal(vacia.cuerpo.length, 0);
});

test("quitar una etiqueta que el ticket no tiene responde 404", async () => {
  const creado = await crear({ asunto: "Etiqueta ausente" });
  const respuesta = await pedir(`/tickets/${creado.id}/etiquetas/inexistente`, { metodo: "DELETE" });
  assert.equal(respuesta.codigo, 404);
});

test("el historial registra la creacion y los cambios", async () => {
  const creado = await crear({ asunto: "Historial" });
  await pedir(`/tickets/${creado.id}`, {
    metodo: "PATCH",
    cuerpo: { agente: "camilo", estado: "abierto", autor: "camilo" },
  });
  const respuesta = await pedir(`/tickets/${creado.id}/historial`);
  assert.equal(respuesta.codigo, 200);
  const tipos = respuesta.cuerpo.map((renglon) => renglon.tipo);
  assert.ok(tipos.includes("creacion"));
  assert.ok(tipos.includes("asignacion"));
  assert.ok(tipos.includes("cambio_estado"));
});

test("el resumen cuenta por estado y prioridad", async () => {
  const respuesta = await pedir("/resumen");
  assert.equal(respuesta.codigo, 200);
  assert.ok(respuesta.cuerpo.total > 0);
  assert.ok("nuevo" in respuesta.cuerpo.porEstado);
  assert.ok("urgente" in respuesta.cuerpo.porPrioridad);
});

test("el barrido de SLA responde el resumen del recorrido", async () => {
  const respuesta = await pedir("/sla/revisar", { metodo: "POST" });
  assert.equal(respuesta.codigo, 200);
  assert.ok(Array.isArray(respuesta.cuerpo.incumplidos));
  assert.ok(Array.isArray(respuesta.cuerpo.escalados));
  assert.ok(typeof respuesta.cuerpo.revisados === "number");
});

test("una ruta desconocida responde 404", async () => {
  const respuesta = await pedir("/no-existe");
  assert.equal(respuesta.codigo, 404);
  assert.match(respuesta.cuerpo.error, /no existe/);
});

test("un metodo no permitido responde 405", async () => {
  const respuesta = await pedir("/tickets", { metodo: "DELETE" });
  assert.equal(respuesta.codigo, 405);
});
