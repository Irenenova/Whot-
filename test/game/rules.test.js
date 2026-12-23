import assert from "node:assert/strict";
import test from "node:test";
import {
  createDeck,
  createGame,
  drawCard,
  getPlayableCards,
  playCard,
  RuleError,
  takePenalty,
} from "../../src/game/rules.js";

const fixedRandom = () => 0.5;

function gameWith({ hands, topCard, activeShape = topCard.shape, drawPile = [] }) {
  return {
    players: [
      { id: "p1", hand: hands[0] },
      { id: "p2", hand: hands[1] },
    ],
    currentPlayerIndex: 0,
    drawPile,
    discardPile: [topCard],
    activeShape,
    pendingPenalty: null,
    winnerId: null,
  };
}

test("the deck contains the specified 54 cards", () => {
  const deck = createDeck();

  assert.equal(deck.length, 54);
  assert.equal(deck.filter((card) => card.number === 20).length, 5);
  assert.equal(deck.filter((card) => card.shape === "circle").length, 12);
  assert.equal(deck.filter((card) => card.shape === "triangle").length, 12);
  assert.equal(deck.filter((card) => card.shape === "cross").length, 9);
  assert.equal(deck.filter((card) => card.shape === "square").length, 9);
  assert.equal(deck.filter((card) => card.shape === "star").length, 7);
});

test("a new game deals six cards each and starts with a non-Whot card", () => {
  const game = createGame(["p1", "p2"], fixedRandom);

  assert.deepEqual(game.players.map((player) => player.hand.length), [6, 6]);
  assert.notEqual(game.discardPile.at(-1).number, 20);
  assert.equal(game.players[game.currentPlayerIndex].id, "p1");
});

test("a player can match the top card by shape or number", () => {
  const top = { id: "circle-3", shape: "circle", number: 3 };
  const byShape = { id: "circle-8", shape: "circle", number: 8 };
  const byNumber = { id: "square-3", shape: "square", number: 3 };
  const noMatch = { id: "star-7", shape: "star", number: 7 };
  const game = gameWith({ hands: [[byShape, byNumber, noMatch], []], topCard: top });

  assert.deepEqual(
    getPlayableCards(game, "p1").map((card) => card.id),
    ["circle-8", "square-3"],
  );
});

test("a Whot card calls a shape and cannot be played during a pick penalty", () => {
  const top = { id: "circle-3", shape: "circle", number: 3 };
  const whot = { id: "whot-1", shape: "whot", number: 20 };
  const game = gameWith({
    hands: [[whot, { id: "square-4", shape: "square", number: 4 }], []],
    topCard: top,
  });

  assert.throws(() => playCard(game, "p1", whot.id), RuleError);
  assert.equal(playCard(game, "p1", whot.id, "star").activeShape, "star");

  game.pendingPenalty = { number: 2, amount: 2 };
  assert.deepEqual(getPlayableCards(game, "p1"), []);
  assert.throws(() => playCard(game, "p1", whot.id, "star"), RuleError);
});

test("pick penalties stack only with the same number and can be taken", () => {
  const two = { id: "circle-2", shape: "circle", number: 2 };
  const defendingTwo = { id: "square-2", shape: "square", number: 2 };
  const game = gameWith({
    hands: [
      [two, { id: "triangle-4", shape: "triangle", number: 4 }],
      [
        defendingTwo,
        { id: "cross-7", shape: "cross", number: 7 },
      ],
    ],
    topCard: { id: "circle-1", shape: "circle", number: 1 },
    drawPile: [
      { id: "market-1", shape: "cross", number: 1 },
      { id: "market-2", shape: "square", number: 3 },
      { id: "market-3", shape: "star", number: 7 },
      { id: "market-4", shape: "triangle", number: 10 },
    ],
  });

  const firstPenalty = playCard(game, "p1", two.id);
  assert.deepEqual(firstPenalty.pendingPenalty, { number: 2, amount: 2 });
  assert.deepEqual(getPlayableCards(firstPenalty, "p2"), [defendingTwo]);

  const stacked = playCard(firstPenalty, "p2", defendingTwo.id);
  assert.deepEqual(stacked.pendingPenalty, { number: 2, amount: 4 });

  const taken = takePenalty(stacked, "p1", fixedRandom);
  assert.equal(taken.players[0].hand.length, 5);
  assert.equal(taken.pendingPenalty, null);
  assert.equal(taken.players[taken.currentPlayerIndex].id, "p2");
});

test("Hold On, Suspension, and General Market give the player another turn", () => {
  for (const number of [1, 8, 14]) {
    const action = { id: `circle-${number}`, shape: "circle", number };
    const other = { id: "square-4", shape: "square", number: 4 };
    const game = gameWith({
      hands: [
        [action, other],
        [{ id: "triangle-6", shape: "triangle", number: 6 }],
      ],
      topCard: { id: "circle-3", shape: "circle", number: 3 },
      drawPile: [{ id: "cross-7", shape: "cross", number: 7 }],
    });

    const next = playCard(game, "p1", action.id);
    assert.equal(next.players[next.currentPlayerIndex].id, "p1");
    if (number === 14) {
      assert.equal(next.players[1].hand.length, 2);
    }
  }
});

test("drawing ends the turn and invalid moves leave the original state unchanged", () => {
  const game = gameWith({
    hands: [[{ id: "circle-1", shape: "circle", number: 1 }], []],
    topCard: { id: "star-3", shape: "star", number: 3 },
    drawPile: [{ id: "square-7", shape: "square", number: 7 }],
  });

  assert.throws(() => playCard(game, "p1", "circle-1"), RuleError);
  const next = drawCard(game, "p1", fixedRandom);
  assert.equal(next.players[0].hand.length, 2);
  assert.equal(next.players[next.currentPlayerIndex].id, "p2");
  assert.equal(game.players[0].hand.length, 1);
  assert.equal(game.drawPile.length, 1);
});

test("the first player to empty their hand wins", () => {
  const loneCard = { id: "circle-3", shape: "circle", number: 3 };
  const game = gameWith({
    hands: [[loneCard], [{ id: "square-5", shape: "square", number: 5 }]],
    topCard: { id: "star-3", shape: "star", number: 3 },
  });

  const finished = playCard(game, "p1", loneCard.id);
  assert.equal(finished.winnerId, "p1");
  assert.deepEqual(getPlayableCards(finished, "p2"), []);
  assert.throws(() => drawCard(finished, "p2"), RuleError);
});

test("an empty market reshuffles the discard pile but keeps its top card", () => {
  const playable = { id: "circle-2", shape: "circle", number: 2 };
  const previous = { id: "square-4", shape: "square", number: 4 };
  const top = { id: "star-3", shape: "star", number: 3 };
  const game = gameWith({
    hands: [[playable], []],
    topCard: top,
    drawPile: [],
  });
  game.discardPile = [previous, top];

  const next = drawCard(game, "p1", fixedRandom);
  assert.equal(next.players[0].hand.length, 2);
  assert.deepEqual(next.discardPile, [top]);
});
