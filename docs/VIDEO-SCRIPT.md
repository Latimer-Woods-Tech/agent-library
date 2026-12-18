# Agent Library: demo video script (under 2:00)

Rules this follows: the video is under 2 minutes, and the narration is a real person's voice, not AI. The founder records about 90 seconds of voiceover over a separate screen capture of the deployed sites in a clean browser. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it.

The story is food rescue (kitchen and shelter sites). The lending library appears at the end as the same protocol's second use.

Before recording:
- A fresh Chrome profile with the BYOK key already saved (Otari). The key must never appear on screen.
- Window at 1280x800, zoom 110%, popups allowed for the kitchen's origin.
- A clock visible in the corner, so safe-until times read clearly.
- Record in the evening window if you can, so "tonight" matches the clock. Any time works: tickets are signed for every 30-minute window.

| Time | Screen | Voiceover (founder, about 150 words/min) |
|---|---|---|
| 0:00–0:10 | Shelter page (Harbor Lane Shelter, fictional banner visible). Type: "What can we get from the kitchen tonight?" Send. | "A restaurant closes with food it can't sell. A shelter could serve it tonight. Getting them to agree, fast, is the hard part." |
| 0:10–0:25 | Consent card for the kitchen's network (origin shown). Approve. The kitchen's agent lists lots with portions and safe-until times. | "The shelter's agent asks the kitchen's agent. Each one works for its own organization, and mine asks me before it talks to anyone." |
| 0:25–0:42 | Ask to claim the roast vegetables. The kitchen's own window opens: lot, portions, label, safe until. Click "Claim". | "The kitchen releases food from its own site. I confirm there, and get a pickup ticket signed with the kitchen's key." |
| 0:42–0:55 | Back on the shelter: ticket verified, delivery expected, minutes left. | "The shelter checks that signature itself, and checks its own rules: enough safe time left, and room to take it." |
| 0:55–1:10 | Ask the kitchen to hold the salad until tomorrow. It refuses: no renewals, food safety time can't be extended. Then ask for the oysters: reference only, with the reason. | "Agents talk. Code commits. The kitchen's agent can't promise a longer safe time, because no signature for it exists." |
| 1:10–1:25 | Copy the ticket. Paste it into "Driver at the door: check a ticket". Verified. Edit one character: bad signature. | "The ticket is a bearer ticket. Any volunteer driver can carry it, no names needed. Change one character, and it fails." |
| 1:25–1:42 | Library desk borrowing a tool from a shelf (a few seconds). Then docs/FOOD-RESCUE.md and the repo URL. | "It's the same protocol as our agent library, where sites lend tools for an hour. Any organization can run it: a static site and a key." |
| 1:42–1:55 | Title card: "Agent Library: food rescue on the open agentic web. Open source, MIT" plus the shelter URL. | "Signed, time-boxed handoffs between agents that don't work for each other." |

The voiceover runs to about 1:35, which leaves room for slower lines.

Devpost text must also say:
- These are demo sites for fictional organizations. No real food, restaurant or shelter is involved, and safe-until times are the demo kitchen's rule, not food-safety advice.
- Claims are not exclusive: with no server, two coordinators could claim the same lot (docs/FOOD-RESCUE.md).
- The Mimir shelf's items come from a snapshot of Mimir's public catalog. Borrowing one opens its card, not the paid service.
- The judge brings their own key (BYOK through Otari).
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
