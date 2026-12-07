import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "node:net";
import { sql } from "drizzle-orm";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { getDb } from "../db";
import { renderMetrics } from "./metrics";
import { evaluateReadiness, isWorkerHeartbeatFresh } from "./readiness";

async function checkDatabaseHealth(timeoutMs = 2_000) {
  const db = await getDb();
  if (!db) return false;
  try {
    await Promise.race([
      db.execute(sql`SELECT 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("database_health_timeout")), timeoutMs)),
    ]);
    return true;
  } catch {
    return false;
  }
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  if (process.env.NODE_ENV === "production") {
    const missing = ["JWT_SECRET", "VITE_APP_ID"].filter(key => !process.env[key]);
    if (missing.length) {
      console.error(`Missing required production environment: ${missing.join(", ")}`);
      process.exit(1);
    }
  }
  const app = express();
  const server = createServer(app);
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=()");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
    next();
  });
  app.use(express.json({ limit: "16mb" }));
  app.use(express.urlencoded({ limit: "16mb", extended: true }));
  app.get("/healthz", (_req, res) => res.status(200).json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    const production = process.env.NODE_ENV === "production";
    const heartbeatPath = process.env.WORKER_HEARTBEAT_FILE;
    const checks = {
      database: await checkDatabaseHealth(),
      malwareScanner: Boolean(process.env.MALWARE_SCANNER_URL),
      codeRunner: Boolean(process.env.CODE_RUNNER_URL && process.env.CODE_RUNNER_TOKEN),
      outboxWorker: production ? isWorkerHeartbeatFresh(heartbeatPath) : process.env.WORKER_MODE === "outbox" || process.env.WORKER_MODE === undefined,
    };
    const readiness = evaluateReadiness({ checks, production });
    res.status(readiness.ready ? 200 : 503).json({ status: readiness.status, checks });
  });
  app.get("/metrics", (req, res) => {
    if (process.env.NODE_ENV === "production") {
      const configuredToken = process.env.METRICS_TOKEN;
      const suppliedToken = req.get("authorization")?.replace(/^Bearer\s+/i, "");
      if (!configuredToken || suppliedToken !== configuredToken) return res.status(404).end();
    }
    res.type("text/plain").send(renderMetrics());
  });
  registerStorageProxy(app);
  registerOAuthRoutes(app);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error("Unhandled request error", error);
    if (res.headersSent) return next(error);
    res.status(500).json({ error: "Internal server error" });
  });

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}

startServer().catch(error => {
  console.error("Server failed to start", error);
  process.exit(1);
});
