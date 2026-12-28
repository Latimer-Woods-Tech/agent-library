# IJUSTUS: demo video script (under 2:00). Draft 6, 2026-12-28: punchline cold open and 4-pane grid

Rules this follows:
- The video is under 2 minutes. This cut runs 1:54.
- The narration is the founder's own voice, not AI. The Overview says the video "must include the Entrant explaining the Project (not AI generated)".
- It shows a browser and uses no third-party marks or music.

The founder records the voiceover (238 words, ~145 a minute) over a separate screen capture of the deployed sites. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it, and never stitch a success from separate attempts. Every jump cut carries a small "N s later" tag; never speed footage up without one.

Dates: script final Jan 3, recording Jan 4–5, last deploy Jan 8.

Before recording:
- Record a 1920x1080 canvas. Desktop windows are 1280x900 at 100% zoom (at 1280x800 and 110% the city's map is cut and no feed rows show). Phone windows are 400x860, in app mode.
- Use four fresh Chrome profiles named "Kitchen tablet", "Shelter", "Driver 1" and "Driver 2", with default avatars, so no real name or photo shows. Separate profiles show that these are separate devices and origins, not one app. Allow popups for the donor origins.
- The BYOK key is saved beforehand and never appears on screen. Never expand ⚙ or "Ask with your own model key".
- Crop the chat to the transcript and consent cards. The runtime's header badge, agents panel and settings name the model and its company and say "AI"/"LLM"; none of them may be in frame or in focus.
- Hide the address bars (app-mode windows or crop): the room link carries the room's key. Never hover a join link: the status bar shows its seat token.
- Never press "Show this site's recovery code". Keep DevTools and the network panel closed. Don't open Proof dialogs that show keys.
- Turn on Do Not Disturb (the driver beat raises a real notification) and hide the taskbar, keeping a clock visible.
- Use a throwaway room and let it expire. Open it 2 minutes before rolling and make one throwaway write, so the relay is warm (cold, its first answer takes about 4.6 s).
- On the city, don't press "Watch the city run" (it scrolls the map off the screen), and don't film the Sybil card's credit amounts.
- Don't zoom on lot labels.
- Re-record any take where the assistant says "safe", "allergen-free" or "AI", or treats credits as money.

Record only what the deployed head really does. Bag codes, counted portions, problem notes and driver alerts are live since 4022c78. The "Try to cheat" panel and tickets fetched by reference are live since a769a4b. Record only after the live room check passes on the deployed head.

City set-up: https://city.ijustus.com/ with the default seed and "Nobody" picked. The clock starts by itself at 60x. The first delivery lands about 22 s after load, so start a city take at least 25 s after loading.

Room set-up: open a room on the kitchen tablet and open its links on the shelter and driver windows. Turn on "Tell me when a new run opens" on the driver page, and "Write a code on each bag" on the kitchen page. Frame each page below its room bar.

| # | Time | Screen | Voiceover (founder) |
|---|---|---|---|
| 1 | 0:00–0:10 | Cold open on city.ijustus.com: live map + caption "NO DISPATCHER. 1 BYTE TAMPERED." Cut to a crisp 3-second real-take preview (flash-forward from Beat 10's real take) of "21 -> 20" triggering red "Refused: bad_signature", then snap to the dashed "Dispatcher: Empty, all night." box as a live delivery row lands. Lower third: "Quillbrook: a fictional town". | "Change one byte and the door refuses it. A kitchen has forty portions; a shelter needs dinner. Most apps put a dispatcher in the middle." |
| 2 | 0:10–0:13 | Hold on the empty Dispatcher box as the live delivery row settles. | "This one doesn't. It's just us." |
| 3 | 0:13–0:18 | Crisp 4-pane grid (Kitchen \| Shelter \| Phone 1 \| Phone 2) from the four separate Chrome profiles so separate origins read visually at a glance. On screen: "7 sites. No shared server." | "Every kitchen and shelter has its own site and agent; the driver's phone has no agent and signs its own steps." |
| 4 | 0:18–0:34 | Shelter, cropped to the transcript. Type: "40 beds tonight, no oven, two vegetarians, van free until 8." Cut to the consent cards (kitchen and bakery origins shown). Cut to the plan read back: hot-held roast vegetables and bread, and why it turned down the salad. | "The shelter's agent works only for the shelter. It asks both donors, matches what it actually needs, and says what it turned down and why." |
| 5 | 0:34–0:47 | "We can't pick up until 7, and we only need 20." The kitchen's own window opens; confirm. Callout on the ticket: "Signed by: Juniper Row Kitchen". | "Agents bargain, but code commits. The later slot and the half lot are real tickets, signed by the kitchen. The agent can't sign anything else." |
| 6 | 0:47–0:55 | Shelter: "Leave the request". Cut to the kitchen tablet's "Standing requests"; click "Offer"; hold on the bag code line. | "Shelters leave standing requests. The kitchen decides who gets the food. Nobody else does." |
| 7 | 0:55–1:08 | Driver 1 (right) announces the run without a reload; "Accept this run". Driver 2 tries: "Another phone holds this run." Kitchen: "Show a pickup code"; Driver 1 signs it; the tablet says hand over. Labels "Phone 1 / Phone 2" in the edit. | "The first phone to take the run holds it. At the kitchen door, that phone signs a one-time code. A copied record alone can't." |
| 8 | 1:08–1:16 | Shelter door: type the code off the bag, count 36, sign received. Cut to the kitchen's "How runs ended": 36 of 40. | "At the shelter, the bag's code must match, and they sign for what they counted. The kitchen sees how it ended." |
| 9 | 1:16–1:25 | city.ijustus.com, loaded at least 25 s before. No clicks; map and feed at 60x. On screen: "Live, in your browser. No key needed." | "That was one run. Here is a whole town of them. Every kitchen, shelter, driver and neighbour has its own key, and the same code checks every step." |
| 10 | 1:25–1:41 | "Try to cheat". Run: the newest delivered (picked for you). Link: "1: offered" (the default). "Change one character". In the edit, zoom 200% on the red result: "21 to 20" and "Refused: bad_signature". Hold 3 s. Caption: "One character changed. Refused." | "Now I'll try to cheat. I change one number in a signed offer, twenty-one to twenty. Refused: the signature doesn't match. The untouched record still checks." |
| 11 | 1:41–1:47 | "Unplug it". Cut (tag "15 s later") to "With the relay off: ok 8 of 8 invariants hold". | "Unplug the relay, and the doors still check every record." |
| 12 | 1:47–1:54 | Title card (made in the edit): "IJUSTUS / Food rescue with no dispatcher. / ijustus.com", small under it: "Independent Journeys, Unbroken Signatures, Trusted Until Served". No names. | "Signed handoffs between agents that don't work for each other. It's just us." |

If beats 4–8 run long, trim beat 3 first, then the kitchen cut in beat 8. Draft 4's "Open issues" beat is cut: it sits deep in "For engineers", and the forge makes the same point. The open issues are named in the Devpost text instead.

**Keyless fallback** (if any room beat fails on the day and is still down after 15 minutes): replace beats 4–8 with the city's "Ask the city desk" recorded run. Its own text says it is replayed, not live, and the narration must say so too: "This is a recorded session from the town's own desk." Crop out the model name and the key panel.

**Order to record**
1. The city first: no key, the same seed gives the same town, the least risk. Bank beats 1, 2, 9, 10 and 11, plus the fallback. For beat 10, reload, wait 25 s, then press "Try to cheat". Take it three times; pull the 3-second cold-open preview in beat 1 from this real take.
2. The room story, beats 4–8, in one session and in order: each beat's state feeds the next. Model replies take about 12 s; jump-cut them with tags. Pull the 4-pane grid (`Kitchen | Shelter | Phone 1 | Phone 2`) for beat 3 from these four profile captures.
3. Title card and thumbnail, in the edit.

**Thumbnail:** high-contrast dark macro crop of the forge result (the highlighted "20" and the red "Refused: bad_signature") with "CHANGE ONE LETTER. / REFUSED." YouTube title: "IJUSTUS: food rescue with no dispatcher (Open Agentic Web Challenge)". No "AI" in the title, tags or thumbnail.

If a beat fails on camera, re-record it. Never fake it.

The Devpost text must also say:
- These are demo sites for fictional organizations. No real food, restaurant or shelter is involved. End times and temperature rules are the demo's own rule, not food-safety advice.
- In the one-browser demo, each site still runs on its own origin. Across devices, the signed record can travel by any channel.
- A ticket a receiver claims for itself isn't exclusive. An offer from the donor's own page is exclusive at the door. See docs/FOOD-RESCUE.md.
- The room's relay stores and forwards signed records. It decides which phone accepted first and which device holds each site's seat, and signs nothing. It keeps lots, times and device keys, never names, and deletes a room 7 days after its last write (90 days at most). With it down, each page works alone.
- The judge brings their own model key (BYOK). We charge nothing; the visitor's own model provider bills their key as usual.
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
