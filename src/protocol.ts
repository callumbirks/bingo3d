// Messages between the browser and the room server.
import type { Card, Mode } from './bingo';

/** How a ball is drawn on screen: the case-opening reel, or the physics cage. */
export type DrawStyle = 'reel' | 'cage';

export type ClientMsg =
  | { t: 'create'; name: string; mode: Mode; drawStyle?: DrawStyle }
  | { t: 'join'; code: string; name?: string; token?: string }
  | { t: 'setCard'; numbers: number[] }
  | { t: 'mark'; n: number; on: boolean }
  | { t: 'claim' }
  | { t: 'leave' }
  | { t: 'draw' }
  | { t: 'auto'; on: boolean; delay: number }
  | { t: 'target'; pattern: string }
  | { t: 'drawStyle'; style: DrawStyle }
  | { t: 'newGame'; mode: Mode };

export interface PlayerInfo {
  id: string;
  name: string;
  connected: boolean;
  hasCard: boolean;
  /** The player's card (everyone in the room can see everyone's cards). */
  card: (number | null)[][] | null;
  /** Numbers the player has dabbed. */
  marks: number[];
  wins: string[];
}

export interface RoomState {
  code: string;
  mode: Mode;
  gameId: number;
  hostId: string;
  /** Balls fully revealed (the one being drawn right now is not included). */
  called: number[];
  drawing: boolean;
  target: string;
  patterns: string[];
  auto: boolean;
  autoDelay: number;
  players: PlayerInfo[];
  winners: { name: string; pattern: string; ball: number }[];
  /** Cards can't be changed once the first ball is drawn. */
  locked: boolean;
  drawStyle: DrawStyle;
}

export type ServerMsg =
  | { t: 'joined'; code: string; playerId: string; token: string }
  | { t: 'state'; room: RoomState; you: { id: string; card: Card | null; marks: number[] } }
  | { t: 'draw'; n: number; gameId: number }
  | { t: 'winner'; playerId: string; name: string; pattern: string }
  | { t: 'falseCall'; playerId: string; name: string }
  /** Someone dabbed or un-dabbed: a small update instead of resending the whole room. */
  | { t: 'marks'; playerId: string; marks: number[] }
  | { t: 'error'; message: string };
