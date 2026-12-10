/**
 * Errores compartidos.
 *
 * Vive aparte para que los modulos que validan datos no tengan que importarse
 * entre si y se pueda usar el mismo tipo de error en toda la aplicacion.
 */

/** Error de validacion con un mensaje pensado para el usuario final. */
export class ErrorValidacion extends Error {
  constructor(mensaje, campo) {
    super(mensaje);
    this.name = "ErrorValidacion";
    this.campo = campo ?? null;
  }
}
