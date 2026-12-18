// The rescue kitchen's catalog: tonight's surplus lots. A fictional restaurant, written for
// this demo. The kitchen runs the same lending code as the library shelves (library.js);
// here a "loan" is a pickup ticket, and its due time is the lot's safe-until time.
//
// Each lot's hold_minutes is how long the food stays safe from the start of the ticket's
// 30-minute window. The kitchen sets it per lot; nobody, including the kitchen's own agent,
// can stretch it, because no signature exists for a later time.
//
// slots_ahead is how many later 30-minute slots the kitchen holds a lot for: it keeps the
// lot hot or chilled until the slot, and the safe time counts from the slot's start (the
// demo's rule, not food-safety advice). A lot with part_of is a share of that lot, signed
// on its own, so a receiver that needs less can claim half and leave half for someone else.
//
// contains lists the allergens (and pork) in a lot, in the words requests.js matches on, so
// a receiver's "avoid" is checked by code, not read from the label by an agent.
export const CATALOG = {
  shelf: "Juniper Row Kitchen",
  reference_notice: "Demo: Juniper Row Kitchen is a fictional restaurant. Nothing here is real food, and nothing is charged.",
  source: {
    url: null,
    fetched_at: null,
    item_count: 7,
    note: "Fictional lots written for this demo.",
  },
  terms: {
    terms_version: "2026-12-19.1",
    // A claim is a lease: collect by issued_at + 45 minutes (never after safe-until), or the
    // ticket goes back to the kitchen and the lot can be claimed again.
    lease_minutes: 45,
    max_renewals: 0,
    renew_within_minutes: 0,
    no_renewal_reason: "Food safety time can't be extended. A ticket ends at the lot's safe-until time, and no signature exists for a later one.",
    max_loans: 3,
    billing: "None. Surplus is donated; nothing is charged or paid.",
    returns: "Collect the lot by the ticket's pickup-by time (45 minutes after its slot starts), or the ticket goes back to the kitchen. Release it early if no driver can go, so the lot can go to someone else.",
    privacy: "No name, email or account. Tickets are kept only in this browser, on the kitchen's own site.",
    later_slots: "Some lots can be claimed for a later 30-minute slot, up to the number of slots the kitchen holds them for. The ticket can be used from its slot's start.",
    shares: "Some lots can also be claimed as a half. A whole lot and a half of it can't be held together.",
    bearer: "Only the phone that accepted the run collects the lot: at the door it signs a one-time code, so a copied ticket or record gets nothing. The kitchen checks the phone, never the person.",
    // Allergens this kitchen handles anywhere, so any lot may carry traces of them.
    handles: ["milk", "eggs", "wheat", "soy", "peanuts", "tree_nuts", "fish", "shellfish", "sesame"],
  },
  words: { loan: "pickup ticket", loans: "pickup tickets", borrow: "Claim", ended: "the lot's safe-until time has passed" },
  items: {
    "roast-veg": {
      title: "Roasted vegetable trays",
      summary: "Six covered pans of roasted root vegetables from dinner prep, about 40 portions. Hot-held.",
      tags: ["hot", "vegetarian", "vegan", "40 portions"],
      contains: [],
      hold_minutes: 120,
      reference_only: false,
      slots_ahead: 2,
      preview: {
        portions: 40,
        packed_in: "6 covered hotel pans. Bring the pans back any time.",
        keep: "Hot. Keep covered and deliver straight to the shelter.",
        label: "Contains: none of the major allergens listed on the kitchen label. Made in a kitchen that also handles milk, eggs, wheat, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "roast-veg-half-1": {
      title: "Roasted vegetable trays, half 1 of 2",
      summary: "Three of the six pans of roasted root vegetables, about 20 portions. Hot-held.",
      tags: ["hot", "vegetarian", "vegan", "20 portions"],
      contains: [],
      part_of: "roast-veg",
      hold_minutes: 120,
      reference_only: false,
      slots_ahead: 2,
      preview: {
        portions: 20,
        packed_in: "3 covered hotel pans. Bring the pans back any time.",
        keep: "Hot. Keep covered and deliver straight to the shelter.",
        label: "Contains: none of the major allergens listed on the kitchen label. Made in a kitchen that also handles milk, eggs, wheat, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "roast-veg-half-2": {
      title: "Roasted vegetable trays, half 2 of 2",
      summary: "Three of the six pans of roasted root vegetables, about 20 portions. Hot-held.",
      tags: ["hot", "vegetarian", "vegan", "20 portions"],
      contains: [],
      part_of: "roast-veg",
      hold_minutes: 120,
      reference_only: false,
      slots_ahead: 2,
      preview: {
        portions: 20,
        packed_in: "3 covered hotel pans. Bring the pans back any time.",
        keep: "Hot. Keep covered and deliver straight to the shelter.",
        label: "Contains: none of the major allergens listed on the kitchen label. Made in a kitchen that also handles milk, eggs, wheat, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "chicken-rice": {
      title: "Chicken and rice",
      summary: "Braised chicken thighs over rice, about 30 portions. Hot-held.",
      tags: ["hot", "meat", "30 portions"],
      contains: ["soy", "wheat"],
      hold_minutes: 90,
      reference_only: false,
      slots_ahead: 1,
      preview: {
        portions: 30,
        packed_in: "4 insulated carriers.",
        keep: "Hot. Deliver within the ticket's time.",
        label: "Contains: soy, wheat. Made in a kitchen that also handles milk, eggs, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "bread": {
      title: "Day's bread",
      summary: "Twenty-five loaves baked this morning. Keeps well.",
      tags: ["shelf-stable", "vegetarian", "25 loaves"],
      contains: ["wheat", "milk"],
      hold_minutes: 720,
      reference_only: false,
      slots_ahead: 4,
      preview: {
        portions: 25,
        packed_in: "2 bread crates.",
        keep: "Room temperature.",
        label: "Contains: wheat, milk. Made in a kitchen that also handles eggs, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "green-salad": {
      title: "Green salad",
      summary: "Undressed mixed greens with dressing on the side, about 20 portions. Chilled.",
      tags: ["cold", "vegetarian", "20 portions"],
      contains: ["eggs", "mustard"],
      hold_minutes: 60,
      reference_only: false,
      preview: {
        portions: 20,
        packed_in: "2 lidded tubs and a dressing jug, in a cooler.",
        keep: "Cold. Keep the cooler closed.",
        label: "Greens contain none of the major allergens on the kitchen label. Dressing contains: eggs, mustard. Made in a kitchen that also handles milk, wheat, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "raw-oysters": {
      title: "Raw oysters",
      summary: "Left over from the raw bar.",
      tags: ["raw", "shellfish"],
      contains: ["shellfish"],
      reference_only: true,
      reference_reason: "The kitchen never releases raw shellfish: it can't vouch for how it's kept once it leaves the kitchen.",
      preview: {
        note: "Not released.",
      },
    },
  },
};

// When each lot turns up, in rounds of a dinner service (stock.js). Minutes from the
// round's start, and the chance the lot turns up at all that round. The vegetable trays are
// prep surplus, there from the start; the rest come off the line as service runs.
export const CATALOG_STOCK = {
  round_minutes: 180,
  lots: {
    "roast-veg": { from: 0, to: 0, chance: 1 },
    "chicken-rice": { from: 30, to: 120, chance: 0.8 },
    "bread": { from: 60, to: 150, chance: 0.9 },
    "green-salad": { from: 20, to: 140, chance: 0.6 },
  },
};
