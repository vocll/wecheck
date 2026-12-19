const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(rawEmail) {
  return String(rawEmail || '').trim().toLowerCase();
}

export function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return normalized.length >= 3 && normalized.length <= 254 && EMAIL_RE.test(normalized);
}

export function deriveDisplayName(email, explicitName = '') {
  const cleaned = String(explicitName || '').trim().replace(/\s+/g, ' ');
  if (cleaned) {
    return cleaned.slice(0, 60);
  }
  const local = normalizeEmail(email).split('@')[0] || 'Member';
  const words = local
    .split(/[._+-]+/)
    .filter(Boolean)
    .slice(0, 3);
  if (words.length === 0) return 'Member';
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
    .slice(0, 60);
}

export function deriveInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'MB';
  if (parts.length === 1) {
    const word = parts[0].toUpperCase();
    return word.length >= 2 ? word.slice(0, 2) : word;
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function sanitizeUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: true, url: '', domain: '' };
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (/^[^\s/]+\.[^\s]{2,}/.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return { ok: false, error: 'Please enter a valid web link (starting with https:// or http://).' };
    }
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Please enter a valid web link URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// links are allowed.' };
  }

  if (!parsed.hostname) {
    return { ok: false, error: 'Please enter a valid web link URL.' };
  }

  return {
    ok: true,
    url: parsed.toString(),
    domain: parsed.hostname.replace(/^www\./, ''),
  };
}

export function parseMemberEmails(rawText) {
  const items = String(rawText || '')
    .split(',')
    .map((part) => normalizeEmail(part))
    .filter(Boolean);

  const unique = [];
  const seen = new Set();
  for (const email of items) {
    if (!isValidEmail(email)) {
      return { ok: false, error: `Invalid member email: ${email}` };
    }
    if (!seen.has(email)) {
      seen.add(email);
      unique.push(email);
    }
  }
  return { ok: true, emails: unique };
}

export function slugify(text) {
  const base = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return base || 'shared-list';
}

const DATE_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_WINDOW_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function parseLocalDateBound(dateStr, endOfDay = false) {
  const match = DATE_INPUT_RE.exec(String(dateStr || '').trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const d = endOfDay
    ? new Date(year, month, day, 23, 59, 59, 999)
    : new Date(year, month, day, 0, 0, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) {
    return null;
  }
  return d.getTime();
}

export function matchesTimeFilter(
  createdAt,
  { timeRange = 'all', dateFrom = '', dateTo = '' } = {},
  nowMs = Date.now(),
) {
  if (!timeRange || timeRange === 'all') return true;

  const createdMs = Date.parse(createdAt || '');
  if (!Number.isFinite(createdMs)) return false;

  if (Object.prototype.hasOwnProperty.call(TIME_WINDOW_MS, timeRange)) {
    return createdMs >= nowMs - TIME_WINDOW_MS[timeRange] && createdMs <= nowMs + 60 * 1000;
  }

  if (timeRange === 'custom') {
    const fromMs = parseLocalDateBound(dateFrom, false);
    const toMs = parseLocalDateBound(dateTo, true);
    if (fromMs !== null && createdMs < fromMs) return false;
    if (toMs !== null && createdMs > toMs) return false;
    return true;
  }

  return true;
}

export function filterChecklistItems(
  items = [],
  {
    statusFilter = 'all',
    addedBy = 'all',
    timeRange = 'all',
    dateFrom = '',
    dateTo = '',
    myId = '',
    getDoneCountForItem = null,
    memberCount = 0,
  } = {},
  { nowMs = Date.now() } = {},
) {
  return items.filter((item) => {
    if (addedBy && addedBy !== 'all' && item.added_by !== addedBy) {
      return false;
    }

    if (!matchesTimeFilter(item.created_at, { timeRange, dateFrom, dateTo }, nowMs)) {
      return false;
    }

    if (statusFilter === 'pending-me') {
      return !item.doneBy?.[myId];
    }

    if (statusFilter === 'done-all') {
      const doneCount = typeof getDoneCountForItem === 'function' ? getDoneCountForItem(item) : 0;
      return memberCount > 0 && doneCount === memberCount;
    }

    return true;
  });
}
