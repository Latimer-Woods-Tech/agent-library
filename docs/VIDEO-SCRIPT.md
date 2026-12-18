# IJUSTUS: demo video script (under 2:00). Early draft, locked 2026-12-18

Rules this follows:
- The video is under 2 minutes.
- The narration is the founder's own voice, not AI. The Overview says the video "must include the Entrant explaining the Project (not AI generated)".
- It shows a browser and uses no third-party marks or music.

The founder records about 95 seconds of voiceover over a separate screen capture of the deployed sites. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it.

Dates: script final Jan 3, recording Jan 4–5, last deploy Jan 8.

Before recording:
- Use two fresh Chrome profiles, side by side: the "shelter coordinator" on the left and the "driver" on the right. This shows the sites are separate origins, not one app.
- The BYOK key is saved beforehand and never appears on screen.
- Window at 1280x800, zoom 110%, popups allowed for the donor origins.
- Keep a clock visible in the corner, so safe-until times read clearly.

Beats marked [stage N] depend on work not built yet. If a stage is cut, use the fallback line and skip that beat.

| Time | Screen | Voiceover (founder, about 150 words/min) |
|---|---|---|
| 0:00–0:10 | ijustus.com: four organizations, four sites, and no box in the middle. | "A kitchen has forty portions it can't sell. A shelter across town needs dinner. Most apps put a dispatcher in the middle. This one doesn't. It's just us." |
| 0:10–0:28 | Shelter page. Type: "60 beds tonight, no oven, two vegetarians, van free until 8." Consent cards for the kitchen and the bakery (origins shown). The agent picks hot-held roast vegetables and bread, says why it turned down the salad, and reads the plan back. | "Every organization has its own agent, working only for it. Mine asks both donors, matches what we actually need, and tells me what it turned down and why." |
| 0:28–0:44 | "We can't pick up until 7, and we only need 20." The kitchen offers a later slot and half the lot. The kitchen's own window opens; confirm. | "Agents bargain, but code commits. The later slot and the half are real tickets, signed by the kitchen. The agent can't sign anything else." |
| 0:44–0:54 | Ask for the raw oysters, then for a longer safe time. Both are refused, with the reason. | "It can't talk its way past the rules. No signature exists for a longer safe time." |
| 0:54–1:08 | The fridge leaves a standing request at the bakery. On the bakery's page, the card shows the lots that fit. Click "Offer". | "Receivers leave standing requests. The donor decides who gets the food. Nobody else does." |
| 1:08–1:26 [stage 2–4] | The driver's phone (right) accepts the run. At the kitchen door: a one-time code, which the phone signs. Collected. Then paste a downloaded ticket: refused. Show the same ticket again: already collected. | "The door is the server. Only the driver who accepted the run can collect, once. A copied ticket gets nothing." |
| 1:26–1:40 [stage 4–5] | In transit: the shelter is full, so the driver reroutes to the fridge, which checks the whole chain and countersigns. Turn the kitchen's site off: it still verifies. | "Plans break. The driver reroutes, and the fridge checks every link itself. Turn the kitchen's site off, and the record still holds." |
| 1:40–1:55 | Title card: "IJUSTUS. Independent Journeys, Unbroken Signatures, Trusted Until Served. No dispatcher. It's just us." plus the URL. | "Signed handoffs between agents that don't work for each other. Open source, on the open agentic web." |

The voiceover runs to about 1:35, which leaves room for slower lines.

Fallbacks if a stage is cut:
- **No stage 2–4.** At 1:08, paste the ticket into "Driver at the door": verified. Edit one character: bad signature. Line: "The ticket names no one. Change one character, and it fails." (Stage 2–4 is built; this is only for a cut.)
- **No stage 5.** Drop "Turn the kitchen's site off…" and hold the reroute for longer.

The Devpost text must also say:
- These are demo sites for fictional organizations. No real food, restaurant or shelter is involved. Safe-until and temperature rules are the demo's own rule, not food-safety advice.
- In the one-browser demo, each site still runs on its own origin. Across devices, the signed record can travel by any channel.
- A ticket a receiver claims for itself isn't exclusive without a server. An offer from the donor's own page is exclusive at the door [stage 2–4]. See docs/FOOD-RESCUE.md.
- The judge brings their own model key (BYOK). Nothing is charged.
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
