import test from "node:test";
import assert from "node:assert/strict";

import { cleanPath, isAbsolutePath, rejectedFolders, sameFolder, withoutFolder } from "./folders.js";

test("una ruta pegada con comillas se limpia", () => {
  assert.equal(cleanPath('  "C:\\Mis modelos"  '), "C:\\Mis modelos");
});

test("solo valen rutas completas", () => {
  assert.ok(isAbsolutePath("D:\\ia"));
  assert.ok(isAbsolutePath("/home/x"));
  assert.ok(isAbsolutePath("\\\\nas\\modelos"));
  assert.ok(!isAbsolutePath("modelos"));
  assert.ok(!isAbsolutePath("~/modelos"));
});

test("la misma carpeta escrita de otra forma", () => {
  assert.ok(sameFolder("C:/IA/Modelos/", "c:\\ia\\modelos"));
  assert.ok(!sameFolder("/a/B", "/a/b"));
  assert.deepEqual(withoutFolder(["C:\\a", "C:\\b"], "c:/a"), ["C:\\b"]);
  assert.deepEqual(rejectedFolders(["C:/a/", "C:\\noexiste"], ["C:\\a"]), ["C:\\noexiste"]);
});
