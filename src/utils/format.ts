import { Timestamp } from 'firebase/firestore';

const ABIDJAN_TZ = 'Africa/Abidjan';

export function formatFCFA(amount: number): string {
  const safeInt = Math.round(Number.isFinite(amount) ? amount : 0);
  const formatted = new Intl.NumberFormat('fr-FR', {
    maximumFractionDigits: 0,
  }).format(safeInt);
  return `${formatted} FCFA`;
}

export function toDate(value: Timestamp | Date | number | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  return null;
}

export function formatDateFR(value: Timestamp | Date | number | null | undefined): string {
  const d = toDate(value);
  if (!d || Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: ABIDJAN_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function formatDateTimeFR(value: Timestamp | Date | number | null | undefined): string {
  const d = toDate(value);
  if (!d || Number.isNaN(d.getTime())) return '—';
  const datePart = new Intl.DateTimeFormat('fr-FR', {
    timeZone: ABIDJAN_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
  const timePart = new Intl.DateTimeFormat('fr-FR', {
    timeZone: ABIDJAN_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  return `${datePart} ${timePart}`;
}

export function formatAbidjanClock(now: Date = new Date()): string {
  return formatDateTimeFR(now);
}

export function getAbidjanDateKey(value: Timestamp | Date | number | null | undefined): string {
  const d = toDate(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ABIDJAN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
  return parts; // YYYY-MM-DD in Africa/Abidjan
}

export function getRemainingEditSeconds(
  createdAt: Timestamp | Date | null | undefined,
  nowMs: number
): number {
  const created = toDate(createdAt);
  if (!created) return 0;
  const deadlineMs = created.getTime() + 30 * 60 * 1000;
  const diffSec = Math.floor((deadlineMs - nowMs) / 1000);
  return Math.max(0, diffSec);
}

export function formatCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function generateDocId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function extractReadableErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const raw = err.message?.trim();
  if (!raw) return fallback;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown; path?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
        const inner = parsed.error.trim();
        if (inner.includes('Missing or insufficient permissions')) {
          return `Permissions Firestore insuffisantes (${typeof parsed.path === 'string' ? parsed.path : 'accès refusé'}). Vérifiez votre rôle ou les règles de sécurité.`;
        }
        return inner;
      }
    } catch {
      // Fallback to raw message
    }
  }
  return raw;
}

