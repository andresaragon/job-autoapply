// Dobles de Telegram, Gemini y del ATS para la prueba E2E. Guarda lo que recibe en /log.
import http from "node:http";

const log = [];
const jobs = ["ok", "cerrada", "redirige", "repetida"].map((n) => ({
  titulo: `Puesto ${n}, con coma`, empresa: "Fixture", url: `https://jobs.lever.co/fx/${n}?x=1`,
  tipo_ats: "lever", remoto: true, ubicacion: "LATAM", descripcion: "a, b, c",
}));
const gemini = (text) => ({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: { groundingChunks: [] } }] });

http.createServer((req, res) => {
  let cuerpo = "";
  req.on("data", (d) => (cuerpo += d));
  req.on("end", () => {
    const json = (o, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/log") return json(log);
    let body = cuerpo;
    try { body = JSON.parse(cuerpo); } catch { /* formulario o vacío */ }
    log.push({ url: req.url, body, key: req.headers["x-goog-api-key"] });
    if (req.url.startsWith("/bot")) return json({ ok: true, result: req.url.endsWith("getWebhookInfo") ? { url: "" } : { message_id: log.length } });
    if (req.url.startsWith("/gemini")) return json(gemini(body.tools ? "resultado de búsqueda" : JSON.stringify(jobs)));
    if (req.url === "/ats/fx/redirige") { res.writeHead(302, { location: "/ats/destino" }); return res.end(); }
    if (req.url === "/ats/fx/cerrada") return json({}, 404);
    return json({});
  });
}).listen(8080);
