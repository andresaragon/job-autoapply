import { readFileSync } from "fs";
import { resolve } from "path";

export type Nodo = { name: string; type: string; typeVersion: number; parameters: any; credentials?: any; onError?: string; executeOnce?: boolean };
export type Flujo = { name: string; active?: boolean; nodes: Nodo[]; connections: Record<string, { main: Array<Array<{ node: string }>> }>; settings: any };

export const leer = (ruta: string) => readFileSync(resolve(__dirname, "../..", ruta), "utf-8");
export const flujo = (ruta: string): Flujo => JSON.parse(leer(ruta));
export function nodo(f: Flujo, nombre: string): Nodo {
  const n = f.nodes.find((x) => x.name === nombre);
  if (!n) throw new Error(`Nodo no encontrado: ${nombre}`);
  return n;
}
/** Ejecuta un nodo Code con `$input` y `$('Nodo')` simulados. */
export function correr(f: Flujo, nombre: string, entrada: any[], otros: Record<string, any> = {}, cambios: Record<string, string> = {}): any[] {
  let js = nodo(f, nombre).parameters.jsCode as string;
  for (const [a, b] of Object.entries(cambios)) js = js.replaceAll(a, b);
  const items = entrada.map((json) => ({ json }));
  const $input = { first: () => items[0], all: () => items };
  const $ = (n: string) => ({ first: () => ({ json: otros[n] }) });
  return new Function("$input", "$", js)($input, $).map((i: any) => i.json);
}
