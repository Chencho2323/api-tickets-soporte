/**
 * Configuracion de la aplicacion.
 *
 * Todo se toma del entorno con un valor por defecto razonable, para que el
 * proyecto corra igual en local y en un contenedor sin tocar codigo.
 */

const VALORES_POR_DEFECTO = {
  // Ruta del archivo SQLite donde vive la base de datos.
  rutaBaseDatos: "datos/tickets.sqlite",
  // Puerto del servidor HTTP.
  puerto: 3000,
  // Zona horaria con la que se calculan los vencimientos de SLA.
  zonaHoraria: "America/Bogota",
};

/**
 * Lee un entero del entorno. Si el valor no es un entero positivo, devuelve el
 * valor por defecto en lugar de romper el arranque.
 */
function leerEntero(valor, porDefecto) {
  if (valor === undefined || valor === null || String(valor).trim() === "") {
    return porDefecto;
  }
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero <= 0) {
    return porDefecto;
  }
  return numero;
}

/**
 * Construye la configuracion a partir de un objeto de entorno. Se recibe como
 * parametro para poder probarla sin tocar `process.env`.
 */
export function cargarConfiguracion(entorno = process.env) {
  const zona = entorno.ZONA_HORARIA;
  return {
    rutaBaseDatos: entorno.RUTA_BASE_DATOS || VALORES_POR_DEFECTO.rutaBaseDatos,
    puerto: leerEntero(entorno.PUERTO, VALORES_POR_DEFECTO.puerto),
    zonaHoraria: zona && String(zona).trim() !== "" ? zona : VALORES_POR_DEFECTO.zonaHoraria,
  };
}

export { VALORES_POR_DEFECTO };
