// The second rescue donor's catalog: a fictional bakery café, written for this demo. It runs
// the same lending code as the kitchen and the library shelves (library.js); only this file,
// its page and its agent's words differ. A "loan" is a pickup ticket, and its due time is the
// lot's safe-until time.
//
// Each lot's hold_minutes is how long the food stays safe from the start of the ticket's
// 30-minute window. The bakery sets it per lot; nobody, including the bakery's own agent,
// can stretch it, because no signature exists for a later time.
//
// slots_ahead is how many later 30-minute slots the bakery holds a lot for: it keeps the
// lot hot or chilled until the slot, and the safe time counts from the slot's start (the
// demo's rule, not food-safety advice). A lot with part_of is a share of that lot, signed
// on its own, so a receiver that needs less can claim half and leave half for someone else.
//
// contains lists the allergens (and pork) in a lot, in the words requests.js matches on, so
// a receiver's "avoid" is checked by code, not read from the label by an agent.
export const CATALOG = {
  shelf: "Calder Street Bakery",
  reference_notice: "Demo: Calder Street Bakery is a fictional bakery café. Nothing here is real food, and nothing is charged.",
  source: {
    url: null,
    fetched_at: null,
    item_count: 8,
    note: "Fictional lots written for this demo.",
  },
  terms: {
    terms_version: "2026-12-19.2",
    // A claim is a lease: collect by issued_at + 45 minutes (never after safe-until), or the
    // ticket goes back to the bakery and the lot can be claimed again.
    lease_minutes: 45,
    max_renewals: 0,
    renew_within_minutes: 0,
    no_renewal_reason: "Food safety time can't be extended. A ticket ends at the lot's safe-until time, and no signature exists for a later one.",
    max_loans: 3,
    billing: "None. Surplus is donated; nothing is charged or paid.",
    returns: "Collect the lot by the ticket's pickup-by time (45 minutes after its slot starts), or the ticket goes back to the bakery. Release it early if no driver can go, so the lot can go to someone else.",
    privacy: "No name, email or account. Tickets are kept only in this browser, on the bakery's own site.",
    later_slots: "Some lots can be claimed for a later 30-minute slot, up to the number of slots the bakery holds them for. The ticket can be used from its slot's start.",
    shares: "Some lots can also be claimed as a half. A whole lot and a half of it can't be held together.",
    bearer: "Only the phone that accepted the run collects the lot: at the door it signs a one-time code, so a copied ticket or record gets nothing. The bakery checks the phone, never the person.",
    // Allergens this bakery handles anywhere, so any lot may carry traces of them.
    handles: ["wheat", "milk", "eggs", "soy", "sesame", "peanuts", "tree_nuts", "celery", "mustard", "pork"],
  },
  words: { loan: "pickup ticket", loans: "pickup tickets", borrow: "Claim", ended: "the lot's safe-until time has passed" },
  items: {
    "lentil-soup": {
      title: "Lentil and tomato soup",
      summary: "Two insulated urns of today's soup, about 25 portions. Hot-held.",
      tags: ["hot", "vegan", "25 portions"],
      contains: ["celery"],
      hold_minutes: 120,
      reference_only: false,
      slots_ahead: 1,
      preview: {
        portions: 25,
        packed_in: "2 insulated urns with ladles. Bring the urns back any time.",
        keep: "Hot. Keep the lids on and deliver straight to the shelter.",
        label: "Contains: celery. Made in a bakery that also handles wheat, milk, eggs, soy, sesame, peanuts, tree nuts, mustard and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "ham-sandwiches": {
      title: "Ham and cheese sandwiches",
      summary: "18 wrapped sandwiches from the lunch counter. Chilled.",
      tags: ["cold", "contains pork", "18 portions"],
      contains: ["wheat", "milk", "pork"],
      hold_minutes: 120,
      reference_only: false,
      preview: {
        portions: 18,
        packed_in: "1 cooler box, individually wrapped.",
        keep: "Cold. Keep the cooler closed.",
        label: "Contains: wheat, milk, pork. Made in a bakery that also handles eggs, soy, sesame, peanuts, tree nuts, celery and mustard.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "egg-sandwiches": {
      title: "Egg and cress sandwiches",
      summary: "16 wrapped sandwiches from the lunch counter. Chilled.",
      tags: ["cold", "vegetarian", "16 portions"],
      contains: ["eggs", "wheat", "mustard"],
      hold_minutes: 120,
      reference_only: false,
      preview: {
        portions: 16,
        packed_in: "1 cooler box, individually wrapped.",
        keep: "Cold. Keep the cooler closed.",
        label: "Contains: eggs, wheat, mustard. Made in a bakery that also handles milk, soy, sesame, peanuts, tree nuts, celery and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "spinach-quiche": {
      title: "Spinach quiche",
      summary: "Four whole quiches, about 24 slices. Chilled; best reheated in an oven.",
      tags: ["cold", "vegetarian", "needs reheating", "24 portions"],
      contains: ["eggs", "milk", "wheat"],
      hold_minutes: 180,
      reference_only: false,
      preview: {
        portions: 24,
        packed_in: "4 boxed quiches in a cooler.",
        keep: "Cold. Reheat in an oven before serving.",
        label: "Contains: eggs, milk, wheat. Made in a bakery that also handles soy, sesame, peanuts, tree nuts, celery, mustard and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "cream-cakes": {
      title: "Fresh cream cakes",
      summary: "Left over from the counter.",
      tags: ["cold", "dairy"],
      contains: ["milk", "eggs", "wheat"],
      reference_only: true,
      reference_reason: "The bakery never releases fresh cream cakes: they must stay cold, and it can't vouch for how they're kept once they leave.",
      preview: {
        note: "Not released.",
      },
    },
    "bread-rolls": {
      title: "Bread rolls",
      summary: "Sixty white and wholemeal rolls baked this morning. Keeps well.",
      tags: ["shelf-stable", "vegan", "60 rolls"],
      contains: ["wheat"],
      hold_minutes: 720,
      reference_only: false,
      slots_ahead: 4,
      preview: {
        portions: 60,
        packed_in: "3 paper sacks.",
        keep: "Room temperature.",
        label: "Contains: wheat. Made in a bakery that also handles milk, eggs, soy, sesame, peanuts, tree nuts, celery, mustard and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "bread-rolls-half-1": {
      title: "Bread rolls, half 1 of 2",
      summary: "Thirty of the sixty rolls baked this morning. Keeps well.",
      tags: ["shelf-stable", "vegan", "30 rolls"],
      contains: ["wheat"],
      part_of: "bread-rolls",
      hold_minutes: 720,
      reference_only: false,
      slots_ahead: 4,
      preview: {
        portions: 30,
        packed_in: "Half of the rolls, in a paper sack.",
        keep: "Room temperature.",
        label: "Contains: wheat. Made in a bakery that also handles milk, eggs, soy, sesame, peanuts, tree nuts, celery, mustard and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
    "bread-rolls-half-2": {
      title: "Bread rolls, half 2 of 2",
      summary: "Thirty of the sixty rolls baked this morning. Keeps well.",
      tags: ["shelf-stable", "vegan", "30 rolls"],
      contains: ["wheat"],
      part_of: "bread-rolls",
      hold_minutes: 720,
      reference_only: false,
      slots_ahead: 4,
      preview: {
        portions: 30,
        packed_in: "Half of the rolls, in a paper sack.",
        keep: "Room temperature.",
        label: "Contains: wheat. Made in a bakery that also handles milk, eggs, soy, sesame, peanuts, tree nuts, celery, mustard and pork.",
        pickup: "Side door on Calder Street. Knock and show this ticket.",
      },
    },
  },
};

// When each lot turns up, in rounds of the café's afternoon (stock.js). Minutes from the
// round's start, and the chance the lot turns up at all that round. Day-old rolls are there
// from the start; soup and sandwiches are what's left as the café winds down.
export const CATALOG_STOCK = {
  round_minutes: 180,
  lots: {
    "bread-rolls": { from: 0, to: 0, chance: 1 },
    "lentil-soup": { from: 60, to: 150, chance: 0.7 },
    "ham-sandwiches": { from: 90, to: 170, chance: 0.8 },
    "egg-sandwiches": { from: 90, to: 170, chance: 0.6 },
    "spinach-quiche": { from: 30, to: 160, chance: 0.5 },
  },
};
