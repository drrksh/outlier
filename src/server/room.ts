import { randomBytes, randomInt } from "node:crypto";
import {
  LIMITS, MAX_ANSWER, MAX_CHAT, MAX_NAME, MAX_PLAYERS, MIN_PLAYERS, REACTIONS,
  type AnswerType, type ChatMessage, type Phase, type RoomView, type RoundResult,
  type Settings,
} from "../shared/types";
import { CATEGORIES, pairsIn, type Pair } from "./questions";

/** How long the round waits for someone whose connection dropped. */
const DROP_GRACE = 20_000;
/** How long before a missing host is replaced. Longer in the lobby, because
 *  phones cut the connection while the host is in another app sharing the link. */
const HOST_GRACE = 30_000;
const HOST_GRACE_LOBBY = 120_000;
/** Empty seats in the lobby are freed after this long. */
const LOBBY_SEAT = 300_000;
export const ROOM_IDLE = 30 * 60_000;

/** A mistake the player can understand and fix. The message is shown to them. */
export class GameError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

interface Player {
  id: string;
  token: string;
  name: string;
  connected: boolean;
  goneSince: number;
  score: number;
}

interface Round {
  type: AnswerType;
  common: string;
  odd: string;
  outlierId: string;
  /** Snapshot, so someone who leaves mid-round still shows up in it. */
  members: { id: string; name: string }[];
  answers: Map<string, string>;
  votes: Map<string, string>;
  result?: RoundResult;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: "room",
  categories: CATEGORIES.map((c) => c.id),
  rounds: 5,
  answerSecs: 60,
  discussSecs: 120,
  voteSecs: 40,
};

const tidy = (value: unknown, max: number): string =>
  typeof value === "string"
    ? [...value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim()]
        .slice(0, max).join("").trim()
    : "";

export class Room {
  phase: Phase = "lobby";
  settings: Settings = structuredClone(DEFAULT_SETTINGS);
  chat: ChatMessage[] = [];
  lastActive: number;
  private players: Player[] = [];
  private hostId = "";
  private roundNo = 0;
  private round: Round | null = null;
  private endsAt: number | null = null;
  private notice: string | null = null;
  private used = new Set<string>();
  private chatId = 0;
  private lastTick: number;

  constructor(
    readonly code: string,
    private readonly now: () => number = Date.now,
    private readonly pick: (max: number) => number = (max) => randomInt(max),
  ) {
    this.lastActive = this.lastTick = now();
  }

  // Seats

  get empty() {
    return this.players.length === 0;
  }

  join(rawName: unknown): Player {
    const name = tidy(rawName, MAX_NAME);
    if (!name) throw new GameError("Enter a name first.");
    if (this.players.length >= MAX_PLAYERS)
      throw new GameError(`This room is full. It holds ${MAX_PLAYERS} players.`);
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw new GameError(`Someone here is already called ${name}. Pick another name.`);
    const player: Player = {
      id: randomBytes(6).toString("hex"),
      token: randomBytes(16).toString("hex"),
      name, connected: true, goneSince: 0, score: 0,
    };
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    this.touch();
    return player;
  }

  resume(token: unknown): Player | null {
    const player = this.players.find((p) => p.token === token);
    if (!player) return null;
    player.connected = true;
    this.touch();
    return player;
  }

  drop(id: string) {
    const player = this.players.find((p) => p.id === id);
    if (!player) return;
    player.connected = false;
    player.goneSince = this.now();
  }

  leave(id: string) {
    this.players = this.players.filter((p) => p.id !== id);
    if (this.phase === "answer") this.round?.answers.delete(id);
    if (this.hostId === id) this.passHost();
    this.touch();
    this.advanceIfReady();
  }

  kick(byId: string, targetId: unknown) {
    this.requireHost(byId);
    if (targetId === byId) throw new GameError("Use Leave to remove yourself.");
    if (!this.players.some((p) => p.id === targetId)) throw new GameError("That player has already left.");
    this.leave(targetId as string);
  }

  // Host controls

  configure(byId: string, patch: unknown) {
    this.requireHost(byId);
    if (this.phase !== "lobby") throw new GameError("Settings can only change between games.");
    const p = (patch ?? {}) as Partial<Settings>;
    const next = { ...this.settings };
    if (p.mode === "room" || p.mode === "remote") next.mode = p.mode;
    if (Array.isArray(p.categories)) {
      const wanted = p.categories;
      const valid = CATEGORIES.map((c) => c.id).filter((id) => wanted.includes(id));
      if (!valid.length) throw new GameError("Keep at least one category on.");
      next.categories = valid;
    }
    for (const key of ["rounds", "answerSecs", "discussSecs", "voteSecs"] as const) {
      const value = p[key];
      if (value !== undefined && LIMITS[key].includes(value)) next[key] = value;
    }
    this.settings = next;
    this.touch();
  }

  start(byId: string) {
    this.requireHost(byId);
    if (this.phase !== "lobby") throw new GameError("The game has already started.");
    if (this.here().length < MIN_PLAYERS) throw new GameError(`You need at least ${MIN_PLAYERS} players.`);
    for (const p of this.players) p.score = 0;
    this.roundNo = 0;
    this.touch();
    this.nextRound();
  }

  /** Ends the current step early, or moves on from the results. */
  next(byId: string, from: unknown) {
    this.requireHost(byId);
    // A double tap must not skip two steps.
    if (from !== this.phase) return;
    this.touch();
    if (this.phase === "answer") this.closeAnswers();
    else if (this.phase === "discuss") this.openVote();
    else if (this.phase === "vote") this.closeVote();
    else if (this.phase === "result") {
      if (this.roundNo >= this.settings.rounds) this.finish(null);
      else this.nextRound();
    } else if (this.phase === "final") {
      this.phase = "lobby";
      this.notice = null;
      this.round = null;
      this.roundNo = 0;
      for (const p of this.players) p.score = 0;
    }
  }

  // Player actions

  answer(id: string, raw: unknown) {
    const round = this.requireRound("answer", id, "Answers are closed.");
    round.answers.set(id, this.checkAnswer(round, raw));
    this.touch();
    this.advanceIfReady();
  }

  vote(id: string, targetId: unknown) {
    const round = this.requireRound("vote", id, "Voting is closed.");
    if (targetId === id) throw new GameError("You can't vote for yourself.");
    if (!round.members.some((m) => m.id === targetId)) throw new GameError("Pick someone from this round.");
    round.votes.set(id, targetId as string);
    this.touch();
    this.advanceIfReady();
  }

  say(id: string, raw: unknown): ChatMessage {
    const player = this.require(id);
    if (this.settings.mode !== "remote") throw new GameError("Chat is for remote games.");
    if (this.phase === "answer") throw new GameError("Chat opens again at the reveal.");
    const text = tidy(raw, MAX_CHAT);
    if (!text) throw new GameError("Write something first.");
    const message = { id: ++this.chatId, playerId: id, name: player.name, text };
    this.chat = [...this.chat.slice(-99), message];
    this.touch();
    return message;
  }

  react(id: string, emoji: unknown) {
    const player = this.require(id);
    if (this.settings.mode !== "remote") throw new GameError("Reactions are for remote games.");
    if (!REACTIONS.includes(emoji as (typeof REACTIONS)[number])) throw new GameError("Unknown reaction.");
    this.touch();
    return { name: player.name, emoji: emoji as string };
  }

  // Clock. Called several times a second; returns true when something changed.

  tick(): boolean {
    const now = this.now();
    const elapsed = now - this.lastTick;
    this.lastTick = now;
    if (!this.here().length) {
      // Nobody is connected, so hold the timer until someone is back.
      if (this.endsAt) this.endsAt += elapsed;
      return false;
    }
    let changed = false;
    if (this.phase === "lobby") {
      const before = this.players.length;
      this.players = this.players.filter((p) => p.connected || now - p.goneSince < LOBBY_SEAT);
      changed = this.players.length !== before;
    }
    const host = this.players.find((p) => p.id === this.hostId);
    const grace = this.phase === "lobby" ? HOST_GRACE_LOBBY : HOST_GRACE;
    if (!host || (!host.connected && now - host.goneSince >= grace)) {
      this.passHost();
      changed = true;
    }
    if (this.endsAt !== null && now >= this.endsAt) {
      if (this.phase === "answer") this.closeAnswers();
      else if (this.phase === "discuss") this.openVote();
      else if (this.phase === "vote") this.closeVote();
      return true;
    }
    return this.advanceIfReady() || changed;
  }

  // What each client may see

  view(playerId?: string): RoomView {
    const { phase, round } = this;
    const members = new Set(round?.members.map((m) => m.id));
    const doneBy = phase === "answer" ? round?.answers : phase === "vote" ? round?.votes : undefined;
    const view: RoomView = {
      code: this.code,
      phase,
      settings: this.settings,
      categories: CATEGORIES,
      round: this.roundNo,
      endsInMs: this.endsAt === null ? null : Math.max(0, this.endsAt - this.now()),
      notice: this.notice,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, connected: p.connected, host: p.id === this.hostId,
        score: p.score, inRound: members.has(p.id), done: doneBy?.has(p.id) ?? false,
      })),
    };
    if (playerId) view.you = { id: playerId, inRound: members.has(playerId) };
    if (!round) return view;

    if (phase === "answer") {
      if (playerId && members.has(playerId)) {
        view.question = { type: round.type, text: playerId === round.outlierId ? round.odd : round.common };
        view.myAnswer = round.answers.get(playerId);
      }
      return view;
    }
    if (phase === "discuss" || phase === "vote" || phase === "result") {
      view.reveal = {
        question: round.common,
        type: round.type,
        answers: round.members.map((m) => ({
          playerId: m.id, name: m.name, answer: this.showAnswer(round, m.id),
        })),
      };
    }
    if (phase === "vote" && playerId) view.myVote = round.votes.get(playerId);
    if (phase === "result") view.result = round.result;
    return view;
  }

  // Internals

  private here() {
    return this.players.filter((p) => p.connected);
  }

  private touch() {
    this.lastActive = this.now();
  }

  private require(id: string): Player {
    const player = this.players.find((p) => p.id === id);
    if (!player) throw new GameError("You are no longer in this room.", "GONE");
    return player;
  }

  private requireHost(id: string) {
    this.require(id);
    if (id !== this.hostId) throw new GameError("Only the host can do that.");
  }

  private requireRound(phase: Phase, id: string, closed: string): Round {
    this.require(id);
    if (this.phase !== phase || !this.round) throw new GameError(closed);
    if (!this.round.members.some((m) => m.id === id)) throw new GameError("You're in from the next round.");
    return this.round;
  }

  private passHost() {
    const next = this.here()[0] ?? this.players[0];
    this.hostId = next?.id ?? "";
  }

  private checkAnswer(round: Round, raw: unknown): string {
    if (round.type === "player") {
      if (!round.members.some((m) => m.id === raw)) throw new GameError("Pick a player.");
      return raw as string;
    }
    const text = tidy(raw, MAX_ANSWER);
    if (!text) throw new GameError("Write an answer first.");
    if (round.type === "number") {
      if (!/^\d{1,9}([.,]\d{1,2})?$/.test(text)) throw new GameError("Use a plain number, like 7 or 2.5.");
      return String(Number(text.replace(",", ".")));
    }
    return text;
  }

  private showAnswer(round: Round, id: string): string | null {
    const answer = round.answers.get(id);
    if (answer === undefined) return null;
    return round.type === "player" ? (round.members.find((m) => m.id === answer)?.name ?? null) : answer;
  }

  private nextRound() {
    if (this.here().length < MIN_PLAYERS) {
      this.finish(`Fewer than ${MIN_PLAYERS} players are left, so the game ended here.`);
      return;
    }
    this.roundNo++;
    this.notice = null;
    this.deal();
  }

  private deal() {
    const pair = this.pickPair();
    const members = this.here().map(({ id, name }) => ({ id, name }));
    // Either side can be the common one, so a pair is not given away by its order.
    const flip = this.pick(2) === 1;
    this.round = {
      type: pair.type,
      common: flip ? pair.b : pair.a,
      odd: flip ? pair.a : pair.b,
      outlierId: members[this.pick(members.length)]!.id,
      members,
      answers: new Map(),
      votes: new Map(),
    };
    this.enter("answer", this.settings.answerSecs);
  }

  private pickPair(): Pair {
    const all = pairsIn(this.settings.categories);
    let fresh = all.filter((p) => !this.used.has(p.id));
    if (!fresh.length) {
      for (const p of all) this.used.delete(p.id);
      fresh = all;
    }
    const pair = fresh[this.pick(fresh.length)]!;
    this.used.add(pair.id);
    return pair;
  }

  private enter(phase: Phase, seconds: number | null) {
    this.phase = phase;
    this.endsAt = seconds === null ? null : this.now() + seconds * 1000;
  }

  /** Moves on once everyone still around has answered or voted. */
  private advanceIfReady(): boolean {
    const round = this.round;
    if (!round || (this.phase !== "answer" && this.phase !== "vote")) return false;
    const done = this.phase === "answer" ? round.answers : round.votes;
    const waiting = this.players.some(
      (p) =>
        round.members.some((m) => m.id === p.id) && !done.has(p.id) &&
        (p.connected || this.now() - p.goneSince < DROP_GRACE),
    );
    if (waiting) return false;
    if (this.phase === "answer") this.closeAnswers();
    else this.closeVote();
    return true;
  }

  private closeAnswers() {
    const round = this.round!;
    if (round.answers.size >= MIN_PLAYERS && round.answers.has(round.outlierId)) {
      this.notice = null;
      this.enter("discuss", this.settings.discussSecs);
      return;
    }
    // Without the Outlier's answer there is nothing to spot. Start over with a
    // new question and a new Outlier, and never say which of the two was missing.
    if (this.here().length < MIN_PLAYERS) {
      this.finish(`Fewer than ${MIN_PLAYERS} players are left, so the game ended here.`);
      return;
    }
    this.notice = "Not enough answers came in, so here's a new question.";
    this.deal();
  }

  private openVote() {
    this.enter("vote", this.settings.voteSecs);
  }

  private closeVote() {
    const round = this.round!;
    const counts = new Map<string, number>();
    for (const target of round.votes.values()) counts.set(target, (counts.get(target) ?? 0) + 1);
    const most = Math.max(0, ...counts.values());
    const against = counts.get(round.outlierId) ?? 0;
    // A tie for the most votes counts as caught.
    const caught = against > 0 && against === most;
    const points: Record<string, number> = {};
    for (const [voter, target] of round.votes) if (target === round.outlierId) points[voter] = 2;
    if (!caught) points[round.outlierId] = 3;
    for (const p of this.players) p.score += points[p.id] ?? 0;
    round.result = {
      outlierId: round.outlierId,
      outlierName: round.members.find((m) => m.id === round.outlierId)!.name,
      outlierQuestion: round.odd,
      caught,
      votes: [...round.votes].map(([voterId, targetId]) => ({ voterId, targetId })),
      points,
    };
    this.enter("result", null);
  }

  private finish(notice: string | null) {
    this.notice = notice;
    this.round = null;
    this.enter("final", null);
  }
}
