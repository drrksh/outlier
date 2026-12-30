/**
 * Plays full games over real connections, the way phones do, and records every
 * message the server sends so it can check that no secret arrives early.
 *
 *   npm run simulate                       starts its own server
 *   npm run simulate -- http://host:3000   tests one that is already running
 */
import assert from "node:assert/strict";
import { io, type Socket } from "socket.io-client";
import data from "../data/questions.json";
import type { RoomView, Seat } from "../src/shared/types";
import { startServer } from "../src/server/server";

const other = new Map(data.categories.flatMap((c) => c.pairs.flatMap((p) => [[p.a, p.b], [p.b, p.a]] as const)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Bot {
  socket!: Socket;
  view!: RoomView;
  seat!: Seat;
  chat: string[] = [];
  closed = "";
  constructor(readonly url: string, readonly name: string) { this.open(); }
  open() {
    this.socket = io(this.url, { transports: ["websocket"], forceNew: true, reconnection: false });
    this.socket.on("state", (v: RoomView) => { this.view = v; this.inspect(v); });
    this.socket.on("chat", (m: { text: string }) => this.chat.push(m.text));
    this.socket.on("closed", (r: string) => { this.closed = r; });
  }
  /** Fails the run if a view holds anything this player should not have yet. */
  inspect(v: RoomView) {
    const raw = JSON.stringify(v);
    if (v.phase !== "result") assert.ok(!raw.includes("outlier"), "Outlier named early");
    if (v.phase === "answer") {
      assert.equal(v.reveal, undefined);
      if (v.question) assert.ok(!raw.includes(JSON.stringify(other.get(v.question.text))), "other question leaked");
      for (const secret of raw.match(/ans-\w+/g) ?? []) assert.equal(secret, `ans-${this.name}`, "answer leaked");
    }
    if (v.phase === "discuss" || v.phase === "vote") {
      assert.ok(!raw.includes(JSON.stringify(other.get(v.reveal!.question))), "odd question leaked");
      assert.ok(!raw.includes("voterId"), "votes leaked");
    }
  }
  async ask<T = object>(event: string, body: object = {}): Promise<T & { ok: boolean; error?: string }> {
    return this.socket.timeout(5000).emitWithAck(event, body);
  }
  async must<T = object>(event: string, body: object = {}) {
    const ack = await this.ask<T>(event, body);
    assert.ok(ack.ok, `${this.name} ${event}: ${ack.error}`);
    return ack;
  }
  async until(what: string, test: (v: RoomView) => boolean, ms = 5000) {
    for (let t = 0; t < ms; t += 15) { if (this.view && test(this.view)) return this.view; await sleep(15); }
    throw new Error(`${this.name} waited too long for: ${what} (now in ${this.view?.phase})`);
  }
  async refresh() {
    this.socket.disconnect();
    await sleep(50);
    this.open();
    this.seat = await this.must<Seat>("resume", { code: this.seat.code, token: this.seat.token });
  }
}

async function room(url: string, size: number, mode: string, rounds: number) {
  const bots = Array.from({ length: size }, (_, i) => new Bot(url, `bot${String.fromCharCode(65 + i)}`));
  bots[0]!.seat = await bots[0]!.must<Seat>("create", { name: bots[0]!.name });
  const code = bots[0]!.seat.code;
  assert.match(code, /^[A-Z]{4}$/);
  for (const b of bots.slice(1)) b.seat = await b.must<Seat>("join", { code: code.toLowerCase(), name: b.name });
  await bots[0]!.must("configure", { mode, rounds });
  return { bots, code };
}

async function playRound(bots: Bot[], round: number, disturb = false) {
  await Promise.all(bots.map((b) => b.until(`round ${round}`, (v) => v.phase === "answer" && v.round === round)));
  const texts = bots.map((b) => b.view.question!.text);
  assert.equal(new Set(texts).size, 2, "one player should have a different question");
  if (disturb) {
    await bots[1]!.refresh();
    await bots[1]!.until("question after refresh", (v) => v.question?.text === texts[1]);
  }
  await Promise.all(bots.map((b, i) => {
    const { type } = b.view.question!;
    return b.must("answer", { value: type === "number" ? String(i + 1) : type === "player" ? bots[(i + 1) % bots.length]!.seat.playerId : `ans-${b.name}` });
  }));
  await Promise.all(bots.map((b) => b.until("reveal", (v) => v.phase === "discuss" && v.reveal!.answers.length >= bots.length)));
  const common = bots[0]!.view.reveal!.question;
  assert.equal(texts.filter((t) => t === common).length, bots.length - 1, "the majority question is the one shown");
  const host = bots.find((b) => b.view.players.find((p) => p.host)!.id === b.seat.playerId)!;
  await host.must("next", { from: "discuss" });
  await Promise.all(bots.map((b) => b.until("vote", (v) => v.phase === "vote")));
  if (disturb) await bots[2]!.refresh();
  const before = new Map(host.view.players.map((p) => [p.id, p.score]));
  const picks = bots.map((_, i) => bots[(i + 1 + Math.floor(Math.random() * (bots.length - 1))) % bots.length]!);
  await Promise.all(bots.map((b, i) => b.must("vote", { target: picks[i]!.seat.playerId })));
  await Promise.all(bots.map((b) => b.until("result", (v) => v.phase === "result")));

  // Work the score out again from scratch and compare.
  const odd = bots[texts.findIndex((t) => t !== common)]!;
  const { result, players } = host.view;
  assert.equal(result!.outlierId, odd.seat.playerId);
  const tally = bots.map((b) => picks.filter((p) => p === b).length);
  const caught = tally[bots.indexOf(odd)]! > 0 && tally[bots.indexOf(odd)] === Math.max(...tally);
  assert.equal(result!.caught, caught);
  bots.forEach((b, i) => {
    const want = (picks[i] === odd ? 2 : 0) + (b === odd && !caught ? 3 : 0);
    assert.equal(players.find((p) => p.id === b.seat.playerId)!.score - before.get(b.seat.playerId)!, want, `${b.name}'s points`);
  });
  return host;
}

const mine = process.argv[2] ? null : await startServer(0, "/nonexistent");
const url = process.argv[2] ?? `http://localhost:${mine!.port}`;
const step = (text: string) => console.log(`  ok  ${text}`);
console.log(`Playing against ${url}`);

try {
  {
    const { bots, code } = await room(url, 4, "room", 5);
    const tv = new Bot(url, "tv");
    await tv.must("watch", { code });
    await bots[0]!.must("start");
    for (let r = 1; r <= 5; r++) {
      const host = await playRound(bots, r, true);
      await host.must("next", { from: "result" });
    }
    await tv.until("final", (v) => v.phase === "final");
    step("4 players, 5 rounds, a refresh while answering and while voting in every round, big screen watching");
    bots.forEach((b) => b.socket.disconnect()); tv.socket.disconnect();
  }
  {
    const { bots, code } = await room(url, 10, "remote", 3);
    const extra = new Bot(url, "extra");
    assert.equal((await extra.ask("join", { code, name: "extra" })).ok, false);
    await bots[3]!.must("chat", { text: "<b>hello</b>" });
    await sleep(100);
    assert.ok(bots.every((b) => b.chat.includes("<b>hello</b>")));
    await bots[0]!.must("start");
    for (let r = 1; r <= 3; r++) {
      const chat = await bots[4]!.ask("chat", { text: "psst" });
      assert.equal(chat.ok, false, "chat should be closed while answering");
      const host = await playRound(bots, r);
      await bots[5]!.must("react", { emoji: "🔥" });
      await host.must("next", { from: "result" });
    }
    step("10 players, 3 rounds, remote with chat and reactions, an 11th player turned away");
    bots.forEach((b) => b.socket.disconnect()); extra.socket.disconnect();
  }
  {
    const { bots, code } = await room(url, 4, "room", 3);
    await bots[0]!.must("start");
    await playRound(bots, 1);
    await bots[0]!.must("leave");
    await bots[1]!.until("a new host", (v) => v.players.length === 3 && v.players.some((p) => p.host));
    const late = new Bot(url, "botL");
    late.seat = await late.must<Seat>("join", { code, name: "botL" });
    const rest = [bots[1]!, bots[2]!, bots[3]!, late];
    const host = rest.find((b) => b.view.players.find((p) => p.host)!.id === b.seat.playerId)!;
    await host.must("next", { from: "result" });
    await playRound(rest, 2);
    await host.must("kick", { target: late.seat.playerId });
    await sleep(100);
    assert.match(late.closed, /removed/);
    step("host leaves mid-game, a late joiner plays the next round, the new host removes them");
    const tab = new Bot(url, bots[2]!.name);
    await tab.must("resume", { code, token: bots[2]!.seat.token });
    await sleep(100);
    assert.match(bots[2]!.closed, /another tab/);
    await sleep(100);
    assert.ok(host.view.players.find((p) => p.id === bots[2]!.seat.playerId)!.connected);
    step("a second tab takes over the seat cleanly");
    const thief = new Bot(url, "thief");
    assert.equal((await thief.ask("resume", { code, token: bots[1]!.seat.playerId })).ok, false);
    assert.equal((await thief.ask("answer", { value: "x" })).ok, false);
    for (const junk of [null, 7, "x", [], { value: { a: 1 } }]) await thief.socket.timeout(3000).emitWithAck("join", junk);
    step("a player ID can't be used to steal a seat, and junk messages don't break anything");
    [...rest, tab, thief].forEach((b) => b.socket.disconnect());
  }
  {
    const all = await Promise.all(Array.from({ length: 12 }, () => room(url, 5, "room", 1)));
    await Promise.all(all.map(async ({ bots }) => { await bots[0]!.must("start"); await playRound(bots, 1); }));
    step("12 rooms with 60 players at the same time, no mixing between rooms");
    all.flatMap((r) => r.bots).forEach((b) => b.socket.disconnect());
  }
  console.log("All simulated games passed.");
} catch (error) {
  console.error("FAILED:", error);
  process.exitCode = 1;
} finally {
  await mine?.close();
  process.exit();
}
