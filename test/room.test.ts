import assert from "node:assert/strict";
import { test } from "node:test";
import data from "../data/questions.json";
import type { RoomView } from "../src/shared/types";
import { GameError, Room } from "../src/server/room";

/** A room with a clock we control. By default the first player is the Outlier. */
function setup(count: number, outlierIndex = 0) {
  let now = 1_000_000;
  let call = 0;
  // Each deal draws three times: question, which side is common, Outlier.
  const room = new Room("TEST", () => now, () => (call++ % 3 === 2 ? outlierIndex : 0));
  const players = Array.from({ length: count }, (_, i) => room.join(`P${i}`));
  const ids = players.map((p) => p.id);
  room.configure(ids[0]!, { categories: ["food"] });
  const wait = (ms: number) => { for (let t = 0; t < ms; t += 250) { now += 250; room.tick(); } };
  return { room, players, ids, wait };
}
const score = (v: RoomView, id: string) => v.players.find((p) => p.id === id)?.score;
const answerAll = (room: Room, ids: string[]) => ids.forEach((id, i) => room.answer(id, String(i)));
function toVote(count: number, outlier = 0) {
  const s = setup(count, outlier);
  s.room.start(s.ids[0]!);
  answerAll(s.room, s.ids);
  s.room.next(s.ids[0]!, "discuss");
  assert.equal(s.room.phase, "vote");
  return s;
}

test("question file: 100+ pairs, unique, complete", () => {
  const pairs = data.categories.flatMap((c) => c.pairs);
  assert.ok(pairs.length >= 100, `only ${pairs.length}`);
  assert.equal(new Set(pairs.map((p) => p.id)).size, pairs.length);
  assert.equal(new Set(pairs.flatMap((p) => [p.a, p.b])).size, pairs.length * 2, "a question is repeated");
  for (const p of pairs) {
    assert.ok(["text", "number", "player"].includes(p.type), p.id);
    assert.ok(p.a.endsWith("?") && p.b.endsWith("?") && p.a.length < 90 && p.b.length < 90, p.id);
  }
});

test("exactly one player gets the odd question, and nothing marks it", () => {
  const { room, ids } = setup(5, 2);
  room.start(ids[0]!);
  const views = ids.map((id) => room.view(id));
  const texts = views.map((v) => v.question!.text);
  assert.equal(new Set(texts).size, 2);
  assert.equal(texts.filter((t) => t === texts[2]).length, 1);
  assert.deepEqual(new Set(views.map((v) => Object.keys(v).sort().join())).size, 1);
  assert.equal(new Set(views.map((v) => v.question!.type)).size, 1);
  assert.equal(room.view().question, undefined);
});

test("no early reveal of answers, votes or the Outlier", () => {
  const { room, ids } = setup(4, 1);
  room.start(ids[0]!);
  room.answer(ids[1]!, "SECRET-ANSWER");
  for (const id of [ids[0], ids[2], ids[3], undefined]) assert.ok(!JSON.stringify(room.view(id)).includes("SECRET-ANSWER"));
  room.answer(ids[0]!, "a"); room.answer(ids[2]!, "b"); room.answer(ids[3]!, "c");
  assert.equal(room.phase, "discuss");
  const odd = data.categories.find((c) => c.id === "food")!.pairs.flatMap((p) => [p.a, p.b]);
  const shown = JSON.stringify(room.view(ids[0]));
  assert.equal(odd.filter((q) => shown.includes(JSON.stringify(q))).length, 1, "only the common question shows");
  room.next(ids[0]!, "discuss");
  room.vote(ids[2]!, ids[1]);
  const v = room.view(ids[0]);
  assert.equal(v.result, undefined);
  assert.equal(v.myVote, undefined);
  assert.equal(room.view(ids[2]).myVote, ids[1]);
});

test("scoring: caught, everyone who spotted the Outlier gets 2", () => {
  const { room, ids: [a, b, c, d] } = toVote(4);
  room.vote(a!, b); room.vote(b!, a); room.vote(c!, a); room.vote(d!, b);
  // 2 against 2 is a tie, which counts as caught.
  const v = room.view(a);
  assert.equal(v.result!.caught, true);
  assert.deepEqual([a, b, c, d].map((id) => score(v, id!)), [0, 2, 2, 0]);
});

test("scoring: escaped, Outlier gets 3 and a lone spotter still gets 2", () => {
  const { room, ids: [a, b, c, d] } = toVote(4);
  room.vote(a!, b); room.vote(b!, a); room.vote(c!, b); room.vote(d!, c);
  const v = room.view(a);
  assert.equal(v.result!.caught, false);
  assert.deepEqual([a, b, c, d].map((id) => score(v, id!)), [3, 2, 0, 0]);
});

test("scoring: nobody votes, so the Outlier escapes", () => {
  const { room, ids, wait } = toVote(3);
  wait(41_000);
  assert.equal(room.phase, "result");
  assert.equal(score(room.view(ids[0]), ids[0]!), 3);
});

test("rules: no self votes, bad answers or non-host control", () => {
  const { room, ids } = toVote(3);
  assert.throws(() => room.vote(ids[0]!, ids[0]), GameError);
  assert.throws(() => room.vote(ids[0]!, "nobody"), GameError);
  assert.throws(() => room.next(ids[1]!, "vote"), GameError);
  assert.throws(() => room.kick(ids[1]!, ids[2]), GameError);
  assert.throws(() => room.answer(ids[1]!, "late"), GameError);
});

test("rules: 3 to start, 10 at most, names unique", () => {
  const { room, ids } = setup(2);
  assert.throws(() => room.start(ids[0]!), GameError);
  assert.throws(() => room.join("p1"), /already called/);
  assert.throws(() => room.join("   "), GameError);
  for (let i = 2; i < 10; i++) room.join(`P${i}`);
  assert.throws(() => room.join("Extra"), /full/);
});

test("number and player answers are checked", () => {
  const { room, ids } = setup(3);
  room.configure(ids[0]!, { categories: ["numbers"] });
  room.start(ids[0]!);
  assert.throws(() => room.answer(ids[0]!, "lots"), GameError);
  assert.throws(() => room.answer(ids[0]!, "-4"), GameError);
  room.answer(ids[0]!, " 007 ");
  assert.equal(room.view(ids[0]).myAnswer, "7");
  const g = setup(3);
  g.room.configure(g.ids[0]!, { categories: ["group"] });
  g.room.start(g.ids[0]!);
  assert.throws(() => g.room.answer(g.ids[0]!, "P1"), GameError);
  g.ids.forEach((id) => g.room.answer(id, g.ids[1]));
  assert.deepEqual(g.room.view(g.ids[0]).reveal!.answers.map((a) => a.answer), ["P1", "P1", "P1"]);
});

test("a refresh gets the seat, question and score back", () => {
  const { room, players, ids } = setup(3);
  room.start(ids[0]!);
  room.answer(ids[1]!, "mine");
  room.drop(ids[1]!);
  assert.equal(room.resume("wrong token"), null);
  assert.equal(room.resume(players[1]!.token)!.id, ids[1]);
  assert.equal(room.view(ids[1]).myAnswer, "mine");
});

test("a dropped player holds the round for 20 seconds only", () => {
  const { room, ids, wait } = setup(4);
  room.start(ids[0]!);
  [0, 1, 2].forEach((i) => room.answer(ids[i]!, "x"));
  room.drop(ids[3]!);
  wait(19_000);
  assert.equal(room.phase, "answer");
  wait(2_000);
  assert.equal(room.phase, "discuss");
  assert.equal(room.view().reveal!.answers[3]!.answer, null);
});

test("a round without the Outlier's answer is replaced, not revealed", () => {
  const { room, ids, wait } = setup(4, 3);
  room.start(ids[0]!);
  const before = room.view(ids[0]).question!.text;
  [0, 1, 2].forEach((i) => room.answer(ids[i]!, "x"));
  wait(61_000);
  const v = room.view(ids[0]);
  assert.equal(v.phase, "answer");
  assert.equal(v.round, 1);
  assert.notEqual(v.question!.text, before);
  assert.match(v.notice!, /Not enough answers/);
  assert.equal(v.reveal, undefined);
});

test("late joiners watch, then play the next round", () => {
  const { room, ids } = setup(3);
  room.start(ids[0]!);
  const late = room.join("Late").id;
  assert.equal(room.view(late).question, undefined);
  assert.throws(() => room.answer(late, "hi"), /next round/);
  answerAll(room, ids);
  room.next(ids[0]!, "discuss");
  assert.throws(() => room.vote(late, ids[0]), /next round/);
  ids.forEach((id, i) => room.vote(id, ids[(i + 1) % 3]));
  room.next(ids[0]!, "result");
  assert.ok(room.view(late).question);
});

test("the host is replaced after 30 seconds, or at once if they leave", () => {
  const { room, ids, wait } = setup(5);
  room.start(ids[0]!);
  room.drop(ids[0]!);
  const host = () => room.view().players.find((p) => p.host)!.id;
  wait(29_000);
  assert.equal(host(), ids[0]);
  wait(2_000);
  assert.equal(host(), ids[1]);
  room.leave(ids[1]!);
  assert.equal(host(), ids[2]);
});

test("in the lobby the host has two minutes to come back from sharing the link", () => {
  const { room, ids, wait } = setup(3);
  room.drop(ids[0]!);
  wait(100_000);
  assert.ok(room.view().players[0]!.host);
  wait(25_000);
  assert.ok(!room.view().players[0]!.host);
});

test("the timer waits while nobody is connected", () => {
  const { room, players, ids, wait } = setup(3);
  room.start(ids[0]!);
  wait(10_000);
  ids.forEach((id) => room.drop(id));
  wait(120_000);
  assert.equal(room.phase, "answer");
  room.resume(players[0]!.token);
  assert.equal(room.view().endsInMs, 50_000);
});

test("the game ends cleanly when too few players are left", () => {
  const { room, ids } = setup(3);
  room.start(ids[0]!);
  room.leave(ids[2]!);
  room.answer(ids[0]!, "x");
  room.answer(ids[1]!, "x");
  assert.equal(room.phase, "final");
  assert.match(room.view().notice!, /Fewer than 3/);
  room.next(ids[0]!, "final");
  assert.equal(room.phase, "lobby");
});

test("a double tap on the host button moves one step only", () => {
  const { room, ids } = setup(3);
  room.start(ids[0]!);
  answerAll(room, ids);
  room.next(ids[0]!, "discuss");
  room.next(ids[0]!, "discuss");
  assert.equal(room.phase, "vote");
});

test("no question repeats until a category runs out", () => {
  const { room, ids } = setup(3);
  room.configure(ids[0]!, { rounds: 12 });
  room.start(ids[0]!);
  const seen = new Set<string>();
  for (let r = 0; r < 12; r++) {
    answerAll(room, ids);
    seen.add(room.view().reveal!.question);
    room.next(ids[0]!, "discuss"); room.next(ids[0]!, "vote"); room.next(ids[0]!, "result");
  }
  assert.equal(seen.size, 12);
  assert.equal(room.phase, "final");
});

test("chat is remote only and closed while answering", () => {
  const { room, ids } = setup(3);
  assert.throws(() => room.say(ids[0]!, "hi"), GameError);
  room.configure(ids[0]!, { mode: "remote" });
  assert.equal(room.say(ids[0]!, " hi  there ").text, "hi there");
  room.start(ids[0]!);
  assert.throws(() => room.say(ids[0]!, "my question is"), GameError);
  assert.throws(() => room.react(ids[0]!, "<script>"), GameError);
});
