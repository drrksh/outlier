import { useEffect } from "react";
import { MAX_PLAYERS } from "../shared/types";
import { goHome, useCountdown, useOrigin, useSession } from "./net";
import { Lineup, Qr, Reactions, Standings, Timer, byline, listNames, phaseSeconds, winnersOf } from "./ui";
import { Verdict } from "./Play";

/** A shared display. It is a spectator: the server never sends it a private question. */
export function BigScreen({ code }: { code: string }) {
  const { view, deadline, online, closed, reactions } = useSession(code, true);
  const left = useCountdown(deadline);
  const origin = useOrigin();

  // Stops the display from going to sleep, where the browser allows it.
  useEffect(() => {
    const hold = () => { if (document.visibilityState === "visible") void navigator.wakeLock?.request("screen").catch(() => {}); };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => document.removeEventListener("visibilitychange", hold);
  }, []);

  if (closed)
    return <main className="page center"><h1 className="title">{closed}</h1><button className="btn" onClick={() => goHome()}>Go to the start page</button></main>;
  if (!view) return <main className="page center"><p className="muted">Connecting.</p></main>;

  const link = `${origin}/r/${view.code}`;
  const doneCount = view.players.filter((p) => p.done).length;
  const total = view.players.filter((p) => p.inRound).length;
  return (
    <div className="tv">
      <header className="bar">
        <span className="wordmark">Outlier</span>
        {view.round > 0 && view.phase !== "final" && <span className="muted">Round {view.round} of {view.settings.rounds}</span>}
        {view.phase !== "lobby" && <span className="tv-join">Join with <b>{view.code}</b></span>}
      </header>
      {!online && <p className="offline" role="status">Connection lost. Reconnecting.</p>}
      <Timer left={left} total={phaseSeconds(view)} />
      <main>
        {view.phase === "lobby" && (
          <div className="tv-lobby">
            <Qr url={link} />
            <div>
              <p className="tv-text">Scan the code, or go to {origin.replace(/^https?:\/\//, "")} and enter</p>
              <h1 className="big-code">{view.code}</h1>
              <p className="tv-text muted">{view.players.length} of {MAX_PLAYERS} players in</p>
            </div>
          </div>
        )}
        {view.phase === "answer" && (
          <>
            <h1 className="question">Answer the question on your phone</h1>
            <p className="tv-text muted">{view.notice ?? `${doneCount} of ${total} answers in`}</p>
          </>
        )}
        {(view.phase === "discuss" || view.phase === "vote") && (
          <>
            <p className="tv-text muted">{view.phase === "vote" ? "Vote on your phone. Who got a different question?" : "Most people were asked"}</p>
            <h1 className="question">{view.reveal!.question}</h1>
            <ul className="tv-answers">
              {view.reveal!.answers.map((a) => (
                <li key={a.playerId}><strong data-empty={a.answer === null || undefined}>{a.answer ?? "No answer"}</strong><small>{byline(view, a.name)}</small></li>
              ))}
            </ul>
          </>
        )}
        {view.phase === "result" && <div className="tv-split"><Verdict view={view} /><Standings view={view} /></div>}
        {view.phase === "final" && (
          <div className="tv-split">
            <h1 className="title winner">{winnersOf(view).length ? `${listNames(winnersOf(view))} ${winnersOf(view).length > 1 ? "win" : "wins"}` : "Nobody scored"}</h1>
            <Standings view={view} />
          </div>
        )}
      </main>
      {view.phase !== "final" && <Lineup view={view} wide />}
      <Reactions items={reactions} />
    </div>
  );
}
