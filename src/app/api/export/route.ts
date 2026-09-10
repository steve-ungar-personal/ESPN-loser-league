import { getStore } from '@/lib/store';
import { getPlayers } from '@/lib/espn';
import { json, fail } from '@/lib/api';
import { DraftError, withDrafted } from '@/lib/draft';
import { slotFor, SLOT_LIMITS, ROSTER_SIZE } from '@/lib/roster';
import { seasonOf } from '@/lib/season';
import {
  readPlayer, archiveSeason,
  type SlotKey, type Player, type PublicDrafter, type Pick,
} from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * The shape both the live room and an archive can be rendered from. The CSV
 * builders only ever needed drafters and picks, so they take this instead of a
 * full Room and work unchanged for either source.
 */
interface Exportable {
  drafters: PublicDrafter[];
  picks: Pick[];
  status: string;
  /** Names the stat columns, so a 2027 export never says 2026. */
  season: number;
}

/** RFC 4180: wrap in quotes and double any embedded quote. */
function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: (string | number | null)[][]): string {
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

/** Every pick in draft order, with the full stat line for each player. */
function picksCsv(room: Exportable, byId: Map<number, Player>): string {
  const header = [
    'overall', 'round', 'draft_slot', 'drafter', 'auto_picked',
    'player', 'position', 'roster_slot', 'nfl_team', 'bye',
    'espn_rank', 'adp', 'auction_value', `proj_${room.season}`, `actual_${room.season - 1}`,
    'percent_owned', 'injury_status', 'player_id', 'picked_at_utc',
  ];
  const rows = room.picks.map((p) => {
    const pl = byId.get(p.playerId);
    const who = room.drafters.find((d) => d.id === p.drafterId);
    return [
      p.overall, p.round, p.slot, who?.name ?? '', p.auto ? 'yes' : 'no',
      pl?.name ?? '', pl?.pos ?? '', pl ? slotFor(pl.pos) : '',
      pl?.proTeam ?? '', pl?.bye ?? '',
      pl?.espnRank ?? '', pl?.adp ?? '', pl?.auctionValue ?? '',
      pl?.proj ?? '', pl?.prevActual ?? '',
      pl?.percentOwned ?? '', pl?.injuryStatus ?? '',
      p.playerId, new Date(p.at).toISOString(),
    ];
  });
  return toCsv([header, ...rows]);
}

/** One row per team, one column per roster slot - the final rosters. */
function rostersCsv(room: Exportable, byId: Map<number, Player>): string {
  const template: SlotKey[] = (['QB', 'RB', 'TEWR', 'K'] as SlotKey[]).flatMap((k) =>
    Array.from({ length: SLOT_LIMITS[k] }, () => k)
  );
  const header = [
    'draft_slot', 'drafter', 'filled',
    ...template.map((k, i) => `${k === 'TEWR' ? 'TE_WR' : k}_${
      template.slice(0, i).filter((x) => x === k).length + 1
    }`),
    `total_proj_${room.season}`,
  ];

  const rows = room.drafters
    .slice()
    .sort((a, b) => a.slot - b.slot)
    .map((d) => {
      const buckets: Record<SlotKey, Player[]> = { QB: [], RB: [], TEWR: [], K: [] };
      for (const p of room.picks) {
        if (p.drafterId !== d.id) continue;
        const pl = byId.get(p.playerId);
        if (pl) buckets[slotFor(pl.pos)].push(pl);
      }
      const seen: Record<SlotKey, number> = { QB: 0, RB: 0, TEWR: 0, K: 0 };
      const cells = template.map((k) => {
        const pl = buckets[k][seen[k]++];
        return pl ? `${pl.name} (${pl.pos} ${pl.proTeam})` : '';
      });
      const filled = buckets.QB.length + buckets.RB.length + buckets.TEWR.length + buckets.K.length;
      const proj = [...buckets.QB, ...buckets.RB, ...buckets.TEWR, ...buckets.K]
        .reduce((sum, p) => sum + (p.proj ?? 0), 0);
      return [d.slot, d.name, `${filled}/${ROSTER_SIZE}`, ...cells, Math.round(proj * 10) / 10];
    });

  return toCsv([header, ...rows]);
}

export async function GET(req: Request) {
  try {
    const params = new URL(req.url).searchParams;
    const format = (params.get('format') ?? 'json').toLowerCase();
    const draftId = params.get('draft');

    const store = await getStore();

    // Picks resolve from snapshots, never from getPlayers() alone. The live
    // ESPN pool loses every player the real league picks up and is reissued
    // every season, so relying on it exports a list of blanks - which is the
    // entire reason the snapshots are taken.
    let room: Exportable;
    let players: Player[];
    let stamp: string;
    let name: string;

    if (draftId) {
      const draft = await store.readArchive(draftId);
      if (!draft) throw new DraftError('No such saved draft.', 404);
      room = { ...draft, season: archiveSeason(draft) };
      // Drafts saved before the stat fields lost their years still carry the
      // old names; readPlayer accepts either.
      players = draft.players.map(readPlayer);
      stamp = new Date(draft.at).toISOString().slice(0, 10);
      name = 'saved-draft';
    } else {
      const live = await store.read();
      const season = seasonOf(live);
      room = {
        drafters: live.drafters.map(({ token, ...rest }) => rest),
        picks: live.picks,
        status: live.status,
        season,
      };
      // Every drafted player comes from the pick-time snapshot, so names
      // survive the real league picking them up in free agency. The live pool
      // only fills in rooms drafted before the snapshot existed - and since
      // it adds nothing else, an ESPN outage must not break the download.
      let pool: Player[] = [];
      try {
        pool = await getPlayers(season);
      } catch (err) {
        console.error('[export] player pool unavailable, using the snapshot:', err);
      }
      players = withDrafted(live, pool);
      stamp = new Date().toISOString().slice(0, 10);
      name = 'draft';
    }

    const byId = new Map(players.map((p) => [p.id, p]));

    if (format === 'csv' || format === 'picks') {
      return new Response(picksCsv(room, byId), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${name}-${room.season}-picks-${stamp}.csv"`,
          'cache-control': 'no-store',
        },
      });
    }

    if (format === 'rosters') {
      return new Response(rostersCsv(room, byId), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="${name}-${room.season}-rosters-${stamp}.csv"`,
          'cache-control': 'no-store',
        },
      });
    }

    // Full structured dump: everything, with players resolved inline.
    const payload = {
      exportedAt: new Date().toISOString(),
      season: room.season,
      status: room.status,
      rosterFormat: SLOT_LIMITS,
      drafters: room.drafters.slice().sort((a, b) => a.slot - b.slot),
      picks: room.picks.map((p) => {
        const pl = byId.get(p.playerId);
        const who = room.drafters.find((d) => d.id === p.drafterId);
        return {
          overall: p.overall, round: p.round, draftSlot: p.slot,
          drafter: who?.name ?? null, auto: p.auto,
          pickedAt: new Date(p.at).toISOString(),
          player: pl ?? { id: p.playerId, name: null },
        };
      }),
    };

    return json(payload);
  } catch (err) {
    return fail(err);
  }
}
