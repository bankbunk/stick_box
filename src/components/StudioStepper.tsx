import { useCallback, useEffect, useRef, useState } from 'react';
import { clamp } from '../lib/format';

interface StudioStepperProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  decimals?: number;
  suffix?: string;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
  onChange: (value: number) => void;
}

const REPEAT_DELAY_MS = 320;
const REPEAT_INTERVAL_MS = 55;

/**
 * Tactile drafting-table numeric spinbox with stacked + / - buttons and
 * smooth press-and-hold auto-repeat (matching PyQt QSpinBox::setAutoRepeat).
 */
export function StudioStepper({
  value,
  min,
  max,
  step = 1,
  decimals = 0,
  suffix = '',
  disabled = false,
  compact = false,
  ariaLabel,
  onChange,
}: StudioStepperProps) {
  const formatVal = useCallback(
    (v: number) => (decimals > 0 ? v.toFixed(decimals) : String(Math.round(v))),
    [decimals],
  );
  const [draft, setDraft] = useState(() => formatVal(value));
  const [focused, setFocused] = useState(false);

  // Refs prevent stale closures during press-and-hold auto-repeat
  const liveValueRef = useRef(value);
  const holdingRef = useRef(false);
  const propsRef = useRef({ min, max, step, decimals, disabled, onChange });
  propsRef.current = { min, max, step, decimals, disabled, onChange };

  const delayTimerRef = useRef<number | null>(null);
  const repeatTimerRef = useRef<number | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!holdingRef.current) {
      liveValueRef.current = value;
    }
    if (!focused) {
      setDraft(formatVal(value));
    }
  }, [value, focused, formatVal]);

  const stopRepeat = useCallback(() => {
    holdingRef.current = false;
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    if (repeatTimerRef.current !== null) {
      window.clearInterval(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
    if (cleanupListenersRef.current) {
      cleanupListenersRef.current();
      cleanupListenersRef.current = null;
    }
  }, []);

  useEffect(() => stopRepeat, [stopRepeat]);

  useEffect(() => {
    if (disabled) stopRepeat();
  }, [disabled, stopRepeat]);

  const stepOnce = useCallback((dir: 1 | -1): boolean => {
    const p = propsRef.current;
    if (p.disabled) return false;
    const rawNext = liveValueRef.current + dir * p.step;
    const next = Number(clamp(rawNext, p.min, p.max).toFixed(p.decimals));
    if (Math.abs(next - liveValueRef.current) <= 1e-6) {
      return false;
    }
    liveValueRef.current = next;
    setDraft(p.decimals > 0 ? next.toFixed(p.decimals) : String(Math.round(next)));
    p.onChange(next);
    // Return false once we hit a boundary so auto-repeat stops cleanly
    return dir === 1 ? next < p.max - 1e-6 : next > p.min + 1e-6;
  }, []);

  const startHold = useCallback(
    (dir: 1 | -1, e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 || propsRef.current.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      stopRepeat();

      // Sync from latest prop before starting hold
      liveValueRef.current = value;
      holdingRef.current = true;

      const canContinue = stepOnce(dir);
      if (!canContinue) {
        holdingRef.current = false;
        return;
      }

      const onRelease = () => stopRepeat();
      window.addEventListener('pointerup', onRelease);
      window.addEventListener('pointercancel', onRelease);
      window.addEventListener('blur', onRelease);
      cleanupListenersRef.current = () => {
        window.removeEventListener('pointerup', onRelease);
        window.removeEventListener('pointercancel', onRelease);
        window.removeEventListener('blur', onRelease);
      };

      delayTimerRef.current = window.setTimeout(() => {
        delayTimerRef.current = null;
        if (!holdingRef.current) return;
        repeatTimerRef.current = window.setInterval(() => {
          if (!stepOnce(dir)) {
            stopRepeat();
          }
        }, REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
    },
    [value, stepOnce, stopRepeat],
  );

  const commit = (raw: string) => {
    const parsed = Number.parseFloat(raw.replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(parsed)) {
      const next = Number(clamp(parsed, min, max).toFixed(decimals));
      liveValueRef.current = next;
      setDraft(formatVal(next));
      if (Math.abs(next - value) > 1e-6) {
        onChange(next);
      }
    } else {
      setDraft(formatVal(value));
    }
  };

  return (
    <div className={`stepper${compact ? ' compact' : ''}${disabled ? ' disabled' : ''}`}>
      <div className="stepper-input-wrap">
        <input
          type="text"
          inputMode="decimal"
          className="stepper-input mono"
          aria-label={ariaLabel}
          disabled={disabled}
          value={draft}
          onFocus={(e) => {
            setFocused(true);
            e.currentTarget.select();
          }}
          onBlur={() => {
            setFocused(false);
            commit(draft);
          }}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              liveValueRef.current = value;
              stepOnce(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              liveValueRef.current = value;
              stepOnce(-1);
            }
          }}
        />
        {suffix && <span className="stepper-suffix mono">{suffix}</span>}
      </div>
      <div className="stepper-btns">
        <button
          type="button"
          className="stepper-btn up"
          tabIndex={-1}
          disabled={disabled || value >= max}
          aria-label={`Increase ${ariaLabel || 'value'}`}
          onPointerDown={(e) => startHold(1, e)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              liveValueRef.current = value;
              stepOnce(1);
            }
          }}
        >
          <span className="stepper-glyph" aria-hidden="true">+</span>
        </button>
        <button
          type="button"
          className="stepper-btn down"
          tabIndex={-1}
          disabled={disabled || value <= min}
          aria-label={`Decrease ${ariaLabel || 'value'}`}
          onPointerDown={(e) => startHold(-1, e)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              liveValueRef.current = value;
              stepOnce(-1);
            }
          }}
        >
          <span className="stepper-glyph" aria-hidden="true">−</span>
        </button>
      </div>
    </div>
  );
}
