import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildAtsAutoFillPayload } from "@/lib/worker/ats/filler";

/** Campo como los de React: la instancia redefine `value` y solo así se entera de las escrituras directas. */
function reactLikeInput() {
  class FakeInput {
    native = "";
    tracked = "";
    style = {} as Record<string, string>;
    events: string[] = [];
    focus() {}
    dispatchEvent(e: { type: string }) {
      this.events.push(e.type);
    }
  }
  Object.defineProperty(FakeInput.prototype, "value", {
    configurable: true,
    get(this: FakeInput) {
      return this.native;
    },
    set(this: FakeInput, v: string) {
      this.native = v;
    },
  });
  const el = new FakeInput();
  Object.defineProperty(el, "value", {
    configurable: true,
    get: () => el.native,
    set: (v: string) => {
      el.native = v;
      el.tracked = v;
    },
  });
  return el;
}

function run(script: string, element: unknown) {
  const banner = { style: "", innerHTML: "", remove() {} };
  const result = vm.runInNewContext(script, {
    document: {
      querySelector: () => element,
      createElement: () => banner,
      body: { appendChild() {} },
    },
    Event: class {
      constructor(public type: string) {}
    },
    console: { info() {}, log() {}, warn() {} },
    setTimeout: () => 0,
  });
  return { result, banner };
}

describe("script de autollenado", () => {
  const payload = buildAtsAutoFillPayload("lever", "u", { email: "ana@example.com", profile: {} });

  it("escribe con el setter nativo para que React detecte el cambio", () => {
    const el = reactLikeInput();
    run(payload.script, el);
    expect(el.native).toBe("ana@example.com");
    expect(el.tracked).toBe("");
    expect(el.events).toEqual(["input", "change"]);
  });

  it("sigue funcionando con un elemento sin setter en el prototipo", () => {
    const el = { value: "", style: {}, focus() {}, dispatchEvent() {} };
    const { banner } = run(payload.script, el);
    expect(el.value).toBe("ana@example.com");
    expect(banner.innerHTML).toContain("1 campos completados");
  });

  it("devuelve undefined: un marcador javascript: no reemplaza la página", () => {
    expect(run(payload.script, null).result).toBeUndefined();
  });
});
