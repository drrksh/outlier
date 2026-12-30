import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { startServer } from "./server";

// Built, this file sits in dist/ next to public/. In development it runs from src/.
const here = path.dirname(path.resolve(process.argv[1] ?? "."));
const publicDir = [path.join(here, "public"), path.resolve("dist/public")].find((d) => existsSync(d));

async function main() {
  if (!publicDir) throw new Error("The web files are missing. Run: npm run build");
  const { port, close } = await startServer(Number(process.env.PORT) || 3000, publicDir);

  console.log(`\nOutlier is running.\n\n  On this computer:      http://localhost:${port}`);
  for (const n of Object.values(networkInterfaces()).flat())
    if (n && n.family === "IPv4" && !n.internal) console.log(`  Phones on your Wi-Fi:  http://${n.address}:${port}`);
  console.log("\nPress Ctrl+C to stop.\n");

  const stop = () => {
    setTimeout(() => process.exit(0), 3000).unref();
    void close().then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((error: NodeJS.ErrnoException) => {
  console.error(
    error.code === "EADDRINUSE"
      ? "That port is busy. Close the other program, or choose another port (the README shows how)."
      : error.message,
  );
  process.exit(1);
});
