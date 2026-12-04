import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { aiModels, deleteCredential, getSettings, hasCredential, setCredential, setSettings } from '../lib/tauri';
import { AI_SERVICE, getProvider, PRESETS, PROVIDERS } from '../ai/providers';
import type { Settings } from '../types';
import { applyTheme, normalizeAccent } from '../theme/theme';
import { applyChatFont, applyScale, CHAT_FONT_MAX, CHAT_FONT_MIN, normalizeChatFont, normalizeScale, UI_SCALES } from '../theme/scale';

type Section = 'reading' | 'ai' | 'keys';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The preset closest to a stored scale (stored values outside the four presets are allowed). */
function nearestScale(v: number): string {
  const s = normalizeScale(v);
  return UI_SCALES.reduce((best, o) => (Math.abs(o.value - s) < Math.abs(best.value - s) ? o : best)).id;
}

/** A caption over a control. A div, not a label: a click on the caption must not press the first button inside. */
const Group: React.FC<{ label: string; hint?: string; labelId?: string; children: React.ReactNode }> = ({ label, hint, labelId, children }) => (
  <div className="block mb-3">
    <span id={labelId} className="font-pixel text-[16px] retro-dim block mb-1">{label.toUpperCase()}</span>
    {children}
    {hint && <span className="retro-dim text-[11px] block mt-1">{hint}</span>}
  </div>
);

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <label className="block mb-3">
    <span className="font-pixel text-[16px] retro-dim block mb-1">{label.toUpperCase()}</span>
    {children}
    {hint && <span className="retro-dim text-[11px] block mt-1">{hint}</span>}
  </label>
);

export const SettingsModal: React.FC = () => {
  const open = useStore((s) => s.settingsOpen);
  const stored = useStore((s) => s.settings);
  const notify = useStore((s) => s.notify);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [section, setSection] = useState<Section>('reading');
  const [key, setKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [keymapErr, setKeymapErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => { if (open && stored) { setDraft({ ...stored }); setKey(''); setModels([]); setTestMsg(null); } }, [open, stored]);
  useEffect(() => {
    if (!open || !draft) return;
    let cancelled = false;
    hasCredential(AI_SERVICE, draft.ai_provider).then((v) => { if (!cancelled) setHasKey(v); });
    return () => { cancelled = true; };
  }, [open, draft?.ai_provider]);

  // Escape cancels from anywhere while the dialog is open, not only from inside it
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        useStore.getState().set({ settingsOpen: false });
        return;
      }
      // Tab stays inside the dialog: last goes to first, first goes to last (and focus is pulled back in if it strayed)
      if (e.key !== 'Tab') return;
      const box = dialog.current;
      if (!box) return;
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && box.contains(active);
      if (e.shiftKey && (!inside || active === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // the control that had focus before the dialog opened gets it back on close
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    return () => { previous?.focus?.(); };
  }, [open]);

  const ready = !!draft;
  // focus the first control of the section on open and whenever the section changes
  useEffect(() => {
    if (!open || !ready) return;
    content.current?.querySelector<HTMLElement>('select, input:not([disabled]), textarea, button:not([disabled])')?.focus();
  }, [open, section, ready]);

  // Live preview: while the dialog is open, the draft theme, accent and interface size show on the page. However it
  // closes (Cancel, Escape, backdrop, x) the stored settings come back. Save stores the draft first, so it sticks.
  useEffect(() => {
    if (!open || !draft) return;
    applyTheme(document.documentElement, { accent: draft.accent_color, theme: draft.ui_theme });
    return () => {
      const s = useStore.getState().settings;
      if (s) applyTheme(document.documentElement, { accent: s.accent_color, theme: s.ui_theme });
    };
  }, [open, draft?.accent_color, draft?.ui_theme]);
  useEffect(() => {
    if (!open || !draft) return;
    applyScale(document.documentElement, draft.ui_scale);
    return () => {
      const s = useStore.getState().settings;
      applyScale(document.documentElement, s?.ui_scale ?? 1);
    };
  }, [open, draft?.ui_scale]);
  useEffect(() => {
    if (!open || !draft) return;
    applyChatFont(document.documentElement, draft.panel_font_size);
    return () => {
      const s = useStore.getState().settings;
      applyChatFont(document.documentElement, s?.panel_font_size ?? 14);
    };
  }, [open, draft?.panel_font_size]);

  if (!open || !draft) return null;

  const close = () => useStore.getState().set({ settingsOpen: false });
  const patch = (p: Partial<Settings>) => setDraft({ ...draft, ...p });

  const save = async () => {
    if (saving) return;
    try { const o = JSON.parse(draft.keymap || '{}'); if (typeof o !== 'object' || Array.isArray(o)) throw new Error('must be an object'); }
    catch (e: any) { setSection('keys'); setKeymapErr(`Keys: ${e.message}`); return; }
    setSaving(true);
    try {
      if (key.trim()) {
        await setCredential(AI_SERVICE, draft.ai_provider, key.trim());
        setHasKey(true);
        setKey('');
      }
      const next: Settings = { ...draft, ui_scale: normalizeScale(draft.ui_scale) };
      await setSettings(next);
      useStore.getState().setSettings(next);
      // reload what the backend kept (sanitized values) so the store holds those, not the draft
      try { useStore.getState().setSettings(await getSettings()); } catch { /* the saved draft stays in the store */ }
      notify('Settings saved', 'info');
      close();
    } catch (e: any) { notify(`Could not save: ${e?.message || e}`); }
    finally { setSaving(false); }
  };

  const removeKey = async () => {
    try {
      await deleteCredential(AI_SERVICE, draft.ai_provider);
      setHasKey(false);
      setKey('');
    } catch (e: any) { notify(`Could not remove the key: ${e?.message || e}`); }
  };

  // The typed key, or '' so the backend uses the stored one. The stored key is never read here.
  const test = async () => {
    setTestMsg('Testing…');
    setModels([]);
    try {
      const list = await aiModels(draft.ai_provider, draft.ai_base_url, key.trim());
      setModels(list);
      setTestMsg(list.length ? `Connected · ${list.length} models` : 'Connected, but no models were listed.');
    } catch (e: any) { setTestMsg(`Failed: ${e?.message || e}`); }
  };

  const activeScale = nearestScale(draft.ui_scale);

  return (
    <div className="retro-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="absolute left-1/2 top-[8vh] -translate-x-1/2">
        <div ref={dialog} className="ui-chrome retro-panel pop-in" role="dialog" aria-modal="true" aria-labelledby="settings-title"
          style={{ width: 620, maxWidth: 'calc(94vw / var(--ui-scale, 1))' }} data-testid="settings-modal">
          <div className="retro-titlebar flex items-center">
            <span id="settings-title" className="flex-1">SETTINGS</span>
            <button className="retro-x" onClick={close} aria-label="Close settings">×</button>
          </div>
          <div className="flex">
            <nav className="w-[130px] p-2 flex flex-col gap-1" style={{ borderRight: '1px solid var(--edge)', background: 'var(--surface-sunk)' }}>
              {(['reading', 'ai', 'keys'] as Section[]).map((s) => (
                <button key={s} className={`retro-btn justify-start ${section === s ? 'on' : ''}`} onClick={() => setSection(s)} data-testid={`settings-${s}`}>
                  {s === 'reading' ? 'Reading' : s === 'ai' ? 'AI' : 'Keys'}
                </button>
              ))}
            </nav>
            <div ref={content} className="flex-1 p-4 overflow-y-auto" style={{ maxHeight: 'calc(66vh / var(--ui-scale, 1))' }}>
              {section === 'reading' && (
                <>
                  <Field label="Default mode for new books">
                    <select className="retro-input" value={draft.default_dark_mode} onChange={(e) => patch({ default_dark_mode: Number(e.target.value) })}>
                      <option value={0}>Light</option><option value={1}>Dark</option><option value={2}>Sepia</option>
                    </select>
                  </Field>
                  <Group label="Dark & sepia text" labelId="sharp-label" hint="Sharp removes the soft, glassy colour edges around text in dark and sepia. Soft uses less memory.">
                    <div className="flex" role="group" aria-labelledby="sharp-label" data-testid="setting-sharp-text">
                      {([true, false] as const).map((on, i) => (
                        <button key={String(on)} type="button" aria-pressed={draft.sharp_text === on}
                          className={`retro-btn ${draft.sharp_text === on ? 'on' : ''}`}
                          style={{ borderRadius: i === 0 ? '3px 0 0 3px' : '0 3px 3px 0', marginLeft: i ? -1 : 0 }}
                          onClick={() => patch({ sharp_text: on })} data-testid={`sharp-text-${on ? 'on' : 'off'}`}>
                          {on ? 'Sharp' : 'Soft'}
                        </button>
                      ))}
                    </div>
                  </Group>
                  <Group label="Theme" labelId="theme-label" hint="System follows Windows light or dark.">
                    <div className="flex" role="group" aria-labelledby="theme-label" data-testid="setting-theme">
                      {(['dark', 'light', 'system'] as const).map((t, i) => (
                        <button key={t} type="button" aria-pressed={draft.ui_theme === t}
                          className={`retro-btn ${draft.ui_theme === t ? 'on' : ''}`}
                          style={{ borderRadius: i === 0 ? '3px 0 0 3px' : i === 2 ? '0 3px 3px 0' : 0, marginLeft: i ? -1 : 0 }}
                          onClick={() => patch({ ui_theme: t })} data-testid={`theme-${t}`}>
                          {t === 'dark' ? 'Dark' : t === 'light' ? 'Light' : 'System'}
                        </button>
                      ))}
                    </div>
                  </Group>
                  <Group label="Interface size" labelId="scale-label" hint="Scales the panels, bars and menus. The PDF keeps its own zoom.">
                    <div className="flex" role="group" aria-labelledby="scale-label" data-testid="setting-scale">
                      {UI_SCALES.map((o, i) => {
                        const on = o.id === activeScale;
                        return (
                          <button key={o.id} type="button" aria-pressed={on}
                            className={`retro-btn ${on ? 'on' : ''}`}
                            style={{ borderRadius: i === 0 ? '3px 0 0 3px' : i === UI_SCALES.length - 1 ? '0 3px 3px 0' : 0, marginLeft: i ? -1 : 0 }}
                            onClick={() => patch({ ui_scale: o.value })} data-testid={`scale-${o.id}`}>
                            {o.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-2 text-[13px]" style={{ fontFamily: 'var(--ui-font)' }} data-testid="scale-preview">
                      The quick brown fox · Page 12 of 424
                    </div>
                  </Group>
                  <Group label="AI panel text" labelId="chat-font-label" hint="Size of the questions, answers and the box you type in. The interface size multiplies it.">
                    {(() => {
                      const px = normalizeChatFont(draft.panel_font_size);
                      return (
                        <div className="flex items-center gap-2" role="group" aria-labelledby="chat-font-label">
                          <button type="button" className="retro-btn" aria-label="Smaller AI panel text" title="Smaller"
                            disabled={px <= CHAT_FONT_MIN} onClick={() => patch({ panel_font_size: px - 1 })} data-testid="chat-font-down">A−</button>
                          <span className="text-[13px] tabular-nums" style={{ minWidth: 44, textAlign: 'center' }} data-testid="chat-font-value">{px} px</span>
                          <button type="button" className="retro-btn" aria-label="Larger AI panel text" title="Larger"
                            disabled={px >= CHAT_FONT_MAX} onClick={() => patch({ panel_font_size: px + 1 })} data-testid="chat-font-up">A+</button>
                          <span className="chat-text retro-dim ml-2 truncate" data-testid="chat-font-preview">Larry: the answer is on [p. 12].</span>
                        </div>
                      );
                    })()}
                  </Group>
                  <Group label="Accent colour">
                    <div className="flex gap-2 items-center">
                      {['#a874ff', '#ff5fa2', '#5ee7c6', '#7aa2ff', '#f5a623'].map((c) => (
                        <button key={c} type="button" aria-label={`Accent colour ${c}`} title={c} data-testid={`swatch-${c.slice(1)}`} onClick={() => patch({ accent_color: c })} className="w-7 h-7 bevel-out" style={{ background: c, outline: normalizeAccent(draft.accent_color) === c ? '2px solid var(--text)' : 'none' }} />
                      ))}
                      <input type="color" value={normalizeAccent(draft.accent_color)} onChange={(e) => patch({ accent_color: e.target.value })} />
                    </div>
                  </Group>
                </>
              )}

              {section === 'ai' && (
                <>
                  <Field label="Quick setup">
                    <div className="flex flex-wrap gap-1">
                      {PRESETS.map((p) => (
                        <button key={p.label} className="retro-btn" style={{ height: 22, fontSize: 11 }}
                          onClick={() => patch({ ai_provider: p.provider, ai_base_url: p.base, ai_model: p.provider === draft.ai_provider && draft.ai_model ? draft.ai_model : getProvider(p.provider).defaultModel })}>{p.label}</button>
                      ))}
                    </div>
                  </Field>
                  <Field label="Provider" hint={getProvider(draft.ai_provider).description}>
                    <select className="retro-input" value={draft.ai_provider} data-testid="setting-provider"
                      onChange={(e) => { const p = getProvider(e.target.value); patch({ ai_provider: p.id, ai_base_url: p.defaultBaseUrl, ai_model: p.defaultModel }); }}>
                      {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Base URL"><input className="retro-input" value={draft.ai_base_url} onChange={(e) => patch({ ai_base_url: e.target.value })} data-testid="setting-base-url" /></Field>
                  <Field label="Model" hint="Test the connection to pick from the models your key can use.">
                    <input className="retro-input" list="larry-models" value={draft.ai_model} onChange={(e) => patch({ ai_model: e.target.value })} data-testid="setting-model" />
                    <datalist id="larry-models">{models.map((m) => <option key={m} value={m} />)}</datalist>
                  </Field>
                  <Field label={`API key ${hasKey ? '· stored' : ''}`} hint="Stored in your system keyring (Secret Service / gnome-keyring / KWallet), never in Larry's database.">
                    <div className="flex gap-2">
                      <input className="retro-input" type="password" placeholder={hasKey ? '•••••••• (leave empty to keep)' : 'paste your key'} value={key} onChange={(e) => setKey(e.target.value)} data-testid="setting-api-key" />
                      {hasKey && <button className="retro-btn" onClick={() => void removeKey()}>Remove</button>}
                    </div>
                  </Field>
                  <Field label="Context budget (tokens)" hint="How much of the book goes with each question. More = better answers, more cost.">
                    <input className="retro-input" type="number" min={1024} max={200000} step={1024} value={draft.ai_context_limit} onChange={(e) => patch({ ai_context_limit: Number(e.target.value) })} />
                  </Field>
                  <div className="flex items-center gap-2">
                    <button className="retro-btn" onClick={() => void test()} data-testid="test-connection">Test connection</button>
                    {testMsg && <span className="text-[12px] retro-dim break-all" data-testid="test-result">{testMsg}</span>}
                  </div>
                </>
              )}

              {section === 'keys' && (
                <>
                  <Field label="Your key overrides (JSON)" hint='Command id → keys. Example: {"page.next": ["l"], "find": ["ctrl+f", "s"]}. An empty list unbinds. Press ? to see every command; ids are listed in the palette tooltip.'>
                    <textarea className="retro-input font-mono" style={{ height: 150, padding: 8, resize: 'vertical' }} value={draft.keymap}
                      onChange={(e) => { patch({ keymap: e.target.value }); setKeymapErr(null); }} data-testid="setting-keymap" />
                  </Field>
                  {keymapErr && <div className="text-[12px]" style={{ color: 'var(--danger-text)' }}>{keymapErr}</div>}
                </>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2 p-3" style={{ borderTop: '1px solid var(--edge)' }}>
            <button className="retro-btn" onClick={close}>Cancel</button>
            <button className="retro-btn retro-btn-accent" onClick={() => void save()} disabled={saving} data-testid="save-settings">
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
