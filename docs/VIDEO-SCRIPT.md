# IJUSTUS: demo video script (under 2:00). Draft 4, 2026-12-25: ends on the city (founder chose Option A)

Rules this follows:
- The video is under 2 minutes.
- The narration is the founder's own voice, not AI. The Overview says the video "must include the Entrant explaining the Project (not AI generated)".
- It shows a browser and uses no third-party marks or music.

The founder records about 90 seconds of voiceover over a separate screen capture of the deployed sites. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it.

Dates: script final Jan 3, recording Jan 4–5, last deploy Jan 8.

Before recording:
- Use four fresh Chrome profiles: the kitchen tablet, the shelter coordinator, and two driver phones (phone-sized windows on the right). Separate profiles show that these are separate devices and origins, not one app.
- The BYOK key is saved beforehand and never appears on screen.
- Window at 1280x800, zoom 110%, popups allowed for the donor origins.
- Keep a clock visible in the corner, so lot end times read clearly.
- Crop the chat to the transcript and consent cards: the runtime's header badge, agents panel and settings name the model and say "AI"/"LLM"; none of them may be in frame or in focus.
- Name the four Chrome profiles "Kitchen tablet", "Shelter", "Driver 1" and "Driver 2", with default avatars, so no real name or photo shows.
- Hide the address bars (app-mode windows or crop): the room link carries the room's key. Never hover a join link: the status bar shows its seat token.
- Never press "Show this site's recovery code". Keep DevTools and the network panel closed.
- Turn on Do Not Disturb (the driver beat raises a real notification) and hide the taskbar, keeping the clock.
- Use a throwaway room and let it expire.
- Keep the forge panel on its default link (the offer). Don't zoom on lot labels.
- Re-record any take where the assistant says "safe", "allergen-free" or "AI".

Record only what the deployed head really does. Bag codes, counted portions, problem notes and driver alerts are live since 4022c78. The "Try to cheat" panel and tickets fetched by reference are live since a769a4b. Record only after the live room check passes on the deployed head.

City set-up: a fifth window on https://city.ijustus.com/ with the default seed, "Nobody" picked and the clock at 1x.

Room set-up: open a room on the kitchen tablet and open its links on the shelter and driver windows. Turn on "Tell me when a new run opens" on the driver page, and "Write a code on each bag" on the kitchen page.

| Time | Screen | Voiceover (founder, about 150 words/min) |
|---|---|---|
| 0:00–0:10 | ijustus.com: four organizations, four sites, and no box in the middle. | "A kitchen has forty portions it can't sell. A shelter across town needs dinner. Most apps put a dispatcher in the middle. This one doesn't. It's just us." |
| 0:10–0:28 | Shelter page. Type: "40 beds tonight, no oven, two vegetarians, van free until 8." Consent cards for the kitchen and the bakery (origins shown). The agent picks hot-held roast vegetables and bread, says why it turned down the salad, and reads the plan back. | "Every organization has its own agent, working only for it. The shelter's agent asks both donors, matches what it actually needs, and says what it turned down and why." |
| 0:28–0:44 | "We can't pick up until 7, and we only need 20." The kitchen offers a later slot and half the lot. The kitchen's own window opens; confirm. | "Agents bargain, but code commits. The later slot and the half are real tickets, signed by the kitchen. The agent can't sign anything else." |
| 0:44–0:54 | The shelter leaves a standing request. On the kitchen tablet the card shows the lots that fit. Click "Offer". The kitchen says which code to write on the bag. | "Receivers leave standing requests. The donor decides who gets the food. Nobody else does." |
| 0:54–1:08 | The driver phone (right) announces the run without a reload. Take it. A second driver phone tries: "Another phone holds this run." At the kitchen door the tablet shows a one-time code; the phone signs it; the tablet says "Hand over". | "The door is the server. The first phone to take the run holds it. At the kitchen door, that phone signs a one-time code. A copy of the record, without that phone, can't." |
| 1:08–1:20 | Shelter door: type the code off the bag, count 36. "4 fewer than sent." Sign received. Cut to the kitchen: "How runs ended" shows 36 of 40. | "At the shelter, the bag's code must match, and they sign for what they counted. The kitchen sees how every run ended." |
| 1:20–1:30 | city.ijustus.com: press Play, speed 60x. Drivers move, the ledger fills, "Invariants, checked live" stays green. | "That was one run. Here is a whole city of them: kitchens, shelters, drivers and neighbours, each with its own key, checked by the same code." |
| 1:30–1:40 | "Try to cheat": flip one character of the offer's signed fields in a delivered run, and the check says `bad_signature`. Then "Relay down": outboxes fill and runs keep moving. | "Change one letter of a signed record and it's refused. Take the relay away and the doors still check. Every verdict comes from the real check, on the live city." |
| 1:40–1:46 | Scroll to "Open issues". | "And it lists where it can still fail: here on the page, and the rest in the repo." |
| 1:46–1:56 | Title card: "IJUSTUS. Independent Journeys, Unbroken Signatures, Trusted Until Served. No dispatcher. It's just us." plus the URL. | "Signed handoffs between agents that don't work for each other. Open source, on the open agentic web." |

The voiceover is about 220 words, roughly 1:30 at 150 words a minute, which leaves room for pauses on screen. Draft 2's refusal beat (raw oysters, a later end time) is cut: the city's forger shows the same thing. If the cut runs long, shorten the city's Play beat first.

If a city beat fails on camera, re-record it. Never fake it.

The Devpost text must also say:
- These are demo sites for fictional organizations. No real food, restaurant or shelter is involved. End times and temperature rules are the demo's own rule, not food-safety advice.
- In the one-browser demo, each site still runs on its own origin. Across devices, the signed record can travel by any channel.
- A ticket a receiver claims for itself isn't exclusive. An offer from the donor's own page is exclusive at the door. See docs/FOOD-RESCUE.md.
- The room's relay stores and forwards signed records. It decides which phone accepted first and which device holds each site's seat, and signs nothing. It keeps lots, times and device keys, never names, and deletes a room 7 days after its last write (90 days at most). With it down, each page works alone.
- The judge brings their own model key (BYOK). We charge nothing; the visitor's own model provider bills their key as usual.
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
