# Bingo Night — 3D physics bingo cage

A bingo caller for playing with friends. A real (Rapier physics) wire cage tumbles the balls,
stops door-down, the door opens and whichever ball falls through rolls down the chute — then
gets a cinematic reveal (camera push-in, drumroll, spin, crash + sting, confetti, spoken call).

```
npm install
npm run dev      # dev server + room server, also reachable on your local network
npm test         # end-to-end test of the room server
npm run build && npm start   # production: one Node server on $PORT (default 8787)
```

## Playing online (rooms)

1. Enter your name → **Create a room**. You're the host. Share the 4-letter code or **Copy invite link**.
2. Everyone chooses their card: tap numbers to pick them, **Fill the rest** at random, or **Random card**.
   Cards lock when the first ball is drawn; anyone without a card is dealt a random one.
3. The host draws (or turns on auto-call). Every screen shows the same cage, the same ball and the
   same reveal. The **server** picks each ball at random; each screen's cage then delivers that ball.
4. Players dab their own numbers. Nothing is marked for them. Press **BINGO!** and the server checks
   it against the pattern the host chose. Only numbers that are both called *and* dabbed count. A win
   sets off the celebration on every screen, and a false call gets a "wah-wah".
5. The host can switch the pattern (e.g. Line → Full house) and keep going, or start a **New game**.

Refreshing or briefly losing connection keeps your seat, card and dabs. Rooms live in the server's
memory, so restarting the server ends them.

**Hosting for friends elsewhere:** run `npm run build && npm start` on any Node host (Render, Railway,
Fly.io, a VPS). It needs WebSockets and a single long-running process, not serverless functions.
Friends on the same Wi-Fi can use `npm run dev` with the "Network" address it prints.

## Caller voices (optional, about $0.20 each)

Each caller voice is a pack of 182 clips in `public/voices/<pack>/`, generated once with OpenRouter
text-to-speech. Every pack appears in Settings under **Caller voice** (chosen per device), next to
"Browser voice (built in)". Anything missing falls back to the browser's voice.

1. Copy `.env.example` to `.env` and set `OPENROUTER_API_KEY`.
2. `npm run voices -- --dry-run` lists the clips (about 2,100 characters).
3. `npm run voices` writes the pack and adds it to `public/voices/index.json`. Commit both.

To add another voice, set it in `.env` and run `npm run voices` again:

```
TTS_VOICE=daniel      # voice ID for the model (ElevenLabs: george, daniel, charlie, alice, ...)
TTS_LABEL=Daniel      # name shown in Settings (default: the voice, capitalised)
TTS_MODEL=elevenlabs/eleven-v4
TTS_PACK=daniel-v4    # optional folder name, to keep two takes of the same voice
```

**The default voice** is the pack marked `"default": true` in `public/voices/index.json` (George to
start with). Move that line to another pack to change it, or add `TTS_DEFAULT=1` when generating one.
Everyone gets the default unless they pick a voice in Settings, so changing it reaches all of those
players. Someone who picked a specific voice keeps it.

`--force` regenerates an existing pack. Your key is only used by this script, never by the site.

## Deploying on Dokploy

1. Push this folder to a Git repo, then in Dokploy create an **Application** from it.
2. **Build Type: Dockerfile** (path `Dockerfile`, context `.`). No build or start commands are needed.
3. **Domains:** add your domain with **Container Port `8787`** and HTTPS on. WebSockets work through
   Dokploy's Traefik without extra settings.
4. Deploy. Keep it to **one replica**, because rooms live in that one process's memory.

Redeploying restarts the server, which ends any games in progress, so avoid deploying mid-game.

## How to run a game night

1. **Print cards** → pick how many. Cards come from the deck code (top-left), so
   "deck ABCD card #7" is always the same card. Keep them and reuse them every game.
2. **Draw ball** (or Space). Turn on **Auto-call** to draw every N seconds.
3. Someone shouts BINGO → **Check card**, type their card number. A valid card fires the
   fanfare, confetti and banner. 75-ball checks Line / Four corners / Full house; 90-ball checks
   One line / Two lines / Full house.
4. **New game** clears the cage (choose 75 or 90 ball). Keep the deck code so the printed cards
   still work. The game in progress survives a page refresh.

Press **F** for fullscreen. Good for a TV or a screen share.

## Code map

| file | what |
| --- | --- |
| `src/cage.ts` | 12-sided kinematic drum: wall colliders, lifting fins, hopper wedges, hinged door, spin / park / rock motion |
| `src/main.ts` | Draw sequence state machine, reveal timeline, camera, rack of drawn balls, UI wiring |
| `src/online.ts` | Online rooms: lobby, number picker, your card (dabbing), BINGO claims, host controls |
| `src/net.ts`, `src/protocol.ts` | WebSocket client with reconnect, and the message types |
| `server/rooms.ts` | Room server: codes, players, crypto-random draws, card validation, claim checking |
| `server/index.ts` | Production server: serves `dist/` and the WebSocket on one port |
| `src/stage.ts` | Renderer, lighting, stand, chute + tray (static colliders), rack |
| `src/balls.ts` | Ball meshes (canvas textures, hi-res for the close-up) and bodies |
| `src/bingo.ts` | Modes, colours, traditional calls, seeded card generation and checking |
| `src/audio.ts` | All SFX synthesised with WebAudio + speech synthesis for calls |
| `src/confetti.ts` | 2D confetti overlay |
| `scripts/voices.ts` | One-off generator for the caller's voice clips (OpenRouter TTS) |
| `scripts/cage-bench.ts` | Headless benchmark for tuning how the cage tumbles the balls |

### How a ball is picked

**Online**, the server picks the number. As the drum slows, that ball becomes a "ghost" that
slips through the other balls (but not the drum) and works its way to the door, which opens only
for it. Every screen produces the same ball.

**Locally**, it's pure physics:

The draw is decided by the physics: the drum spins about 2.5s, brakes so it stops exactly
door-down, and the door collider is switched off. The first ball whose centre passes through the
opening is the drawn ball, and the door shuts behind it. Balls can occasionally lock into an arch
over the opening, as real ones do. In that case the drum rocks, and after about 1.6s the ball
nearest the opening is allowed to slip past its neighbours, hidden under the pile.
