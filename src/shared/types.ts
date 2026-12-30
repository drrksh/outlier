export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 10;
export const MAX_NAME = 14;
export const MAX_ANSWER = 80;
export const MAX_CHAT = 200;
export const REACTIONS = ["😂", "🤨", "😱", "👀", "🔥"] as const;

export type Mode = "room" | "remote";
export type Phase = "lobby" | "answer" | "discuss" | "vote" | "result" | "final";
export type AnswerType = "text" | "number" | "player";

export interface Settings {
  mode: Mode;
  categories: string[];
  rounds: number;
  answerSecs: number;
  discussSecs: number;
  voteSecs: number;
}

export const LIMITS = {
  rounds: [1, 3, 5, 8, 12],
  answerSecs: [30, 60, 90],
  discussSecs: [60, 120, 180, 300],
  voteSecs: [20, 40, 60],
};

export interface Category {
  id: string;
  name: string;
  count: number;
}

export interface PlayerView {
  id: string;
  name: string;
  connected: boolean;
  host: boolean;
  score: number;
  inRound: boolean;
  /** Has answered (answer phase) or voted (vote phase). Never says what. */
  done: boolean;
}

export interface RevealedAnswer {
  playerId: string;
  name: string;
  /** null when the player ran out of time. */
  answer: string | null;
}

export interface RoundResult {
  outlierId: string;
  outlierName: string;
  outlierQuestion: string;
  caught: boolean;
  votes: { voterId: string; targetId: string }[];
  points: Record<string, number>;
}

/**
 * Everything one client is allowed to know. The server builds a separate view
 * for each player, so a secret that is not in here never leaves the server.
 */
export interface RoomView {
  code: string;
  phase: Phase;
  settings: Settings;
  categories: Category[];
  players: PlayerView[];
  round: number;
  endsInMs: number | null;
  notice: string | null;
  /** Missing on the big screen. */
  you?: { id: string; inRound: boolean };
  /** Your own question. Only sent to you, only while answering. */
  question?: { text: string; type: AnswerType };
  myAnswer?: string;
  myVote?: string;
  /** From the reveal onwards. */
  reveal?: { question: string; type: AnswerType; answers: RevealedAnswer[] };
  /** Only once voting has closed. */
  result?: RoundResult;
}

export interface ChatMessage {
  id: number;
  playerId: string;
  name: string;
  text: string;
}

export interface Reaction {
  name: string;
  emoji: string;
}

export type Ack<T = object> = ({ ok: true } & T) | { ok: false; error: string; code?: string };

export interface Seat {
  code: string;
  playerId: string;
  token: string;
  chat: ChatMessage[];
}
