import assert from "node:assert/strict";
import test from "node:test";
import { chooseBotMove } from "../../src/game/bot.js";

const topCard = { id: "circle-3", shape: "circle", number: 3 };

function view(overrides = {}) {
  return {
    hand: [],
    topCard,
    activeShape: "circle",
    pendingPenalty: null,
    opponentCardCount: 6,
    ...overrides,
  };
}

test("the bot defends a pick penalty when it has a matching card", () => {
  const defender = { id: "square-2", shape: "square", number: 2 };

  assert.deepEqual(
    chooseBotMove(view({
      hand: [defender, { id: "circle-4", shape: "circle", number: 4 }],
      pendingPenalty: { number: 2, amount: 4 },
    })),
    { type: "play", cardId: defender.id },
  );
});

test("the bot takes a pick penalty when it cannot defend", () => {
  assert.deepEqual(
    chooseBotMove(view({
      hand: [{ id: "circle-4", shape: "circle", number: 4 }],
      pendingPenalty: { number: 5, amount: 6 },
    })),
    { type: "take-penalty" },
  );
});

test("the bot favors a special card when the opponent is nearly out", () => {
  const holdOn = { id: "circle-1", shape: "circle", number: 1 };
  const regular = { id: "circle-4", shape: "circle", number: 4 };

  assert.deepEqual(
    chooseBotMove(view({
      hand: [regular, holdOn],
      opponentCardCount: 2,
    })),
    { type: "play", cardId: holdOn.id },
  );
});

test("the bot saves Whot while another card is playable", () => {
  const whot = { id: "whot-1", shape: "whot", number: 20 };
  const regular = { id: "circle-4", shape: "circle", number: 4 };

  assert.deepEqual(
    chooseBotMove(view({ hand: [whot, regular] })),
    { type: "play", cardId: regular.id },
  );
});

test("when stuck, the bot calls the shape it holds most", () => {
  const hand = [
    { id: "whot-1", shape: "whot", number: 20 },
    { id: "star-1", shape: "star", number: 1 },
    { id: "star-3", shape: "star", number: 3 },
    { id: "circle-2", shape: "circle", number: 2 },
  ];

  assert.deepEqual(
    chooseBotMove(view({
      hand,
      topCard: { id: "square-4", shape: "square", number: 4 },
      activeShape: "square",
    })),
    { type: "play", cardId: "whot-1", declaredShape: "star" },
  );
});

test("the bot draws if it has no legal cards", () => {
  assert.deepEqual(
    chooseBotMove(view({
      hand: [{ id: "square-4", shape: "square", number: 4 }],
      topCard,
      activeShape: "circle",
    })),
    { type: "draw" },
  );
});
