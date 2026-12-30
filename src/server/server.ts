import { randomInt } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import express from "express";
import { Server, type Socket } from "socket.io";
import type { Ack, Seat } from "../shared/types";
import { GameError, Room, ROOM_IDLE } from "./room";

const MAX_ROOMS = 300;
/** No vowels, so codes don't spell words. No letters that look like digits. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** Allows `max` hits per `windowMs` for each key. */
class Limiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private max: number, private windowMs: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const hit = this.hits.get(key);
    if (!hit || now > hit.until) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    return ++hit.n <= this.max;
  }
  sweep() {
    const now = Date.now();
    for (const [key, hit] of this.hits) if (now > hit.until) this.hits.delete(key);
  }
}

/** The hosting proxy appends the real address last; earlier entries can be faked. */
const addressOf = (req: IncomingMessage): string => {
  const forwarded = req.headers["x-forwarded-for"];
  const last = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)?.split(",").pop()?.trim();
  return last || req.socket.remoteAddress || "unknown";
};

const lanAddress = () =>
  Object.values(networkInterfaces()).flat()
    .find((n) => n && n.family === "IPv4" && !n.internal)?.address ?? null;

export function startServer(port: number, publicDir: string): Promise<{ port: number; close: () => Promise<void> }> {
  const rooms = new Map<string, Room>();
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'",
    );
    next();
  });
  app.get("/healthz", (_req, res) => void res.json({ ok: true }));
  // Phones call this during a game. Plain requests are what keeps a
  // scale-to-zero host awake; an open WebSocket on its own might not.
  app.get("/api/ping", (_req, res) => void res.setHeader("Cache-Control", "no-store").status(204).end());
  // Opened on localhost, the page needs an address other phones can reach.
  app.get("/api/lan", (req, res) => {
    const local = ["localhost", "127.0.0.1"].includes(req.hostname);
    const address = local ? lanAddress() : null;
    res.json({ origin: address ? `http://${address}:${(server.address() as { port: number }).port}` : null });
  });
  app.use("/assets", express.static(path.join(publicDir, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
  app.use(express.static(publicDir));
  app.use((_req, res) => void res.sendFile("index.html", { root: publicDir }));

  const server = createServer(app);
  const io = new Server(server, { maxHttpBufferSize: 8_000, pingInterval: 10_000, pingTimeout: 10_000 });

  const creates = new Limiter(20, 60_000);
  const misses = new Limiter(30, 60_000);
  const actions = new Limiter(60, 10_000);
  const social = new Limiter(12, 5_000);

  const playerChannel = (code: string, id: string) => `p:${code}:${id}`;
  const screenChannel = (code: string) => `s:${code}`;
  const everyone = (code: string) => io.to(`r:${code}`).to(screenChannel(code));

  /** Sends each connected client its own view. */
  const sync = (room: Room) => {
    for (const p of room.view().players)
      if (p.connected) io.to(playerChannel(room.code, p.id)).emit("state", room.view(p.id));
    io.to(screenChannel(room.code)).emit("state", room.view());
  };

  const close = (room: Room, reason: string) => {
    everyone(room.code).emit("closed", reason);
    io.in(`r:${room.code}`).disconnectSockets();
    io.in(screenChannel(room.code)).disconnectSockets();
    rooms.delete(room.code);
  };

  const newCode = () => {
    for (;;) {
      const code = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
      if (!rooms.has(code)) return code;
    }
  };

  io.on("connection", (socket: Socket) => {
    const address = addressOf(socket.request);
    let seat: { room: Room; id: string } | null = null;

    const find = (code: unknown): Room => {
      const room = typeof code === "string" ? rooms.get(code.toUpperCase()) : undefined;
      if (room) return room;
      if (!misses.allow(address)) throw new GameError("Too many wrong codes. Wait a minute and try again.");
      throw new GameError("No room has that code. Check it and try again.", "NO_ROOM");
    };

    const sit = (room: Room, player: { id: string; token: string }): Seat => {
      const channel = playerChannel(room.code, player.id);
      seat = { room, id: player.id };
      void socket.join([`r:${room.code}`, channel]);
      // The newest tab wins, so an old one can't act for the same player. Join
      // first: the old tab's disconnect must see that the seat is still held.
      socket.to(channel).emit("closed", "You opened this game in another tab.");
      io.in(channel).except(socket.id).disconnectSockets();
      return { code: room.code, playerId: player.id, token: player.token, chat: room.chat };
    };

    const on = <T extends object>(event: string, limiter: Limiter, handler: (data: Record<string, unknown>) => T | void) => {
      socket.on(event, (data: unknown, ack: unknown) => {
        const reply = (typeof ack === "function" ? ack : () => {}) as (a: Ack<T>) => void;
        try {
          if (!limiter.allow(socket.id)) throw new GameError("Slow down a little.");
          const result = handler(data && typeof data === "object" ? (data as Record<string, unknown>) : {});
          reply({ ok: true, ...(result as T) });
          if (seat) sync(seat.room);
        } catch (error) {
          if (!(error instanceof GameError)) console.error(event, error);
          reply(
            error instanceof GameError
              ? { ok: false, error: error.message, code: error.code }
              : { ok: false, error: "Something broke on the server. Try again." },
          );
        }
      });
    };

    const seated = () => {
      if (!seat) throw new GameError("Join a room first.", "GONE");
      return seat;
    };

    const leaveSeat = () => {
      if (!seat) return;
      const { room, id } = seat;
      seat = null;
      void socket.leave(`r:${room.code}`);
      void socket.leave(playerChannel(room.code, id));
      room.leave(id);
      if (room.empty) close(room, "Everyone left, so the room closed.");
      else sync(room);
    };

    on("create", actions, ({ name }) => {
      if (!creates.allow(address)) throw new GameError("Too many new rooms. Wait a minute and try again.");
      if (rooms.size >= MAX_ROOMS) throw new GameError("The server is full. Try again in a few minutes.");
      const room = new Room(newCode());
      const player = room.join(name);
      leaveSeat();
      rooms.set(room.code, room);
      return sit(room, player);
    });
    on("join", actions, ({ code, name }) => {
      const room = find(code);
      const player = room.join(name);
      leaveSeat();
      return sit(room, player);
    });
    on("resume", actions, ({ code, token }) => {
      const room = find(code);
      const player = room.resume(token);
      if (!player) throw new GameError("Your seat was given up. Join again.", "NO_SEAT");
      return sit(room, player);
    });
    on("peek", actions, ({ code }) => void find(code));
    on("watch", actions, ({ code }) => {
      const room = find(code);
      void socket.join(screenChannel(room.code));
      socket.emit("state", room.view());
    });
    on("leave", actions, () => leaveSeat());
    on("configure", actions, (patch) => { const s = seated(); s.room.configure(s.id, patch); });
    on("start", actions, () => { const s = seated(); s.room.start(s.id); });
    on("next", actions, ({ from }) => { const s = seated(); s.room.next(s.id, from); });
    on("answer", actions, ({ value }) => { const s = seated(); s.room.answer(s.id, value); });
    on("vote", actions, ({ target }) => { const s = seated(); s.room.vote(s.id, target); });
    on("kick", actions, ({ target }) => {
      const s = seated();
      s.room.kick(s.id, target);
      const channel = playerChannel(s.room.code, String(target));
      io.to(channel).emit("closed", "The host removed you from the room.");
      io.in(channel).disconnectSockets();
    });
    on("chat", social, ({ text }) => {
      const s = seated();
      everyone(s.room.code).emit("chat", s.room.say(s.id, text));
    });
    on("react", social, ({ emoji }) => {
      const s = seated();
      everyone(s.room.code).emit("reaction", s.room.react(s.id, emoji));
    });

    socket.on("disconnect", () => {
      if (!seat) return;
      const { room, id } = seat;
      seat = null;
      // Another tab may already hold this seat.
      if (io.sockets.adapter.rooms.get(playerChannel(room.code, id))?.size) return;
      room.drop(id);
      if (rooms.has(room.code)) sync(room);
    });
  });

  const clock = setInterval(() => {
    for (const room of rooms.values()) {
      if (Date.now() - room.lastActive > ROOM_IDLE) close(room, "This room was quiet for 30 minutes, so it closed.");
      else if (room.tick()) sync(room);
    }
  }, 250);
  const sweeper = setInterval(() => [creates, misses, actions, social].forEach((l) => l.sweep()), 60_000);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () =>
      resolve({
        port: (server.address() as { port: number }).port,
        close: async () => {
          clearInterval(clock);
          clearInterval(sweeper);
          io.emit("closed", "The server restarted, so this game ended.");
          await io.close();
        },
      }),
    );
  });
}
