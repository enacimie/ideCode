import type { OutputLine } from "./types";

/// Tope de líneas conservadas en el panel de salida: un programa que imprime
/// sin parar no debe agotar la memoria ni congelar la interfaz con un DOM
/// infinito. Se conserva siempre la salida más reciente.
export const MAX_OUTPUT_LINES = 5000;

export function appendOutputLine(lines: OutputLine[], chunk: OutputLine): OutputLine[] {
  const next = [...lines, chunk];
  return next.length > MAX_OUTPUT_LINES ? next.slice(next.length - MAX_OUTPUT_LINES) : next;
}
