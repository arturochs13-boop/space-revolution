# Space Revolution

A fast 3D arcade space shooter that runs inside a Reddit post. You fly a ship on a fixed path,
shoot down enemy squadrons, board a capital ship and finish a three-phase boss on foot. Rounds are
short, controls work with mouse, keyboard or touch, and every player sees the same daily map.

**Who it is for:** Reddit communities that want a quick arcade game inside a post. Moderators install
the app once, create a game post, and members play without downloads or accounts.

## How a run works

1. **Pick a sector.** The menu shows seven maps: tutorial, Kepler Belt (asteroids), Neon Prime (city),
   Ice Rings, Lava Falls, Acid Rivers and Oasis.
2. **Fly the rail.** The ship moves forward by itself. You aim with the mouse inside a limited
   crosshair, fire, and avoid hazards such as falling ice, fireballs and acid.
3. **Clear the sector.** Five guardians guard each sector, with short rail sections between them.
4. **Board the capital ship.** On foot, open two security doors by answering Reddit trivia questions,
   then escape to the boss. The boss has three phases: aimed bursts, a radial ring with a gap, a
   rotating laser, and a core that opens for extra damage.
5. **Get a score.** The result screen shows a medal (S/A/B/C), accuracy, kills, best combo and a rank.
   A button lets the player post a trophy comment on the game post.

Extra features:

- **Daily seed.** The map, enemies and layout come from the UTC date, so everyone plays the same run,
  and the record is saved per sector on the device.
- **Hangar.** Players pick a hull, add parts and paint it. The custom ship appears in play and in
  multiplayer.
- **Multiplayer.** Two to four pilots can fly together over a peer link. The host checks every shot
  and hit, and each pilot sees the other ships as built in their hangar.
- **Options.** Quality, bloom, reduced motion and separate music and effects volume.

## Controls

- **Fly:** move the mouse to aim; the ship follows the cursor. `WASD` or arrow keys also work.
- **Fire:** hold the left mouse button. The cannon heats up and overheats if you hold too long.
- **Boost:** `Shift`. **Barrel roll:** `Space` or `Q` (0.5 s of invulnerability).
- **Missiles:** `R` or `F`. **Cockpit view:** `C`. **Pause:** `Esc` or `P`.
- **Touch:** left joystick to steer, drag on the right half to aim, buttons for fire, boost and roll.

## Install and open (moderators)

1. Install the app on your subreddit from the app page.
2. Open the subreddit menu and choose **Create Space Revolution post**. This creates the game post.
3. Share the post link. Members open it and play inside Reddit, on desktop or mobile.

The game also runs as a normal web page: https://air-break.duckdns.org

## Permissions and data

- `reddit` – reads the Reddit user name and the post context. It posts a trophy comment only when the
  player taps the trophy button on the result screen.
- `media` – uploads the trophy image that goes with that comment.
- No HTTP fetch, no external services, no analytics. Progress and settings stay in the browser's
  local storage. The app stores no personal data on the server.

## Build and deploy

The game is written in TypeScript, React 19, Three.js and Vite. The Reddit app uses Devvit 0.15 with a
Hono server.

```bash
npm install

npm run build          # typecheck + web bundle in dist/
npm run dev            # local web dev server on 127.0.0.1:5173

npm run build:devvit   # client and server bundles for Devvit
npm run devvit:dev     # playtest in the test subreddit
npm run devvit:upload  # upload a new version
npx devvit install <subreddit>   # install the latest uploaded version
```

Server routes:

- `GET /api/identity` – Reddit user and post context.
- `POST /api/trophy` – checks the sector, uploads the trophy image and posts the comment.

## Project layout

```
src/
  App.tsx      screens, menu and session flow
  game/        3D engine: flight, levels, bosses, audio, hangar
  net/         multiplayer protocol, session and transport
  server/      Devvit server (Hono) with the API routes
  shared/      hangar and trophy data used by client and server
public/        models, maps, audio, trophies and icons
```

## License

BSD-3-Clause.
