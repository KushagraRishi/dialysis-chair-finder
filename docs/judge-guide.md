# Judge guide: check it in 5 minutes

You need Node.js 20 or newer. No accounts and no keys are needed for steps 1 to 4.

```bash
git clone https://github.com/KushagraRishi/dialysis-chair-finder.git
cd dialysis-chair-finder
npm ci
```

## 1. Run the tests (about 10 seconds)

```bash
npm test
```

What they cover:
- the matcher against brute force on 300 random small problems
- the chair ledger never booking past what a clinic confirmed
- every patient and clinic call script from start to finish, including danger words, keypad only, wrong person and two refusals
- the server acting as Twilio would: TwiML, signature checks, and a full call over a real WebSocket
- a full drill where every clinic and patient is called

## 2. Be the patient (1 minute)

```bash
npm run talk -- patient
```

Type what you would say on the phone. Try `yes`, `no`, `seven zero six zero one`, `my son drives me`, `yes`. Then run it again and answer the safety question with `I have chest pain`.

`npm run talk -- clinic` lets you be the charge nurse at an open clinic.

## 3. Watch a whole disaster (30 seconds)

```bash
npm run drill -- T1
```

This is Hurricane Laura near Lake Charles, with real CMS clinics. The drill robot answers for every clinic and patient through the same messages Twilio sends, and it prints the totals and one full call.

## 4. Check the main result

The result was run on 15 held-out disasters after the code was locked in git, then run again to add a counter; the numbers matched. It is in `results/heldout.txt` (summary) and `results/heldout.json` (per scenario). To rerun it, use `npm run eval`. It took 28 minutes on a laptop.

`npm run check:claims` checks that every number in the README matches those files.

## 5. The live board

```bash
BOARD_TOKEN=pick-a-password npm start
```

Open http://localhost:8080, type the password, and press **Start drill** to watch squares turn orange as patients get chairs.

## 6. Real phone calls (needs a Twilio account)

1. Copy `.env.example` to `.env` and fill in your Twilio Account SID, Auth Token and a Twilio number.
2. Put your own phone in `DEMO_PATIENT_PHONE`.
3. Expose port 8080 over https (for example `ngrok http 8080`) and set `PUBLIC_URL` to that address.
4. In the Twilio Console, turn on the AI features addendum needed for ConversationRelay.
5. Run `npm start`, open the board and press **Call demo patient**. Your phone rings and you are the patient.

Only numbers listed in `.env` can ever be dialed.

## Where things are
| Part | File |
|---|---|
| Matcher (min cost flow over confirmed chairs) | `src/engine/policies.ts`, `src/engine/mincostflow.ts` |
| Chair ledger | `src/engine/ledger.ts` |
| Call simulation and the five methods compared | `src/sim/simulate.ts`, `src/engine/policies.ts` |
| Call scripts | `src/voice/dialogs.ts`, `src/voice/nlu.ts` |
| Twilio server | `src/server/app.ts`, `src/server/relay.ts`, `src/server/main.ts` |
| Test plan, written before the code | `docs/test-plan.md` |
| What is simulated and what is not | `docs/limits.md` |
