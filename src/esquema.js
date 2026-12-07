/**
 * Esquema de la base de datos.
 *
 * Un ticket vive en una mesa de ayuda: lo abre alguien por un canal, tiene una
 * prioridad, pasa por varios estados y deja rastro de cada cambio. Alrededor de
 * el giran los comentarios, las etiquetas y el historial auditable.
 *
 * El esquema se declara en un solo texto para que se pueda leer completo y para
 * que aplicarlo sea una operacion atomica.
 */

import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

/** Version del esquema. Se sube cuando cambia la estructura. */
export const VERSION_ESQUEMA = 1;

/** Canales por los que puede entrar un ticket. */
export const CANALES = ["correo", "formulario", "api"];

/** Estados del ciclo de vida de un ticket, en orden de avance. */
export const ESTADOS = ["nuevo", "abierto", "en_progreso", "pendiente", "resuelto", "cerrado"];

/** Prioridades soportadas. De la mas baja a la mas urgente. */
export const PRIORIDADES = ["baja", "media", "alta", "urgente"];

/** Tipos de evento que se registran en el historial. */
export const TIPOS_HISTORIAL = [
  "creacion",
  "cambio_estado",
  "cambio_prioridad",
  "asignacion",
  "comentario",
  "etiqueta",
  "sla",
];

/** Convierte una lista de valores en una clausula CHECK de SQLite. */
function listaPermitida(valores) {
  return valores.map((valor) => `'${valor}'`).join(", ");
}

/**
 * Texto del esquema. Es idempotente: todas las tablas usan `IF NOT EXISTS`
 * para que abrir una base ya creada no falle ni borre datos.
 */
export const ESQUEMA = `
-- Un ticket es la unidad de trabajo de la mesa de ayuda.
CREATE TABLE IF NOT EXISTS ticket (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  asunto                TEXT    NOT NULL CHECK (length(trim(asunto)) > 0),
  descripcion           TEXT    NOT NULL DEFAULT '',
  solicitante           TEXT    NOT NULL CHECK (length(trim(solicitante)) > 0),
  correo_solicitante    TEXT,
  canal                 TEXT    NOT NULL DEFAULT 'api' CHECK (canal IN (${listaPermitida(CANALES)})),
  estado                TEXT    NOT NULL DEFAULT 'nuevo' CHECK (estado IN (${listaPermitida(ESTADOS)})),
  prioridad             TEXT    NOT NULL DEFAULT 'media' CHECK (prioridad IN (${listaPermitida(PRIORIDADES)})),
  agente                TEXT,
  fecha_creacion        TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fecha_actualizacion   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  fecha_primera_respuesta TEXT,
  fecha_resolucion      TEXT,
  fecha_vencimiento_sla TEXT,
  sla_incumplido        INTEGER NOT NULL DEFAULT 0 CHECK (sla_incumplido IN (0, 1))
);

-- Busquedas de la cola: por estado y prioridad, y por agente asignado.
CREATE INDEX IF NOT EXISTS idx_ticket_estado_prioridad ON ticket (estado, prioridad);
CREATE INDEX IF NOT EXISTS idx_ticket_agente ON ticket (agente);
CREATE INDEX IF NOT EXISTS idx_ticket_solicitante ON ticket (solicitante);

-- Comentarios: la conversacion con el solicitante y las notas internas.
CREATE TABLE IF NOT EXISTS comentario (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id      INTEGER NOT NULL REFERENCES ticket (id) ON DELETE CASCADE,
  autor          TEXT    NOT NULL CHECK (length(trim(autor)) > 0),
  cuerpo         TEXT    NOT NULL CHECK (length(trim(cuerpo)) > 0),
  interno        INTEGER NOT NULL DEFAULT 0 CHECK (interno IN (0, 1)),
  fecha_creacion TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_comentario_ticket ON comentario (ticket_id, fecha_creacion);

-- Etiquetas reutilizables para clasificar tickets.
CREATE TABLE IF NOT EXISTS etiqueta (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre      TEXT    NOT NULL UNIQUE CHECK (length(trim(nombre)) > 0),
  descripcion TEXT    NOT NULL DEFAULT '',
  color       TEXT    NOT NULL DEFAULT '#6B7280'
);

-- Relacion muchos a muchos entre tickets y etiquetas.
CREATE TABLE IF NOT EXISTS ticket_etiqueta (
  ticket_id   INTEGER NOT NULL REFERENCES ticket (id) ON DELETE CASCADE,
  etiqueta_id INTEGER NOT NULL REFERENCES etiqueta (id) ON DELETE CASCADE,
  PRIMARY KEY (ticket_id, etiqueta_id)
);

CREATE INDEX IF NOT EXISTS idx_ticket_etiqueta_etiqueta ON ticket_etiqueta (etiqueta_id);

-- Historial auditable: que cambio, quien lo cambio y cuando.
CREATE TABLE IF NOT EXISTS historial (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id       INTEGER NOT NULL REFERENCES ticket (id) ON DELETE CASCADE,
  tipo            TEXT    NOT NULL CHECK (tipo IN (${listaPermitida(TIPOS_HISTORIAL)})),
  campo           TEXT,
  valor_anterior  TEXT,
  valor_nuevo     TEXT,
  autor           TEXT    NOT NULL DEFAULT 'sistema',
  fecha           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_historial_ticket ON historial (ticket_id, fecha);

-- Marca de actualizacion del ticket cuando entra un comentario.
CREATE TRIGGER IF NOT EXISTS trg_comentario_actualiza_ticket
AFTER INSERT ON comentario
BEGIN
  UPDATE ticket
     SET fecha_actualizacion = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = NEW.ticket_id;
END;

-- Un cambio de estado o de prioridad deja su renglon en el historial.
CREATE TRIGGER IF NOT EXISTS trg_ticket_historial_estado
AFTER UPDATE OF estado ON ticket
WHEN OLD.estado <> NEW.estado
BEGIN
  INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor)
  VALUES (NEW.id, 'cambio_estado', 'estado', OLD.estado, NEW.estado, 'sistema');
END;

CREATE TRIGGER IF NOT EXISTS trg_ticket_historial_prioridad
AFTER UPDATE OF prioridad ON ticket
WHEN OLD.prioridad <> NEW.prioridad
BEGIN
  INSERT INTO historial (ticket_id, tipo, campo, valor_anterior, valor_nuevo, autor)
  VALUES (NEW.id, 'cambio_prioridad', 'prioridad', OLD.prioridad, NEW.prioridad, 'sistema');
END;
`;

/** Tablas que el esquema debe dejar creadas. */
export const TABLAS = ["ticket", "comentario", "etiqueta", "ticket_etiqueta", "historial"];

/**
 * Aplica el esquema sobre una conexion abierta. Se puede correr las veces que
 * haga falta sobre la misma base: no borra ni reescribe datos.
 */
export function aplicarEsquema(conexion) {
  conexion.exec("PRAGMA foreign_keys = ON");
  conexion.exec(ESQUEMA);
  conexion.exec(`PRAGMA user_version = ${VERSION_ESQUEMA}`);
  return conexion;
}

/**
 * Abre (o crea) la base de datos en la ruta indicada y deja el esquema listo.
 * La ruta `:memory:` se usa en pruebas y no toca el disco.
 */
export function abrirBaseDatos(ruta = ":memory:") {
  if (ruta !== ":memory:" && !ruta.startsWith("file:")) {
    mkdirSync(dirname(ruta), { recursive: true });
  }
  const conexion = new DatabaseSync(ruta);
  return aplicarEsquema(conexion);
}

/**
 * Lista las tablas de usuario presentes en una conexion. Sirve para comprobar
 * que el esquema quedo aplicado de verdad.
 */
export function listarTablas(conexion) {
  return conexion
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((fila) => fila.name);
}

/**
 * Devuelve los nombres de las columnas de una tabla, en el orden en que las
 * declaro el esquema.
 */
export function columnasDe(conexion, tabla) {
  return conexion
    .prepare(`PRAGMA table_info(${tabla})`)
    .all()
    .map((columna) => columna.name);
}

/** Version del esquema grabada en el archivo (la del `PRAGMA user_version`). */
export function versionEsquema(conexion) {
  const fila = conexion.prepare("PRAGMA user_version").get();
  return fila ? fila.user_version : 0;
}
