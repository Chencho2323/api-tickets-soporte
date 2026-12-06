import { test } from "node:test";
import assert from "node:assert/strict";

import { NOMBRE, VERSION, estado } from "../src/index.js";

test("el estado informa el nombre y la version", () => {
  const resultado = estado({});
  assert.equal(resultado.nombre, NOMBRE);
  assert.equal(resultado.version, VERSION);
  assert.equal(resultado.lista, true);
});

test("el estado refleja la configuracion resuelta", () => {
  const resultado = estado({ PUERTO: "4100", ZONA_HORARIA: "America/Bogota" });
  assert.equal(resultado.puerto, 4100);
  assert.equal(resultado.zonaHoraria, "America/Bogota");
});
