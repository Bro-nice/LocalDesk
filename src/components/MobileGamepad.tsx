import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Gamepad2,
  Move,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Trophy,
  Zap,
} from 'lucide-react';
import {
  ArcadeGameId,
  ArcadeInputAction,
  ArcadeStateSnapshot,
} from '../types/bridge';

interface MobileGamepadProps {
  isConnected: boolean;
  remoteGameState: ArcadeStateSnapshot | null;
  onSelectGame: (gameId: ArcadeGameId) => void;
  onSendInput: (gameId: ArcadeGameId, action: ArcadeInputAction, value?: number) => void;
}

const GAME_OPTIONS: { id: ArcadeGameId; label: string; styleLabel: string }[] = [
  { id: 'snake', label: 'Snake', styleLabel: 'Swipe Steering' },
  { id: 'pong', label: 'Pong', styleLabel: 'Vertical Slider' },
  { id: 'breakout', label: 'Breakout', styleLabel: 'Horizontal Track' },
  { id: 'tetris', label: 'Tetris', styleLabel: 'Split Handheld' },
  { id: 'flappy', label: 'Flappy', styleLabel: 'Tap Zone' },
  { id: 'shooter', label: 'Shooter', styleLabel: 'Flight Stick + Fire' },
  { id: 'slide2048', label: '2048', styleLabel: '4-Way Swipe Board' },
  { id: 'memory', label: 'Memory', styleLabel: '4×4 Touch Grid' },
];

function buzz(ms = 12) {
  try {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(ms);
    }
  } catch {
    // Ignore unsupported vibration API
  }
}

export const MobileGamepad: React.FC<MobileGamepadProps> = ({
  isConnected,
  remoteGameState,
  onSelectGame,
  onSendInput,
}) => {
  const [activeGame, setActiveGame] = useState<ArcadeGameId>(
    remoteGameState?.gameId || 'snake'
  );
  const [sliderNorm, setSliderNorm] = useState(0.5);
  const [lastSwipeDir, setLastSwipeDir] = useState<'up' | 'down' | 'left' | 'right' | null>(null);
  const [lastFlippedIdx, setLastFlippedIdx] = useState<number | null>(null);
  const lastAxisSentRef = useRef(0);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const syncedGame = remoteGameState?.gameId || activeGame;
  const currentOption =
    GAME_OPTIONS.find((g) => g.id === syncedGame) || GAME_OPTIONS[0];
  const isPlaying = remoteGameState?.status === 'playing';
  const isPaused = remoteGameState?.status === 'paused';

  const handleSelect = (gameId: ArcadeGameId) => {
    buzz(16);
    setActiveGame(gameId);
    setLastSwipeDir(null);
    setLastFlippedIdx(null);
    onSelectGame(gameId);
  };

  const trigger = (action: ArcadeInputAction, value?: number) => {
    buzz(action === 'start' || action === 'restart' ? 22 : 10);
    onSendInput(syncedGame, action, value);
  };

  const handleSliderPointer = (e: React.PointerEvent<HTMLDivElement>, vertical: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = vertical
      ? (e.clientY - rect.top) / Math.max(1, rect.height)
      : (e.clientX - rect.left) / Math.max(1, rect.width);
    const clamped = Math.max(0, Math.min(1, raw));
    setSliderNorm(clamped);
    const now = performance.now();
    if (now - lastAxisSentRef.current >= 22) {
      lastAxisSentRef.current = now;
      onSendInput(syncedGame, 'axis', clamped);
    }
  };

  const handleSwipeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    swipeStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleSwipeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const threshold = 22;
    if (Math.abs(dx) < threshold && Math.abs(dy) < threshold) return;
    const dir: 'up' | 'down' | 'left' | 'right' =
      Math.abs(dx) > Math.abs(dy)
        ? dx > 0
          ? 'right'
          : 'left'
        : dy > 0
        ? 'down'
        : 'up';
    setLastSwipeDir(dir);
    trigger(dir);
    window.setTimeout(() => setLastSwipeDir((c) => (c === dir ? null : c)), 350);
  };

  return (
    <div className="space-y-4">
      {/* Live Score & Game Switcher */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gamepad2 className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span className="font-display font-semibold text-sm text-slate-900 dark:text-white">
              {currentOption.label} · {currentOption.styleLabel}
            </span>
          </div>
          <span
            className={`text-[11px] font-medium ${
              isConnected ? 'text-teal-600 dark:text-teal-400' : 'text-amber-500'
            }`}
          >
            {isConnected ? 'Connected' : 'Pair Laptop'}
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {GAME_OPTIONS.map((g) => {
            const active = syncedGame === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => handleSelect(g.id)}
                className={`min-h-[38px] rounded-xl text-[11px] font-medium border transition-colors ${
                  active
                    ? 'bg-teal-600 border-teal-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900'
                }`}
              >
                {g.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-100 dark:border-slate-800 tabular-nums">
          <div className="flex items-center gap-4">
            <span>
              <span className="text-slate-500 mr-1">Score</span>
              <strong className="font-mono text-slate-900 dark:text-white">
                {remoteGameState?.score ?? 0}
              </strong>
            </span>
            {syncedGame === 'pong' && (
              <span>
                <span className="text-slate-500 mr-1">AI</span>
                <strong className="font-mono text-rose-500">
                  {remoteGameState?.opponentScore ?? 0}
                </strong>
              </span>
            )}
            <span>
              <span className="text-slate-500 mr-1">Lv</span>
              <strong className="font-mono text-teal-600 dark:text-teal-400">
                {remoteGameState?.level ?? 1}
              </strong>
            </span>
          </div>
          <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-mono">
            <Trophy className="w-3.5 h-3.5" />
            {remoteGameState?.highScore ?? 0}
          </span>
        </div>
      </div>

      {/* Play / Pause / Restart */}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => trigger(isPlaying || isPaused ? 'pause' : 'start')}
          className="min-h-[46px] rounded-xl bg-teal-600 hover:bg-teal-500 active:scale-[0.98] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-transform"
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          {isPlaying ? 'Pause' : isPaused ? 'Resume' : 'Start Game'}
        </button>
        <button
          type="button"
          onClick={() => trigger('restart')}
          className="min-h-[46px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#12191C] active:scale-[0.98] text-sm font-medium flex items-center justify-center gap-2 transition-transform"
        >
          <RotateCcw className="w-4 h-4" />
          Restart
        </button>
      </div>

      {/* UNIQUE PER-GAME CONTROL SYSTEMS */}

      {/* 1. Snake Neo: Swipe Steering Pad */}
      {syncedGame === 'snake' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
          <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400 text-center">
            Swipe anywhere in any direction to turn the snake
          </div>
          <div
            onPointerDown={handleSwipeStart}
            onPointerUp={handleSwipeEnd}
            className="h-56 w-full rounded-2xl border-2 border-dashed border-emerald-500/40 bg-emerald-500/5 flex flex-col items-center justify-center gap-2 select-none touch-none"
          >
            <Move className={`w-9 h-9 text-emerald-600 dark:text-emerald-400 transition-transform ${
              lastSwipeDir === 'up'
                ? '-translate-y-4'
                : lastSwipeDir === 'down'
                ? 'translate-y-4'
                : lastSwipeDir === 'left'
                ? '-translate-x-4'
                : lastSwipeDir === 'right'
                ? 'translate-x-4'
                : ''
            }`} />
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 uppercase tracking-wide">
              {lastSwipeDir ? `Turning ${lastSwipeDir}` : 'Swipe Up / Down / Left / Right'}
            </span>
          </div>
        </div>
      )}

      {/* 2. Pong Duel: Tall Vertical Analog Paddle Slider */}
      {syncedGame === 'pong' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
          <div className="text-xs font-medium text-teal-600 dark:text-teal-400 text-center">
            Drag vertically to glide your Pong paddle
          </div>
          <div
            role="slider"
            aria-label="Pong Vertical Paddle"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(sliderNorm * 100)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSliderPointer(e, true);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 0) return;
              handleSliderPointer(e, true);
            }}
            className="relative h-64 w-full rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden select-none touch-none"
          >
            <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-1 bg-teal-500/20" />
            <div
              className="absolute inset-x-6 h-14 rounded-2xl bg-teal-600 shadow-lg flex items-center justify-center text-white text-xs font-semibold pointer-events-none"
              style={{ top: `calc(${sliderNorm * 100}% - ${sliderNorm * 56}px)` }}
            >
              PADDLE
            </div>
          </div>
        </div>
      )}

      {/* 3. Brick Breaker: Wide Horizontal Paddle Track */}
      {syncedGame === 'breakout' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
          <div className="text-xs font-medium text-amber-600 dark:text-amber-400 text-center">
            Slide smoothly left &amp; right to bounce the ball
          </div>
          <div
            role="slider"
            aria-label="Breakout Horizontal Paddle"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(sliderNorm * 100)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSliderPointer(e, false);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 0) return;
              handleSliderPointer(e, false);
            }}
            className="relative h-32 w-full rounded-2xl bg-amber-500/10 border border-amber-500/30 overflow-hidden select-none touch-none"
          >
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1 bg-amber-500/25" />
            <div
              className="absolute inset-y-4 w-24 rounded-2xl bg-amber-500 shadow-lg flex items-center justify-center text-white text-xs font-semibold pointer-events-none"
              style={{ left: `calc(${sliderNorm * 100}% - ${sliderNorm * 96}px)` }}
            >
              BAR
            </div>
          </div>
        </div>
      )}

      {/* 4. Tetris Drop: Split Handheld Console Layout */}
      {syncedGame === 'tetris' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4">
          <div className="grid grid-cols-2 gap-3 select-none touch-none">
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-label="Move Left"
                  onPointerDown={() => trigger('left')}
                  className="min-h-[68px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-indigo-600 active:text-white flex items-center justify-center"
                >
                  <ArrowLeft className="w-7 h-7" />
                </button>
                <button
                  type="button"
                  aria-label="Move Right"
                  onPointerDown={() => trigger('right')}
                  className="min-h-[68px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-indigo-600 active:text-white flex items-center justify-center"
                >
                  <ArrowRight className="w-7 h-7" />
                </button>
              </div>
              <button
                type="button"
                onPointerDown={() => trigger('down')}
                className="w-full min-h-[56px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-indigo-600 active:text-white text-xs font-semibold flex items-center justify-center gap-1"
              >
                <ArrowDown className="w-5 h-5" />
                Soft Drop
              </button>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onPointerDown={() => trigger('rotate')}
                className="w-full min-h-[68px] rounded-2xl bg-indigo-600 active:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <RotateCw className="w-5 h-5" />
                Rotate
              </button>
              <button
                type="button"
                onPointerDown={() => trigger('drop')}
                className="w-full min-h-[56px] rounded-2xl bg-teal-600 active:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <ChevronDown className="w-5 h-5" />
                Hard Drop
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 5. Flappy Dash: Giant Full-Width Arcade Tap Zone */}
      {syncedGame === 'flappy' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4">
          <button
            type="button"
            onPointerDown={() => trigger('action')}
            className="w-full h-56 rounded-2xl bg-cyan-600 active:bg-cyan-500 active:scale-[0.98] text-white text-xl font-display font-semibold flex flex-col items-center justify-center gap-2 shadow-lg transition-transform select-none touch-none"
          >
            <Zap className="w-10 h-10" />
            TAP TO FLAP
          </button>
        </div>
      )}

      {/* 6. Space Shooter: Flight Stick Slider + Dedicated Fire Trigger */}
      {syncedGame === 'shooter' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
          <div
            role="slider"
            aria-label="Ship Flight Slider"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(sliderNorm * 100)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSliderPointer(e, false);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 0) return;
              handleSliderPointer(e, false);
            }}
            className="relative h-24 w-full rounded-2xl bg-rose-500/10 border border-rose-500/30 overflow-hidden select-none touch-none"
          >
            <div
              className="absolute inset-y-3 w-20 rounded-xl bg-rose-600 shadow-lg flex items-center justify-center text-white text-xs font-semibold pointer-events-none"
              style={{ left: `calc(${sliderNorm * 100}% - ${sliderNorm * 80}px)` }}
            >
              SHIP
            </div>
          </div>
          <button
            type="button"
            onPointerDown={() => trigger('action')}
            className="w-full min-h-[68px] rounded-2xl bg-rose-600 active:bg-rose-500 active:scale-[0.98] text-white text-base font-display font-semibold flex items-center justify-center gap-2 shadow-lg transition-transform select-none touch-none"
          >
            <Zap className="w-5 h-5" />
            FIRE LASER
          </button>
        </div>
      )}

      {/* 7. 2048 Slide: Dedicated 4-Way Swipe Board */}
      {syncedGame === 'slide2048' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
          <div className="text-xs font-medium text-amber-600 dark:text-amber-400 text-center">
            Swipe across the board to slide &amp; merge tiles
          </div>
          <div
            onPointerDown={handleSwipeStart}
            onPointerUp={handleSwipeEnd}
            className="h-56 w-full rounded-2xl bg-amber-500/10 border-2 border-dashed border-amber-500/40 flex flex-col items-center justify-center gap-2 select-none touch-none"
          >
            <span className="font-mono text-3xl font-bold text-amber-600 dark:text-amber-400">
              {lastSwipeDir ? lastSwipeDir.toUpperCase() : '2048'}
            </span>
            <span className="text-xs text-amber-700 dark:text-amber-300">
              Swipe in any direction
            </span>
          </div>
        </div>
      )}

      {/* 8. Memory Match: Direct 4x4 Touch Card Grid */}
      {syncedGame === 'memory' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-2.5">
          <div className="text-xs font-medium text-violet-600 dark:text-violet-400 text-center">
            Tap any tile to flip that exact card on your laptop
          </div>
          <div className="grid grid-cols-4 gap-2 select-none touch-none">
            {Array.from({ length: 16 }, (_, idx) => (
              <button
                key={idx}
                type="button"
                onPointerDown={() => {
                  setLastFlippedIdx(idx);
                  trigger('action', idx);
                }}
                className={`min-h-[56px] rounded-xl border text-sm font-mono font-semibold transition-colors ${
                  lastFlippedIdx === idx
                    ? 'bg-violet-600 border-violet-500 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 active:bg-violet-600 active:text-white'
                }`}
              >
                {idx + 1}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
