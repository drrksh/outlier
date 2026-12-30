import "@fontsource-variable/anybody/standard.css";
import "@fontsource-variable/onest/wght.css";
import "./styles.css";
import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Home } from "./Home";
import { Play } from "./Play";
import { BigScreen } from "./BigScreen";
import { usePath } from "./net";

function App() {
  const path = usePath();
  const [, kind, raw] = path.match(/^\/(r|tv)\/([a-z]{4})\/?$/i) ?? [];
  const code = raw?.toUpperCase();
  if (code && kind?.toLowerCase() === "tv") return <BigScreen key={path} code={code} />;
  if (code) return <Play key={path} code={code} />;
  return <Home />;
}

/** If the page ever breaks, a reload puts the player back in their seat. */
class Safety extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() { return { broken: true }; }
  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="page center">
        <h1 className="title">This page stopped working</h1>
        <p>Reload it to get back into your game. Your seat and score are safe.</p>
        <button className="btn primary" onClick={() => location.reload()}>Reload</button>
      </main>
    );
  }
}

createRoot(document.getElementById("root")!).render(<Safety><App /></Safety>);
