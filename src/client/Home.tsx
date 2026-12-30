import { useState } from "react";
import type { Seat } from "../shared/types";
import { ask, connect, go, store, takeFlash } from "./net";
import { ErrorText, NameForm, useAction } from "./ui";

export function Home() {
  const [message] = useState(takeFlash);
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState("");
  const { error, busy, run } = useAction();

  const create = (name: string) =>
    run(async () => {
      store.set("name", name);
      const socket = connect();
      const ack = await ask<Seat>(socket, "create", { name });
      if (ack.ok) {
        store.set(`seat:${ack.code}`, ack.token);
        go(`/r/${ack.code}`);
      }
      socket.disconnect();
      return ack;
    });

  return (
    <main className="page home">
      <header>
        <h1 className="wordmark">Outlier</h1>
        <div className="hero-line" aria-hidden>{Array.from({ length: 9 }, (_, i) => <i key={i} />)}</div>
        <p className="lede">Everyone gets the same question, except one of you. Nobody knows who.</p>
      </header>
      {message && <p className="notice" role="status">{message}</p>}
      {creating ? (
        <section className="stack">
          <NameForm action="Create room" initial={store.get("name") ?? ""} busy={busy} error={error} onSubmit={create} />
          <button className="btn quiet" onClick={() => setCreating(false)}>Back</button>
        </section>
      ) : (
        <section className="stack">
          <form className="join" onSubmit={(e) => { e.preventDefault(); if (code.length === 4) go(`/r/${code}`); }}>
            <input className="field code-field" aria-label="Room code" placeholder="Code" value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4))}
              autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="go" />
            <button className="btn primary" disabled={code.length !== 4}>Join</button>
          </form>
          <button className="btn" onClick={() => setCreating(true)}>Create a room</button>
          <ErrorText>{error}</ErrorText>
        </section>
      )}
      <details className="rules">
        <summary>How to play</summary>
        <ol>
          <li>Everyone answers a question in private. One player, the Outlier, got a slightly different one and isn't told.</li>
          <li>All the answers appear with the question most people had. Talk about whose answer doesn't fit.</li>
          <li>Vote. You get 2 points for spotting the Outlier. The Outlier gets 3 for not being voted out, and a tie counts as voted out.</li>
        </ol>
        <p>You need 3 to 10 players, each on their own phone.</p>
      </details>
    </main>
  );
}
