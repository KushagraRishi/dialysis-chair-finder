# Dialysis Chair Finder

**When a storm closes a dialysis clinic, this phone agent calls the open clinics, finds out who has free chairs, and gets each patient one they can reach.**

Built on Twilio Voice and ConversationRelay for the Twilio Voice AI Hackathon 2026 (Track 1).

## The problem

Donna Thomas lives in Austin. In the February 2021 freeze her power went out, and the roads were ice, so she couldn't get to her dialysis center even though it was open. She went five days without dialysis ([KUT](https://www.kut.org/health/2022-11-17/texas-dialysis-patients-hope-new-state-law-keeps-centers-open-during-major-weather-events)).

People on dialysis go about three times a week. When a storm closes their clinic, staff have to phone the patients and the open clinics by hand.

- After Hurricane Sandy, 26.3% of 357 patients surveyed missed at least one session, and 66.1% were treated at a clinic that was not their own ([Murakami 2015](https://pmc.ncbi.nlm.nih.gov/articles/PMC4527030)).
- After Hurricane Katrina, 44% of 386 patients missed at least one session ([Anderson 2009](https://pubmed.ncbi.nlm.nih.gov/19212421/)).
- Patients who got dialysis early, before Sandy hit, had 28% lower odds of dying within 30 days ([Lurie 2015, via ASPR TRACIE](https://asprtracie.hhs.gov/technical-resources/resource/6620/early-dialysis-and-adverse-outcomes-after-hurricane-sandy)).

What patients hear today is "go to the nearest open clinic". Nobody checks if it has room.

## What it does

1. **Calls every open clinic nearby** and asks how many extra patients it can take on each shift, and whether it can add a late shift. It reads the numbers back, and stores them only after the clinic says yes.
2. **Calls the patients of the closed clinics**, landlines too. It asks if they're safe first, then where they are and how they can get to dialysis.
3. **Matches patients to confirmed chairs with fixed rules.** The most overdue go first, no clinic gets more patients than it said yes to, and nobody is sent somewhere they can't reach. Patients who aren't due yet wait a bit, so somebody who is can go first. It counts ride seats too, but no ride company is connected yet.
4. **Tells each patient their clinic and time**, on that call or on a call back.

Anything it can't handle goes to a person. If you say "chest pain", "can't breathe" or another danger word at any point, it stops and tells you to call 911.

A language model never decides who gets a chair. Twilio turns speech into text and text into speech, and the rules in `src/engine` decide.

**Where Claude helps.** Fixed parsers read most answers ("my son drives me", "four, two and six"). When they can't read one, such as "Earl from church picks me up" or "a handful first thing and a bunch late in the day", Claude (`claude-opus-5-5` at low effort, with a JSON schema) turns it into one field: a ride type or a shift count. It never sees the chair ledger, returns nothing when unsure, and a slow or failed reply only makes the agent ask again. Clinic numbers are still read back and stored only after the nurse says yes. It is on when an Anthropic credential is set (`ANTHROPIC_API_KEY`, or `ant auth login` plus `CLAUDE_HELPER=on`) and off with `CLAUDE_HELPER=off`. Code: `src/voice/llm.ts`; tests: `test/llm.test.ts`.

**Twilio parts used:** outbound Voice calls with answering machine detection and status callbacks, TwiML `<Connect><ConversationRelay>`, the ConversationRelay WebSocket (speech, keypad digits and interruptions), `<Dial>` to transfer to a person, and request signature checks on every webhook. **AI model:** Claude, through the Anthropic SDK, for free answers the rules miss.

## Does it work? The held-out test

The test plan was written and committed **before any code** ([docs/test-plan.md](docs/test-plan.md)). Twenty disaster scenarios use real CMS clinics in the counties real disasters hit. Five were used to tune the rules, and the other 15 were held out until the code was locked in git. The held-out run was then repeated once to add a counter, and every number came out the same.

Five ways of running the response were compared on the same scenarios, and every method faced the same answered and unanswered calls:

| Method | Treated on time |
|---|---|
| B1: 3 staff phone patients, nearest open clinic (today's default) | 20.1% |
| B2: 3 staff, same company's clinic first | 19.3% |
| B3: 3 staff, the plan ChatGPT and Gemini gave (most overdue first, confirmed chairs only) | 32.0% |
| B4: this agent's fast calling, nearest open clinic | 36.5% |
| **Ours: this agent's calling plus the matching rules** | **74.7%** |

"On time" means treated within 3 days of the last session. 140748 simulated patients were run across 15 held-out disasters, 5 times each.

- **Ours beat the best staff method by 42.8 points** (95% range 25.7 to 52.2 across scenarios). The bar set in advance was 15 points.
- **The matching rules matter, not just fast calls:** ours beat fast calling alone (B4) by 38.2 points.
- **Bookings over a clinic's confirmed chairs: 0.** Sending people to the nearest open clinic overfilled clinic shifts with booked patients alone 6193 times (staff calling) and 8451 times (fast calling). Ours did it 0 times.
- It held when staff were faster or slower and when clinics had more or fewer patients. See `results/heldout.txt`.

Every number above is checked against the result files by `npm run check:claims`, which runs in CI.

**What is simulated:** patients, how many spare chairs each clinic has, who answers the phone, and which clinics close. The clinics, their sizes and the places are real. See [docs/limits.md](docs/limits.md) for every assumption.

## Run it

You need Node.js 20 or newer.

```bash
git clone https://github.com/KushagraRishi/dialysis-chair-finder.git
cd dialysis-chair-finder
npm ci
npm test
```

Try it with no accounts:

```bash
npm run talk -- patient     # you answer the phone as a patient
npm run talk -- clinic      # you answer as a clinic's charge nurse
npm run drill -- T1         # the whole Hurricane Laura scenario, every call
BOARD_TOKEN=pick-a-password npm start   # live board at http://localhost:8080
```

Rerun the held-out test (about 30 minutes): `npm run eval`. Rebuild the clinic data from the CMS file: `npm run build:data`.

Real phone calls need a Twilio account. The steps are in [docs/judge-guide.md](docs/judge-guide.md). Judges can also dial the demo line: a menu lets you play a patient whose clinic closed (press 1) or a clinic's charge nurse (press 2), and the agent takes it from there (`POST /voice`, on with `DEMO_LINE=on`).

## Where things are

| Part | Files |
|---|---|
| Matcher (min cost flow over confirmed chairs) and the four other methods | `src/engine/` |
| Disaster scenarios and the call simulation | `scenarios/spec.json`, `src/sim/` |
| Call scripts and speech parsing | `src/voice/` |
| Twilio server, live board and drill robot | `src/server/`, `public/board.html` |
| Test plan, judge guide, limits | `docs/` |
| Results | `results/` |

## Data

- CMS Dialysis Facility Listing by Facility, released 2026-10-22 ([data.cms.gov](https://data.cms.gov/provider-data/dataset/23ew-n7w9)): 7471 clinics read, 6932 in-center hemodialysis clinics kept.
- US Census Bureau 2024 ZCTA Gazetteer, for ZIP code locations.

## License

MIT
