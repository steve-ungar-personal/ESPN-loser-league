/**
 * Who this browser is watching the draft as.
 *
 * `known` is a seat in THIS room. `watching` is mirroring somebody else's
 * board while holding no seat. A leftover identity - a seat a reset cleared,
 * or one from an earlier room - is neither, and must not stand in the way of
 * watching: gating watching on "has no identity at all" is what made the
 * Watch buttons look dead to anyone who had ever taken a seat.
 */
export interface Viewer {
  known: boolean;
  watching: boolean;
  /** The drafter whose board is on screen, seated or mirrored. */
  viewId: string | null;
}

export function resolveViewer(
  identityId: string | null | undefined,
  watchId: string | null | undefined,
  drafterIds: readonly string[]
): Viewer {
  const known = !!identityId && drafterIds.includes(identityId);
  const watching = !known && !!watchId && drafterIds.includes(watchId);
  return {
    known,
    watching,
    viewId: known ? identityId! : watching ? watchId! : null,
  };
}
