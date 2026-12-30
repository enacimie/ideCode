import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);

function renderDialog(onConfirm = vi.fn(), onCancel = vi.fn()) {
  render(
    <ConfirmDialog
      title="Eliminar archivo"
      message="¿Eliminar «Perro.java»? Esta acción no se puede deshacer."
      confirmLabel="Eliminar"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  return { onConfirm, onCancel };
}

describe("ConfirmDialog", () => {
  it("muestra el mensaje y ejecuta la acción confirmada", () => {
    const { onConfirm } = renderDialog();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/no se puede deshacer/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("cancela con el botón y con Escape, y enfoca la acción principal", () => {
    const { onCancel } = renderDialog();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Eliminar" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("atrapa el foco con el tabulador", () => {
    renderDialog();
    const confirm = screen.getByRole("button", { name: "Eliminar" });
    const cancel = screen.getByRole("button", { name: "Cancelar" });
    cancel.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
  });
});
