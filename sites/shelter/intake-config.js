// The Harbor Lane Shelter's own settings: who it takes food from and its intake rules.
// A fictional shelter in the food-rescue demo. Every receiving site runs the same intake.js,
// script.js and site-actions.js; only this file, its page and its agent's words differ.
//
// The donor origins are placeholders until deploy: scripts/build-deployment.mjs swaps them
// for the real hosts.
export const CONFIG = {
  name: "Harbor Lane Shelter",
  // Where expected deliveries live in this browser.
  storage_key: "rescue-shelter-intake:v1",
  kitchens: [
    { id: "kitchen", label: "Juniper Row Kitchen", about: "A restaurant that releases tonight's surplus lots.", site: "https://kitchen.agentlibrary.example/", origin: "https://kitchen.agentlibrary.example", network: "https://kitchen.agentlibrary.example/kitchen_rescue" },
    { id: "bakery", label: "Calder Street Bakery", about: "A bakery café that releases soup, sandwiches and bread at closing.", site: "https://bakery.agentlibrary.example/", origin: "https://bakery.agentlibrary.example", network: "https://bakery.agentlibrary.example/bakery_rescue" },
  ],
  rules: {
    // A lot must have long enough before its end time (the demo's own rule) to serve after it arrives.
    min_minutes_left: 30,
    // The walk-in fridge and the hot cabinet hold this many lots at once.
    max_expected: 3,
    note: "The shelter expects a lot only when its ticket verifies, at the check the lot has at least 30 minutes left before its end time, and there is room for it.",
  },
  // What the shelter can use tonight, published so a donor's agent can match against it.
  // Facts about the building, never about residents.
  needs: {
    portions_tonight: 40,
    equipment: "A hot cabinet and a fridge. No oven, so nothing that needs reheating.",
    takes: ["hot", "cold", "shelf-stable"],
    serving: "Dinner is served from 18:30 to 19:30 local time.",
  },
};
