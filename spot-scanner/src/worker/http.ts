import http from "node:http";

/**
 * Minimal HTTP server so the worker can run as a Render *Web Service*.
 * Render requires a process listening on $PORT (default 10000) on 0.0.0.0;
 * without it the deploy is killed with SIGTERM after the port-scan timeout.
 * Also answers GET /health so it can be used as the Health Check Path
 * (and as the target for an external uptime pinger on free plans).
 */
export function startHttpServer(): http.Server {
  const port = Number(process.env.PORT) || 10000;
  const startedAt = Date.now();

  const server = http.createServer((req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" || req.method === "HEAD") {
      if (url === "/" || url === "/health" || url === "/healthz") {
        const body = JSON.stringify({
          ok: true,
          service: "spot-scanner-worker",
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(req.method === "HEAD" ? undefined : body);
        return;
      }
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false }));
  });

  server.listen(port, "0.0.0.0", () => console.log(`[worker] http listening on :${port}`));
  server.on("error", (e) => console.error("[worker] http error:", e));
  return server;
}
