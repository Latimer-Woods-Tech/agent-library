# Agent Library: demo video script (under 2:00)

Rules this follows: the video is under 2 minutes, and the narration is a real person's voice, not AI. The founder records about 90 seconds of voiceover over a separate screen capture of the deployed sites in a clean browser. Show only what the deployed demo really does. If a beat fails on camera, re-record it. Never fake it.

Before recording:
- A fresh Chrome profile with the BYOK key already saved (Otari). The key must never appear on screen.
- Window at 1280x800, zoom 110%, popups allowed for the shelf origins.
- A clock visible in the corner, so the due time reads clearly.

| Time | Screen | Voiceover (founder, about 150 words/min) |
|---|---|---|
| 0:00–0:10 | Desk site. Type: "I need a QR code for a flyer. Can I borrow something?" Send. | "My agent needs a tool for an hour. Not a subscription. Not an account. Just a loan." |
| 0:10–0:25 | Consent card for the Mimir shelf (origin shown). Approve. The shelf's agent answers with QR SVG and its id. | "So it asks a library. Each shelf is its own website with its own agent, and my agent asks me before it talks to one." |
| 0:25–0:45 | The Mimir shelf's own window opens: "Borrow QR SVG?", due time, free, no name or email. Click "Borrow it". | "The shelf lends from its own site, in its own window. I confirm there. No name, no email, no card." |
| 0:45–1:00 | Back on the desk: slip kept, "signature verified", due time and minutes left. | "I get a slip, signed with the shelf's published key. My desk checks the signature itself, in the browser." |
| 1:00–1:15 | Ask: "Borrow Send SMS and text my friend." The shelf refuses: reference only, with its reason. | "Some things don't go out on loan. The shelf says no, by its own rule, and says why." |
| 1:15–1:30 | Shelf page: "Your loans" with the countdown; open the item to show its call card. Optional: a past-due slip refused as "loan ended". | "And when the hour is up, the loan returns itself. Nobody has to remember to give it back." |
| 1:30–1:48 | README "Put your own service on a shelf" and the repo URL. | "Any agent site can put its tools on a shelf: one catalog file, the same lending code. That's sharing on the open agentic web, without lock-in." |
| 1:48–1:58 | Title card: "Agent Library: open source, MIT" plus the desk URL. | "Agent Library. Borrow it, use it, it comes back." |

The voiceover runs to about 1:35, which leaves room for slower lines.

Devpost text must also say:
- These are demo sites. The Mimir items come from a snapshot of Mimir's public catalog. Borrowing one opens its card, not the paid service.
- The loan limit is kept in the visitor's browser, so it is a courtesy, not enforcement (docs/SLIPS.md).
- The judge brings their own key (BYOK through Otari).
- The whole project was built during the submission period. The first commit is dated 2026-12-17.
