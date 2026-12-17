// The Reference shelf's catalog: small, open, public-domain fact tables, written for this
// demo. A second shelf, so the desk compares two lenders, and the one whose rules refuse
// some loans ("reference only").
export const CATALOG = {
  shelf: "Reference shelf",
  reference_notice: "Demo shelf with small public-domain fact tables written for the Agent Library demo. A loan opens an item's table; nothing is charged.",
  source: {
    url: null,
    fetched_at: null,
    item_count: 5,
    note: "Written for this demo from public-domain facts. Check any fact against a primary source before relying on it.",
  },
  items: {
    "metric-prefixes": {
      title: "Metric prefixes",
      summary: "The SI prefixes from pico to tera, with symbol and power of ten. A small lookup table for unit conversions.",
      tags: ["units", "si", "conversion", "reference-data"],
      reference_only: false,
      preview: {
        what_you_get: "The whole table.",
        columns: ["prefix", "symbol", "power_of_ten"],
        rows: [
          ["tera", "T", 12], ["giga", "G", 9], ["mega", "M", 6], ["kilo", "k", 3],
          ["centi", "c", -2], ["milli", "m", -3], ["micro", "µ", -6], ["nano", "n", -9], ["pico", "p", -12],
        ],
      },
    },
    "planets": {
      title: "Planets of the Solar System",
      summary: "The eight planets in order from the Sun, with their type and whether they have rings. A tiny teaching table.",
      tags: ["astronomy", "solar-system", "reference-data"],
      reference_only: false,
      preview: {
        what_you_get: "The whole table.",
        columns: ["order_from_sun", "planet", "type", "has_rings"],
        rows: [
          [1, "Mercury", "terrestrial", false], [2, "Venus", "terrestrial", false],
          [3, "Earth", "terrestrial", false], [4, "Mars", "terrestrial", false],
          [5, "Jupiter", "gas giant", true], [6, "Saturn", "gas giant", true],
          [7, "Uranus", "ice giant", true], [8, "Neptune", "ice giant", true],
        ],
      },
    },
    "first-ten-elements": {
      title: "First ten chemical elements",
      summary: "Hydrogen to neon, with atomic number and symbol.",
      tags: ["chemistry", "periodic-table", "reference-data"],
      reference_only: false,
      preview: {
        what_you_get: "The whole table.",
        columns: ["atomic_number", "element", "symbol"],
        rows: [
          [1, "Hydrogen", "H"], [2, "Helium", "He"], [3, "Lithium", "Li"], [4, "Beryllium", "Be"],
          [5, "Boron", "B"], [6, "Carbon", "C"], [7, "Nitrogen", "N"], [8, "Oxygen", "O"],
          [9, "Fluorine", "F"], [10, "Neon", "Ne"],
        ],
      },
    },
    "days-of-week-iso": {
      title: "ISO 8601 weekday numbers",
      summary: "Monday to Sunday with the ISO 8601 weekday number (Monday is 1).",
      tags: ["dates", "iso-8601", "reference-data"],
      reference_only: false,
      preview: {
        what_you_get: "The whole table.",
        columns: ["iso_weekday", "day"],
        rows: [[1, "Monday"], [2, "Tuesday"], [3, "Wednesday"], [4, "Thursday"], [5, "Friday"], [6, "Saturday"], [7, "Sunday"]],
      },
    },
    "us-constitution-preamble": {
      title: "Preamble to the U.S. Constitution",
      summary: "The 52-word preamble, a public-domain text. Kept in the reading room.",
      tags: ["civics", "public-domain-text"],
      reference_only: true,
      reference_reason: "this shelf keeps it in the reading room. Read it on the shelf's own page; it is never lent.",
      preview: {
        what_you_get: "The text.",
        text: "We the People of the United States, in Order to form a more perfect Union, establish Justice, insure domestic Tranquility, provide for the common defence, promote the general Welfare, and secure the Blessings of Liberty to ourselves and our Posterity, do ordain and establish this Constitution for the United States of America.",
      },
    },
  },
};
