import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  LIMITS, MAX_ANSWER, MAX_CHAT, MAX_PLAYERS, MIN_PLAYERS, REACTIONS,
  type RoomView, type Settings,
} from "../shared/types";
import { copy, goHome, store, useCountdown, useOrigin, useSession, type Session } from "./net";
import {
  ErrorText, Lineup, NameForm, Qr, Reactions, Standings, Timer, byline, listNames, phaseSeconds, useAction, winnersOf,
} from "./ui";

type Send = Session["send"];
interface Props { view: RoomView; send: Send }

const isHost = (view: RoomView) => view.players.some((p) => p.host && p.id === view.you?.id);
const hostName = (view: RoomView) => view.players.find((p) => p.host)?.name ?? "the host";

export function Play({ code }: { code: string }) {
  const session = useSession(code);
  const { view, online, needsName, closed, deadline, send } = session;
  const left = useCountdown(deadline);
  const joining = useAction();
  const [menu, setMenu] = useState(false);
  const phase = view?.phase;
  // Each step starts at the top. The vote uses the list people are already reading.
  useEffect(() => { if (phase !== "vote") scrollTo(0, 0); }, [phase, view?.round]);

  if (closed)
    return (
      <main className="page center">
        <h1 className="title">{closed}</h1>
        <button className="btn primary" onClick={() => goHome()}>Go to the start page</button>
      </main>
    );
  if (needsName)
    return (
      <main className="page center">
        <h1 className="title">Join room <span className="code-inline">{code}</span></h1>
        <NameForm action="Join" initial={store.get("name") ?? ""} busy={joining.busy} error={joining.error}
          onSubmit={(name) => { store.set("name", name); void joining.run(() => session.join(name)); }} />
        <button className="btn quiet" onClick={() => goHome()}>Back</button>
      </main>
    );
  if (!view) return <main className="page center"><p className="muted" role="status">Connecting. The first visit can take half a minute.</p></main>;

  const watching = !view.you?.inRound && view.phase !== "lobby" && view.phase !== "final";
  return (
    <div className="page game" data-remote={view.settings.mode === "remote" || undefined}>
      <header className="bar">
        <span className="bar-code">{view.phase === "lobby" ? "Outlier" : view.code}</span>
        {view.round > 0 && view.phase !== "final" && <span className="muted">Round {view.round} of {view.settings.rounds}</span>}
        <button className="btn small" onClick={() => setMenu(true)}>Players</button>
      </header>
      {!online && <p className="offline" role="status">Connection lost. Getting you back in.</p>}
      <Timer left={left} total={phaseSeconds(view)} />
      <main className="stage" key={`${view.phase}${view.round}`}>
        {view.phase !== "lobby" && view.phase !== "final" && <Lineup view={view} />}
        {view.notice && <p className="notice" role="status">{view.notice}</p>}
        {watching && <p className="notice" role="status">This round started without you. You're in from the next one.</p>}
        {view.phase === "lobby" && <Lobby view={view} send={send} />}
        {view.phase === "answer" && view.question && <Answer key={view.question.text} view={view} send={send} />}
        {(view.phase === "discuss" || view.phase === "vote") && <Table view={view} send={send} />}
        {view.phase === "result" && <Result view={view} />}
        {view.phase === "final" && <Final view={view} />}
      </main>
      <footer className="dock">
        <HostButton key={view.phase} view={view} send={send} />
        {view.settings.mode === "remote" && <Social view={view} session={session} />}
      </footer>
      <Reactions items={session.reactions} />
      {menu && <Menu view={view} send={send} leave={session.leave} close={() => setMenu(false)} />}
    </div>
  );
}

function HostButton({ view, send }: Props) {
  const { error, busy, run } = useAction();
  const short = MIN_PLAYERS - view.players.filter((p) => p.connected).length;
  const last = view.round >= view.settings.rounds;
  if (!isHost(view)) {
    const wait = {
      lobby: `${hostName(view)} starts the game.`,
      answer: "", vote: "",
      discuss: `${hostName(view)} can start the vote early.`,
      result: `${hostName(view)} moves everyone on.`,
      final: `${hostName(view)} can start another game.`,
    }[view.phase];
    return wait ? <p className="muted wait">{wait}</p> : null;
  }
  const label = {
    lobby: short > 0 ? `Waiting for ${short} more ${short === 1 ? "player" : "players"}` : "Start game",
    answer: "Reveal now",
    discuss: "Start the vote",
    vote: "End the vote now",
    result: last ? "See the final scores" : "Next round",
    final: "Play again",
  }[view.phase];
  const minor = view.phase === "answer" || view.phase === "vote";
  return (
    <>
      <ErrorText>{error}</ErrorText>
      <button className={minor ? "btn" : "btn primary"} disabled={busy || (view.phase === "lobby" && short > 0)}
        onClick={() => void run(() => (view.phase === "lobby" ? send("start") : send("next", { from: view.phase })))}>
        {label}
      </button>
    </>
  );
}

// Lobby

function Lobby({ view, send }: Props) {
  const origin = useOrigin();
  const link = `${origin}/r/${view.code}`;
  const [copied, setCopied] = useState(false);
  const host = isHost(view);
  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: "Outlier", text: `Join my Outlier room: ${view.code}`, url: link }); return; }
      catch (e) { if ((e as Error).name === "AbortError") return; }
    }
    setCopied(await copy(link));
    setTimeout(() => setCopied(false), 2500);
  };
  return (
    <>
      <section className="invite">
        <h1 className="big-code" aria-label={`Room code ${[...view.code].join(" ")}`}>{view.code}</h1>
        <Qr url={link} />
        <button className="btn" onClick={() => void share()}>{copied ? "Link copied" : "Share the link"}</button>
      </section>
      <section>
        <h2>Players <span className="muted">{view.players.length} of {MAX_PLAYERS}</span></h2>
        <Lineup view={view} />
      </section>
      {host ? <HostSettings view={view} send={send} /> : <SettingsSummary view={view} />}
      {view.settings.mode === "room" && (
        <p className="muted">Got a TV or laptop? Open <a href={`/tv/${view.code}`} target="_blank" rel="noreferrer">{origin.replace(/^https?:\/\//, "")}/tv/{view.code}</a> on it for a shared screen.</p>
      )}
    </>
  );
}

const minutes = (s: number) => (s < 60 ? `${s} s` : s % 60 ? `${s} s` : `${s / 60} min`);

function SettingsSummary({ view }: { view: RoomView }) {
  const s = view.settings;
  const names = view.categories.filter((c) => s.categories.includes(c.id)).map((c) => c.name);
  return (
    <p className="muted">
      {s.rounds} {s.rounds === 1 ? "round" : "rounds"}, {s.mode === "room" ? "played in the same room" : "played online with chat"}.
      {" "}Questions about {names.length === view.categories.length ? "everything" : listNames(names).toLowerCase()}.
    </p>
  );
}

function HostSettings({ view, send }: Props) {
  // Shown at once, before the server confirms, so quick taps on a slow
  // connection build on each other. Only the host edits these.
  const [s, setDraft] = useState(view.settings);
  const { error, run } = useAction();
  const set = async (patch: Partial<Settings>) => {
    setDraft({ ...s, ...patch });
    if (!(await run(() => send("configure", patch)))) setDraft(s);
  };
  const pick = (key: "rounds" | "answerSecs" | "discussSecs" | "voteSecs", label: string) => (
    <label className="setting">
      <span>{label}</span>
      <select value={s[key]} onChange={(e) => void set({ [key]: Number(e.target.value) })}>
        {LIMITS[key].map((n) => <option key={n} value={n}>{key === "rounds" ? n : minutes(n)}</option>)}
      </select>
    </label>
  );
  return (
    <section className="stack">
      <fieldset>
        <legend>Where is everyone?</legend>
        <div className="segmented">
          {([["room", "Same room"], ["remote", "Different places"]] as const).map(([mode, label]) => (
            <label key={mode}>
              <input type="radio" name="mode" checked={s.mode === mode} onChange={() => void set({ mode })} /><span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Questions about</legend>
        <div className="chips">
          {view.categories.map((c) => (
            <label key={c.id}>
              <input type="checkbox" checked={s.categories.includes(c.id)}
                onChange={(e) => void set({ categories: e.target.checked ? [...s.categories, c.id] : s.categories.filter((x) => x !== c.id) })} />
              <span>{c.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorText>{error}</ErrorText>
      <div className="settings">
        {pick("rounds", "Rounds")}
        {pick("answerSecs", "Time to answer")}
        {pick("discussSecs", "Time to talk")}
        {pick("voteSecs", "Time to vote")}
      </div>
    </section>
  );
}

// Round

function Answer({ view, send }: Props) {
  const { text, type } = view.question!;
  const [value, setValue] = useState(type === "player" ? "" : (view.myAnswer ?? ""));
  const [editing, setEditing] = useState(view.myAnswer === undefined);
  const { error, busy, run } = useAction();
  const members = view.players.filter((p) => p.inRound);
  const save = async (answer: string) => { if (await run(() => send("answer", { value: answer }))) setEditing(false); };

  return (
    <>
      <h1 className="question">{text}</h1>
      {!editing ? (
        <div className="stack">
          <p className="sent">{type === "player" ? view.players.find((p) => p.id === view.myAnswer)?.name : view.myAnswer}</p>
          <p className="muted">Your answer is in. Keep your question to yourself.</p>
          <button className="btn" onClick={() => setEditing(true)}>Change answer</button>
        </div>
      ) : type === "player" ? (
        <div className="stack">
          <ErrorText>{error}</ErrorText>
          <div className="picks">
            {members.map((p) => (
              <button key={p.id} className="btn" disabled={busy} onClick={() => void save(p.id)}>{p.name}</button>
            ))}
          </div>
        </div>
      ) : (
        <form className="stack" onSubmit={(e: FormEvent) => { e.preventDefault(); void save(value); }}>
          <input className="field" aria-label="Your answer" value={value} onChange={(e) => setValue(e.target.value)}
            placeholder={type === "number" ? "A number" : "Your answer"} inputMode={type === "number" ? "decimal" : "text"}
            maxLength={type === "number" ? 12 : MAX_ANSWER} autoComplete="off" autoFocus enterKeyHint="send" />
          <ErrorText>{error}</ErrorText>
          <button className="btn primary" disabled={busy || !value.trim()}>Send answer</button>
        </form>
      )}
    </>
  );
}

function Table({ view, send }: Props) {
  const voting = view.phase === "vote" && !!view.you?.inRound;
  const { error, busy, run } = useAction();
  const { question, answers } = view.reveal!;
  return (
    <>
      <div>
        <p className="muted">{view.phase === "vote" ? "Who got a different question?" : "Most people were asked"}</p>
        <h1 className="question">{question}</h1>
      </div>
      <ErrorText>{error}</ErrorText>
      <ul className="rows answers">
        {answers.map((a) => {
          const mine = a.playerId === view.you?.id;
          const body = (
            <span className="grow">
              <strong data-empty={a.answer === null || undefined}>{a.answer ?? "No answer"}</strong>
              <small>{byline(view, a.name)}{mine && " (you)"}</small>
            </span>
          );
          return (
            <li key={a.playerId}>
              {voting && !mine ? (
                <button aria-pressed={view.myVote === a.playerId} disabled={busy}
                  onClick={() => void run(() => send("vote", { target: a.playerId }))}>
                  {body}<span className="mark">{view.myVote === a.playerId ? "Your vote" : ""}</span>
                </button>
              ) : <div>{body}</div>}
            </li>
          );
        })}
      </ul>
      {voting && <p className="muted">{view.myVote ? "You can switch until everyone has voted." : "Tap an answer to vote."}</p>}
    </>
  );
}

export function Verdict({ view }: { view: RoomView }) {
  const r = view.result!;
  const you = r.outlierId === view.you?.id;
  return (
    <div className="verdict">
      <h1 className="title">{you ? "You were the Outlier" : `${r.outlierName} was the Outlier`}</h1>
      <p>{r.caught ? (you ? "They caught you." : "And got caught.") : (you ? "You got away with it. 3 points." : "And got away with it.")}</p>
      <dl>
        <dt>{you ? "You were asked" : `${r.outlierName} was asked`}</dt><dd className="odd">{r.outlierQuestion}</dd>
        <dt>Everyone else was asked</dt><dd>{view.reveal!.question}</dd>
      </dl>
    </div>
  );
}

function Result({ view }: { view: RoomView }) {
  const { votes, outlierId } = view.result!;
  const nameOf = (id: string) => view.reveal!.answers.find((a) => a.playerId === id)?.name ?? "";
  return (
    <>
      <Verdict view={view} />
      <section>
        <h2>Votes</h2>
        <ul className="rows answers">
          {view.reveal!.answers.map((a) => {
            const from = votes.filter((v) => v.targetId === a.playerId).map((v) => nameOf(v.voterId));
            return (
              <li key={a.playerId} data-odd={a.playerId === outlierId || undefined}>
                <div>
                  <span className="grow"><strong data-empty={a.answer === null || undefined}>{a.answer ?? "No answer"}</strong><small>{byline(view, a.name)}</small></span>
                  <span className="from">{from.length ? listNames(from) : "No votes"}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      <section><h2>Scores</h2><Standings view={view} /></section>
    </>
  );
}

function Final({ view }: { view: RoomView }) {
  const winners = winnersOf(view);
  return (
    <>
      <h1 className="title winner">{winners.length ? `${listNames(winners)} ${winners.length > 1 ? "win" : "wins"}` : "Nobody scored"}</h1>
      <Standings view={view} />
    </>
  );
}

// Chat and reactions, for remote games

function Social({ view, session }: { view: RoomView; session: Session }) {
  const { chat, send } = session;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(chat.at(-1)?.id ?? 0);
  const newest = chat.at(-1)?.id ?? 0;
  useEffect(() => { if (open) setSeen(newest); }, [open, newest]);
  const unread = chat.filter((m) => m.id > seen && m.playerId !== view.you?.id).length;
  return (
    <>
      {open && <Chat view={view} session={session} close={() => setOpen(false)} />}
      <div className="social">
        {REACTIONS.map((emoji) => (
          <button key={emoji} aria-label={`React with ${emoji}`} onClick={() => void send("react", { emoji })}>{emoji}</button>
        ))}
        <button className="chat-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          Chat{unread > 0 && !open && <b aria-label={`${unread} unread`}>{unread}</b>}
        </button>
      </div>
    </>
  );
}

function Chat({ view, session, close }: { view: RoomView; session: Session; close: () => void }) {
  const { chat, send } = session;
  const [text, setText] = useState("");
  const { error, run } = useAction();
  const end = useRef<HTMLLIElement>(null);
  const locked = view.phase === "answer";
  // Braces matter: newer browsers return a promise here, which React would call as a cleanup.
  useEffect(() => { void end.current?.scrollIntoView({ block: "end" }); }, [chat.length]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && (await run(() => send("chat", { text })))) setText("");
  };
  return (
    <section className="chat" aria-label="Chat">
      <header><h2>Chat</h2><button className="btn small" onClick={close}>Close</button></header>
      <ul aria-live="polite">
        {!chat.length && <li className="muted">No messages yet.</li>}
        {chat.map((m) => <li key={m.id} data-mine={m.playerId === view.you?.id || undefined}><small>{m.name}</small>{m.text}</li>)}
        <li ref={end} aria-hidden />
      </ul>
      <ErrorText>{error}</ErrorText>
      {locked ? <p className="muted">Chat opens again at the reveal, so nobody gives their question away.</p> : (
        <form onSubmit={(e) => void submit(e)}>
          <input className="field" aria-label="Message" placeholder="Message" value={text} maxLength={MAX_CHAT}
            onChange={(e) => setText(e.target.value)} autoComplete="off" enterKeyHint="send" />
          <button className="btn primary" disabled={!text.trim()}>Send</button>
        </form>
      )}
    </section>
  );
}

// Players and leaving

function Menu({ view, send, leave, close }: Props & { leave: () => void; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [sure, setSure] = useState("");
  const { error, run } = useAction();
  const host = isHost(view);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={close} onClick={(e) => e.target === ref.current && ref.current.close()}>
      <div className="stack">
        <header className="bar"><h2>Room {view.code}</h2><button className="btn small" onClick={() => ref.current?.close()}>Close</button></header>
        <ul className="rows">
          {view.players.map((p) => (
            <li key={p.id}>
              <span className="grow">{p.name}<small>{[p.id === view.you?.id && "you", p.host && "host", !p.connected && "disconnected"].filter(Boolean).join(", ")}</small></span>
              {host && p.id !== view.you?.id && (
                <button className="btn small" onClick={() => (sure === p.id ? void run(() => send("kick", { target: p.id })) : setSure(p.id))}>
                  {sure === p.id ? "Tap again to remove" : "Remove"}
                </button>
              )}
            </li>
          ))}
        </ul>
        <ErrorText>{error}</ErrorText>
        <button className="btn" onClick={() => (sure === "leave" ? leave() : setSure("leave"))}>
          {sure === "leave" ? "Tap again to leave" : "Leave the room"}
        </button>
      </div>
    </dialog>
  );
}
