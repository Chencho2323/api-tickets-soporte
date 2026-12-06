import { test } from "node:test";
import assert from "node:assert/strict";

import { cargarConfiguracion, VALORES_POR_DEFECTO } from "../src/configuracion.js";

test("sin variables de entorno devuelve los valores por defecto", () => {
  const configuracion = cargarConfiguracion({});
  assert.equal(configuracion.rutaBaseDatos, VALORES_POR_DEFECTO.rutaBaseDatos);
  assert.equal(configuracion.puerto, VALORES_POR_DEFECTO.puerto);
  assert.equal(configuracion.zonaHoraria, "America/Bogota");
});

test("toma los valores del entorno cuando estan presentes", () => {
  const configuracion = cargarConfiguracion({
    RUTA_BASE_DATOS: "/tmp/prueba.sqlite",
    PUERTO: "8080",
    ZONA_HORARIA: "America/Lima",
  });
  assert.equal(configuracion.rutaBaseDatos, "/tmp/prueba.sqlite");
  assert.equal(configuracion.puerto, 8080);
  assert.equal(configuracion.zonaHoraria, "America/Lima");
});

test("ignora un puerto invalido en lugar de romper el arranque", () => {
  for (const invalido of ["abc", "-1", "0", "3.5", " "]) {
    const configuracion = cargarConfiguracion({ PUERTO: invalido });
    assert.equal(configuracion.puerto, VALORES_POR_DEFECTO.puerto);
  }
});

test("ignora una zona horaria vacia", () => {
  const configuracion = cargarConfiguracion({ ZONA_HORARIA: "   " });
  assert.equal(configuracion.zonaHoraria, VALORES_POR_DEFECTO.zonaHoraria);
});
