# Limits: what this does not show

Plain statements of what is real, what is simulated, and what is not tested yet.

## What is real
- **Clinics.** Every clinic is a real one from the CMS Dialysis Facility Listing (released 2026-10-22): its name, address, ZIP, owner, number of stations and late shift flag. 6,932 in-center hemodialysis clinics are kept.
- **Places.** Each scenario uses the counties a real disaster hit (Hurricane Harvey, Helene, Maria, the 2021 Texas freeze and others; see `scenarios/spec.json` for each one's source link).
- **Call protocol.** The server speaks Twilio ConversationRelay's documented WebSocket messages. A test drives it over a real socket the way Twilio does.

## What is simulated
These are assumptions. Each is a number in `scenarios/spec.json` or `src/sim/`, so anyone can change it and rerun.

| Assumption | Value used | Where |
|---|---|---|
| Which clinics close | drawn at random per clinic in the hit counties, with a chance per county (`pClose`) | `scenarios/spec.json` |
| Patients per station | 4 (also run at 3 and 5) | `patientsPerStation` |
| Spare chairs a clinic offers | its unused stations times a factor from 0.4 to 1.0; some add a 9 p.m. shift | `src/sim/scenario.ts` |
| Patients who left home | 10% to 30% | `evacuatedFrac` |
| How patients travel | 45% own car, 25% family, 20% van service, 10% none | `rideMix` |
| How far each can go | car 80 km, family 60 km, van 25 km, none 8 km of road | `src/sim/geo.ts` |
| Road distance | straight line times 1.3 | `src/sim/geo.ts` |
| Chance a patient answers one call | 0.4 to 0.8 (lower in some scenarios) | `answerProb` |
| Staff calls per hour | 15 (also run at 10 and 20), 3 staff | `scripts/run-eval.ts` |
| Agent calling | 1 new call per second, 30 at once | `src/sim/simulate.ts` |
| Unreached patients who find care alone | half go to the nearest open clinic on their usual day | `selfDirectProb` |

The simulation does not model: clinics that run out of supplies or staff mid-week, power coming back, patients who move twice, roads that are closed, or a van service's real routes (rides are a count per day). No ride company is connected, so when the agent says a ride is booked, it has only counted a seat.

## What is not tested yet
- **No real patients or clinics were called.** Every patient is made up, and so is every phone answer in the test. No health data is used anywhere.
- **Live Twilio calls** are built (TwiML, ConversationRelay socket, outbound calls with answering machine detection, status callbacks, transfer to a person), but the first live call on a real Twilio account has not been made yet. Real calls start one at a time from the board; the 30 at once is in the test and the drill.
- **Speech understanding** is English only and rule based (with keypad fallback and a read back before anything is stored). Spanish and other languages are not built.
- **The chair ledger trusts the clinic's word.** If a clinic says 6 chairs and can only run 4, the ledger cannot know.

## What it is not
- It is not medical advice and not a medical device. On a danger word (chest pain, trouble breathing, confusion, fainting, racing heart, severe weakness) it stops and tells the caller to call 911.
- It does not replace the ESRD Network or KCER. It does the phone work their staff do by hand, and hands every hard case to a person.
- A real deployment would need a privacy review, an agreement with the Network and clinics, and patient rosters from the closed clinics. The demo uses none of these.
