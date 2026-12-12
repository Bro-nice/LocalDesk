import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  Gamepad2,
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

const GAME_OPTIONS: {
  id: ArcadeGameId;
  label: string;
  mode: 'dpad' | 'slider' | 'tap';
}[] = [
  { id: 'snake', label: 'Snake', mode: 'dpad' },
  { id: 'pong', label: 'Pong', mode: 'slider' },
  { id: 'breakout', label: 'Breakout', mode: 'slider' },
  { id: 'tetris', label: 'Tetris', mode: 'dpad' },
  { id: 'flappy', label: 'Flappy', mode: 'tap' },
  { id: 'shooter', label: 'Shooter', mode: 'slider' },
  { id: 'slide2048', label: '2048', mode: 'dpad' },
  { id: 'memory', label: 'Memory', mode: 'dpad' },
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
  const lastAxisSentRef = useRef(0);

  const syncedGame = remoteGameState?.gameId || activeGame;
  const currentOption =
    GAME_OPTIONS.find((g) => g.id === syncedGame) || GAME_OPTIONS[0];
  const isPlaying = remoteGameState?.status === 'playing';
  const isPaused = remoteGameState?.status === 'paused';

  const handleSelect = (gameId: ArcadeGameId) => {
    buzz(16);
    setActiveGame(gameId);
    onSelectGame(gameId);
  };

  const trigger = (action: ArcadeInputAction, value?: number) => {
    buzz(action === 'start' || action === 'restart' ? 22 : 10);
    onSendInput(syncedGame, action, value);
  };

  const handleSliderPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const isPong = syncedGame === 'pong';
    const raw = isPong
      ? (e.clientY - rect.top) / Math.max(1, rect.height)
      : (e.clientX - rect.left) / Math.max(1, rect.width);
    const clamped = Math.max(0, Math.min(1, raw));
    setSliderNorm(clamped);

    const now = performance.now();
    if (now - lastAxisSentRef.current >= 24) {
      lastAxisSentRef.current = now;
      onSendInput(syncedGame, 'axis', clamped);
    }
  };

  return (
    <div className="space-y-4">
      {/* Live Score & 8-Game Switcher */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gamepad2 className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span className="font-display font-semibold text-sm text-slate-900 dark:text-white">
              Wireless Controller · 8 Games
            </span>
          </div>
          <span
            className={`text-[11px] font-medium ${
              isConnected ? 'text-teal-600 dark:text-teal-400' : 'text-amber-500'
            }`}
          >
            {isConnected ? 'Connected' : 'Pair Laptop First'}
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
          className="min-h-[48px] rounded-xl bg-teal-600 hover:bg-teal-500 active:scale-[0.98] text-white text-sm font-semibold flex items-center justify-center gap-2 transition-transform"
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          {isPlaying ? 'Pause' : isPaused ? 'Resume' : 'Start on Laptop'}
        </button>
        <button
          type="button"
          onClick={() => trigger('restart')}
          className="min-h-[48px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#12191C] active:scale-[0.98] text-sm font-medium flex items-center justify-center gap-2 transition-transform"
        >
          <RotateCcw className="w-4 h-4" />
          Restart
        </button>
      </div>

      {/* Adaptive Gamepad Surface */}
      {currentOption.mode === 'tap' ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5">
          <button
            type="button"
            onPointerDown={() => trigger('action')}
            className="w-full h-44 rounded-2xl bg-cyan-600 active:bg-cyan-500 active:scale-[0.98] text-white text-lg font-display font-semibold flex flex-col items-center justify-center gap-2 shadow-lg transition-transform select-none touch-none"
          >
            <Zap className="w-8 h-8" />
            TAP TO FLAP
          </button>
        </div>
      ) : currentOption.mode === 'slider' ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-4 space-y-3">
          <div className="text-xs font-medium text-slate-600 dark:text-slate-400 text-center">
            {syncedGame === 'pong'
              ? 'Slide thumb up & down to move your paddle'
              : syncedGame === 'shooter'
              ? 'Slide thumb to steer your ship (auto-fires lasers!)'
              : 'Slide thumb left & right to steer the paddle'}
          </div>
          <div
            role="slider"
            aria-label="Game Controller Slider"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(sliderNorm * 100)}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              handleSliderPointer(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 0) return;
              handleSliderPointer(e);
            }}
            className={`relative touch-none select-none rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden ${
              syncedGame === 'pong' ? 'h-56 w-full' : 'h-24 w-full'
            }`}
          >
            {syncedGame === 'pong' ? (
              <div
                className="absolute inset-x-4 h-12 rounded-xl bg-teal-600 shadow-lg flex items-center justify-center text-white text-xs font-semibold pointer-events-none"
                style={{ top: `calc(${sliderNorm * 100}% - ${sliderNorm * 48}px)` }}
              >
                PADDLE
              </div>
            ) : (
              <div
                className={`absolute inset-y-3 w-20 rounded-xl shadow-lg flex items-center justify-center text-white text-xs font-semibold pointer-events-none ${
                  syncedGame === 'shooter' ? 'bg-rose-600' : 'bg-amber-500'
                }`}
                style={{ left: `calc(${sliderNorm * 100}% - ${sliderNorm * 80}px)` }}
              >
                {syncedGame === 'shooter' ? 'SHIP' : 'SLIDE'}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => trigger(syncedGame === 'pong' ? 'up' : 'left')}
              className="min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 active:bg-teal-600/20 flex items-center justify-center gap-1.5 text-xs font-semibold"
            >
              {syncedGame === 'pong' ? <ArrowUp className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
              {syncedGame === 'pong' ? 'Up' : 'Left'}
            </button>
            <button
              type="button"
              onClick={() => trigger(syncedGame === 'pong' ? 'down' : 'right')}
              className="min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 active:bg-teal-600/20 flex items-center justify-center gap-1.5 text-xs font-semibold"
            >
              {syncedGame === 'pong' ? <ArrowDown className="w-5 h-5" /> : <ArrowRight className="w-5 h-5" />}
              {syncedGame === 'pong' ? 'Down' : 'Right'}
            </button>
          </div>

          {syncedGame === 'shooter' && (
            <button
              type="button"
              onPointerDown={() => trigger('action')}
              className="w-full min-h-[48px] rounded-xl bg-rose-600 active:bg-rose-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Zap className="w-4 h-4" />
              Fire Laser Burst
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#12191C] p-5 space-y-4">
          <div className="grid grid-cols-3 gap-2.5 max-w-[260px] mx-auto touch-none select-none">
            <div />
            <button
              type="button"
              aria-label="Up"
              onPointerDown={() => trigger(syncedGame === 'tetris' ? 'rotate' : 'up')}
              className="min-h-[60px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-teal-600 active:text-white flex items-center justify-center transition-colors"
            >
              {syncedGame === 'tetris' ? <RotateCw className="w-6 h-6" /> : <ArrowUp className="w-6 h-6" />}
            </button>
            <div />
            <button
              type="button"
              aria-label="Left"
              onPointerDown={() => trigger('left')}
              className="min-h-[60px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-teal-600 active:text-white flex items-center justify-center transition-colors"
            >
              <ArrowLeft className="w-6 h-6" />
            </button>
            <button
              type="button"
              aria-label="Down"
              onPointerDown={() => trigger('down')}
              className="min-h-[60px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-teal-600 active:text-white flex items-center justify-center transition-colors"
            >
              <ArrowDown className="w-6 h-6" />
            </button>
            <button
              type="button"
              aria-label="Right"
              onPointerDown={() => trigger('right')}
              className="min-h-[60px] rounded-2xl bg-slate-100 dark:bg-slate-800 active:bg-teal-600 active:text-white flex items-center justify-center transition-colors"
            >
              <ArrowRight className="w-6 h-6" />
            </button>
          </div>

          {syncedGame === 'tetris' && (
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onPointerDown={() => trigger('rotate')}
                className="min-h-[48px] rounded-xl bg-indigo-600/10 border border-indigo-500/40 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <RotateCw className="w-4 h-4" />
                Rotate
              </button>
              <button
                type="button"
                onPointerDown={() => trigger('drop')}
                className="min-h-[48px] rounded-xl bg-teal-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <ChevronDown className="w-4 h-4" />
                Hard Drop
              </button>
            </div>
          )}

          {syncedGame === 'memory' && (
            <button
              type="button"
              onPointerDown={() => trigger('action')}
              className="w-full min-h-[48px] rounded-xl bg-violet-600 active:bg-violet-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              Flip Selected Card
            </button>
          )}
        </div>
      )}
    </div>
  );
};
