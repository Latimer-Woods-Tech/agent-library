# IJUSTUS: demo video script (under 2:00). Draft 2, 2026-12-19: driver beats match the built room flow

Rules this follows:
- The video is under 2 minutes.
- The narration is the founder's own voice, not AI. The Overview says the video "must include the Entrant explaining the Project (not AI generated)".
- It shows a browser and uses no third-party marks or music.

The founder records about 95 seconds of voiceover over a separate screen capture of the deployed sites. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it.

Dates: script final Jan 3, recording Jan 4–5, last deploy Jan 8.

Before recording:
- Use four fresh Chrome profiles: the kitchen tablet, the shelter coordinator, and two driver phones (phone-sized windows on the right). Separate profiles show that these are separate devices and origins, not one app.
- The BYOK key is saved beforehand and never appears on screen.
- Window at 1280x800, zoom 110%, popups allowed for the donor origins.
- Keep a clock visible in the corner, so safe-until times read clearly.

Beats marked [after deploy] need 4022c78 live (bag codes, counted portions, problem notes, driver alerts). Everything else is live at fa3ee5e. Record only after the live room check passes on the deployed head.

Room set-up: open a room on the kitchen tablet and open its links on the shelter and driver windows. Turn on "Tell me when a new run opens" on the driver page, and "Write a code on each bag" on the kitchen page.

| Time | Screen | Voiceover (founder, about 150 words/min) |
|---|---|---|
| 0:00–0:10 | ijustus.com: four organizations, four sites, and no box in the middle. | "A kitchen has forty portions it can't sell. A shelter across town needs dinner. Most apps put a dispatcher in the middle. This one doesn't. It's just us." |
| 0:10–0:28 | Shelter page. Type: "60 beds tonight, no oven, two vegetarians, van free until 8." Consent cards for the kitchen and the bakery (origins shown). The agent picks hot-held roast vegetables and bread, says why it turned down the salad, and reads the plan back. | "Every organization has its own agent, working only for it. Mine asks both donors, matches what we actually need, and tells me what it turned down and why." |
| 0:28–0:44 | "We can't pick up until 7, and we only need 20." The kitchen offers a later slot and half the lot. The kitchen's own window opens; confirm. | "Agents bargain, but code commits. The later slot and the half are real tickets, signed by the kitchen. The agent can't sign anything else." |
| 0:44–0:54 | Ask for the raw oysters, then for a longer safe time. Both are refused, with the reason. | "It can't talk its way past the rules. No signature exists for a longer safe time." |
| 0:54–1:06 | The shelter leaves a standing request. On the kitchen tablet the card shows the lots that fit. Click "Offer". The kitchen says which code to write on the bag. [after deploy: bag code] | "Receivers leave standing requests. The donor decides who gets the food. Nobody else does." |
| 1:06–1:22 | The driver phone (right) announces the run without a reload [after deploy]. Take it. A second driver phone tries: "Another phone holds this run." At the kitchen door the tablet shows a one-time code; the phone signs it; the tablet says "Hand over". | "The door is the server. The first phone to take the run holds it. At the kitchen door, that phone signs a one-time code, and a copied record can't." |
| 1:22–1:40 | Shelter door: type the code off the bag, count 36. "4 fewer than sent." Sign received. Then "Found a problem after receiving": spoiled. Cut to the kitchen: "How runs ended" shows 36 of 40, and the problem. [after deploy] | "At the shelter, the bag's code must match, and they sign for what they counted. If it's wrong once opened, they say so, signed. The kitchen sees how every run ended." |
| 1:40–1:55 | Title card: "IJUSTUS. Independent Journeys, Unbroken Signatures, Trusted Until Served. No dispatcher. It's just us." plus the URL. | "Signed handoffs between agents that don't work for each other. Open source, on the open agentic web." |

The voiceover is about 190 words, roughly 1:15 at 150 words a minute, which leaves room for slower lines and pauses on screen.

Fallbacks if 4022c78 isn't live by recording day:
- At 0:54, offer without the bag code.
- At 1:06, tap "Look again" on the driver phone instead of the announcement.
- At 1:22, sign received with the full count, then cut to the kitchen's ended run. Line: "At the shelter, they sign for what arrived, and the kitchen sees how every run ended."

The Devpost text must also say:
- These are demo sites for fictional organizations. No real food, restaurant or shelter is involved. Safe-until and temperature rules are the demo's own rule, not food-safety advice.
- In the one-browser demo, each site still runs on its own origin. Across devices, the signed record can travel by any channel.
- A ticket a receiver claims for itself isn't exclusive. An offer from the donor's own page is exclusive at the door. See docs/FOOD-RESCUE.md.
- The room's relay (relay.altruist.work) stores and forwards signed records and decides only which phone accepted first. It keeps lots, times and device keys, never names, and deletes a room 7 days after its last write (90 days at most). With it down, each page works alone.
- The judge brings their own model key (BYOK). Nothing is charged.
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
