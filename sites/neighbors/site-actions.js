// Registers the Juniper Row board's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Every rule stays in board.js and exchange.js (through the page object); this file only
// wraps them. Each action is a typed step the page's own buttons also take, so the assistant
// fills in a form and the person confirms it: it never decides whether a step is allowed.
import { App } from "./script.js";
import { Board } from "./board.js";
import { Exchange } from "./exchange.js";

/**
 * Every value one step field takes in any kind of exchange: the board checks the kind's own.
 */
function stepValues(name) {
  const values = new Set();
  for (const profile of Object.values(Exchange.PROFILES)) {
    for (const rule of Object.values(profile.events)) {
      for (const value of rule.data?.[name]?.one ?? []) {
        values.add(value);
      }
    }
  }
  return [...values];
}

// The runtime's schema check knows no "pattern" (it refuses the whole action set, so the
// assistant never starts), so the schema fixes the length and the handler checks the hex.
const ID = { type: "string", minLength: 64, maxLength: 64, description: "The post's id from website_get_board, copied exactly." };
const POST_ID = /^[0-9a-f]{64}$/;

/**
 * Describes the board's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.boardAction());
    for (const profile of Board.kinds()) {
      actions.register(SiteActions.postAction(profile));
    }
    actions.register(SiteActions.stepAction());
    actions.register(SiteActions.hoursAction());
  }

  static boardAction() {
    return {
      name: "get_board",
      description: "Read the board: every post in this room (or on this phone, with no room), each with its id, summary, state, whether it is open, this phone's role (poster, taker or none), the post's own words (only on the phone that wrote them), shift slots, and moves: the steps this phone may take now, each with its event, any slot, leg or taker_key it is pinned to, and needs (the fields the person still chooses). Changes nothing. Read it before any step.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          mine: { type: "boolean", description: "True for only the posts this phone posted or was picked for." },
        },
      },
      execute: SiteActions.readBoard,
    };
  }

  static async readBoard(args = {}) {
    const views = await App.page.list({ mine: args.mine === true });
    return { ok: true, posts: views };
  }

  /**
   * One post action per kind, so each tool's schema is exactly that kind's fields.
   */
  static postAction(profile) {
    const schema = Board.postSchema(profile);
    return {
      name: `post_${profile}`,
      description: `Post "${Board.WORDS.profiles[profile]}" on the board. Its fields are fixed lists, numbers and yes/no only: there is no field for a name, an address, a time or a price, so leave those out. Put anything else the person wants said in text: the record carries only its hash, and the words go sealed so only the room's members can read them. The browser asks the person to confirm. Returns ok true with the post's id and summary, or ok false with a code (missing_field, bad_field, bad_days, bad_text, contact_in_words) and a reason. Leave phone numbers, emails and street addresses out of text: they go in a private message after the poster picks someone.`,
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: schema.required,
        properties: {
          ...schema.properties,
          text: { type: "string", maxLength: Board.RULES.text_max, description: "The person's own words, kept on this phone. May be empty." },
          open_days: { type: "integer", minimum: Board.RULES.days[0], maximum: Board.RULES.days[1], description: "How many days the post stays open. 7 if not said." },
        },
      },
      execute: (args) => SiteActions.post(profile, args),
    };
  }

  static async post(profile, args) {
    const { text = "", open_days: days = 7, ...fields } = args;
    const posted = await App.page.post(profile, fields, text, days);
    App.refresh?.();
    return posted.ok ? { ok: true, id: posted.id, queued: posted.queued, summary: posted.exchange.summary } : posted;
  }

  static stepAction() {
    return {
      name: "take_step",
      description: "Take one step on a post: one of its moves from website_get_board, by event (offer, accepted, taken, took, released, done, confirmed, handed_over, returned, met, completed, withdrawn, backed_out, rated). Give the slot, leg or taker_key the move is pinned to, and the fields its needs list (minutes, reason, condition, stars). The browser asks the person to confirm, and the board checks the step against the post's rules again before it is signed. Returns ok true with the post as it stands now, or ok false with a code (not_now, pick_slot, pick_neighbour, pick_leg, missing_field, bad_field, busy, no_room, no_exchange) and a reason that says what is possible instead.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "event"],
        properties: {
          id: ID,
          event: { type: "string", enum: ["offer", ...Object.keys(Board.WORDS.events)] },
          slot: { type: "integer", minimum: 1, maximum: 30 },
          leg: { type: "integer", minimum: 0, maximum: 7 },
          taker_key: { type: "string", minLength: 43, maxLength: 43, description: "The offering neighbour's key, from the move, copied exactly." },
          minutes: { type: "integer", minimum: 15, maximum: 720 },
          reason: { type: "string", enum: stepValues("reason") },
          condition: { type: "string", enum: stepValues("condition") },
          stars: { type: "integer", minimum: 1, maximum: 5 },
        },
      },
      execute: SiteActions.step,
    };
  }

  static async step(args) {
    const { id, event, ...data } = args;
    if (!POST_ID.test(id)) {
      return { ok: false, code: "bad_field", reason: "id must be a post's 64-character id from website_get_board, copied exactly." };
    }
    const done = await App.page.act(id, event, data);
    App.refresh?.();
    return done;
  }

  static hoursAction() {
    return {
      name: "get_hours",
      description: "Read this phone's hours: minutes given and got, counted only from exchanges both sides signed. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.hours(),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
export { SiteActions };
