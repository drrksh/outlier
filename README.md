# Outlier

A party game for 3 to 10 friends, each on their own phone. Everyone answers the same question, except one player who got a slightly different one and isn't told. Read the answers, talk it over, and vote for whoever doesn't fit.

## Run it on your computer

You need [Node.js](https://nodejs.org) 20 or newer. The zip includes a ready-built copy, so there is nothing to install:

```
cd outlier
node dist/server.cjs
```

It prints two addresses. Open the localhost one yourself. Friends on the same Wi-Fi scan the QR code in the lobby, or open the other address.

If their phones can't connect, your computer's firewall is probably blocking Node, so allow it on private networks. Some college Wi-Fi stops devices from reaching each other. A phone hotspot gets around that.

If port 3000 is busy, pick another one:

```
PORT=4000 node dist/server.cjs                  # Mac or Linux
$env:PORT=4000; node dist/server.cjs            # Windows PowerShell
```

## Play with friends in other cities

Your computer needs a public address while you play. Cloudflare's free tunnel gives you one without an account. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), leave the game running, and open a second terminal:

```
cloudflared tunnel --url http://localhost:3000
```

Open the `https://....trycloudflare.com` address it prints and create the room from there, so the QR code and link use it too. In the lobby choose "Different places" to get chat and reactions. The address stops working when you close the tunnel.

## Rules the app applies

- 2 points for each player who votes for the Outlier. 3 points for the Outlier if they don't get the most votes. A tie for most votes counts as caught.
- You can't vote for yourself.
- If the Outlier never answers, or fewer than 3 answers come in, the round restarts with a new question. The app doesn't say which it was.
- Late joiners watch until the next round.
- A refresh or lost signal keeps your seat and score. The round waits 20 seconds for someone who drops.
- If the host is gone for 30 seconds, someone else becomes host. In the lobby it's 2 minutes, because phones cut the connection while you're in another app sharing the link.
- A room closes after 30 quiet minutes. Rooms live in memory, so restarting the server ends every game.

The big screen is at `/tv/CODE`. It only gets what everyone is allowed to see.

## Change the questions

Edit `data/questions.json`. Each pair has an `a` and a `b`, and either one can end up as the common question. `type` is `text`, `number` or `player` (pick someone in the room). Good pairs have answers that could pass for each other. Then rebuild:

```
npm install
npm run build
```

## Where things are

| Path | What it does |
| --- | --- |
| `src/server/room.ts` | All the game rules. `view()` decides what each player may see |
| `src/server/server.ts` | Connections, room codes, rate limits |
| `src/client/` | The phone screens and the big screen |
| `src/shared/types.ts` | Shapes shared by both sides |
| `test/room.test.ts` | Rule tests |
| `test/simulate.ts` | Full games with simulated players, checking every message for leaks |

```
npm test                 # rules
npm run simulate         # 4 and 10 player games, drops, host leaving, 12 rooms at once
npm run dev              # restarts the server when server code changes
```

## Docker

```
docker build -t outlier .
docker run --rm -p 3000:3000 outlier
```

The build runs the tests first and stops if one fails.

## On the same VM as VANTA

VANTA's Caddy already holds ports 80 and 443, so this adds Outlier to it:

    sudo bash setup-beside-vanta.sh

Run it again after `git pull`, and after every VANTA rebuild.

## Azure, if you want it later

Nothing here touches Azure until you run `deploy.sh` and type yes.

1. Put the image somewhere public. Docker Hub is free:

   ```
   docker build --platform linux/amd64 -t docker.io/YOURNAME/outlier:1 .
   docker push docker.io/YOURNAME/outlier:1
   ```

   Anyone who finds the image can read the questions in it.

2. Run `az login`, then look before you create anything:

   ```
   CHECK=1 ./deploy.sh
   ```

   This shows the regions your student subscription allows and the expected cost.

3. Deploy:

   ```
   IMAGE=docker.io/YOURNAME/outlier:1 ./deploy.sh
   ```

For an update, push `outlier:2` and run step 3 with the new tag. That ends any game in progress. `./teardown.sh` deletes everything the script made, after you type the group name.

Expected cost is $0 a month. The free allowance covers about 200 hours of play, shared with any other container apps you have. After that it's about $0.03 an hour, or about $14 a month if it never slept. It uses no Azure registry and keeps no logs, because both can cost money.

The app sleeps when nobody is playing, so the first visit can take about half a minute. During a game each phone sends a small request every 10 seconds, which should stop Azure from putting it to sleep. Check that on your first deploy: leave a game open for 10 minutes and see that it's still there.

On Windows, run the two scripts in Git Bash, WSL or shell.azure.com.
