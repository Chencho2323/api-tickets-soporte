/**
 * Punto de entrada del paquete.
 *
 * Reune las piezas de la aplicacion en un solo sitio para que quien importe
 * `api-tickets-soporte` no tenga que conocer la estructura interna: la
 * configuracion, el esquema, la creacion, la asignacion y el SLA salen por aca.
 * El servidor HTTP vive en `servidor.js` y se arranca desde `bin/servidor.js`.
 */

export { NOMBRE, VERSION, estado } from "./info.js";
export { cargarConfiguracion, VALORES_POR_DEFECTO } from "./configuracion.js";
export {
  ESQUEMA,
  VERSION_ESQUEMA,
  TABLAS,
  CANALES,
  ESTADOS,
  PRIORIDADES,
  abrirBaseDatos,
  aplicarEsquema,
  listarTablas,
  columnasDe,
  versionEsquema,
} from "./esquema.js";
export {
  crearTicket,
  crearDesdeCorreo,
  crearDesdeFormulario,
  crearDesdeApi,
  normalizarCorreo,
  separarRemitente,
  ErrorValidacion,
} from "./creacion.js";
export {
  PESO_PRIORIDAD,
  PESO_ESTADO,
  TRANSICIONES,
  asignar,
  cambiarPrioridad,
  cambiarEstado,
  estadosPosibles,
  obtenerTicket,
  listarCola,
  resumenCola,
} from "./asignacion.js";
export {
  POLITICA_SLA,
  HORARIO_ATENCION,
  ESCALAMIENTO,
  politicaDe,
  calcularVencimiento,
  estadoSla,
  prioridadEscalada,
  revisarSla,
  avanzarHorasHabiles,
  aFecha,
  formatearFecha,
} from "./sla.js";
export { crearServidor } from "./servidor.js";
