import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Gamepad2,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ArcadeGameId,
  ArcadeGameInput,
  ArcadePlayStatus,
  ArcadeStateSnapshot,
} from '../types/bridge';

interface GamesArcadeProps {
  isPaired: boolean;
  peerName?: string;
  remoteSelectedGame: ArcadeGameId | null;
  onSelectGame: (gameId: ArcadeGameId) => void;
  onSyncState: (state: ArcadeStateSnapshot) => void;
  subscribeGameInput: (listener: (input: ArcadeGameInput) => void) => () => void;
}

const HIGH_SCORE_STORAGE_KEY = 'localdesk_arcade_high_scores_v2';

interface GameMeta {
  id: ArcadeGameId;
  title: string;
  tagline: string;
  keysHint: string;
  phoneHint: string;
  accent: string;
}

const GAMES: GameMeta[] = [
  {
    id: 'snake',
    title: 'Snake Neo',
    tagline: 'Eat orbs, grab golden bonuses, and chain speed levels.',
    keysHint: 'Arrows / WASD · Space Pause',
    phoneHint: 'D-Pad steering from phone',
    accent: '#10B981',
  },
  {
    id: 'pong',
    title: 'Pong Duel',
    tagline: 'Paddle showdown against a reactive AI to 7 points.',
    keysHint: 'W/S or Up/Down · Space Pause',
    phoneHint: 'Vertical touch slider on phone',
    accent: '#0D9488',
  },
  {
    id: 'breakout',
    title: 'Brick Breaker',
    tagline: 'Shatter layered brick walls and level up fast.',
    keysHint: 'Left/Right or A/D · Space Pause',
    phoneHint: 'Horizontal touch slider on phone',
    accent: '#F59E0B',
  },
  {
    id: 'tetris',
    title: 'Tetris Drop',
    tagline: 'Stack falling blocks with ghost preview & combos.',
    keysHint: 'Arrows Move · Up Rotate · Space Drop',
    phoneHint: 'D-Pad + Rotate & Hard Drop',
    accent: '#6366F1',
  },
  {
    id: 'flappy',
    title: 'Flappy Dash',
    tagline: 'Soar through glowing gates with crisp jump timing.',
    keysHint: 'Space / Up / W to Flap',
    phoneHint: 'Tap Big Flap Button on phone',
    accent: '#06B6D4',
  },
  {
    id: 'shooter',
    title: 'Space Shooter',
    tagline: 'Dodge enemy waves and blast targets from your ship.',
    keysHint: 'Left/Right Move · Space Fire',
    phoneHint: 'Slider or Left/Right + Fire',
    accent: '#F43F5E',
  },
  {
    id: 'slide2048',
    title: '2048 Slide',
    tagline: 'Merge matching tiles to reach 2048 and beyond.',
    keysHint: 'Arrows / WASD to Slide',
    phoneHint: 'D-Pad swipes from phone',
    accent: '#D97706',
  },
  {
    id: 'memory',
    title: 'Memory Match',
    tagline: 'Flip pairs in the fewest moves across a 4×4 board.',
    keysHint: 'Arrows Move · Space/Enter Flip',
    phoneHint: 'D-Pad + Flip button on phone',
    accent: '#8B5CF6',
  },
];

const EMPTY_SCORES: Record<ArcadeGameId, number> = {
  snake: 0,
  pong: 0,
  breakout: 0,
  tetris: 0,
  flappy: 0,
  shooter: 0,
  slide2048: 0,
  memory: 0,
};

function loadHighScores(): Record<ArcadeGameId, number> {
  try {
    const raw =
      localStorage.getItem(HIGH_SCORE_STORAGE_KEY) ||
      localStorage.getItem('localdesk_arcade_high_scores_v1');
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        snake: Number(parsed.snake) || 0,
        pong: Number(parsed.pong) || 0,
        breakout: Number(parsed.breakout) || 0,
        tetris: Number(parsed.tetris) || 0,
        flappy: Number(parsed.flappy) || 0,
        shooter: Number(parsed.shooter) || 0,
        slide2048: Number(parsed.slide2048) || 0,
        memory: Number(parsed.memory) || 0,
      };
    }
  } catch {
    // Ignore storage failures
  }
  return { ...EMPTY_SCORES };
}

function saveHighScores(scores: Record<ArcadeGameId, number>) {
  try {
    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, JSON.stringify(scores));
  } catch {
    // Ignore storage failures
  }
}

class ArcadeAudio {
  private ctx: AudioContext | null = null;
  public enabled = true;

  private ensureCtx(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public tone(freq: number, duration = 0.08, type: OscillatorType = 'sine', gainVal = 0.08) {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(gainVal, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Ignore audio errors
    }
  }

  public score() {
    this.tone(520, 0.07, 'triangle', 0.07);
    setTimeout(() => this.tone(780, 0.09, 'triangle', 0.06), 45);
  }

  public hit() {
    this.tone(240, 0.05, 'square', 0.04);
  }

  public wall() {
    this.tone(170, 0.04, 'sine', 0.05);
  }

  public laser() {
    this.tone(680, 0.05, 'sawtooth', 0.03);
  }

  public gameOver() {
    this.tone(260, 0.14, 'sawtooth', 0.05);
    setTimeout(() => this.tone(190, 0.22, 'sawtooth', 0.05), 110);
  }

  public clearLine() {
    this.tone(440, 0.08, 'triangle', 0.07);
    setTimeout(() => this.tone(660, 0.09, 'triangle', 0.07), 55);
    setTimeout(() => this.tone(880, 0.14, 'triangle', 0.07), 110);
  }
}

const TETROMINOES = [
  { color: '#06B6D4', shape: [[1, 1, 1, 1]] },
  { color: '#F59E0B', shape: [[1, 1], [1, 1]] },
  { color: '#8B5CF6', shape: [[0, 1, 0], [1, 1, 1]] },
  { color: '#10B981', shape: [[0, 1, 1], [1, 1, 0]] },
  { color: '#EF4444', shape: [[1, 1, 0], [0, 1, 1]] },
  { color: '#3B82F6', shape: [[1, 0, 0], [1, 1, 1]] },
  { color: '#F97316', shape: [[0, 0, 1], [1, 1, 1]] },
];

function rotateMatrix(matrix: number[][]): number[][] {
  const rows = matrix.length;
  const cols = matrix[0].length;
  const rotated: number[][] = [];
  for (let c = 0; c < cols; c++) {
    const newRow: number[] = [];
    for (let r = rows - 1; r >= 0; r--) {
      newRow.push(matrix[r][c]);
    }
    rotated.push(newRow);
  }
  return rotated;
}

const TILE_COLORS: Record<number, string> = {
  0: '#1E293B',
  2: '#334155',
  4: '#475569',
  8: '#0D9488',
  16: '#0891B2',
  32: '#2563EB',
  64: '#6366F1',
  128: '#D97706',
  256: '#EA580C',
  512: '#E11D48',
  1024: '#9333EA',
  2048: '#10B981',
};

const MEMORY_SYMBOLS = ['★', '◆', '▲', '●', '♣', '♥', '⚡', '☀'];

const CANVAS_W = 640;
const CANVAS_H = 440;

export const GamesArcade: React.FC<GamesArcadeProps> = ({
  isPaired,
  peerName,
  remoteSelectedGame,
  onSelectGame,
  onSyncState,
  subscribeGameInput,
}) => {
  const [selectedGame, setSelectedGame] = useState<ArcadeGameId>('snake');
  const [status, setStatus] = useState<ArcadePlayStatus>('title');
  const [score, setScore] = useState(0);
  const [opponentScore, setOpponentScore] = useState(0);
  const [level, setLevel] = useState(1);
  const [lives, setLives] = useState(3);
  const [highScores, setHighScores] = useState<Record<ArcadeGameId, number>>(loadHighScores);
  const [soundOn, setSoundOn] = useState(true);
  const [lastControllerTick, setLastControllerTick] = useState<number>(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<ArcadeAudio>(new ArcadeAudio());
  const statusRef = useRef<ArcadePlayStatus>('title');
  const gameRef = useRef<ArcadeGameId>('snake');
  const highScoresRef = useRef<Record<ArcadeGameId, number>>(highScores);
  const lastSyncRef = useRef<number>(0);

  useEffect(() => {
    audioRef.current.enabled = soundOn;
  }, [soundOn]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    gameRef.current = selectedGame;
  }, [selectedGame]);

  useEffect(() => {
    highScoresRef.current = highScores;
  }, [highScores]);

  // Game state refs
  const snakeStateRef = useRef({
    cols: 28,
    rows: 19,
    body: [{ x: 14, y: 9 }, { x: 13, y: 9 }, { x: 12, y: 9 }],
    dir: { x: 1, y: 0 },
    nextDir: { x: 1, y: 0 },
    food: { x: 20, y: 9 },
    bonus: null as { x: number; y: number; ttl: number } | null,
    acc: 0,
    score: 0,
    level: 1,
    eaten: 0,
  });

  const pongStateRef = useRef({
    playerY: CANVAS_H / 2 - 44,
    aiY: CANVAS_H / 2 - 44,
    paddleH: 88,
    paddleW: 12,
    ballX: CANVAS_W / 2,
    ballY: CANVAS_H / 2,
    vx: 260,
    vy: 140,
    playerScore: 0,
    aiScore: 0,
    moveDir: 0,
    targetNormY: null as number | null,
  });

  const breakoutStateRef = useRef({
    paddleX: CANVAS_W / 2 - 52,
    paddleW: 104,
    ballX: CANVAS_W / 2,
    ballY: CANVAS_H - 64,
    vx: 220,
    vy: -250,
    bricks: [] as { x: number; y: number; w: number; h: number; hp: number; color: string }[],
    score: 0,
    lives: 3,
    level: 1,
    moveDir: 0,
    targetNormX: null as number | null,
  });

  const tetrisStateRef = useRef({
    cols: 10,
    rows: 20,
    board: Array.from({ length: 20 }, () => Array<string | null>(10).fill(null)),
    piece: { x: 3, y: 0, shape: TETROMINOES[0].shape, color: TETROMINOES[0].color },
    nextIdx: 1,
    acc: 0,
    score: 0,
    lines: 0,
    level: 1,
  });

  const flappyStateRef = useRef({
    y: CANVAS_H / 2,
    vy: 0,
    pipes: [] as { x: number; gapY: number; gapH: number; scored: boolean }[],
    spawnAcc: 0,
    score: 0,
  });

  const shooterStateRef = useRef({
    shipX: CANVAS_W / 2,
    moveDir: 0,
    targetNormX: null as number | null,
    bullets: [] as { x: number; y: number }[],
    enemies: [] as { x: number; y: number; vy: number; r: number; color: string }[],
    spawnAcc: 0,
    fireAcc: 0,
    score: 0,
    lives: 3,
    level: 1,
  });

  const slide2048Ref = useRef({
    grid: Array.from({ length: 4 }, () => [0, 0, 0, 0]),
    score: 0,
  });

  const memoryStateRef = useRef({
    cards: [] as { sym: string; matched: boolean; flipped: boolean }[],
    cursor: 0,
    firstIdx: null as number | null,
    lockUntil: 0,
    moves: 0,
    pairs: 0,
  });

  const emitSnapshot = useCallback(
    (
      gameId: ArcadeGameId,
      st: ArcadePlayStatus,
      sc: number,
      lv: number,
      extra?: { lives?: number; opponentScore?: number },
      force = false
    ) => {
      const now = Date.now();
      if (!force && now - lastSyncRef.current < 160) return;
      lastSyncRef.current = now;
      let hs = highScoresRef.current[gameId] || 0;
      if (sc > hs) {
        hs = sc;
        const next = { ...highScoresRef.current, [gameId]: hs };
        highScoresRef.current = next;
        setHighScores(next);
        saveHighScores(next);
      }
      onSyncState({
        gameId,
        status: st,
        score: sc,
        highScore: hs,
        level: lv,
        lives: extra?.lives,
        opponentScore: extra?.opponentScore,
        updatedAt: now,
      });
    },
    [onSyncState]
  );

  const spawn2048Tile = useCallback((grid: number[][]) => {
    const empties: [number, number][] = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (grid[r][c] === 0) empties.push([r, c]);
      }
    }
    if (!empties.length) return false;
    const [r, c] = empties[Math.floor(Math.random() * empties.length)];
    grid[r][c] = Math.random() < 0.85 ? 2 : 4;
    return true;
  }, []);

  const has2048Move = useCallback((grid: number[][]) => {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (grid[r][c] === 0) return true;
        if (c < 3 && grid[r][c] === grid[r][c + 1]) return true;
        if (r < 3 && grid[r][c] === grid[r + 1][c]) return true;
      }
    }
    return false;
  }, []);

  const initBricks = useCallback((lvl: number) => {
    const cols = 10;
    const rows = Math.min(6, 4 + Math.floor((lvl - 1) / 2));
    const pad = 8;
    const bw = (CANVAS_W - 60 - (cols - 1) * pad) / cols;
    const bh = 20;
    const colors = ['#F43F5E', '#F59E0B', '#10B981', '#06B6D4', '#6366F1', '#A855F7'];
    const list: { x: number; y: number; w: number; h: number; hp: number; color: string }[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        list.push({
          x: 30 + c * (bw + pad),
          y: 48 + r * (bh + pad),
          w: bw,
          h: bh,
          hp: r < 1 && lvl > 1 ? 2 : 1,
          color: colors[r % colors.length],
        });
      }
    }
    return list;
  }, []);

  const spawnSnakeFood = useCallback((body: { x: number; y: number }[], cols: number, rows: number) => {
    for (let i = 0; i < 200; i++) {
      const x = Math.floor(Math.random() * cols);
      const y = Math.floor(Math.random() * rows);
      if (!body.some((s) => s.x === x && s.y === y)) return { x, y };
    }
    return { x: 2, y: 2 };
  }, []);

  const resetGame = useCallback(
    (gameId: ArcadeGameId, startImmediately = true) => {
      if (gameId === 'snake') {
        const body = [{ x: 14, y: 9 }, { x: 13, y: 9 }, { x: 12, y: 9 }];
        snakeStateRef.current = {
          cols: 28,
          rows: 19,
          body,
          dir: { x: 1, y: 0 },
          nextDir: { x: 1, y: 0 },
          food: spawnSnakeFood(body, 28, 19),
          bonus: null,
          acc: 0,
          score: 0,
          level: 1,
          eaten: 0,
        };
      } else if (gameId === 'pong') {
        pongStateRef.current = {
          playerY: CANVAS_H / 2 - 44,
          aiY: CANVAS_H / 2 - 44,
          paddleH: 88,
          paddleW: 12,
          ballX: CANVAS_W / 2,
          ballY: CANVAS_H / 2,
          vx: Math.random() > 0.5 ? 255 : -255,
          vy: (Math.random() - 0.5) * 200,
          playerScore: 0,
          aiScore: 0,
          moveDir: 0,
          targetNormY: null,
        };
      } else if (gameId === 'breakout') {
        breakoutStateRef.current = {
          paddleX: CANVAS_W / 2 - 52,
          paddleW: 104,
          ballX: CANVAS_W / 2,
          ballY: CANVAS_H - 64,
          vx: 210 * (Math.random() > 0.5 ? 1 : -1),
          vy: -255,
          bricks: initBricks(1),
          score: 0,
          lives: 3,
          level: 1,
          moveDir: 0,
          targetNormX: null,
        };
      } else if (gameId === 'tetris') {
        const firstIdx = Math.floor(Math.random() * TETROMINOES.length);
        const nextIdx = Math.floor(Math.random() * TETROMINOES.length);
        const first = TETROMINOES[firstIdx];
        tetrisStateRef.current = {
          cols: 10,
          rows: 20,
          board: Array.from({ length: 20 }, () => Array<string | null>(10).fill(null)),
          piece: {
            x: Math.floor((10 - first.shape[0].length) / 2),
            y: 0,
            shape: first.shape.map((r) => [...r]),
            color: first.color,
          },
          nextIdx,
          acc: 0,
          score: 0,
          lines: 0,
          level: 1,
        };
      } else if (gameId === 'flappy') {
        flappyStateRef.current = {
          y: CANVAS_H / 2,
          vy: -140,
          pipes: [],
          spawnAcc: 0.7,
          score: 0,
        };
      } else if (gameId === 'shooter') {
        shooterStateRef.current = {
          shipX: CANVAS_W / 2,
          moveDir: 0,
          targetNormX: null,
          bullets: [],
          enemies: [],
          spawnAcc: 0,
          fireAcc: 0,
          score: 0,
          lives: 3,
          level: 1,
        };
      } else if (gameId === 'slide2048') {
        const grid = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
        spawn2048Tile(grid);
        spawn2048Tile(grid);
        slide2048Ref.current = { grid, score: 0 };
      } else if (gameId === 'memory') {
        const deck = [...MEMORY_SYMBOLS, ...MEMORY_SYMBOLS]
          .sort(() => Math.random() - 0.5)
          .map((sym) => ({ sym, matched: false, flipped: false }));
        memoryStateRef.current = {
          cards: deck,
          cursor: 0,
          firstIdx: null,
          lockUntil: 0,
          moves: 0,
          pairs: 0,
        };
      }

      setScore(0);
      setOpponentScore(0);
      setLevel(1);
      setLives(3);
      const nextStatus: ArcadePlayStatus = startImmediately ? 'playing' : 'title';
      setStatus(nextStatus);
      statusRef.current = nextStatus;
      emitSnapshot(gameId, nextStatus, 0, 1, { lives: 3, opponentScore: 0 }, true);
    },
    [emitSnapshot, initBricks, spawn2048Tile, spawnSnakeFood]
  );

  useEffect(() => {
    if (remoteSelectedGame && remoteSelectedGame !== selectedGame) {
      setSelectedGame(remoteSelectedGame);
      gameRef.current = remoteSelectedGame;
      resetGame(remoteSelectedGame, false);
    }
  }, [remoteSelectedGame, resetGame, selectedGame]);

  const move2048 = useCallback(
    (dir: 'left' | 'right' | 'up' | 'down') => {
      const s = slide2048Ref.current;
      let moved = false;
      const slideRow = (row: number[]) => {
        const vals = row.filter((v) => v !== 0);
        const out: number[] = [];
        for (let i = 0; i < vals.length; i++) {
          if (i < vals.length - 1 && vals[i] === vals[i + 1]) {
            const merged = vals[i] * 2;
            out.push(merged);
            s.score += merged;
            i++;
          } else {
            out.push(vals[i]);
          }
        }
        while (out.length < 4) out.push(0);
        return out;
      };

      for (let i = 0; i < 4; i++) {
        let line: number[];
        if (dir === 'left') line = [...s.grid[i]];
        else if (dir === 'right') line = [...s.grid[i]].reverse();
        else if (dir === 'up') line = [s.grid[0][i], s.grid[1][i], s.grid[2][i], s.grid[3][i]];
        else line = [s.grid[3][i], s.grid[2][i], s.grid[1][i], s.grid[0][i]];

        const next = slideRow(line);
        const restored = dir === 'right' || dir === 'down' ? [...next].reverse() : next;

        for (let j = 0; j < 4; j++) {
          const oldVal = dir === 'left' || dir === 'right' ? s.grid[i][j] : s.grid[j][i];
          if (oldVal !== restored[j]) moved = true;
          if (dir === 'left' || dir === 'right') s.grid[i][j] = restored[j];
          else s.grid[j][i] = restored[j];
        }
      }

      if (moved) {
        spawn2048Tile(s.grid);
        setScore(s.score);
        audioRef.current.score();
        if (!has2048Move(s.grid)) {
          setStatus('gameover');
          statusRef.current = 'gameover';
          audioRef.current.gameOver();
          emitSnapshot('slide2048', 'gameover', s.score, 1, undefined, true);
        } else {
          emitSnapshot('slide2048', 'playing', s.score, 1, undefined, true);
        }
      }
    },
    [emitSnapshot, has2048Move, spawn2048Tile]
  );

  const flipMemoryCard = useCallback(
    (idx: number) => {
      const m = memoryStateRef.current;
      if (performance.now() < m.lockUntil) return;
      const card = m.cards[idx];
      if (!card || card.matched || card.flipped) return;
      card.flipped = true;
      audioRef.current.hit();

      if (m.firstIdx === null) {
        m.firstIdx = idx;
      } else {
        m.moves += 1;
        const first = m.cards[m.firstIdx];
        if (first.sym === card.sym) {
          first.matched = true;
          card.matched = true;
          m.pairs += 1;
          m.firstIdx = null;
          const sc = m.pairs * 100 - m.moves * 5;
          setScore(Math.max(m.pairs * 10, sc));
          audioRef.current.score();
          if (m.pairs === 8) {
            setStatus('gameover');
            statusRef.current = 'gameover';
            audioRef.current.clearLine();
            emitSnapshot('memory', 'gameover', Math.max(100, sc), 1, undefined, true);
          } else {
            emitSnapshot('memory', 'playing', Math.max(m.pairs * 10, sc), 1, undefined, true);
          }
        } else {
          const prevIdx = m.firstIdx;
          m.firstIdx = null;
          m.lockUntil = performance.now() + 650;
          window.setTimeout(() => {
            if (memoryStateRef.current.cards[prevIdx]) {
              memoryStateRef.current.cards[prevIdx].flipped = false;
            }
            if (memoryStateRef.current.cards[idx]) {
              memoryStateRef.current.cards[idx].flipped = false;
            }
          }, 620);
        }
      }
    },
    [emitSnapshot]
  );

  const tetrisCollides = useCallback(
    (board: (string | null)[][], shape: number[][], px: number, py: number) => {
      for (let r = 0; r < shape.length; r++) {
        for (let c = 0; c < shape[r].length; c++) {
          if (!shape[r][c]) continue;
          const x = px + c;
          const y = py + r;
          if (x < 0 || x >= 10 || y >= 20) return true;
          if (y >= 0 && board[y][x]) return true;
        }
      }
      return false;
    },
    []
  );

  const lockTetrisPiece = useCallback(() => {
    const t = tetrisStateRef.current;
    for (let r = 0; r < t.piece.shape.length; r++) {
      for (let c = 0; c < t.piece.shape[r].length; c++) {
        if (!t.piece.shape[r][c]) continue;
        const y = t.piece.y + r;
        const x = t.piece.x + c;
        if (y >= 0 && y < 20 && x >= 0 && x < 10) {
          t.board[y][x] = t.piece.color;
        }
      }
    }

    let cleared = 0;
    for (let r = 19; r >= 0; r--) {
      if (t.board[r].every((cell) => cell !== null)) {
        t.board.splice(r, 1);
        t.board.unshift(Array<string | null>(10).fill(null));
        cleared++;
        r++;
      }
    }

    if (cleared > 0) {
      const pts = [0, 100, 300, 500, 800][cleared] * t.level;
      t.score += pts;
      t.lines += cleared;
      t.level = Math.max(1, Math.floor(t.lines / 6) + 1);
      setScore(t.score);
      setLevel(t.level);
      audioRef.current.clearLine();
      emitSnapshot('tetris', 'playing', t.score, t.level, undefined, true);
    } else {
      audioRef.current.hit();
    }

    const nextTemplate = TETROMINOES[t.nextIdx];
    const startX = Math.floor((10 - nextTemplate.shape[0].length) / 2);
    t.nextIdx = Math.floor(Math.random() * TETROMINOES.length);
    t.piece = {
      x: startX,
      y: 0,
      shape: nextTemplate.shape.map((row) => [...row]),
      color: nextTemplate.color,
    };

    if (tetrisCollides(t.board, t.piece.shape, t.piece.x, t.piece.y)) {
      setStatus('gameover');
      statusRef.current = 'gameover';
      audioRef.current.gameOver();
      emitSnapshot('tetris', 'gameover', t.score, t.level, undefined, true);
    }
  }, [emitSnapshot, tetrisCollides]);

  const handleAction = useCallback(
    (action: ArcadeGameInput['action'], value?: number, fromPhone = false) => {
      if (fromPhone) setLastControllerTick(Date.now());
      const g = gameRef.current;

      if (action === 'start' || action === 'restart') {
        resetGame(g, true);
        return;
      }
      if (action === 'pause') {
        if (statusRef.current === 'playing') {
          setStatus('paused');
          statusRef.current = 'paused';
          emitSnapshot(g, 'paused', score, level, undefined, true);
        } else if (statusRef.current === 'paused') {
          setStatus('playing');
          statusRef.current = 'playing';
          emitSnapshot(g, 'playing', score, level, undefined, true);
        }
        return;
      }

      if (statusRef.current !== 'playing') return;

      if (g === 'snake') {
        const s = snakeStateRef.current;
        if (action === 'up' && s.dir.y === 0) s.nextDir = { x: 0, y: -1 };
        else if (action === 'down' && s.dir.y === 0) s.nextDir = { x: 0, y: 1 };
        else if (action === 'left' && s.dir.x === 0) s.nextDir = { x: -1, y: 0 };
        else if (action === 'right' && s.dir.x === 0) s.nextDir = { x: 1, y: 0 };
      } else if (g === 'pong') {
        const p = pongStateRef.current;
        if (action === 'axis' && typeof value === 'number') {
          p.targetNormY = Math.max(0, Math.min(1, value));
        } else if (action === 'up') {
          p.targetNormY = null;
          p.playerY = Math.max(8, p.playerY - 36);
        } else if (action === 'down') {
          p.targetNormY = null;
          p.playerY = Math.min(CANVAS_H - p.paddleH - 8, p.playerY + 36);
        }
      } else if (g === 'breakout') {
        const b = breakoutStateRef.current;
        if (action === 'axis' && typeof value === 'number') {
          b.targetNormX = Math.max(0, Math.min(1, value));
        } else if (action === 'left') {
          b.targetNormX = null;
          b.paddleX = Math.max(8, b.paddleX - 40);
        } else if (action === 'right') {
          b.targetNormX = null;
          b.paddleX = Math.min(CANVAS_W - b.paddleW - 8, b.paddleX + 40);
        }
      } else if (g === 'tetris') {
        const t = tetrisStateRef.current;
        if (action === 'left' && !tetrisCollides(t.board, t.piece.shape, t.piece.x - 1, t.piece.y)) {
          t.piece.x -= 1;
        } else if (action === 'right' && !tetrisCollides(t.board, t.piece.shape, t.piece.x + 1, t.piece.y)) {
          t.piece.x += 1;
        } else if (action === 'rotate' || action === 'up') {
          const rotated = rotateMatrix(t.piece.shape);
          if (!tetrisCollides(t.board, rotated, t.piece.x, t.piece.y)) {
            t.piece.shape = rotated;
            audioRef.current.wall();
          } else if (!tetrisCollides(t.board, rotated, t.piece.x - 1, t.piece.y)) {
            t.piece.x -= 1;
            t.piece.shape = rotated;
          } else if (!tetrisCollides(t.board, rotated, t.piece.x + 1, t.piece.y)) {
            t.piece.x += 1;
            t.piece.shape = rotated;
          }
        } else if (action === 'down') {
          if (!tetrisCollides(t.board, t.piece.shape, t.piece.x, t.piece.y + 1)) {
            t.piece.y += 1;
            t.score += 1;
            setScore(t.score);
          } else {
            lockTetrisPiece();
          }
        } else if (action === 'drop' || action === 'action') {
          let dropped = 0;
          while (!tetrisCollides(t.board, t.piece.shape, t.piece.x, t.piece.y + 1)) {
            t.piece.y += 1;
            dropped++;
          }
          t.score += dropped * 2;
          setScore(t.score);
          lockTetrisPiece();
        }
      } else if (g === 'flappy') {
        if (action === 'up' || action === 'action' || action === 'drop') {
          flappyStateRef.current.vy = -275;
          audioRef.current.wall();
        }
      } else if (g === 'shooter') {
        const sh = shooterStateRef.current;
        if (action === 'axis' && typeof value === 'number') {
          sh.targetNormX = Math.max(0, Math.min(1, value));
        } else if (action === 'left') {
          sh.targetNormX = null;
          sh.shipX = Math.max(28, sh.shipX - 36);
        } else if (action === 'right') {
          sh.targetNormX = null;
          sh.shipX = Math.min(CANVAS_W - 28, sh.shipX + 36);
        } else if (action === 'action' || action === 'up' || action === 'drop') {
          sh.bullets.push({ x: sh.shipX, y: CANVAS_H - 48 });
          audioRef.current.laser();
        }
      } else if (g === 'slide2048') {
        if (action === 'left' || action === 'right' || action === 'up' || action === 'down') {
          move2048(action);
        }
      } else if (g === 'memory') {
        const m = memoryStateRef.current;
        if (action === 'left') m.cursor = (m.cursor + 15) % 16;
        else if (action === 'right') m.cursor = (m.cursor + 1) % 16;
        else if (action === 'up') m.cursor = (m.cursor + 12) % 16;
        else if (action === 'down') m.cursor = (m.cursor + 4) % 16;
        else if (action === 'action' || action === 'drop') {
          if (typeof value === 'number' && value >= 0 && value < 16) {
            m.cursor = value;
            flipMemoryCard(value);
          } else {
            flipMemoryCard(m.cursor);
          }
        }
      }
    },
    [emitSnapshot, flipMemoryCard, level, lockTetrisPiece, move2048, resetGame, score, tetrisCollides]
  );

  useEffect(() => {
    return subscribeGameInput((input) => {
      if (input.gameId !== gameRef.current) {
        setSelectedGame(input.gameId);
        gameRef.current = input.gameId;
        resetGame(input.gameId, input.action === 'start' || input.action === 'restart');
        return;
      }
      handleAction(input.action, input.value, true);
    });
  }, [handleAction, resetGame, subscribeGameInput]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      const key = e.key.toLowerCase();
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' ', 'enter'].includes(key)) {
        e.preventDefault();
      }

      if (key === 'p') {
        handleAction('pause');
        return;
      }
      if (key === ' ' || key === 'enter') {
        if (statusRef.current === 'title' || statusRef.current === 'gameover') {
          handleAction('start');
        } else if (['tetris', 'flappy', 'shooter', 'memory'].includes(gameRef.current)) {
          handleAction('action');
        } else {
          handleAction('pause');
        }
        return;
      }

      if (key === 'arrowup' || key === 'w') {
        handleAction('up');
        pongStateRef.current.moveDir = -1;
      } else if (key === 'arrowdown' || key === 's') {
        handleAction('down');
        pongStateRef.current.moveDir = 1;
      } else if (key === 'arrowleft' || key === 'a') {
        handleAction('left');
        breakoutStateRef.current.moveDir = -1;
        shooterStateRef.current.moveDir = -1;
      } else if (key === 'arrowright' || key === 'd') {
        handleAction('right');
        breakoutStateRef.current.moveDir = 1;
        shooterStateRef.current.moveDir = 1;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key === 'arrowup' || key === 'w' || key === 'arrowdown' || key === 's') {
        pongStateRef.current.moveDir = 0;
      }
      if (key === 'arrowleft' || key === 'a' || key === 'arrowright' || key === 'd') {
        breakoutStateRef.current.moveDir = 0;
        shooterStateRef.current.moveDir = 0;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleAction]);

  // Direct mouse click support for Memory Match & Flappy
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (statusRef.current !== 'playing') return;
    if (gameRef.current === 'flappy') {
      handleAction('action');
      return;
    }
    if (gameRef.current === 'memory') {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * CANVAS_W;
      const y = ((e.clientY - rect.top) / rect.height) * CANVAS_H;
      const size = 82;
      const gap = 12;
      const ox = (CANVAS_W - (size * 4 + gap * 3)) / 2;
      const oy = (CANVAS_H - (size * 4 + gap * 3)) / 2;
      const col = Math.floor((x - ox) / (size + gap));
      const row = Math.floor((y - oy) / (size + gap));
      if (col >= 0 && col < 4 && row >= 0 && row < 4) {
        const idx = row * 4 + col;
        memoryStateRef.current.cursor = idx;
        flipMemoryCard(idx);
      }
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const g = gameRef.current;
      const st = statusRef.current;

      ctx.fillStyle = '#0B1114';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      if (g === 'snake') {
        const s = snakeStateRef.current;
        const cell = Math.min(
          Math.floor((CANVAS_W - 24) / s.cols),
          Math.floor((CANVAS_H - 22) / s.rows)
        );
        const ox = Math.floor((CANVAS_W - s.cols * cell) / 2);
        const oy = Math.floor((CANVAS_H - s.rows * cell) / 2);

        if (st === 'playing') {
          const stepSec = Math.max(0.058, 0.145 - (s.level - 1) * 0.011);
          s.acc += dt;
          if (s.bonus) {
            s.bonus.ttl -= dt;
            if (s.bonus.ttl <= 0) s.bonus = null;
          }
          if (s.acc >= stepSec) {
            s.acc -= stepSec;
            s.dir = s.nextDir;
            const head = {
              x: (s.body[0].x + s.dir.x + s.cols) % s.cols,
              y: (s.body[0].y + s.dir.y + s.rows) % s.rows,
            };
            if (s.body.some((seg) => seg.x === head.x && seg.y === head.y)) {
              setStatus('gameover');
              statusRef.current = 'gameover';
              audioRef.current.gameOver();
              emitSnapshot('snake', 'gameover', s.score, s.level, undefined, true);
            } else {
              s.body.unshift(head);
              if (head.x === s.food.x && head.y === s.food.y) {
                s.eaten += 1;
                s.score += 10 * s.level;
                s.level = Math.max(1, Math.floor(s.eaten / 5) + 1);
                s.food = spawnSnakeFood(s.body, s.cols, s.rows);
                if (s.eaten % 4 === 0 && !s.bonus) {
                  s.bonus = { ...spawnSnakeFood(s.body, s.cols, s.rows), ttl: 7 };
                }
                setScore(s.score);
                setLevel(s.level);
                audioRef.current.score();
                emitSnapshot('snake', 'playing', s.score, s.level, undefined, true);
              } else if (s.bonus && head.x === s.bonus.x && head.y === s.bonus.y) {
                s.score += 35 * s.level;
                s.bonus = null;
                setScore(s.score);
                audioRef.current.clearLine();
                emitSnapshot('snake', 'playing', s.score, s.level, undefined, true);
              } else {
                s.body.pop();
              }
            }
          }
        }

        ctx.strokeStyle = 'rgba(255,255,255,0.035)';
        ctx.lineWidth = 1;
        for (let x = 0; x <= s.cols; x++) {
          ctx.beginPath();
          ctx.moveTo(ox + x * cell, oy);
          ctx.lineTo(ox + x * cell, oy + s.rows * cell);
          ctx.stroke();
        }
        for (let y = 0; y <= s.rows; y++) {
          ctx.beginPath();
          ctx.moveTo(ox, oy + y * cell);
          ctx.lineTo(ox + s.cols * cell, oy + y * cell);
          ctx.stroke();
        }
        ctx.fillStyle = '#F43F5E';
        ctx.beginPath();
        ctx.arc(ox + s.food.x * cell + cell / 2, oy + s.food.y * cell + cell / 2, cell * 0.38, 0, Math.PI * 2);
        ctx.fill();
        if (s.bonus) {
          ctx.fillStyle = '#F59E0B';
          ctx.beginPath();
          ctx.arc(ox + s.bonus.x * cell + cell / 2, oy + s.bonus.y * cell + cell / 2, cell * 0.44, 0, Math.PI * 2);
          ctx.fill();
        }
        s.body.forEach((seg, idx) => {
          ctx.fillStyle = idx === 0 ? '#2DD4BF' : `rgba(16, 185, 129, ${Math.max(0.35, 1 - idx * 0.03)})`;
          ctx.beginPath();
          ctx.roundRect(ox + seg.x * cell + 2, oy + seg.y * cell + 2, cell - 4, cell - 4, idx === 0 ? 6 : 4);
          ctx.fill();
        });
      } else if (g === 'pong') {
        const p = pongStateRef.current;
        if (st === 'playing') {
          if (p.targetNormY !== null) {
            const targetY = p.targetNormY * (CANVAS_H - p.paddleH - 16) + 8;
            p.playerY += (targetY - p.playerY) * Math.min(1, dt * 22);
          } else if (p.moveDir !== 0) {
            p.playerY = Math.max(8, Math.min(CANVAS_H - p.paddleH - 8, p.playerY + p.moveDir * 320 * dt));
          }
          const aiCenter = p.aiY + p.paddleH / 2;
          const aiDiff = p.ballY - aiCenter;
          const aiSpeed = Math.min(265, 175 + (p.playerScore + p.aiScore) * 14);
          p.aiY = Math.max(8, Math.min(CANVAS_H - p.paddleH - 8, p.aiY + Math.sign(aiDiff) * Math.min(Math.abs(aiDiff), aiSpeed * dt)));
          p.ballX += p.vx * dt;
          p.ballY += p.vy * dt;
          if (p.ballY < 10 || p.ballY > CANVAS_H - 10) {
            p.vy *= -1;
            p.ballY = Math.max(10, Math.min(CANVAS_H - 10, p.ballY));
            audioRef.current.wall();
          }
          if (p.vx < 0 && p.ballX <= 36 + p.paddleW && p.ballX >= 20 && p.ballY >= p.playerY && p.ballY <= p.playerY + p.paddleH) {
            const rel = (p.ballY - (p.playerY + p.paddleH / 2)) / (p.paddleH / 2);
            p.vx = Math.min(480, Math.abs(p.vx) * 1.07);
            p.vy = rel * 280;
            audioRef.current.hit();
          }
          if (p.vx > 0 && p.ballX >= CANVAS_W - 36 - p.paddleW && p.ballX <= CANVAS_W - 20 && p.ballY >= p.aiY && p.ballY <= p.aiY + p.paddleH) {
            const rel = (p.ballY - (p.aiY + p.paddleH / 2)) / (p.paddleH / 2);
            p.vx = -Math.min(480, Math.abs(p.vx) * 1.07);
            p.vy = rel * 260;
            audioRef.current.hit();
          }
          if (p.ballX < 0) {
            p.aiScore += 1;
            setOpponentScore(p.aiScore);
            p.ballX = CANVAS_W / 2;
            p.ballY = CANVAS_H / 2;
            p.vx = 250;
            p.vy = (Math.random() - 0.5) * 180;
            audioRef.current.wall();
            if (p.aiScore >= 7) {
              setStatus('gameover');
              statusRef.current = 'gameover';
              audioRef.current.gameOver();
              emitSnapshot('pong', 'gameover', p.playerScore, 1, { opponentScore: p.aiScore }, true);
            } else emitSnapshot('pong', 'playing', p.playerScore, 1, { opponentScore: p.aiScore }, true);
          } else if (p.ballX > CANVAS_W) {
            p.playerScore += 1;
            setScore(p.playerScore);
            p.ballX = CANVAS_W / 2;
            p.ballY = CANVAS_H / 2;
            p.vx = -250;
            p.vy = (Math.random() - 0.5) * 180;
            audioRef.current.score();
            if (p.playerScore >= 7) {
              setStatus('gameover');
              statusRef.current = 'gameover';
              audioRef.current.clearLine();
              emitSnapshot('pong', 'gameover', p.playerScore, 1, { opponentScore: p.aiScore }, true);
            } else emitSnapshot('pong', 'playing', p.playerScore, 1, { opponentScore: p.aiScore }, true);
          }
        }
        ctx.strokeStyle = 'rgba(148,163,184,0.22)';
        ctx.setLineDash([8, 10]);
        ctx.beginPath();
        ctx.moveTo(CANVAS_W / 2, 16);
        ctx.lineTo(CANVAS_W / 2, CANVAS_H - 16);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.font = '700 54px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(p.playerScore), CANVAS_W / 2 - 70, 74);
        ctx.fillText(String(p.aiScore), CANVAS_W / 2 + 70, 74);
        ctx.fillStyle = '#14B8A6';
        ctx.beginPath();
        ctx.roundRect(24, p.playerY, p.paddleW, p.paddleH, 6);
        ctx.fill();
        ctx.fillStyle = '#F43F5E';
        ctx.beginPath();
        ctx.roundRect(CANVAS_W - 36, p.aiY, p.paddleW, p.paddleH, 6);
        ctx.fill();
        ctx.fillStyle = '#F8FAFC';
        ctx.beginPath();
        ctx.arc(p.ballX, p.ballY, 8, 0, Math.PI * 2);
        ctx.fill();
      } else if (g === 'breakout') {
        const b = breakoutStateRef.current;
        if (st === 'playing') {
          if (b.targetNormX !== null) {
            const targetX = b.targetNormX * (CANVAS_W - b.paddleW - 16) + 8;
            b.paddleX += (targetX - b.paddleX) * Math.min(1, dt * 22);
          } else if (b.moveDir !== 0) {
            b.paddleX = Math.max(8, Math.min(CANVAS_W - b.paddleW - 8, b.paddleX + b.moveDir * 390 * dt));
          }
          b.ballX += b.vx * dt;
          b.ballY += b.vy * dt;
          if (b.ballX < 9 || b.ballX > CANVAS_W - 9) {
            b.vx *= -1;
            b.ballX = Math.max(9, Math.min(CANVAS_W - 9, b.ballX));
            audioRef.current.wall();
          }
          if (b.ballY < 9) {
            b.vy *= -1;
            b.ballY = 9;
            audioRef.current.wall();
          }
          if (b.vy > 0 && b.ballY >= CANVAS_H - 36 && b.ballY <= CANVAS_H - 18 && b.ballX >= b.paddleX - 4 && b.ballX <= b.paddleX + b.paddleW + 4) {
            const hitRel = (b.ballX - (b.paddleX + b.paddleW / 2)) / (b.paddleW / 2);
            const speed = Math.min(440, Math.hypot(b.vx, b.vy) * 1.02);
            b.vx = hitRel * speed * 0.85;
            b.vy = -Math.max(180, Math.sqrt(Math.max(10000, speed * speed - b.vx * b.vx)));
            audioRef.current.hit();
          }
          for (let i = b.bricks.length - 1; i >= 0; i--) {
            const br = b.bricks[i];
            if (b.ballX >= br.x - 6 && b.ballX <= br.x + br.w + 6 && b.ballY >= br.y - 6 && b.ballY <= br.y + br.h + 6) {
              b.vy *= -1;
              br.hp -= 1;
              if (br.hp <= 0) {
                b.bricks.splice(i, 1);
                b.score += 15 * b.level;
                setScore(b.score);
                audioRef.current.score();
              } else audioRef.current.hit();
              emitSnapshot('breakout', 'playing', b.score, b.level, { lives: b.lives });
              break;
            }
          }
          if (b.bricks.length === 0) {
            b.level += 1;
            b.bricks = initBricks(b.level);
            b.ballX = CANVAS_W / 2;
            b.ballY = CANVAS_H - 64;
            b.vy = -(255 + b.level * 18);
            setLevel(b.level);
            audioRef.current.clearLine();
            emitSnapshot('breakout', 'playing', b.score, b.level, { lives: b.lives }, true);
          }
          if (b.ballY > CANVAS_H + 10) {
            b.lives -= 1;
            setLives(b.lives);
            if (b.lives <= 0) {
              setStatus('gameover');
              statusRef.current = 'gameover';
              audioRef.current.gameOver();
              emitSnapshot('breakout', 'gameover', b.score, b.level, { lives: 0 }, true);
            } else {
              b.ballX = CANVAS_W / 2;
              b.ballY = CANVAS_H - 64;
              b.vx = 210 * (Math.random() > 0.5 ? 1 : -1);
              b.vy = -255;
              audioRef.current.wall();
              emitSnapshot('breakout', 'playing', b.score, b.level, { lives: b.lives }, true);
            }
          }
        }
        for (const br of b.bricks) {
          ctx.fillStyle = br.color;
          ctx.globalAlpha = br.hp > 1 ? 1 : 0.88;
          ctx.beginPath();
          ctx.roundRect(br.x, br.y, br.w, br.h, 4);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.roundRect(b.paddleX, CANVAS_H - 30, b.paddleW, 12, 6);
        ctx.fill();
        ctx.fillStyle = '#F8FAFC';
        ctx.beginPath();
        ctx.arc(b.ballX, b.ballY, 7, 0, Math.PI * 2);
        ctx.fill();
      } else if (g === 'tetris') {
        const t = tetrisStateRef.current;
        const cell = 20;
        const ox = Math.floor((CANVAS_W - t.cols * cell) / 2);
        const oy = Math.floor((CANVAS_H - t.rows * cell) / 2);
        if (st === 'playing') {
          const dropSec = Math.max(0.12, 0.72 - (t.level - 1) * 0.065);
          t.acc += dt;
          if (t.acc >= dropSec) {
            t.acc -= dropSec;
            if (!tetrisCollides(t.board, t.piece.shape, t.piece.x, t.piece.y + 1)) t.piece.y += 1;
            else lockTetrisPiece();
          }
        }
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(ox - 2, oy - 2, t.cols * cell + 4, t.rows * cell + 4);
        for (let r = 0; r < t.rows; r++) {
          for (let c = 0; c < t.cols; c++) {
            const fill = t.board[r][c];
            if (fill) {
              ctx.fillStyle = fill;
              ctx.beginPath();
              ctx.roundRect(ox + c * cell + 1, oy + r * cell + 1, cell - 2, cell - 2, 3);
              ctx.fill();
            } else {
              ctx.strokeStyle = 'rgba(255,255,255,0.04)';
              ctx.strokeRect(ox + c * cell, oy + r * cell, cell, cell);
            }
          }
        }
        let ghostY = t.piece.y;
        while (!tetrisCollides(t.board, t.piece.shape, t.piece.x, ghostY + 1)) ghostY++;
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        t.piece.shape.forEach((row, r) =>
          row.forEach((val, c) => {
            if (val && ghostY + r >= 0) {
              ctx.beginPath();
              ctx.roundRect(ox + (t.piece.x + c) * cell + 2, oy + (ghostY + r) * cell + 2, cell - 4, cell - 4, 3);
              ctx.fill();
            }
          })
        );
        ctx.fillStyle = t.piece.color;
        t.piece.shape.forEach((row, r) =>
          row.forEach((val, c) => {
            if (val && t.piece.y + r >= 0) {
              ctx.beginPath();
              ctx.roundRect(ox + (t.piece.x + c) * cell + 1, oy + (t.piece.y + r) * cell + 1, cell - 2, cell - 2, 3);
              ctx.fill();
            }
          })
        );
        const nx = ox + t.cols * cell + 36;
        const ny = oy + 24;
        ctx.fillStyle = 'rgba(148,163,184,0.65)';
        ctx.font = '600 11px "DM Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('Next', nx, ny - 8);
        const nextShape = TETROMINOES[t.nextIdx];
        ctx.fillStyle = nextShape.color;
        nextShape.shape.forEach((row, r) =>
          row.forEach((val, c) => {
            if (val) {
              ctx.beginPath();
              ctx.roundRect(nx + c * 16, ny + r * 16, 14, 14, 3);
              ctx.fill();
            }
          })
        );
      } else if (g === 'flappy') {
        const f = flappyStateRef.current;
        if (st === 'playing') {
          f.vy += 690 * dt;
          f.y += f.vy * dt;
          f.spawnAcc += dt;
          if (f.spawnAcc >= 1.55) {
            f.spawnAcc = 0;
            const gapH = 128;
            const gapY = 85 + Math.random() * (CANVAS_H - 170 - gapH);
            f.pipes.push({ x: CANVAS_W + 40, gapY, gapH, scored: false });
          }
          for (let i = f.pipes.length - 1; i >= 0; i--) {
            const p = f.pipes[i];
            p.x -= 190 * dt;
            if (!p.scored && p.x + 56 < 160) {
              p.scored = true;
              f.score += 1;
              setScore(f.score);
              audioRef.current.score();
              emitSnapshot('flappy', 'playing', f.score, 1, undefined, true);
            }
            if (
              160 + 13 > p.x &&
              160 - 13 < p.x + 56 &&
              (f.y - 13 < p.gapY || f.y + 13 > p.gapY + p.gapH)
            ) {
              setStatus('gameover');
              statusRef.current = 'gameover';
              audioRef.current.gameOver();
              emitSnapshot('flappy', 'gameover', f.score, 1, undefined, true);
            }
            if (p.x < -70) f.pipes.splice(i, 1);
          }
          if (f.y < 14 || f.y > CANVAS_H - 14) {
            setStatus('gameover');
            statusRef.current = 'gameover';
            audioRef.current.gameOver();
            emitSnapshot('flappy', 'gameover', f.score, 1, undefined, true);
          }
        }
        // Draw pipes
        for (const p of f.pipes) {
          ctx.fillStyle = '#0D9488';
          ctx.beginPath();
          ctx.roundRect(p.x, 0, 56, p.gapY, [0, 0, 8, 8]);
          ctx.fill();
          ctx.beginPath();
          ctx.roundRect(p.x, p.gapY + p.gapH, 56, CANVAS_H - (p.gapY + p.gapH), [8, 8, 0, 0]);
          ctx.fill();
        }
        // Bird
        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.arc(160, f.y, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(166, f.y - 4, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (g === 'shooter') {
        const sh = shooterStateRef.current;
        if (st === 'playing') {
          if (sh.targetNormX !== null) {
            const tx = sh.targetNormX * (CANVAS_W - 60) + 30;
            sh.shipX += (tx - sh.shipX) * Math.min(1, dt * 22);
          } else if (sh.moveDir !== 0) {
            sh.shipX = Math.max(28, Math.min(CANVAS_W - 28, sh.shipX + sh.moveDir * 350 * dt));
          }
          sh.fireAcc += dt;
          if (sh.fireAcc >= 0.24) {
            sh.fireAcc = 0;
            sh.bullets.push({ x: sh.shipX, y: CANVAS_H - 48 });
          }
          sh.spawnAcc += dt;
          if (sh.spawnAcc >= Math.max(0.32, 0.9 - sh.level * 0.08)) {
            sh.spawnAcc = 0;
            const colors = ['#F43F5E', '#F97316', '#A855F7', '#EC4899'];
            sh.enemies.push({
              x: 34 + Math.random() * (CANVAS_W - 68),
              y: -24,
              vy: 85 + Math.random() * 65 + sh.level * 12,
              r: 16,
              color: colors[Math.floor(Math.random() * colors.length)],
            });
          }
          for (let i = sh.bullets.length - 1; i >= 0; i--) {
            sh.bullets[i].y -= 490 * dt;
            if (sh.bullets[i].y < -12) sh.bullets.splice(i, 1);
          }
          for (let i = sh.enemies.length - 1; i >= 0; i--) {
            const e = sh.enemies[i];
            e.y += e.vy * dt;
            let hit = false;
            for (let j = sh.bullets.length - 1; j >= 0; j--) {
              const bl = sh.bullets[j];
              if (Math.hypot(bl.x - e.x, bl.y - e.y) < e.r + 6) {
                sh.bullets.splice(j, 1);
                hit = true;
                sh.score += 20;
                sh.level = Math.max(1, Math.floor(sh.score / 200) + 1);
                setScore(sh.score);
                setLevel(sh.level);
                audioRef.current.score();
                emitSnapshot('shooter', 'playing', sh.score, sh.level, { lives: sh.lives });
                break;
              }
            }
            if (hit) {
              sh.enemies.splice(i, 1);
              continue;
            }
            if (e.y > CANVAS_H - 18 || Math.hypot(e.x - sh.shipX, e.y - (CANVAS_H - 34)) < e.r + 16) {
              sh.enemies.splice(i, 1);
              sh.lives -= 1;
              setLives(sh.lives);
              audioRef.current.wall();
              if (sh.lives <= 0) {
                setStatus('gameover');
                statusRef.current = 'gameover';
                audioRef.current.gameOver();
                emitSnapshot('shooter', 'gameover', sh.score, sh.level, { lives: 0 }, true);
              } else {
                emitSnapshot('shooter', 'playing', sh.score, sh.level, { lives: sh.lives }, true);
              }
            }
          }
        }
        // Enemies
        for (const e of sh.enemies) {
          ctx.fillStyle = e.color;
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
          ctx.fill();
        }
        // Bullets
        ctx.fillStyle = '#38BDF8';
        for (const bl of sh.bullets) {
          ctx.fillRect(bl.x - 2, bl.y - 8, 4, 14);
        }
        // Player ship
        ctx.fillStyle = '#2DD4BF';
        ctx.beginPath();
        ctx.moveTo(sh.shipX, CANVAS_H - 48);
        ctx.lineTo(sh.shipX - 18, CANVAS_H - 18);
        ctx.lineTo(sh.shipX + 18, CANVAS_H - 18);
        ctx.closePath();
        ctx.fill();
      } else if (g === 'slide2048') {
        const s = slide2048Ref.current;
        const size = 86;
        const gap = 10;
        const total = size * 4 + gap * 3;
        const ox = Math.floor((CANVAS_W - total) / 2);
        const oy = Math.floor((CANVAS_H - total) / 2);
        ctx.fillStyle = '#0F172A';
        ctx.beginPath();
        ctx.roundRect(ox - 12, oy - 12, total + 24, total + 24, 14);
        ctx.fill();

        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 4; c++) {
            const val = s.grid[r][c];
            ctx.fillStyle = TILE_COLORS[val] || '#10B981';
            ctx.beginPath();
            ctx.roundRect(ox + c * (size + gap), oy + r * (size + gap), size, size, 10);
            ctx.fill();
            if (val > 0) {
              ctx.fillStyle = '#F8FAFC';
              ctx.font = `700 ${val >= 1024 ? 24 : 30}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(String(val), ox + c * (size + gap) + size / 2, oy + r * (size + gap) + size / 2);
            }
          }
        }
        ctx.textBaseline = 'alphabetic';
      } else if (g === 'memory') {
        const m = memoryStateRef.current;
        const size = 82;
        const gap = 12;
        const total = size * 4 + gap * 3;
        const ox = Math.floor((CANVAS_W - total) / 2);
        const oy = Math.floor((CANVAS_H - total) / 2);
        m.cards.forEach((card, idx) => {
          const r = Math.floor(idx / 4);
          const c = idx % 4;
          const x = ox + c * (size + gap);
          const y = oy + r * (size + gap);
          const faceUp = card.flipped || card.matched;
          ctx.fillStyle = card.matched ? '#0D9488' : faceUp ? '#334155' : '#1E293B';
          ctx.beginPath();
          ctx.roundRect(x, y, size, size, 12);
          ctx.fill();
          if (idx === m.cursor) {
            ctx.strokeStyle = '#2DD4BF';
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.lineWidth = 1;
          }
          ctx.fillStyle = faceUp ? '#F8FAFC' : 'rgba(148,163,184,0.35)';
          ctx.font = '700 32px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(faceUp ? card.sym : '?', x + size / 2, y + size / 2);
        });
        ctx.textBaseline = 'alphabetic';
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [emitSnapshot, initBricks, lockTetrisPiece, spawnSnakeFood, tetrisCollides]);

  const currentMeta = GAMES.find((g) => g.id === selectedGame)!;
  const phoneRecentlyActive = Date.now() - lastControllerTick < 4000;

  return (
    <div className="max-w-5xl w-full mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-display font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Gamepad2 className="w-5 h-5 text-teal-600 dark:text-teal-400" />
            LocalDesk Arcade · 8 Games
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Play on your desktop with keyboard or control every game wirelessly from your phone&apos;s Games tab.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <Smartphone className={`w-3.5 h-3.5 ${isPaired ? 'text-teal-600 dark:text-teal-400' : ''}`} />
            <span>
              {isPaired
                ? phoneRecentlyActive
                  ? `Controller active · ${peerName || 'Phone'}`
                  : 'Phone ready · Open Games tab'
                : 'Keyboard mode · Pair phone for remote pad'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSoundOn((v) => !v)}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#12191C] text-slate-600 dark:text-slate-300 hover:border-teal-500 transition-colors"
            title={soundOn ? 'Mute Arcade Sound' : 'Unmute Arcade Sound'}
            aria-label={soundOn ? 'Mute Arcade Sound' : 'Unmute Arcade Sound'}
          >
            {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* 8-Game Selector Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {GAMES.map((game) => {
          const active = selectedGame === game.id;
          return (
            <button
              key={game.id}
              type="button"
              onClick={() => {
                setSelectedGame(game.id);
                gameRef.current = game.id;
                onSelectGame(game.id);
                resetGame(game.id, false);
              }}
              className={`text-left p-3.5 rounded-2xl border transition-all bg-white dark:bg-[#12191C] ${
                active
                  ? 'border-teal-600 dark:border-teal-400 ring-1 ring-teal-500/30'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display font-semibold text-sm text-slate-900 dark:text-white truncate">
                  {game.title}
                </span>
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: game.accent }}
                />
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-2">
                {game.tagline}
              </p>
              <div className="mt-2 text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums flex items-center gap-1">
                <Trophy className="w-3 h-3 text-amber-500" />
                Best {highScores[game.id]}
              </div>
            </button>
          );
        })}
      </div>

      {/* Arena */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-5 text-xs tabular-nums">
            <div>
              <span className="text-slate-500 dark:text-slate-400 mr-1.5">Score</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white text-sm">
                {score}
              </span>
            </div>
            {selectedGame === 'pong' && (
              <div>
                <span className="text-slate-500 dark:text-slate-400 mr-1.5">AI</span>
                <span className="font-mono font-semibold text-rose-500 text-sm">
                  {opponentScore}
                </span>
              </div>
            )}
            {(selectedGame === 'breakout' || selectedGame === 'shooter') && (
              <div>
                <span className="text-slate-500 dark:text-slate-400 mr-1.5">Lives</span>
                <span className="font-mono font-semibold text-amber-500 text-sm">{lives}</span>
              </div>
            )}
            <div>
              <span className="text-slate-500 dark:text-slate-400 mr-1.5">Level</span>
              <span className="font-mono font-semibold text-teal-600 dark:text-teal-400 text-sm">
                {level}
              </span>
            </div>
            <div className="hidden sm:block">
              <span className="text-slate-500 dark:text-slate-400 mr-1.5">Best</span>
              <span className="font-mono font-semibold text-amber-600 dark:text-amber-400 text-sm">
                {highScores[selectedGame]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {status === 'playing' ? (
              <button
                type="button"
                onClick={() => handleAction('pause')}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleAction(status === 'paused' ? 'pause' : 'start')}
                className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                {status === 'paused' ? 'Resume' : status === 'gameover' ? 'Play Again' : 'Start'}
              </button>
            )}
            <button
              type="button"
              onClick={() => resetGame(selectedGame, true)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restart
            </button>
          </div>
        </div>

        <div className="relative bg-[#0B1114] flex items-center justify-center p-4">
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            onClick={handleCanvasClick}
            className="w-full max-w-[640px] h-auto rounded-xl border border-slate-800/80 block cursor-pointer"
          />

          {status !== 'playing' && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#0B1114]/75 backdrop-blur-[2px] p-4">
              <div className="max-w-sm w-full rounded-2xl border border-slate-700/80 bg-[#12191C]/95 text-slate-100 p-6 text-center space-y-4 shadow-2xl">
                <div className="space-y-1">
                  <h2 className="font-display text-xl font-semibold">
                    {status === 'paused'
                      ? 'Paused'
                      : status === 'gameover'
                      ? selectedGame === 'pong' && score >= 7
                        ? 'You Won!'
                        : selectedGame === 'memory'
                        ? 'Board Cleared!'
                        : 'Game Over'
                      : currentMeta.title}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {status === 'gameover'
                      ? `Final Score: ${score} · Best: ${highScores[selectedGame]}`
                      : currentMeta.tagline}
                  </p>
                </div>

                <div className="text-[11px] text-slate-400 space-y-1 border-t border-slate-800 pt-3">
                  <div>{currentMeta.keysHint}</div>
                  <div className="text-teal-400">{currentMeta.phoneHint}</div>
                </div>

                <button
                  type="button"
                  onClick={() => handleAction(status === 'paused' ? 'pause' : 'start')}
                  className="w-full min-h-[44px] rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Play className="w-4 h-4" />
                  {status === 'paused' ? 'Resume Game' : status === 'gameover' ? 'Play Again' : 'Start Game'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <span>{currentMeta.keysHint}</span>
          <span>{currentMeta.phoneHint}</span>
        </div>
      </div>
    </div>
  );
};
