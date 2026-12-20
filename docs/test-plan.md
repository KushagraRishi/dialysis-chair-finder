# Test plan: Dialysis Chair Finder (written 2026-12-20, before any matching code or results)

Locked by its SHA-256 hash, recorded in `research/idea-hunt.md` (there is no git repo yet). It moves into the repo as the first commit once he says yes.

## What is claimed
When a disaster closes dialysis clinics, calling every patient and every open clinic, then matching patients to **confirmed** free chairs with fixed rules, gets more patients treated on time than the default ("go to the nearest open clinic" or "your own company's clinic first"). This is an operations result, not a prediction.

## Data
- **Real:** the CMS "Dialysis Facility - Listing by Facility" file, released 2026-10-22: 7,471 clinics with address, ZIP, owner (chain), number of stations and a late shift flag. Saved in `downloads/cms-dialysis/DFC_FACILITY_2026-10.csv`.
- **Real:** which clinics closed and for how long in documented disasters (Helene 2024 in western North Carolina first), from ESRD Network, KCER or news reports. If no closure list can be sourced, the scenario says so and uses a flood or wind footprint drawn on real clinic locations.
- **Simulated (stated plainly):** patients per clinic, about 4 per station (to be sourced from USRDS; labelled as an assumption until then); each patient's schedule (MWF or TTS), last treatment day, home ZIP, car yes or no, phone type, and whether they answer. Extra chairs each open clinic can offer, drawn from its station count and late shift flag.
- **Held out:** scenarios are written and frozen in a file **before** the matching rules are tuned. Tuning uses only scenarios 1 to 5; the reported result uses scenarios 6 to 20, unseen.

## Methods compared
1. **Nearest open clinic** (trivial default): each patient goes to the closest open clinic, ignoring capacity.
2. **Same company first** (what large providers' call centers do): nearest open clinic of the same chain, then any.
3. **Chatbot plan:** the triage order ChatGPT and Gemini gave in `chatbot-test.md` (most overdue first, then landline-only and no car, then stable), applied by hand with nearest-open placement.
4. **Ours:** rules decide: most days since last treatment first, never over a clinic's confirmed extra chairs, a ride needed means a clinic the ride service reaches, no answer twice goes to the emergency contact then the Network list.

## Metrics
- **Main:** share of patients treated within 3 days of their last treatment (at most one missed session).
- Clinics pushed over their confirmed capacity (count).
- Median and 90th percentile travel distance.
- Patients never reached (count), and time until all are reached or escalated.
Report n (patients and scenarios) and a 95% range across scenarios.

## Pass and kill
- **Pass:** ours beats the best baseline by at least 15 percentage points on the main metric, with zero clinics over capacity, on the held-out scenarios.
- **Kill:** if nearest open clinic already treats 95% or more on time in realistic closures (capacity is not the binding limit), the matching core adds little. Then the idea is only "make the calls", and it must be re-scored.

## Leakage check
No held-out scenario, clinic list or patient roster appears in prompts, examples or tuning. The voice agent's call scripts are tested on a separate set of simulated calls, written before the agent is.

## Amendment 1 (2026-12-20, after his yes, before any code or result)
Why: the chatbot plan already says "don't send patients somewhere until that facility has confirmed capacity", so a fair test must separate two effects: **how fast patients and clinics are reached** and **how well chairs are matched**.

- **Time is simulated in minutes.** A patient counts as treated on time only if they are reached, assigned and their slot falls within 3 days of their last treatment.
- **Who makes the calls:**
  - *Staff:* 3 people on phones (the ESRD Network example given to ChatGPT). Calls per staff hour is an assumption until sourced: swept at 10, 15 and 20.
  - *Agent:* outbound calls paced at 1 call per second with at most 30 live at once (inside Twilio's default limits; to be confirmed on his account).
  - Patients and clinics answer with the same chance in both arms (swept), so the agent gets no free advantage.
- **Arms compared:**
  - B1 staff + nearest open clinic (today's default)
  - B2 staff + same company first
  - B3 staff + chatbot plan (most overdue first, landline and no car next, confirmed capacity only, nearest)
  - B4 agent + nearest open clinic (isolates calling speed)
  - Ours: agent + rules
- **Pass (unchanged):** ours beats the best of B1 to B3 by at least 15 percentage points on the main metric, with zero clinics over confirmed capacity, on held-out scenarios.
- **Also reported honestly:** ours against B4. If ours beats B4 by less than 2 points, the matcher adds nothing over plain nearest-open once calls are fast. We say so, and the claim becomes "the calls are the product".
- **Patients per station** (assumption until sourced from USRDS or MedPAC): swept at 3, 4 and 5.
