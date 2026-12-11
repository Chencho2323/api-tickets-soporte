#!/usr/bin/env node
/**
 * Arranque del servidor HTTP.
 *
 * Lee el puerto, la ruta de la base y la zona horaria del entorno, abre la base
 * y deja el servidor escuchando. Un error al abrir la base se informa con un
 * mensaje claro y el proceso termina con codigo distinto de cero.
 */

import { cargarConfiguracion } from "../src/configuracion.js";
import { abrirBaseDatos } from "../src/esquema.js";
import { crearServidor, escuchar } from "../src/servidor.js";
import { VERSION } from "../src/info.js";

const configuracion = cargarConfiguracion();

let conexion;
try {
  conexion = abrirBaseDatos(configuracion.rutaBaseDatos);
} catch (error) {
  console.error(`No se pudo abrir la base de datos en "${configuracion.rutaBaseDatos}": ${error.message}`);
  process.exit(1);
}

const servidor = crearServidor(conexion, {
  version: VERSION,
  zonaHoraria: configuracion.zonaHoraria,
});

try {
  await escuchar(servidor, configuracion.puerto);
  console.log(
    `API de tickets escuchando en el puerto ${configuracion.puerto} (base: ${configuracion.rutaBaseDatos}).`,
  );
} catch (error) {
  console.error(`No se pudo escuchar en el puerto ${configuracion.puerto}: ${error.message}`);
  conexion.close();
  process.exit(1);
}

/** Cierre ordenado: se deja de aceptar peticiones y se cierra la base. */
function cerrar(senal) {
  console.log(`Recibida la senal ${senal}; cerrando el servidor.`);
  servidor.close(() => {
    conexion.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => cerrar("SIGINT"));
process.on("SIGTERM", () => cerrar("SIGTERM"));
