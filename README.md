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

Requiere Node.js 24 o superior. No hay dependencias externas: las pruebas usan
el runner que trae Node (`node --test`).

## Uso

La aplicacion expone su funcionalidad por linea de comandos o por HTTP, segun
el caso. La configuracion se toma del entorno:

```bash
PUERTO=8080 RUTA_BASE_DATOS=datos/tickets.sqlite node -e "import('./src/index.js').then(m => console.log(m.estado()))"
```

| Variable | Por defecto | Para que sirve |
|---|---|---|
| `PUERTO` | `3000` | Puerto del servidor HTTP |
| `RUTA_BASE_DATOS` | `datos/tickets.sqlite` | Archivo SQLite |
| `ZONA_HORARIA` | `America/Bogota` | Calculo de vencimientos de SLA |

La cola se consulta por prioridad (de urgente a baja), luego por estado (lo
menos avanzado primero) y por antiguedad. Un ticket en `nuevo` pasa a `abierto`,
de ahi a `en_progreso`, luego a `resuelto` y al final a `cerrado`; para entrar a
`en_progreso` o `resuelto` hace falta un agente asignado. Cada cambio deja su
renglon en el historial con el autor.

Un valor invalido se ignora y se usa el valor por defecto, para que un error de
tipografia en el entorno no tumbe el arranque.

## Pruebas

```bash
npm test        # node --test
./verificar.sh  # instala si falta y exige al menos una prueba en verde
```

## Estructura

```
src/configuracion.js   lectura del entorno y valores por defecto
src/esquema.js         base SQLite: ticket, comentario, etiqueta e historial
src/creacion.js        alta de tickets por correo, formulario o API
src/asignacion.js      asignacion de agente, prioridad, estados y cola de trabajo
src/index.js           punto de entrada y resumen de estado
test/                  pruebas automaticas con node --test
verificar.sh           verificacion local y del CI
```

## Licencia

MIT. Ver `LICENSE`.
