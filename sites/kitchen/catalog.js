// The rescue kitchen's catalog: tonight's surplus lots. A fictional restaurant, written for
// this demo. The kitchen runs the same lending code as the library shelves (library.js);
// here a "loan" is a pickup ticket, and its due time is the lot's safe-until time.
//
// Each lot's hold_minutes is how long the food stays safe from the start of the ticket's
// 30-minute window. The kitchen sets it per lot; nobody, including the kitchen's own agent,
// can stretch it, because no signature exists for a later time.
export const CATALOG = {
  shelf: "Juniper Row Kitchen",
  reference_notice: "Demo: Juniper Row Kitchen is a fictional restaurant. Nothing here is real food, and nothing is charged.",
  source: {
    url: null,
    fetched_at: null,
    item_count: 5,
    note: "Fictional lots written for this demo.",
  },
  terms: {
    terms_version: "2026-12-18.2",
    // A claim is a lease: collect by issued_at + 45 minutes (never after safe-until), or the
    // ticket goes back to the kitchen and the lot can be claimed again.
    lease_minutes: 45,
    max_renewals: 0,
    renew_within_minutes: 0,
    no_renewal_reason: "Food safety time can't be extended. A ticket ends at the lot's safe-until time, and no signature exists for a later one.",
    max_loans: 2,
    billing: "None. Surplus is donated; nothing is charged or paid.",
    returns: "Collect the lot by the ticket's pickup-by time (45 minutes after its slot starts), or the ticket goes back to the kitchen. Release it early if no driver can go, so the lot can go to someone else.",
    privacy: "No name, email or account. Tickets are kept only in this browser, on the kitchen's own site.",
    bearer: "Any driver holding the ticket can collect the lot: the ticket, not the person, is what the kitchen checks.",
  },
  words: { loan: "pickup ticket", loans: "pickup tickets", borrow: "Claim", ended: "the lot's safe-until time has passed" },
  items: {
    "roast-veg": {
      title: "Roasted vegetable trays",
      summary: "Six covered pans of roasted root vegetables from dinner prep, about 40 portions. Hot-held.",
      tags: ["hot", "vegetarian", "vegan", "40 portions"],
      hold_minutes: 120,
      reference_only: false,
      preview: {
        portions: 40,
        packed_in: "6 covered hotel pans. Bring the pans back any time.",
        keep: "Hot. Keep covered and deliver straight to the shelter.",
        label: "Contains: none of the major allergens listed on the kitchen label. Made in a kitchen that also handles milk, eggs, wheat, soy, peanuts, tree nuts, fish, shellfish and sesame.",
        pickup: "Kitchen back door on Juniper Row. Ring the bell and show this ticket.",
      },
    },
    "chicken-rice": {
      title: "Chicken and rice",
      summary: "Braised chicken thighs over rice, about 30 portions. Hot-held.",
      tags: ["hot", "meat", "30 portions"],
      hold_minutes: 90,
      reference_only: false,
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
      hold_minutes: 720,
      reference_only: false,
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
      reference_only: true,
      reference_reason: "The kitchen never releases raw shellfish: it can't vouch for how it's kept once it leaves the kitchen.",
      preview: {
        note: "Not released.",
      },
    },
  },
};
