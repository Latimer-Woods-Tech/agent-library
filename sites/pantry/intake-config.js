// The Larkmoor Community Fridge's own settings: who it takes food from and its intake rules.
// A fictional community fridge in the food-rescue demo. Every receiving site runs the same intake.js,
// script.js and site-actions.js; only this file, its page and its agent's words differ.
//
// The donor origins are placeholders until deploy: scripts/build-deployment.mjs swaps them
// for the real hosts.
export const CONFIG = {
  name: "Larkmoor Community Fridge",
  // Where expected deliveries live in this browser.
  storage_key: "rescue-pantry-intake:v1",
  kitchens: [
    { id: "kitchen", label: "Juniper Row Kitchen", about: "A restaurant that releases tonight's surplus lots.", site: "https://kitchen.agentlibrary.example/", origin: "https://kitchen.agentlibrary.example", network: "https://kitchen.agentlibrary.example/kitchen_rescue" },
    { id: "bakery", label: "Calder Street Bakery", about: "A bakery café that releases soup, sandwiches and bread at closing.", site: "https://bakery.agentlibrary.example/", origin: "https://bakery.agentlibrary.example", network: "https://bakery.agentlibrary.example/bakery_rescue" },
  ],
  rules: {
    // A lot must have long enough before its end time (the demo's own rule) to serve after it arrives.
    min_minutes_left: 60,
    // Two fridge doors, one lot each.
    max_expected: 2,
    note: "The fridge expects a lot only when its ticket verifies, at the check the lot has at least 60 minutes left before its end time (people take it through the evening), and a shelf is free.",
  },
  // What the fridge can use tonight, published so a donor's agent can match against it.
  // Facts about the building, never about residents.
  needs: {
    portions_tonight: 25,
    equipment: "Two fridges on the street. No hot holding and no oven.",
    takes: ["cold", "shelf-stable"],
    serving: "Open around the clock; people help themselves.",
  },
};
