import { useEffect, useState } from 'react';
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

/**
 * Tactile drafting-table numeric spinbox with stacked + / - buttons,
 * honoring the signature StyledSpinBox from the Stick Box reference UI.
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
  const formatVal = (v: number) => (decimals > 0 ? v.toFixed(decimals) : String(Math.round(v)));
  const [draft, setDraft] = useState(() => formatVal(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatVal(value));
  }, [value, decimals, focused]);

  const commit = (raw: string) => {
    const parsed = Number.parseFloat(raw.replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(parsed)) {
      const next = Number(clamp(parsed, min, max).toFixed(decimals));
      setDraft(formatVal(next));
      if (Math.abs(next - value) > 1e-6) {
        onChange(next);
      }
    } else {
      setDraft(formatVal(value));
    }
  };

  const nudge = (dir: 1 | -1) => {
    if (disabled) return;
    const next = Number(clamp(value + dir * step, min, max).toFixed(decimals));
    onChange(next);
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
              nudge(1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              nudge(-1);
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
          onClick={() => nudge(1)}
        >
          +
        </button>
        <button
          type="button"
          className="stepper-btn down"
          tabIndex={-1}
          disabled={disabled || value <= min}
          aria-label={`Decrease ${ariaLabel || 'value'}`}
          onClick={() => nudge(-1)}
        >
          −
        </button>
      </div>
    </div>
  );
}
