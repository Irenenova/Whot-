export const SHAPES = Object.freeze([
  "circle",
  "triangle",
  "cross",
  "square",
  "star",
]);

const SHAPES_BY_NUMBERS = {
  circle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  triangle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  cross: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  square: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  star: [1, 2, 3, 4, 5, 7, 8],
};

export class RuleError extends Error {
  constructor(message) {
    super(message);
    this.name = "RuleError";
  }
}

export function createDeck() {
  const cards = [];

  for (const shape of SHAPES) {
    for (const number of SHAPES_BY_NUMBERS[shape]) {
      cards.push({ id: `${shape}-${number}`, shape, number });
    }
  }

  for (let copy = 1; copy <= 5; copy += 1) {
    cards.push({ id: `whot-${copy}`, shape: "whot", number: 20 });
  }

  return cards;
}

export function shuffleCards(cards, random = Math.random) {
  const shuffled = [...cards];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RuleError("Random source must return a value from 0 up to 1.");
    }
    const otherIndex = Math.floor(value * (index + 1));
    [shuffled[index], shuffled[otherIndex]] = [
      shuffled[otherIndex],
      shuffled[index],
    ];
  }

  return shuffled;
}

export function createGame(playerIds, random = Math.random) {
  if (
    !Array.isArray(playerIds) ||
    playerIds.length !== 2 ||
    playerIds.some((id) => typeof id !== "string" || id.length === 0) ||
    new Set(playerIds).size !== 2
  ) {
    throw new RuleError("A Whot game requires two different player IDs.");
  }

  const drawPile = shuffleCards(createDeck(), random);
  const players = playerIds.map((id) => ({ id, hand: [] }));

  for (let cardIndex = 0; cardIndex < 6; cardIndex += 1) {
    for (const player of players) {
      player.hand.push(drawPile.pop());
    }
  }

  const discardPile = [];
  let startingCard = drawPile.pop();
  while (startingCard.number === 20) {
    discardPile.push(startingCard);
    startingCard = drawPile.pop();
  }
  discardPile.push(startingCard);

  return {
    players,
    currentPlayerIndex: 0,
    drawPile,
    discardPile,
    activeShape: startingCard.shape,
    pendingPenalty: null,
    winnerId: null,
  };
}

export function getPlayableCards(game, playerId) {
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (
    game.winnerId !== null ||
    playerIndex !== game.currentPlayerIndex
  ) {
    return [];
  }

  return getPlayableCardsForHand(game.players[playerIndex].hand, {
    topCard: game.discardPile[game.discardPile.length - 1],
    activeShape: game.activeShape,
    pendingPenalty: game.pendingPenalty,
  });
}

export function getPlayableCardsForHand(
  hand,
  { topCard, activeShape, pendingPenalty },
) {
  if (pendingPenalty) {
    return hand.filter((card) => card.number === pendingPenalty.number);
  }

  return hand.filter(
    (card) =>
      card.number === 20 ||
      card.shape === activeShape ||
      card.number === topCard.number,
  );
}

export function playCard(game, playerId, cardId, declaredShape, random = Math.random) {
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (game.winnerId !== null || playerIndex !== game.currentPlayerIndex) {
    throw new RuleError("It is not this player's turn.");
  }

  const player = game.players[playerIndex];
  const card = player.hand.find((handCard) => handCard.id === cardId);
  if (!card || !getPlayableCards(game, playerId).some((item) => item.id === cardId)) {
    throw new RuleError("That card cannot be played now.");
  }

  if (card.number === 20) {
    if (game.pendingPenalty) {
      throw new RuleError("A Whot card cannot be played during a pick penalty.");
    }
    if (!SHAPES.includes(declaredShape)) {
      throw new RuleError("Choose a shape when playing a Whot card.");
    }
  }

  const next = cloneGame(game);
  const nextPlayer = next.players[playerIndex];
  nextPlayer.hand = nextPlayer.hand.filter((handCard) => handCard.id !== cardId);
  next.discardPile.push(card);

  if (nextPlayer.hand.length === 0) {
    next.winnerId = playerId;
    next.pendingPenalty = null;
    return next;
  }

  if (card.number === 20) {
    next.activeShape = declaredShape;
    next.currentPlayerIndex = playerIndex === 0 ? 1 : 0;
  } else if (card.number === 2 || card.number === 5) {
    const amount = card.number === 2 ? 2 : 3;
    const pendingAmount =
      game.pendingPenalty?.amount === undefined
        ? amount
        : game.pendingPenalty.amount + amount;
    next.pendingPenalty = { number: card.number, amount: pendingAmount };
    next.currentPlayerIndex = playerIndex === 0 ? 1 : 0;
    next.activeShape = card.shape;
  } else if (game.pendingPenalty) {
    throw new RuleError("Only a matching pick card can defend a penalty.");
  } else if (card.number === 1) {
    next.currentPlayerIndex = playerIndex;
    next.activeShape = card.shape;
  } else if (card.number === 8) {
    next.currentPlayerIndex = playerIndex;
    next.activeShape = card.shape;
  } else if (card.number === 14) {
    next.activeShape = card.shape;
    const opponentIndex = playerIndex === 0 ? 1 : 0;
    const opponent = next.players[opponentIndex];
    const drawn = drawFromMarket(next, 1, random);
    opponent.hand.push(...drawn);
    next.currentPlayerIndex = playerIndex;
  } else {
    next.currentPlayerIndex = playerIndex === 0 ? 1 : 0;
    next.activeShape = card.shape;
  }

  return next;
}

export function drawCard(game, playerId, random = Math.random) {
  assertCurrentPlayer(game, playerId);
  if (game.pendingPenalty) {
    throw new RuleError("Take the pending penalty instead of drawing one card.");
  }

  const next = cloneGame(game);
  const player = next.players[next.currentPlayerIndex];
  player.hand.push(...drawFromMarket(next, 1, random));
  next.currentPlayerIndex = next.currentPlayerIndex === 0 ? 1 : 0;
  return next;
}

export function takePenalty(game, playerId, random = Math.random) {
  assertCurrentPlayer(game, playerId);
  if (!game.pendingPenalty) {
    throw new RuleError("There is no pick penalty to take.");
  }

  const next = cloneGame(game);
  const player = next.players[next.currentPlayerIndex];
  player.hand.push(
    ...drawFromMarket(next, next.pendingPenalty.amount, random),
  );
  next.pendingPenalty = null;
  next.currentPlayerIndex = next.currentPlayerIndex === 0 ? 1 : 0;
  return next;
}

function assertCurrentPlayer(game, playerId) {
  if (game.winnerId !== null || game.players[game.currentPlayerIndex].id !== playerId) {
    throw new RuleError("It is not this player's turn.");
  }
}

function drawFromMarket(game, count, random) {
  const drawn = [];

  for (let index = 0; index < count; index += 1) {
    if (game.drawPile.length === 0) {
      if (game.discardPile.length <= 1) {
        break;
      }

      const topCard = game.discardPile.pop();
      game.drawPile = shuffleCards(game.discardPile, random);
      game.discardPile = [topCard];
    }

    if (game.drawPile.length > 0) {
      drawn.push(game.drawPile.pop());
    }
  }

  return drawn;
}

function cloneGame(game) {
  return {
    ...game,
    players: game.players.map((player) => ({
      ...player,
      hand: [...player.hand],
    })),
    drawPile: [...game.drawPile],
    discardPile: [...game.discardPile],
    pendingPenalty: game.pendingPenalty ? { ...game.pendingPenalty } : null,
  };
}
