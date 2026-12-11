# API de tickets de soporte con SLA

Mesa de ayuda con cola, prioridades, acuerdo de nivel de servicio por prioridad, escalamiento automatico e historial auditable de cada cambio.

![CI](https://github.com/Chencho2323/api-tickets-soporte/actions/workflows/ci.yml/badge.svg)
![Licencia](https://img.shields.io/badge/licencia-MIT-03A8FA?style=flat-square)

**Stack:** Node.js 24 · SQLite · node --test

## Que resuelve

Este repositorio es parte del portafolio publico de
[InheritDevs](https://inheritdevs.com/): software empresarial que funciona en
produccion. El codigo esta aqui para que se pueda leer, ejecutar y auditar.

- Codigo completo, no un ejemplo recortado.
- Pruebas que corren en cada push (`npm test`, `phpunit` o `pytest`, segun el
  stack) y en cada pull request.
- Sin dependencias ocultas: lo que dice el README es lo que hace falta.

## Instalacion

```bash
git clone https://github.com/Chencho2323/api-tickets-soporte.git
cd api-tickets-soporte
```

Requiere Node.js 24 o superior. No hay dependencias externas: las pruebas y el
servidor usan solo lo que trae Node (`node --test`, `node:http`, `node:sqlite`).

## Arranque

```bash
npm start
```

El servidor queda escuchando en `http://localhost:3000` y crea la base SQLite en
`datos/tickets.sqlite` la primera vez. La configuracion se toma del entorno:

| Variable | Por defecto | Para que sirve |
|---|---|---|
| `PUERTO` | `3000` | Puerto del servidor HTTP |
| `RUTA_BASE_DATOS` | `datos/tickets.sqlite` | Archivo SQLite |
| `ZONA_HORARIA` | `America/Bogota` | Calculo de vencimientos de SLA |

Un valor invalido se ignora y se usa el valor por defecto, para que un error de
tipografia en el entorno no tumbe el arranque.

## Endpoints REST

Todas las respuestas son JSON. Los errores vuelven con un objeto `{ "error": "...",
"campo": "..." }`; el campo se omite cuando el error no viene de un dato concreto.

| Metodo | Ruta | Que hace |
|---|---|---|
| `GET` | `/salud` | Comprobacion de vida: version y zona horaria |
| `GET` | `/resumen` | Conteo de tickets por estado y por prioridad |
| `GET` | `/tickets` | Cola de trabajo; acepta `estado`, `prioridad`, `agente` e `incluirCerrados` |
| `POST` | `/tickets` | Crea un ticket (`asunto` y `solicitante` obligatorios) |
| `GET` | `/tickets/:id` | Detalle del ticket con el estado de su SLA |
| `PATCH` | `/tickets/:id` | Cambia `agente`, `prioridad` y `estado` en una sola llamada |
| `GET` | `/tickets/:id/comentarios` | Conversacion; `?incluirInternos=1` agrega las notas del equipo |
| `POST` | `/tickets/:id/comentarios` | Agrega un comentario (`autor` y `cuerpo` obligatorios) |
| `GET` | `/tickets/:id/historial` | Rastro auditable de cada cambio, con su autor |
| `GET` | `/tickets/:id/etiquetas` | Etiquetas puestas al ticket |
| `POST` | `/tickets/:id/etiquetas` | Pone una etiqueta; si no existe, la crea |
| `DELETE` | `/tickets/:id/etiquetas/:nombre` | Quita la etiqueta del ticket |
| `POST` | `/sla/revisar` | Barrido del SLA: marca incumplidos y escala prioridad |

### Ejemplo

```bash
# Crear un ticket
curl -s -X POST http://localhost:3000/tickets \
  -H 'content-type: application/json' \
  -d '{"asunto":"No abre la factura","solicitante":"Ana Torres","correo":"ana@ejemplo.com","prioridad":"alta"}'

# Tomar el ticket y moverlo de estado
curl -s -X PATCH http://localhost:3000/tickets/1 \
  -H 'content-type: application/json' \
  -d '{"agente":"camilo","estado":"abierto","autor":"camilo"}'
```

## Reglas de la cola

La cola se consulta por estado (lo menos avanzado primero), luego por prioridad
(de urgente a baja) y por antiguedad. Un ticket en `nuevo` pasa a `abierto`, de
ahi a `en_progreso`, luego a `resuelto` y al final a `cerrado`; para entrar a
`en_progreso` o `resuelto` hace falta un agente asignado. Cada cambio deja su
renglon en el historial con el autor.

Cada prioridad tiene su acuerdo de nivel de servicio: 15 minutos para la primera
respuesta y 4 horas para resolver en `urgente`, hasta 8 horas y 2 dias habiles en
`baja`. El reloj corre solo de lunes a viernes entre las 8 y las 18 en la zona
horaria configurada. Al crear el ticket se fija el vencimiento, y el barrido de
`revisarSla` marca los incumplidos y sube un nivel la prioridad de los que se
pasaron, con su renglon en el historial.

La primera respuesta publica de un ticket en `nuevo` cierra su reloj de primera
respuesta. Las notas internas no lo cierran y no se muestran en la conversacion
publica.

## Uso como biblioteca

Todo lo anterior tambien esta disponible por `import`, sin levantar el servidor:

```js
import { abrirBaseDatos, crearTicket, listarCola, crearServidor } from "api-tickets-soporte";

const conexion = abrirBaseDatos("datos/tickets.sqlite");
const ticket = crearTicket(conexion, { asunto: "Consulta", solicitante: "Ana" });
console.log(listarCola(conexion).length);

const servidor = crearServidor(conexion);
servidor.listen(8080);
```

## Pruebas

```bash
npm test        # node --test
./verificar.sh  # instala si falta y exige al menos una prueba en verde
```

## Estructura

```
bin/servidor.js        arranque del servidor HTTP y cierre ordenado
src/configuracion.js   lectura del entorno y valores por defecto
src/esquema.js         base SQLite: ticket, comentario, etiqueta e historial
src/creacion.js        alta de tickets por correo, formulario o API
src/asignacion.js      asignacion de agente, prioridad, estados y cola de trabajo
src/sla.js             politica por prioridad, horario de atencion y escalamiento
src/conversacion.js    comentarios, etiquetas e historial de un ticket
src/servidor.js        rutas REST sobre node:http
src/info.js            nombre, version y estado de la aplicacion
src/index.js           API publica del paquete
test/                  pruebas automaticas con node --test
verificar.sh           verificacion local y del CI
```

## Licencia

MIT. Ver `LICENSE`.
