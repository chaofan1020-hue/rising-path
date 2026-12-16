'use client';

import { ClipboardEvent, KeyboardEvent, useRef } from 'react';

const SLOT_COUNT = 6;

export function OtpCodeInput({
  value,
  onChange,
  disabled,
  hasError,
  theme = 'light',
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  hasError?: boolean;
  theme?: 'light' | 'dark';
}) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = value.replace(/\D/g, '').slice(0, SLOT_COUNT);

  const focusSlot = (index: number) => {
    const clamped = Math.max(0, Math.min(SLOT_COUNT - 1, index));
    inputRefs.current[clamped]?.focus();
    inputRefs.current[clamped]?.select();
  };

  const setDigitAt = (index: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const chars = digits.padEnd(SLOT_COUNT, ' ').split('');
      chars[index] = ' ';
      onChange(chars.join('').replace(/\s+/g, '').slice(0, SLOT_COUNT));
      return;
    }

    if (cleaned.length > 1) {
      const merged = (digits.slice(0, index) + cleaned).slice(0, SLOT_COUNT);
      onChange(merged);
      focusSlot(Math.min(merged.length, SLOT_COUNT - 1));
      return;
    }

    const chars = Array.from({ length: SLOT_COUNT }, (_, idx) => digits[idx] || '');
    chars[index] = cleaned;
    const next = chars.join('').slice(0, SLOT_COUNT);
    onChange(next);
    if (index < SLOT_COUNT - 1) {
      focusSlot(index + 1);
    }
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace') {
      if (digits[index]) {
        event.preventDefault();
        const chars = Array.from({ length: SLOT_COUNT }, (_, idx) => digits[idx] || '');
        chars[index] = '';
        onChange(chars.join(''));
      } else if (index > 0) {
        event.preventDefault();
        const chars = Array.from({ length: SLOT_COUNT }, (_, idx) => digits[idx] || '');
        chars[index - 1] = '';
        onChange(chars.join(''));
        focusSlot(index - 1);
      }
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      focusSlot(index - 1);
    } else if (event.key === 'ArrowRight' && index < SLOT_COUNT - 1) {
      event.preventDefault();
      focusSlot(index + 1);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, SLOT_COUNT);
    if (!pasted) return;
    event.preventDefault();
    onChange(pasted);
    focusSlot(Math.min(pasted.length, SLOT_COUNT - 1));
  };

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-6 gap-2 sm:gap-2.5" role="group" aria-label="6 位数字验证码">
        {Array.from({ length: SLOT_COUNT }, (_, idx) => {
          const char = digits[idx] || '';
          const filled = Boolean(char);
          return (
            <input
              key={idx}
              id={idx === 0 ? 'admin-code' : undefined}
              ref={(node) => {
                inputRefs.current[idx] = node;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={idx === 0 ? 'one-time-code' : 'off'}
              aria-label={`验证码第 ${idx + 1} 位`}
              value={char}
              disabled={disabled}
              maxLength={SLOT_COUNT}
              onChange={(event) => setDigitAt(idx, event.target.value)}
              onKeyDown={(event) => handleKeyDown(idx, event)}
              onPaste={handlePaste}
              onFocus={(event) => event.currentTarget.select()}
              className="admin-otp-slot h-12 w-full rounded-xl border text-center font-mono text-lg font-semibold tracking-tight outline-none transition-all sm:h-13 sm:text-xl"
              style={{
                backgroundColor: theme === 'dark' ? '#0d2024' : '#ffffff',
                color: theme === 'dark' ? '#edf4f2' : '#071e22',
                borderWidth: '1.5px',
                borderColor: hasError
                  ? '#dc2626'
                  : filled
                    ? theme === 'dark'
                      ? '#e8fe64'
                      : '#071e22'
                    : theme === 'dark'
                      ? 'rgba(237, 244, 242, 0.22)'
                      : 'rgba(7, 30, 34, 0.2)',
              }}
              data-filled={filled ? 'true' : 'false'}
              data-error={hasError ? 'true' : 'false'}
            />
          );
        })}
      </div>
    </div>
  );
}
