// Dobles de Telegram, Gemini y del ATS para la prueba E2E. Guarda lo que recibe en /log.
import http from "node:http";

const log = [];
let fallaGemini = false;
// El identificador de cada oferta termina en su número; 2 responde 404 y 3 redirige.
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const oferta = (n, extra = {}) => ({
  titulo: `Puesto ${n}, con coma`, empresa: "Fixture", url: `https://jobs.lever.co/fx/${uuid(n)}?x=1`,
  tipo_ats: "lever", remoto: true, ubicacion: "LATAM", descripcion: "a, b, c", ...extra,
});
const jobs = [
  oferta(1), oferta(2), oferta(3),
  oferta(4), oferta(4),                                             // misma url dos veces
  oferta(5),                                                        // su job id ya está en fuente_job_id
  oferta(6),                                                        // su job id ya está dentro de una url
  oferta(7, { empresa: "  ACME,  Inc. ", titulo: "Data   Engineer" }), // empresa + título ya registrados
  oferta(8, { titulo: "Puesto 1, con coma" }),                      // empresa + título repetidos en la corrida
  oferta(9, { url: "https://jobs.lever.co/fx" }),                   // listado, sin job id
  oferta(10, { empresa: "compania agil", titulo: "Ingenieria de datos" }), // igual salvo tildes
  // 14 nuevas en total: tope de 10. La 20 está dentro de un identificador más largo (no es duplicada).
  ...Array.from({ length: 12 }, (_, i) => oferta(20 + i, i === 1 ? { descripcion: "a".repeat(599) + "😀 cola" } : {})),
];
const gemini = (text) => ({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: { groundingChunks: [] } }] });

http.createServer((req, res) => {
  let cuerpo = "";
  req.on("data", (d) => (cuerpo += d));
  req.on("end", () => {
    const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/log") return json(log);
    if (req.url === "/modo") { fallaGemini = JSON.parse(cuerpo).fallaGemini; return json({}); }
    let body = cuerpo;
    try { body = JSON.parse(cuerpo); } catch { /* formulario o vacío */ }
    log.push({ url: req.url, body, key: req.headers["x-goog-api-key"] });
    if (req.url.startsWith("/bot")) return json({ ok: true, result: req.url.endsWith("getWebhookInfo") ? { url: "" } : { message_id: log.length } });
    if (req.url.startsWith("/gemini") && fallaGemini) return json({ error: { message: "sobrecargado" } }, 503);
    if (req.url.startsWith("/gemini")) return json(gemini(body.tools ? "resultado de búsqueda" : JSON.stringify(jobs)));
    if (req.url === `/ats/fx/${uuid(3)}`) { res.writeHead(302, { location: "/ats/destino" }); return res.end(); }
    if (req.url === `/ats/fx/${uuid(2)}`) return json({}, 404);
    return json({});
  });
}).listen(8080);
