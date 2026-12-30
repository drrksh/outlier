import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { MAX_NAME, type PlayerView, type RoomView } from "../shared/types";
import type { FloatingReaction } from "./net";

/** Runs an action and holds its error until the next try. */
export function useAction() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError("");
    const ack = await action();
    setBusy(false);
    if (!ack.ok) setError(ack.error ?? "That didn't work. Try again.");
    return ack.ok;
  };
  return { error, busy, run };
}

export const ErrorText = ({ children }: { children: ReactNode }) =>
  children ? <p className="error" role="alert">{children}</p> : null;

export function NameForm({ action, busy, error, onSubmit, initial }: {
  action: string; busy: boolean; error: string; initial: string; onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(name); };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="stack-tight">
        <span>Your name</span>
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME}
          autoComplete="given-name" autoFocus enterKeyHint="go" />
      </label>
      <ErrorText>{error}</ErrorText>
      <button className="btn primary" disabled={busy || !name.trim()}>{action}</button>
    </form>
  );
}

/**
 * The line: every player is a dot. Dots wait above the line and settle onto it
 * when that player is done. After the vote, the Outlier's dot jumps off it.
 */
export function Lineup({ view, wide = false }: { view: RoomView; wide?: boolean }) {
  const timed = view.phase === "answer" || view.phase === "vote";
  const shown = view.phase === "lobby" || view.phase === "final"
    ? view.players
    : view.players.filter((p) => p.inRound);
  const state = (p: PlayerView) => {
    if (view.result?.outlierId === p.id) return "odd";
    return timed && !p.done ? "waiting" : "set";
  };
  const say = (p: PlayerView) =>
    `${p.name}${!p.connected ? ", disconnected" : timed ? (p.done ? ", done" : ", still deciding") : ""}`;
  return (
    <ul className="lineup" aria-label="Players">
      {shown.map((p) => (
        <li key={p.id} data-state={state(p)} data-off={!p.connected || undefined} aria-label={say(p)}>
          <i aria-hidden /><span aria-hidden>{!wide && shown.length > 6 ? [...p.name].slice(0, 3).join("") : p.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function Timer({ left, total }: { left: number | null; total: number }) {
  if (left === null) return null;
  const text = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : String(left);
  return (
    <div className="timer" data-low={left <= 10 || undefined} role="timer" aria-label={`${left} seconds left`}>
      <b>{text}</b>
      <span className="timer-track"><i style={{ transform: `scaleX(${Math.min(1, left / total)})` }} /></span>
    </div>
  );
}

export const phaseSeconds = (view: RoomView) =>
  view.phase === "answer" ? view.settings.answerSecs
  : view.phase === "discuss" ? view.settings.discussSecs : view.settings.voteSecs;

export function Qr({ url }: { url: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M", color: { dark: "#062522", light: "#E9F8F4" } })
      .then(setSvg, () => setSvg(""));
  }, [url]);
  // The SVG is generated here from our own URL, not from anything a player typed.
  return <div className="qr" role="img" aria-label={`QR code for ${url}`} dangerouslySetInnerHTML={{ __html: svg }} />;
}

export const Reactions = ({ items }: { items: FloatingReaction[] }) => (
  <div className="floaters" aria-hidden>
    {items.map((r) => <span key={r.key} style={{ left: `${r.x}%` }}><b>{r.emoji}</b>{r.name}</span>)}
  </div>
);

export function Standings({ view }: { view: RoomView }) {
  const ranked = [...view.players].sort((a, b) => b.score - a.score);
  return (
    <ol className="rows standings">
      {ranked.map((p) => {
        const gained = view.result?.points[p.id];
        return (
          <li key={p.id}>
            <span className="grow">{p.name}{p.id === view.you?.id && <small> (you)</small>}</span>
            {gained ? <span className="gain">+{gained}</span> : null}
            <b>{p.score}</b>
          </li>
        );
      })}
    </ol>
  );
}

/** The line under an answer. When the answer is itself a player, says who picked them. */
export const byline = (view: RoomView, name: string) => (view.reveal?.type === "player" ? `picked by ${name}` : name);

export const listNames = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export const winnersOf = (view: RoomView) => {
  const top = Math.max(0, ...view.players.map((p) => p.score));
  return top === 0 ? [] : view.players.filter((p) => p.score === top).map((p) => p.name);
};
