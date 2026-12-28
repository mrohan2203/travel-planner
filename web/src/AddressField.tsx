import { useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { GeocodeResult } from '../../shared/types.ts';
import { geocode } from './api.ts';

interface Props {
  label: string;
  value: GeocodeResult | null;
  onChange: (value: GeocodeResult | null) => void;
  error?: string;
  ref?: Ref<AddressFieldHandle>;
}

export interface AddressFieldHandle {
  /** Opens the matches for text that was typed but not picked. False when there is no such text. */
  offer(): boolean;
  focus(): void;
}

const DEBOUNCE_MS = 250;

export function AddressField({ label, value, onChange, error, ref }: Props) {
  const id = useId();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ query: string; items: GeocodeResult[]; full: boolean } | null>(null);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<'idle' | 'searching' | 'failed'>('idle');
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** After quick suggestions, a last row offers the full search. */
  const rows = found ? found.items.length + (found.full ? 0 : 1) : 0;

  // The parent can change the value, for example when the two addresses swap.
  useEffect(() => {
    if (value) setText(value.label);
  }, [value]);
  useEffect(() => {
    if (rows) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, rows, id]);
  useEffect(() => () => { clearTimeout(timer.current); request.current?.abort(); }, []);

  /** `suggest` is the quick search made while typing. The full one runs only when asked for. */
  const search = async (query: string, suggest: boolean): Promise<GeocodeResult[]> => {
    clearTimeout(timer.current);
    request.current?.abort();
    if (query.trim().length < 2) {
      close();
      return [];
    }
    const controller = new AbortController();
    request.current = controller;
    setStatus(suggest ? 'idle' : 'searching');
    try {
      const items = await geocode(query, suggest, controller.signal);
      if (controller.signal.aborted) return [];
      setFound({ query, items, full: !suggest });
      setActive(0);
      setStatus('idle');
      return items;
    } catch (e) {
      if (controller.signal.aborted) return [];
      setFound(null);
      setProblem((e as Error).message);
      setStatus('failed');
      return [];
    }
  };
  const close = () => {
    clearTimeout(timer.current);
    request.current?.abort();
    setFound(null);
    setStatus('idle');
  };
  const choose = (result: GeocodeResult) => {
    close();
    onChange(result);
  };
  const pick = (index: number) => {
    if (found?.items[index]) choose(found.items[index]);
    else void search(text, false);
  };
  const type = (next: string) => {
    setText(next);
    if (value) onChange(null);
    setStatus('idle');
    request.current?.abort();
    clearTimeout(timer.current);
    if (next.trim().length < 2) return close();
    // The old list stays up until the new one arrives, so it does not flicker.
    timer.current = setTimeout(() => void search(next, true), DEBOUNCE_MS);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') return close();
    if (e.key === 'Enter') {
      if (value || !text.trim()) return;
      e.preventDefault();
      // A list for earlier text must not be picked from.
      if (found?.query === text && rows) pick(active);
      else void search(text, false);
      return;
    }
    if (!rows || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    setActive((active + (e.key === 'ArrowDown' ? 1 : -1) + rows) % rows);
  };

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    offer() {
      if (value || text.trim().length < 2) return false;
      input.current?.focus();
      void search(text, true).then((items) => { if (!items.length && !request.current?.signal.aborted) void search(text, false); });
      return true;
    },
  }));

  const message = status === 'failed' ? problem : error;
  return (
    <div className="field address">
      <label htmlFor={id}>{label}</label>
      <div className="address-input">
        <input
          id={id}
          ref={input}
          className={value ? 'chosen' : undefined}
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={close}
          placeholder="Street address, place or lat, lon"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={Boolean(found)}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={rows ? `${id}-${active}` : undefined}
          aria-invalid={Boolean(message)}
          aria-describedby={message ? `${id}-error` : value?.detail ? `${id}-detail` : undefined}
        />
        {!value && text.trim().length > 1 && (
          <button type="button" className="quiet" onMouseDown={(e) => e.preventDefault()} onClick={() => void search(text, false)}>
            Search
          </button>
        )}
      </div>
      {found && (
        <ul className="suggestions" id={`${id}-list`} role="listbox" aria-label={`${label} suggestions`}>
          {found.items.map((r, i) => (
            <li
              key={`${r.lat},${r.lon},${i}`}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(r); }}
            >
              <strong>{r.label}</strong>
              <span>{r.detail}</span>
            </li>
          ))}
          {!found.full && (
            <li
              id={`${id}-${found.items.length}`}
              className="all"
              role="option"
              aria-selected={active === found.items.length}
              onMouseEnter={() => setActive(found.items.length)}
              onMouseDown={(e) => { e.preventDefault(); void search(text, false); }}
            >
              Search all addresses for “{text.trim()}”
            </li>
          )}
          {found.full && !found.items.length && <li className="empty">No match. Try adding a city or country.</li>}
        </ul>
      )}
      {value?.detail && <p className="hint" id={`${id}-detail`}>{value.detail}{value.city && '. City only, so no ride to or from the airport is added.'}</p>}
      {status === 'searching' && <p className="hint" role="status">Searching addresses…</p>}
      {message && status !== 'searching' && <p className="error" id={`${id}-error`} role="alert">{message}</p>}
    </div>
  );
}
