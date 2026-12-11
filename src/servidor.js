/**
 * Servidor HTTP de la mesa de ayuda.
 *
 * Expone la logica de tickets por REST, sin dependencias externas: usa
 * `node:http` y la misma base SQLite del resto de la aplicacion. Cada ruta
 * devuelve JSON y usa los codigos de estado habituales.
 *
 * Reglas de respuesta:
 * - 400 cuando el cuerpo o los parametros no son validos.
 * - 404 cuando la ruta o el ticket no existen.
 * - 405 cuando el metodo no aplica a la ruta.
 * - 201 al crear, 200 en las consultas, 204 cuando no hay nada que devolver.
 */

import { createServer } from "node:http";

import { ErrorValidacion } from "./errores.js";
import { crearTicket } from "./creacion.js";
import {
  asignar,
  cambiarEstado,
  cambiarPrioridad,
  listarCola,
  obtenerTicket,
  resumenCola,
} from "./asignacion.js";
import { revisarSla, estadoSla } from "./sla.js";
import {
  agregarComentario,
  etiquetar,
  listarComentarios,
  listarEtiquetas,
  listarHistorial,
  quitarEtiqueta,
} from "./conversacion.js";

/** Tamano maximo del cuerpo de una peticion, en bytes. */
const LIMITE_CUERPO = 1_000_000;

/** Cabeceras comunes de todas las respuestas. */
const CABECERAS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

/** Envia una respuesta JSON con el codigo indicado. */
function responder(respuesta, codigo, cuerpo) {
  const texto = cuerpo === undefined ? "" : JSON.stringify(cuerpo);
  respuesta.writeHead(codigo, {
    ...CABECERAS,
    "content-length": Buffer.byteLength(texto),
  });
  respuesta.end(texto);
}

/** Error con codigo HTTP, para distinguirlo de los errores de validacion. */
class ErrorHttp extends Error {
  constructor(codigo, mensaje, campo = null) {
    super(mensaje);
    this.name = "ErrorHttp";
    this.codigo = codigo;
    this.campo = campo;
  }
}

/**
 * Un ticket que no existe no es un dato mal escrito: en HTTP eso es un 404. La
 * capa de datos lo reporta como error de validacion con campo `id`, y aqui se
 * traduce al codigo que espera cualquier cliente REST.
 */
function esNoEncontrado(error) {
  return error instanceof ErrorValidacion && /no existe/.test(error.message);
}

/** Lee el cuerpo de la peticion y lo interpreta como JSON. */
function leerCuerpo(peticion) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let tamano = 0;

    peticion.on("data", (trozo) => {
      tamano += trozo.length;
      if (tamano > LIMITE_CUERPO) {
        rechazar(new ErrorHttp(413, "El cuerpo de la peticion es demasiado grande."));
        peticion.destroy();
        return;
      }
      trozos.push(trozo);
    });
    peticion.on("end", () => {
      const bruto = Buffer.concat(trozos).toString("utf8").trim();
      if (bruto === "") {
        resolver({});
        return;
      }
      try {
        const datos = JSON.parse(bruto);
        if (datos === null || typeof datos !== "object" || Array.isArray(datos)) {
          rechazar(new ErrorValidacion("El cuerpo debe ser un objeto JSON.", "cuerpo"));
          return;
        }
        resolver(datos);
      } catch {
        rechazar(new ErrorValidacion("El cuerpo no es JSON valido.", "cuerpo"));
      }
    });
    peticion.on("error", rechazar);
  });
}

/** Toma los filtros de la cola desde la cadena de consulta. */
function filtrosDe(url) {
  const filtros = {};
  if (url.searchParams.has("estado")) {
    filtros.estado = url.searchParams.get("estado");
  }
  if (url.searchParams.has("prioridad")) {
    filtros.prioridad = url.searchParams.get("prioridad");
  }
  if (url.searchParams.has("agente")) {
    filtros.agente = url.searchParams.get("agente");
  }
  if (url.searchParams.has("incluirCerrados")) {
    const valor = url.searchParams.get("incluirCerrados");
    filtros.incluirCerrados = valor === "1" || valor === "true";
  }
  return filtros;
}

/** Convierte el numero de ruta en un id entero. */
function idDeRuta(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ErrorValidacion(`El ticket "${valor}" no es un id valido.`, "id");
  }
  return id;
}

/**
 * Reparte la peticion en un ticket y el resto del camino.
 * `/tickets/7/comentarios` devuelve `{ id: 7, resto: ["comentarios"] }`.
 */
function ticketDeCamino(partes) {
  const id = idDeRuta(partes[1]);
  return { id, resto: partes.slice(2) };
}

/** Construye el manejador de una peticion con la base de datos ya abierta. */
function manejador(conexion, opciones) {
  return async function atender(peticion, respuesta) {
    const url = new URL(peticion.url, "http://localhost");
    const partes = url.pathname.split("/").filter((tramo) => tramo !== "");
    const metodo = peticion.method ?? "GET";

    try {
      // Comprobacion de vida.
      if (partes.length === 1 && partes[0] === "salud") {
        if (metodo !== "GET") {
          throw new ErrorHttp(405, "Esta ruta solo admite GET.");
        }
        responder(respuesta, 200, {
          estado: "ok",
          version: opciones.version,
          zonaHoraria: opciones.zonaHoraria,
        });
        return;
      }

      // Tablero: conteo por estado y por prioridad.
      if (partes.length === 1 && partes[0] === "resumen") {
        if (metodo !== "GET") {
          throw new ErrorHttp(405, "Esta ruta solo admite GET.");
        }
        responder(respuesta, 200, resumenCola(conexion));
        return;
      }

      // Barrido manual del SLA.
      if (partes.length === 2 && partes[0] === "sla" && partes[1] === "revisar") {
        if (metodo !== "POST") {
          throw new ErrorHttp(405, "Esta ruta solo admite POST.");
        }
        responder(respuesta, 200, revisarSla(conexion));
        return;
      }

      if (partes[0] !== "tickets") {
        throw new ErrorHttp(404, `La ruta "${url.pathname}" no existe.`);
      }

      // Coleccion de tickets.
      if (partes.length === 1) {
        if (metodo === "GET") {
          responder(respuesta, 200, listarCola(conexion, filtrosDe(url)));
          return;
        }
        if (metodo === "POST") {
          const datos = await leerCuerpo(peticion);
          responder(respuesta, 201, crearTicket(conexion, datos));
          return;
        }
        throw new ErrorHttp(405, "Esta ruta admite GET y POST.");
      }

      // Rutas de un ticket concreto.
      const { id, resto } = ticketDeCamino(partes);

      if (resto.length === 0) {
        if (metodo === "GET") {
          const ticket = obtenerTicket(conexion, id);
          responder(respuesta, 200, { ...ticket, sla: estadoSla(ticket) });
          return;
        }
        if (metodo === "PATCH") {
          const datos = await leerCuerpo(peticion);
          let ticket = obtenerTicket(conexion, id);
          const autor = datos.autor ?? "api";
          if (datos.agente !== undefined) {
            ticket = asignar(conexion, id, datos.agente, autor);
          }
          if (datos.prioridad !== undefined) {
            ticket = cambiarPrioridad(conexion, id, datos.prioridad, autor);
          }
          if (datos.estado !== undefined) {
            ticket = cambiarEstado(conexion, id, datos.estado, autor);
          }
          responder(respuesta, 200, { ...ticket, sla: estadoSla(ticket) });
          return;
        }
        throw new ErrorHttp(405, "Esta ruta admite GET y PATCH.");
      }

      if (resto.length === 1 && resto[0] === "comentarios") {
        if (metodo === "GET") {
          const incluirInternos = url.searchParams.get("incluirInternos") === "1";
          responder(respuesta, 200, listarComentarios(conexion, id, { incluirInternos }));
          return;
        }
        if (metodo === "POST") {
          const datos = await leerCuerpo(peticion);
          responder(respuesta, 201, agregarComentario(conexion, id, datos));
          return;
        }
        throw new ErrorHttp(405, "Esta ruta admite GET y POST.");
      }

      if (resto.length === 1 && resto[0] === "historial") {
        if (metodo !== "GET") {
          throw new ErrorHttp(405, "Esta ruta solo admite GET.");
        }
        responder(respuesta, 200, listarHistorial(conexion, id));
        return;
      }

      if (resto.length === 1 && resto[0] === "etiquetas") {
        if (metodo === "GET") {
          responder(respuesta, 200, listarEtiquetas(conexion, id));
          return;
        }
        if (metodo === "POST") {
          const datos = await leerCuerpo(peticion);
          responder(respuesta, 201, etiquetar(conexion, id, datos.nombre, datos.autor));
          return;
        }
        throw new ErrorHttp(405, "Esta ruta admite GET y POST.");
      }

      if (resto.length === 2 && resto[0] === "etiquetas") {
        if (metodo !== "DELETE") {
          throw new ErrorHttp(405, "Esta ruta solo admite DELETE.");
        }
        const nombre = decodeURIComponent(resto[1]);
        const quitada = quitarEtiqueta(conexion, id, nombre);
        if (!quitada) {
          throw new ErrorHttp(404, `El ticket ${id} no tiene la etiqueta "${nombre}".`);
        }
        responder(respuesta, 204);
        return;
      }

      throw new ErrorHttp(404, `La ruta "${url.pathname}" no existe.`);
    } catch (error) {
      if (esNoEncontrado(error)) {
        responder(respuesta, 404, { error: error.message });
        return;
      }
      if (error instanceof ErrorValidacion) {
        responder(respuesta, 400, { error: error.message, campo: error.campo });
        return;
      }
      if (error instanceof ErrorHttp) {
        responder(respuesta, error.codigo, { error: error.message });
        return;
      }
      responder(respuesta, 500, { error: "Fallo interno del servidor." });
    }
  };
}

/**
 * Crea el servidor HTTP sobre una conexion SQLite ya abierta. No lo pone a
 * escuchar: eso lo decide quien lo arranca, para que las pruebas puedan usar un
 * puerto efimero.
 */
export function crearServidor(conexion, opciones = {}) {
  const servidor = createServer(manejador(conexion, {
    version: opciones.version ?? "0.1.0",
    zonaHoraria: opciones.zonaHoraria ?? "America/Bogota",
  }));
  servidor.conexion = conexion;
  return servidor;
}

/** Arranca el servidor en el puerto indicado y devuelve la promesa del listen. */
export function escuchar(servidor, puerto = 3000) {
  return new Promise((resolver, rechazar) => {
    servidor.once("error", rechazar);
    servidor.listen(puerto, () => {
      servidor.off("error", rechazar);
      resolver(servidor);
    });
  });
}
