export function includeNewWaveTracks(state, availableIds, randomInt, windowSize = 4) {
  const available = new Set(availableIds);
  const known = new Set([state.current, ...state.future, ...state.order]);
  const additions = [...available].filter(id => !known.has(id));
  if (!additions.length) return 0;

  const remaining = state.order.slice(state.index);
  const reserveNeeded = Math.max(0, windowSize - state.future.filter(id => available.has(id)).length);
  let protectedLength = 0;
  let protectedAvailable = 0;
  while (protectedLength < remaining.length && protectedAvailable < reserveNeeded) {
    if (available.has(remaining[protectedLength])) protectedAvailable++;
    protectedLength++;
  }
  const tail = [...remaining];
  for (const id of additions) {
    const position = protectedLength + randomInt(tail.length - protectedLength + 1);
    tail.splice(position, 0, id);
  }
  state.order = state.order.slice(0, state.index).concat(tail);
  return additions.length;
}

/** Stable priority: ordinary tracks first, disliked tracks remain playable at the end. */
export function deprioritizeWaveOrder(order, disliked) {
  const low = new Set(disliked);
  return [...order.filter(id => !low.has(id)), ...order.filter(id => low.has(id))];
}

export function moveWaveDislikesToTail(state, disliked) {
  const pending = [...state.future, ...state.order.slice(state.index)];
  if (!pending.some(id => disliked.includes(id))) return false;
  state.order = state.order.slice(0,state.index).concat(deprioritizeWaveOrder(pending,disliked));
  state.future = [];
  return true;
}
