const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});

const FULL_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function formatRelativeTime(isoString, prefix = '') {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';

  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);

  let label;
  if (diffMin < 1) {
    label = 'just now';
  } else if (diffMin < 60) {
    label = `${diffMin}m ago`;
  } else {
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) {
      label = `${diffHours}h ago`;
    } else {
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays === 1) {
        label = 'yesterday';
      } else if (diffDays < 7) {
        label = `${diffDays}d ago`;
      } else {
        label = DATE_FORMATTER.format(date);
      }
    }
  }

  if (!prefix) {
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return `${prefix} ${label}`;
}

export function formatFullTimestamp(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return FULL_FORMATTER.format(date);
}
