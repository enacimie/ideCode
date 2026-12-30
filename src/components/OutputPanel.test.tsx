import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OutputPanel, type OutputTab } from "./OutputPanel";
import type { Diagnostic, OutputLine } from "../types";

afterEach(cleanup);

const lines: OutputLine[] = [
  { stream: "stdout", line: "uno" },
  { stream: "stdout", line: "dos" },
];

const diagnostics: Diagnostic[] = [
  { severity: "error", message: "fallo", file: "A.java", line: 3, column: null },
];

describe("OutputPanel", () => {
  it("desplaza la salida hasta el final al recibir líneas", () => {
    Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      value: 777,
    });
    const { container } = render(
      <OutputPanel
        diagnostics={[]}
        diagnosticsStale={false}
        lines={lines}
        running={false}
        tab="output"
        onTabChange={() => undefined}
      />,
    );
    const body = container.querySelector<HTMLElement>(".output-body");
    expect(body).not.toBeNull();
    expect(body!.scrollTop).toBe(777);
    delete (window.HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
  });

  it("marca los diagnósticos obsoletos tras editar", () => {
    const { container, rerender } = render(
      <OutputPanel
        diagnostics={diagnostics}
        diagnosticsStale={false}
        lines={[]}
        running={false}
        tab="problems"
        onTabChange={() => undefined}
      />,
    );
    expect(container.querySelector(".stale-dot")).toBeNull();

    rerender(
      <OutputPanel
        diagnostics={diagnostics}
        diagnosticsStale
        lines={[]}
        running={false}
        tab="problems"
        onTabChange={() => undefined}
      />,
    );
    const dot = container.querySelector(".stale-dot");
    expect(dot).not.toBeNull();
    expect(dot!.getAttribute("title")).toMatch(/editado/i);
  });

  it("no marca obsoletos los diagnósticos cuando no hay ninguno", () => {
    const { container } = render(
      <OutputPanel
        diagnostics={[]}
        diagnosticsStale
        lines={[]}
        running={false}
        tab="problems"
        onTabChange={() => undefined}
      />,
    );
    expect(container.querySelector(".stale-dot")).toBeNull();
  });

  it("no se reconstruye cuando el padre re-renderiza con props estables", () => {
    // El filtro de diagnósticos solo se ejecuta si el componente se renderiza:
    // con memo y props estables no debe volver a llamarse.
    const diagnostics: Diagnostic[] = [];
    const filterSpy = vi.spyOn(diagnostics, "filter");
    const stable = {
      diagnostics,
      diagnosticsStale: false,
      lines,
      running: false,
      tab: "output" as OutputTab,
      onTabChange: () => undefined,
    };
    function Harness({ tick }: { tick: number }) {
      void tick;
      return <OutputPanel {...stable} />;
    }
    const { rerender } = render(<Harness tick={0} />);
    expect(filterSpy).toHaveBeenCalled();
    filterSpy.mockClear();
    rerender(<Harness tick={1} />);
    expect(filterSpy).not.toHaveBeenCalled();
  });

  it("no arrastra la vista hacia el final si el usuario ha subido a leer", () => {
    Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      value: 777,
    });
    Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 100,
    });
    const props = {
      diagnostics: [] as Diagnostic[],
      diagnosticsStale: false,
      running: false,
      tab: "output" as OutputTab,
      onTabChange: () => undefined,
    };
    const { container, rerender } = render(<OutputPanel {...props} lines={lines} />);
    const body = container.querySelector<HTMLElement>(".output-body")!;

    body.scrollTop = 0;
    fireEvent.scroll(body);
    rerender(<OutputPanel {...props} lines={[...lines, { stream: "stdout", line: "tres" }]} />);
    expect(body.scrollTop).toBe(0);

    body.scrollTop = 750;
    fireEvent.scroll(body);
    rerender(
      <OutputPanel
        {...props}
        lines={[...lines, { stream: "stdout", line: "tres" }, { stream: "stdout", line: "cuatro" }]}
      />,
    );
    expect(body.scrollTop).toBe(777);

    delete (window.HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
    delete (window.HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  });

  it("anuncia la salida a los lectores de pantalla", () => {
    const { container } = render(
      <OutputPanel
        diagnostics={[]}
        diagnosticsStale={false}
        lines={lines}
        running={false}
        tab="output"
        onTabChange={() => undefined}
      />,
    );
    const body = container.querySelector(".output-body");
    expect(body?.getAttribute("aria-live")).toBe("polite");
  });
});
