/**
 * Identidad y estado de la aplicacion.
 *
 * Vive aparte de `index.js` para que el servidor HTTP pueda responder el
 * chequeo de salud sin importar el punto de entrada y sin crear un ciclo de
 * imports.
 */

import { cargarConfiguracion } from "./configuracion.js";

/** Nombre tecnico de la aplicacion. */
export const NOMBRE = "api-tickets-soporte";

/** Version del paquete. Se sube a mano junto con cada entrega. */
export const VERSION = "0.2.0";

/**
 * Devuelve un resumen del estado de la aplicacion con la configuracion ya
 * resuelta. Es la respuesta del endpoint de salud.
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
