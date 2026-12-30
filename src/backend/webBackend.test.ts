import { describe, expect, it } from "vitest";
import { webBackend } from "./webBackend";

function dispatchBeforeUnload(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("webBackend.watchCloseRequests", () => {
  it("retiene el cierre del navegador solo cuando hay cambios", async () => {
    let dirty = false;
    const stop = await webBackend.watchCloseRequests(
      () => dirty,
      () => undefined,
    );

    expect(dispatchBeforeUnload()).toBe(false);
    dirty = true;
    expect(dispatchBeforeUnload()).toBe(true);

    stop();
    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("closeWindow no lanza en la demo web", async () => {
    await expect(webBackend.closeWindow()).resolves.toBeUndefined();
  });
});

describe("webBackend.run", () => {
  it("avisa de que ejecutar necesita la app de escritorio", async () => {
    await expect(webBackend.run(null, [], () => undefined)).rejects.toThrow(
      /solo está disponible en la aplicación de escritorio/i,
    );
  });

  it("detener no falla aunque no haya procesos", async () => {
    await expect(webBackend.stopRun()).resolves.toBeUndefined();
  });

  it("abrir carpetas necesita la app de escritorio", async () => {
    await expect(webBackend.openProject("/tmp")).rejects.toThrow(
      /solo está disponible en la aplicación de escritorio/i,
    );
  });
});

describe("webBackend con Kotlin", () => {
  it("carga la demo de Kotlin con su lenguaje", async () => {
    const snapshot = await webBackend.loadExample("zoologico_kotlin");
    expect(snapshot.language).toBe("kotlin");
    expect(snapshot.files.some((file) => file.relative === "Main.kt")).toBe(true);
  });

  it("crea fuentes .kt con plantilla de clase", async () => {
    await webBackend.loadExample("zoologico_kotlin");
    const entry = await webBackend.createSource("NuevoAnimal.kt");
    expect(entry.content).toBe("class NuevoAnimal {\n}\n");
  });

  it("anuncia Kotlin entre los lenguajes", async () => {
    const languages = await webBackend.listLanguages();
    const kotlin = languages.find((language) => language.id === "kotlin");
    expect(kotlin?.entryLabel).toBe("Archivo principal");
    expect(kotlin?.compileLabel).toBe("Compilar");
  });
});

describe("webBackend.writeSource y createSource", () => {
  it("rechaza escribir en rutas inexistentes", async () => {
    await webBackend.loadExample("zoologico_kotlin");
    await expect(webBackend.writeSource("NoExiste.kt", "x")).rejects.toThrow(
      "No existe el archivo",
    );
  });

  it("actualiza el contenido de un archivo existente", async () => {
    const snapshot = await webBackend.loadExample("zoologico_kotlin");
    const target = snapshot.files[0].path;
    await webBackend.writeSource(target, "contenido nuevo");
    expect(await webBackend.readSource(target)).toBe("contenido nuevo");
  });

  it("rechaza duplicados, rutas y extensiones desconocidas", async () => {
    await webBackend.loadExample("zoologico_kotlin");
    await webBackend.createSource("UnicaPrueba.kt");
    await expect(webBackend.createSource("UnicaPrueba.kt")).rejects.toThrow("Ya existe");
    await expect(webBackend.createSource("sub/Clase.kt")).rejects.toThrow("rutas");
    await expect(webBackend.createSource("notas.txt")).rejects.toThrow("Extensión");
  });

  it("no contamina la demo al crear o escribir", async () => {
    await webBackend.loadExample("zoologico_kotlin");
    const before = (await webBackend.listExamples()).find(
      (example) => example.id === "zoologico_kotlin",
    )?.files;
    await webBackend.createSource("TemporalPrueba.kt");
    const after = (await webBackend.listExamples()).find(
      (example) => example.id === "zoologico_kotlin",
    )?.files;
    expect(after).toBe(before);
  });

  it("rechaza ejemplos inexistentes", async () => {
    await expect(webBackend.loadExample("no_existe")).rejects.toThrow("No existe el ejemplo");
  });

  it("renombra conservando el contenido y valida el destino", async () => {
    await webBackend.loadExample("zoologico");
    const entry = await webBackend.renameSource("Perro.java", "Toby.java");
    expect(entry.name).toBe("Toby.java");
    expect(entry.content).toContain("class Perro");
    expect(await webBackend.readSource("Toby.java")).toContain("class Perro");
    await expect(webBackend.renameSource("Toby.java", "Gato.java")).rejects.toThrow("Ya existe");
    await expect(webBackend.renameSource("Toby.java", "Toby.py")).rejects.toThrow("extensión");
    await expect(webBackend.renameSource("Toby.java", "1Toby.java")).rejects.toThrow(
      "no es un nombre",
    );
    await expect(webBackend.renameSource("NoExiste.java", "X.java")).rejects.toThrow("No existe");
  });

  it("elimina archivos y rechaza los inexistentes", async () => {
    await webBackend.loadExample("zoologico");
    await webBackend.deleteSource("Gato.java");
    const snapshot = await webBackend.currentProject();
    expect(snapshot?.files.some((file) => file.name === "Gato.java")).toBe(false);
    await expect(webBackend.deleteSource("Gato.java")).rejects.toThrow("No existe");
  });

  it("rechaza nombres que no son identificadores válidos en su lenguaje", async () => {
    await webBackend.loadExample("zoologico");
    await expect(webBackend.createSource("mi modulo.py")).rejects.toThrow("módulo válido");
    await expect(webBackend.createSource("__init__.py")).rejects.toThrow("módulo válido");
    await expect(webBackend.createSource("class.java")).rejects.toThrow("clase válido");
    await expect(webBackend.createSource("1Perro.java")).rejects.toThrow("clase válido");
    await expect(webBackend.createSource("fun.kt")).rejects.toThrow("clase válido");
    await expect(webBackend.createSource("  ")).rejects.toThrow("Escribe un nombre");
    const entry = await webBackend.createSource("  Buena.java  ");
    expect(entry.name).toBe("Buena.java");
  });
});
