import { createServer, type Server } from "node:http";
import { type AddressInfo, connect, type Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { boot, MAX_BODY_BYTES, sendWebResponse, toWebRequest } from "./server.js";

/** An origin distinct from the suite's own, so a pass proves
 *  ONCOLIGHT_ALLOWED_ORIGIN is honoured. */
const FOREIGN_ORIGIN = "https://replica.example.dev";

// ONCOLIGHT_DB_PATH: ":memory:" keeps these tests off the real database file.

describe("boot — the unsealed-build lock", () => {
  it("refuses to start without ONCOLIGHT_INSECURE_DEV", () => {
    expect(() => boot({})).toThrow(/ONCOLIGHT_INSECURE_DEV/);
  });

  it("refuses to start when the flag is set to anything other than the literal 1", () => {
    expect(() => boot({ ONCOLIGHT_INSECURE_DEV: "true" })).toThrow(/ONCOLIGHT_INSECURE_DEV/);
  });

  it("starts once ONCOLIGHT_INSECURE_DEV=1 is set", () => {
    const server = boot({ ONCOLIGHT_INSECURE_DEV: "1", ONCOLIGHT_DB_PATH: ":memory:" });

    expect(server.listening).toBe(false);
  });

  it("says in the log that it is running unsealed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    boot({ ONCOLIGHT_INSECURE_DEV: "1", ONCOLIGHT_DB_PATH: ":memory:" });

    const loggedUnsealed = warn.mock.calls.some(
      ([message]) => typeof message === "string" && /unsealed/i.test(message),
    );
    warn.mockRestore();

    expect(loggedUnsealed).toBe(true);
  });
});

describe("boot — ONCOLIGHT_REOPEN_SIGNUP", () => {
  it("is off by default: a second registration still gets 409", async () => {
    const { server, port } = await bootListening();
    try {
      await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-a" }),
      });

      const second = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-b" }),
      });

      expect(second.status).toBe(409);
    } finally {
      await shutdown(server);
    }
  });

  it("admits a replacement device when set, after the original registration", async () => {
    const { server, port } = await bootListening({ ONCOLIGHT_REOPEN_SIGNUP: "1" });
    try {
      await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-a" }),
      });

      const replacement = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-a-replacement" }),
      });

      expect(replacement.status).toBe(201);
      expect(typeof ((await replacement.json()) as { token: string }).token).toBe("string");
    } finally {
      await shutdown(server);
    }
  });

  it("refuses anything other than the literal 1, matching ONCOLIGHT_INSECURE_DEV's own rule", async () => {
    const { server, port } = await bootListening({ ONCOLIGHT_REOPEN_SIGNUP: "true" });
    try {
      await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-a" }),
      });

      const second = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-b" }),
      });

      expect(second.status).toBe(409);
    } finally {
      await shutdown(server);
    }
  });

  it("still refuses a third registration in the same boot, even with the flag set", async () => {
    const { server, port } = await bootListening({ ONCOLIGHT_REOPEN_SIGNUP: "1" });
    try {
      for (const replicaId of ["replica-a", "replica-b"]) {
        await fetch(`http://127.0.0.1:${port}/replicas`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replicaId }),
        });
      }

      const third = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-c" }),
      });

      expect(third.status).toBe(409);
    } finally {
      await shutdown(server);
    }
  });

  it("logs that reopening was requested, alongside the unsealed-build warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    boot({
      ONCOLIGHT_INSECURE_DEV: "1",
      ONCOLIGHT_DB_PATH: ":memory:",
      ONCOLIGHT_REOPEN_SIGNUP: "1",
    });

    const loggedReopen = warn.mock.calls.some(
      ([message]) => typeof message === "string" && /REOPEN_SIGNUP/.test(message),
    );
    warn.mockRestore();

    expect(loggedReopen).toBe(true);
  });
});

describe("node:http adapter", () => {
  it("converts an IncomingMessage into a Request and back", async () => {
    // Exercises both conversions directly — no routing, auth, or storage.
    const server = createServer(async (req, res) => {
      const request = await toWebRequest(req);
      const body = await request.text();
      const url = new URL(request.url);

      const response = new Response(body, {
        status: 201,
        headers: {
          "X-Echo-Method": request.method,
          "X-Echo-Path": `${url.pathname}${url.search}`,
          "X-Echo-Header": request.headers.get("X-Custom-Header") ?? "",
        },
      });
      await sendWebResponse(response, res);
    });

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const res = await fetch(`http://127.0.0.1:${port}/some/path?x=1`, {
        method: "POST",
        headers: { "X-Custom-Header": "hello" },
        body: "request-body",
      });

      expect(res.status).toBe(201);
      expect(res.headers.get("X-Echo-Method")).toBe("POST");
      expect(res.headers.get("X-Echo-Path")).toBe("/some/path?x=1");
      expect(res.headers.get("X-Echo-Header")).toBe("hello");
      expect(await res.text()).toBe("request-body");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

async function bootListening(extraEnv: NodeJS.ProcessEnv = {}): Promise<{
  server: Server;
  port: number;
}> {
  const server = boot({
    ONCOLIGHT_INSECURE_DEV: "1",
    ONCOLIGHT_DB_PATH: ":memory:",
    ...extraEnv,
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

/** A raw socket: `fetch` cannot send the malformed requests below. */
async function rawConnect(port: number): Promise<Socket> {
  const socket = connect(port, "127.0.0.1");
  await new Promise<void>((resolve) => socket.once("connect", resolve));
  return socket;
}

/** `close()` alone waits for open connections; dropping them first keeps
 *  the suite fast. */
async function shutdown(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("a failing request does not take the mediador down", () => {
  it("answers 500 and keeps serving when building the request throws", async () => {
    // An empty Host header makes `new URL` throw inside toWebRequest — a
    // genuine rejection reaching a still-connected client.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, port } = await bootListening();

    try {
      const socket = await rawConnect(port);
      let raw = "";
      socket.on("data", (chunk: Buffer) => {
        raw += chunk.toString();
      });
      socket.write("GET /health HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n");
      await new Promise<void>((resolve) => socket.once("close", resolve));

      expect(raw).toMatch(/^HTTP\/1\.1 500 /);
      expect(raw).toContain('{"error":"internal error"}');
      expect(errors).toHaveBeenCalled();

      const healthy = await fetch(`http://127.0.0.1:${port}/health`);
      expect(healthy.status).toBe(200);
      expect(await healthy.json()).toEqual({ status: "ok" });
    } finally {
      errors.mockRestore();
      await shutdown(server);
    }
  });

  it("survives a device that drops its connection mid-upload", async () => {
    // Sends 4 of a declared 100 bytes then vanishes; without the catch,
    // Node 15+ would end the process on the unhandled rejection.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, port } = await bootListening();

    try {
      const socket = await rawConnect(port);
      socket.write("POST /log HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\nhalf");
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      socket.destroy();
      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(errors).toHaveBeenCalled();

      const healthy = await fetch(`http://127.0.0.1:${port}/health`);
      expect(healthy.status).toBe(200);
      expect(await healthy.json()).toEqual({ status: "ok" });
    } finally {
      errors.mockRestore();
      await shutdown(server);
    }
  });
});

describe("an oversized body cannot make the mediador allocate", () => {
  it("refuses a declared Content-Length over the cap without reading the body", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, port } = await bootListening();

    try {
      const socket = await rawConnect(port);
      let raw = "";
      const responded = new Promise<void>((resolve) => {
        socket.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
          resolve();
        });
      });

      // readBody runs before authenticate, so even an unauthenticated
      // caller is refused without allocating.
      const declared = MAX_BODY_BYTES + 1;
      socket.write(`POST /log HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${declared}\r\n\r\n`);
      socket.write("abcd");
      // Never sends the rest of the declared body; a regression that reads
      // to Content-Length first would hang here.
      const arrivedPromptly = await Promise.race([
        responded.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000)),
      ]);
      expect(arrivedPromptly).toBe(true);

      expect(raw).toMatch(/^HTTP\/1\.1 413 /);
      expect(raw).toContain('{"error":"payload too large"}');
      expect(errors).toHaveBeenCalled();

      socket.destroy();

      const healthy = await fetch(`http://127.0.0.1:${port}/health`);
      expect(healthy.status).toBe(200);
    } finally {
      errors.mockRestore();
      await shutdown(server);
    }
  }, 60_000);

  it("refuses a body that streams past the cap when Content-Length is absent", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, port } = await bootListening();

    try {
      const socket = await rawConnect(port);
      let raw = "";
      const responded = new Promise<void>((resolve) => {
        socket.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
          resolve();
        });
      });

      // Chunked encoding has no Content-Length, so only the streaming cap
      // can catch this; intends 40 MiB, 5x the cap.
      socket.write("POST /log HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n");

      const CHUNK = 1024 * 1024;
      const INTENDED = 40 * CHUNK;
      // One buffer reused, so the RSS measured below is the server's
      // allocation, not the client's.
      const payload = Buffer.alloc(CHUNK, 0x61);
      const chunkHeader = Buffer.from(`${CHUNK.toString(16)}\r\n`);
      const chunkTrailer = Buffer.from("\r\n");

      let stopped = false;
      void responded.then(() => {
        stopped = true;
      });

      const rssBefore = process.memoryUsage().rss;
      let written = 0;
      while (written < INTENDED && !stopped) {
        socket.write(chunkHeader);
        socket.write(payload);
        const flushed = socket.write(chunkTrailer);
        written += CHUNK;
        // Races drain against the response — if the server paused the
        // socket, waiting on drain alone would hang.
        if (!flushed) {
          await Promise.race([new Promise<void>((r) => socket.once("drain", r)), responded]);
        } else {
          await new Promise<void>((r) => setImmediate(r));
        }
      }
      await responded;
      const rssDelta = process.memoryUsage().rss - rssBefore;

      expect(raw).toMatch(/^HTTP\/1\.1 413 /);
      expect(raw).toContain('{"error":"payload too large"}');
      expect(errors).toHaveBeenCalled();

      expect(written).toBeLessThan(INTENDED / 2);
      expect(rssDelta).toBeLessThan(64 * 1024 * 1024);

      socket.destroy();

      const healthy = await fetch(`http://127.0.0.1:${port}/health`);
      expect(healthy.status).toBe(200);
      expect(await healthy.json()).toEqual({ status: "ok" });
    } finally {
      errors.mockRestore();
      await shutdown(server);
    }
  }, 60_000);
});

/** Node's `fetch` doesn't enforce CORS, so only this block's explicit
 *  header assertions catch a missing Access-Control-Allow-Origin. */
describe("CORS — a browser on a different origin than the mediador", () => {
  it("answers the preflight and a real success response with the headers a browser requires", async () => {
    const { server, port } = await bootListening({ ONCOLIGHT_ALLOWED_ORIGIN: FOREIGN_ORIGIN });

    try {
      // Content-Type: application/json makes this a "non-simple" request,
      // which browsers preflight.
      const preflight = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "OPTIONS",
        headers: {
          Origin: FOREIGN_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(FOREIGN_ORIGIN);
      expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("POST");
      expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain(
        "content-type",
      );

      const registered = await fetch(`http://127.0.0.1:${port}/replicas`, {
        method: "POST",
        headers: { Origin: FOREIGN_ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ replicaId: "replica-a" }),
      });
      expect(registered.status).toBe(201);
      expect(registered.headers.get("Access-Control-Allow-Origin")).toBe(FOREIGN_ORIGIN);

      const unauthorized = await fetch(`http://127.0.0.1:${port}/log?since=0`, {
        headers: { Origin: FOREIGN_ORIGIN },
      });
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get("Access-Control-Allow-Origin")).toBe(FOREIGN_ORIGIN);
    } finally {
      await shutdown(server);
    }
  });

  it("stamps the header on a 413 too, a response that never reaches handle() at all", async () => {
    // readBody's 413 never reaches handle()'s CORS logic; reportFailedRequest
    // must add the header itself.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { server, port } = await bootListening({ ONCOLIGHT_ALLOWED_ORIGIN: FOREIGN_ORIGIN });

    try {
      const socket = await rawConnect(port);
      let raw = "";
      const responded = new Promise<void>((resolve) => {
        socket.on("data", (chunk: Buffer) => {
          raw += chunk.toString();
          resolve();
        });
      });

      const declared = MAX_BODY_BYTES + 1;
      socket.write(
        `POST /log HTTP/1.1\r\nHost: localhost\r\nOrigin: ${FOREIGN_ORIGIN}\r\n` +
          `Content-Length: ${declared}\r\n\r\n`,
      );
      socket.write("abcd");
      await responded;

      expect(raw).toMatch(/^HTTP\/1\.1 413 /);
      expect(raw.toLowerCase()).toContain(
        `access-control-allow-origin: ${FOREIGN_ORIGIN.toLowerCase()}`,
      );

      socket.destroy();
    } finally {
      errors.mockRestore();
      await shutdown(server);
    }
  }, 60_000);
});
