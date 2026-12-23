import { getPlayableCardsForHand, SHAPES } from "./rules.js";

const SPECIAL_CARD_PRIORITY = [2, 5, 8, 14, 1];

export function chooseBotMove(view) {
  const playableCards = getPlayableCardsForHand(view.hand, {
    topCard: view.topCard,
    activeShape: view.activeShape,
    pendingPenalty: view.pendingPenalty,
  });

  if (view.pendingPenalty) {
    const defender = playableCards.find(
      (card) => card.number === view.pendingPenalty.number,
    );
    return defender
      ? { type: "play", cardId: defender.id }
      : { type: "take-penalty" };
  }

  const regularCards = playableCards.filter((card) => card.number !== 20);
  if (view.opponentCardCount <= 2) {
    for (const number of SPECIAL_CARD_PRIORITY) {
      const special = regularCards.find((card) => card.number === number);
      if (special) {
        return { type: "play", cardId: special.id };
      }
    }
  }

  const regularCard = regularCards.find(
    (card) => !SPECIAL_CARD_PRIORITY.includes(card.number),
  );
  if (regularCard) {
    return { type: "play", cardId: regularCard.id };
  }

  if (regularCards.length > 0) {
    return { type: "play", cardId: regularCards[0].id };
  }

  const whot = playableCards.find((card) => card.number === 20);
  if (whot) {
    return {
      type: "play",
      cardId: whot.id,
      declaredShape: chooseShape(view.hand, view.activeShape),
    };
  }

  return { type: "draw" };
}

function chooseShape(hand, activeShape) {
  const counts = new Map(SHAPES.map((shape) => [shape, 0]));
  for (const card of hand) {
    if (counts.has(card.shape)) {
      counts.set(card.shape, counts.get(card.shape) + 1);
    }
  }

  const highestCount = Math.max(...counts.values());
  if (counts.get(activeShape) === highestCount) {
    return activeShape;
  }
  return SHAPES.find((shape) => counts.get(shape) === highestCount);
}
