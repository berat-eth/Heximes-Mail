import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type ThemePref = 'light' | 'dark' | 'system';
export type Palette = 'yesil' | 'mavi' | 'lacivert' | 'turuncu' | 'bordo' | 'notr';
export type Density = 'rahat' | 'normal' | 'siki';
export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

export interface Prefs {
  theme: ThemePref;
  palette: Palette;
  density: Density;
  railCollapsed: boolean;
  listWidth: number;
  customerOpen: boolean;
  customerWidth: number;
}

export const DEFAULT_PREFS: Prefs = {
  theme: 'light',
  palette: 'yesil',
  density: 'normal',
  railCollapsed: false,
  listWidth: 380,
  customerOpen: true,
  customerWidth: 300,
};

const STORAGE_KEY = 'hp-prefs';
export const PALETTES: Palette[] = ['yesil', 'mavi', 'lacivert', 'turuncu', 'bordo', 'notr'];
export const DENSITIES: Density[] = ['rahat', 'normal', 'siki'];

export const PALETTE_LABELS: Record<Palette, string> = {
  yesil: 'Yeşil',
  mavi: 'Mavi',
  lacivert: 'Lacivert',
  turuncu: 'Turuncu',
  bordo: 'Bordo',
  notr: 'Nötr',
};

export const DENSITY_LABELS: Record<Density, string> = {
  rahat: 'Rahat',
  normal: 'Normal',
  siki: 'Sıkı',
};

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Prefs>;
    return {
      theme: raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'system' ? raw.theme : DEFAULT_PREFS.theme,
      palette: PALETTES.includes(raw.palette as Palette) ? (raw.palette as Palette) : DEFAULT_PREFS.palette,
      density: DENSITIES.includes(raw.density as Density) ? (raw.density as Density) : DEFAULT_PREFS.density,
      railCollapsed: typeof raw.railCollapsed === 'boolean' ? raw.railCollapsed : DEFAULT_PREFS.railCollapsed,
      listWidth: typeof raw.listWidth === 'number' ? clamp(raw.listWidth, 300, 620) : DEFAULT_PREFS.listWidth,
      customerOpen: typeof raw.customerOpen === 'boolean' ? raw.customerOpen : DEFAULT_PREFS.customerOpen,
      customerWidth: typeof raw.customerWidth === 'number' ? clamp(raw.customerWidth, 260, 440) : DEFAULT_PREFS.customerWidth,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function resolveTheme(theme: ThemePref): 'light' | 'dark' {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return theme;
}

interface PrefsContextValue {
  prefs: Prefs;
  update: (patch: Partial<Prefs>) => void;
  bp: Breakpoint;
}

const PrefsContext = createContext<PrefsContextValue | null>(null);

function currentBreakpoint(): Breakpoint {
  if (typeof window === 'undefined') return 'desktop';
  if (window.matchMedia('(max-width: 639px)').matches) return 'mobile';
  if (window.matchMedia('(max-width: 1279px)').matches) return 'tablet';
  return 'desktop';
}

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [bp, setBp] = useState<Breakpoint>(() => currentBreakpoint());

  useEffect(() => {
    const mqMobile = window.matchMedia('(max-width: 639px)');
    const mqTablet = window.matchMedia('(max-width: 1279px)');
    const onBp = () => setBp(currentBreakpoint());
    mqMobile.addEventListener('change', onBp);
    mqTablet.addEventListener('change', onBp);
    return () => {
      mqMobile.removeEventListener('change', onBp);
      mqTablet.removeEventListener('change', onBp);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // Depolama kapalıysa tercih yalnızca bu oturumda geçerli olur.
    }
    const root = document.documentElement;
    root.setAttribute('data-palette', prefs.palette);
    root.setAttribute('data-density', prefs.density);
    const applyTheme = () => root.setAttribute('data-theme', resolveTheme(prefs.theme));
    applyTheme();
    if (prefs.theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [prefs]);

  const update = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const value = useMemo(() => ({ prefs, update, bp }), [prefs, update, bp]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): PrefsContextValue {
  const ctx = useContext(PrefsContext);
  if (!ctx) throw new Error('PrefsProvider bulunamadı');
  return ctx;
}
