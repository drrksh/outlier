import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { io, type Socket } from "socket.io-client";
import type { Ack, ChatMessage, Reaction, RoomView, Seat } from "../shared/types";

// Browser storage can be blocked (private mode), so every use is guarded.
export const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(`outlier:${key}`); } catch { return null; }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(`outlier:${key}`);
      else localStorage.setItem(`outlier:${key}`, value);
    } catch { /* The game still works; a refresh just won't restore the seat. */ }
  },
};

// Paths

const listeners = new Set<() => void>();
export const go = (path: string, replace = false) => {
  history[replace ? "replaceState" : "pushState"](null, "", path);
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  addEventListener("popstate", l);
  return () => { listeners.delete(l); removeEventListener("popstate", l); };
};
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname);

/** A message to show once on the home page, such as why a room closed. */
let flash = "";
export const goHome = (message = "") => { flash = message; go("/", true); };
export const takeFlash = () => { const f = flash; flash = ""; return f; };

// Socket

export const connect = () => io({ transports: ["websocket", "polling"], reconnectionDelayMax: 3000 });

export async function ask<T = object>(socket: Socket, event: string, data: object = {}): Promise<Ack<T>> {
  try {
    return (await socket.timeout(8000).emitWithAck(event, data)) as Ack<T>;
  } catch {
    return { ok: false, error: "No reply from the server. Check your connection and try again." };
  }
}

export interface FloatingReaction extends Reaction { key: number; x: number }

export interface Session {
  view: RoomView | null;
  /** performance.now() time when the current step ends. */
  deadline: number | null;
  online: boolean;
  /** Set when this browser has no seat in the room, so the join form should show. */
  needsName: boolean;
  chat: ChatMessage[];
  reactions: FloatingReaction[];
  /** Set when the server has ended this connection for good. */
  closed: string;
  send: (event: string, data?: object) => Promise<Ack>;
  join: (name: string) => Promise<Ack>;
  leave: () => void;
}

let reactionKey = 0;

/** Holds one seat in a room (or the big screen, when `watch` is set). */
export function useSession(code: string, watch = false): Session {
  const socketRef = useRef<Socket | null>(null);
  const [view, setView] = useState<RoomView | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [online, setOnline] = useState(false);
  const [needsName, setNeedsName] = useState(false);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [closed, setClosed] = useState("");

  const seated = useCallback((ack: Ack<Seat>) => {
    if (!ack.ok) return;
    store.set(`seat:${code}`, ack.token);
    setChat(ack.chat);
    setNeedsName(false);
    setOnline(true);
  }, [code]);

  useEffect(() => {
    const socket = (socketRef.current = connect());
    const missing = (ack: { error: string; code?: string }) => {
      if (ack.code === "NO_ROOM") {
        store.set(`seat:${code}`, null);
        goHome(`Room ${code} doesn't exist or has ended.`);
      } else setClosed(ack.error);
    };

    socket.on("connect", async () => {
      if (watch) {
        const ack = await ask(socket, "watch", { code });
        return ack.ok ? setOnline(true) : missing(ack);
      }
      const token = store.get(`seat:${code}`);
      if (token) {
        const ack = await ask<Seat>(socket, "resume", { code, token });
        if (ack.ok) return seated(ack);
        if (ack.code !== "NO_SEAT") return ack.code ? missing(ack) : void socket.disconnect().connect();
        store.set(`seat:${code}`, null);
        setView(null);
      }
      const ack = await ask(socket, "peek", { code });
      if (!ack.ok) return missing(ack);
      setOnline(true);
      setNeedsName(true);
    });
    socket.on("disconnect", () => setOnline(false));
    socket.on("state", (next: RoomView) => {
      setView(next);
      setDeadline(next.endsInMs === null ? null : performance.now() + next.endsInMs);
    });
    socket.on("chat", (m: ChatMessage) => setChat((all) => [...all.slice(-99), m]));
    socket.on("reaction", (r: Reaction) => {
      const key = ++reactionKey;
      setReactions((all) => [...all.slice(-14), { ...r, key, x: 8 + Math.random() * 76 }]);
      setTimeout(() => setReactions((all) => all.filter((x) => x.key !== key)), 2600);
    });
    socket.on("closed", (reason: string) => setClosed(reason));

    // A phone that was locked can wake up holding a dead connection.
    const wake = async () => {
      if (document.visibilityState !== "visible" || socket.disconnected) return;
      try { await socket.timeout(2500).emitWithAck("peek", { code }); }
      catch { if (socket.connected) socket.disconnect().connect(); }
    };
    document.addEventListener("visibilitychange", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      socket.disconnect();
    };
  }, [code, watch, seated]);

  // Keeps a scale-to-zero server awake while people are in the room.
  const active = !!view && !closed;
  useEffect(() => {
    if (!active) return;
    const ping = () => void fetch("/api/ping").catch(() => {});
    ping();
    const timer = setInterval(ping, 10_000);
    return () => clearInterval(timer);
  }, [active]);

  const send = useCallback((event: string, data?: object) => ask(socketRef.current!, event, data), []);
  const join = useCallback(async (name: string) => {
    const ack = await ask<Seat>(socketRef.current!, "join", { code, name });
    seated(ack);
    return ack;
  }, [code, seated]);
  const leave = useCallback(() => {
    socketRef.current?.emit("leave");
    store.set(`seat:${code}`, null);
    goHome();
  }, [code]);

  return { view, deadline, online, needsName, chat, reactions, closed, send, join, leave };
}

/** Seconds left, or null when the current step has no timer. */
export function useCountdown(deadline: number | null): number | null {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (deadline === null) return;
    const timer = setInterval(() => redraw((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [deadline]);
  return deadline === null ? null : Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
}

/** The address other phones should open. On localhost, asks the server for its Wi-Fi address. */
export function useOrigin(): string {
  const [origin, setOrigin] = useState(location.origin);
  useEffect(() => {
    if (!["localhost", "127.0.0.1"].includes(location.hostname)) return;
    fetch("/api/lan").then((r) => r.json()).then((r) => r.origin && setOrigin(r.origin)).catch(() => {});
  }, []);
  return origin;
}

/** Copies text, including on plain http where the modern clipboard is off. */
export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}
