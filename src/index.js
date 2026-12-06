/**
 * Punto de entrada del paquete.
 *
 * Por ahora expone la informacion basica de la aplicacion. Las tareas
 * siguientes agregan la base de datos, la logica de tickets y el servidor HTTP
 * sobre este mismo modulo, para que `import` desde las pruebas sea estable.
 */

import { cargarConfiguracion } from "./configuracion.js";

/** Nombre tecnico de la aplicacion. */
export const NOMBRE = "api-tickets-soporte";

/** Version del paquete. Se sube a mano junto con cada entrega. */
export const VERSION = "0.1.0";

/**
 * Devuelve un resumen del estado de la aplicacion con la configuracion ya
 * resuelta. Sirve como comprobacion de vida y como base del futuro endpoint de
 * salud.
 */
export function estado(entorno = process.env) {
  const configuracion = cargarConfiguracion(entorno);
  return {
    nombre: NOMBRE,
    version: VERSION,
    zonaHoraria: configuracion.zonaHoraria,
    puerto: configuracion.puerto,
    lista: true,
  };
}

export { cargarConfiguracion };
