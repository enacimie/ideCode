import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTree } from "./FileTree";

afterEach(cleanup);

function createFile(extension: string, typed: string) {
  const onCreate = vi.fn();
  render(
    <FileTree
      files={[]}
      activePath={null}
      dirty={new Set<string>()}
      extension={extension}
      onSelect={() => undefined}
      onCreate={onCreate}
      onRename={() => undefined}
      onDelete={() => undefined}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "+ Nuevo" }));
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: typed } });
  fireEvent.submit(input.closest("form")!);
  return onCreate;
}

describe("FileTree", () => {
  it("añade la extensión del lenguaje activo", () => {
    expect(createFile("java", "Perro")).toHaveBeenCalledWith("Perro.java");
  });

  it("no duplica una extensión ya presente", () => {
    expect(createFile("java", "Perro.JAVA")).toHaveBeenCalledWith("Perro.JAVA");
  });

  it("respeta el nombre cuando no hay extensión conocida", () => {
    expect(createFile("", "Perro")).toHaveBeenCalledWith("Perro");
  });

  it("muestra la extensión esperada en el marcador de posición", () => {
    render(
      <FileTree
        files={[]}
        activePath={null}
        dirty={new Set<string>()}
        extension="py"
        onSelect={() => undefined}
        onCreate={() => undefined}
        onRename={() => undefined}
        onDelete={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "+ Nuevo" }));
    expect(screen.getByPlaceholderText("Nombre.py")).toBeTruthy();
  });
});

describe("FileTree con colisiones de nombre", () => {
  it("muestra la ruta relativa cuando dos archivos se llaman igual", () => {
    const files = [
      { path: "/p/a/Main.java", relative: "a/Main.java", name: "Main.java", content: "" },
      { path: "/p/b/Main.java", relative: "b/Main.java", name: "Main.java", content: "" },
      { path: "/p/Unico.java", relative: "Unico.java", name: "Unico.java", content: "" },
    ];
    render(
      <FileTree
        files={files}
        activePath={null}
        dirty={new Set<string>()}
        extension="java"
        onSelect={() => undefined}
        onCreate={() => undefined}
        onRename={() => undefined}
        onDelete={() => undefined}
      />,
    );
    expect(screen.getByText("a/Main.java")).toBeTruthy();
    expect(screen.getByText("b/Main.java")).toBeTruthy();
    expect(screen.getByText("Unico.java")).toBeTruthy();
    expect(screen.queryByText("Main.java")).toBeNull();
  });
});

describe("FileTree con acciones por archivo", () => {
  const files = [
    {
      path: "/p/Perro.java",
      relative: "Perro.java",
      name: "Perro.java",
      content: "class Perro {}",
    },
  ];

  function renderTree(
    overrides: { onRename?: (p: string, n: string) => void; onDelete?: (p: string) => void } = {},
  ) {
    render(
      <FileTree
        files={files}
        activePath={null}
        dirty={new Set<string>()}
        extension="java"
        onSelect={() => undefined}
        onCreate={() => undefined}
        onRename={overrides.onRename ?? (() => undefined)}
        onDelete={overrides.onDelete ?? (() => undefined)}
      />,
    );
  }

  it("renombra en línea y envía el nuevo nombre", () => {
    const onRename = vi.fn();
    renderTree({ onRename });
    fireEvent.click(screen.getByRole("button", { name: "Renombrar Perro.java" }));
    const input = screen.getByLabelText("Nuevo nombre de Perro.java");
    expect((input as HTMLInputElement).value).toBe("Perro.java");
    fireEvent.change(input, { target: { value: "Toby.java" } });
    fireEvent.submit(input.closest("form")!);
    expect(onRename).toHaveBeenCalledWith("/p/Perro.java", "Toby.java");
  });

  it("cancela el renombrado con Escape", () => {
    const onRename = vi.fn();
    renderTree({ onRename });
    fireEvent.click(screen.getByRole("button", { name: "Renombrar Perro.java" }));
    fireEvent.keyDown(screen.getByLabelText("Nuevo nombre de Perro.java"), { key: "Escape" });
    expect(screen.queryByLabelText("Nuevo nombre de Perro.java")).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("pide eliminar el archivo", () => {
    const onDelete = vi.fn();
    renderTree({ onDelete });
    fireEvent.click(screen.getByRole("button", { name: "Eliminar Perro.java" }));
    expect(onDelete).toHaveBeenCalledWith("/p/Perro.java");
  });
});
