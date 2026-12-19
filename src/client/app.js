import {
  deriveDisplayName,
  deriveInitials,
  filterChecklistItems,
  isValidEmail,
  normalizeEmail,
  parseMemberEmails,
  sanitizeUrl,
  slugify,
} from '../shared/validation.js';
import { iconSvg } from './icons.js';
import { getSupabaseClient } from './supabase.js';
import { formatFullTimestamp, formatRelativeTime } from './time.js';

const AVATAR_CLASSES = [
  'bg-light-primary-tint text-light-on-primary-tint border border-light-primary',
  'bg-light-secondary-container text-light-on-secondary-container',
  'bg-light-tertiary-container text-light-on-tertiary-container',
  'bg-light-surface-container-high text-light-on-surface',
];

const state = {
  supabase: null,
  session: null,
  currentProfile: null,
  lists: [],
  activeList: null,
  members: [],
  items: [],
  requestedSlug: '',
  pendingInviteCode: '',
  currentFilter: 'all',
  addedByFilter: 'all',
  timeFilter: 'all',
  customDateFrom: '',
  customDateTo: '',
  expandedIds: {},
  expandedInitializedForListId: null,
  pendingAction: null,
  renameListTarget: null,
  progressDrafts: {},
  progressSaveNotices: {},
  authMode: 'signin',
  pendingLoginEmail: '',
  pendingLoginName: '',
  pendingResetEmail: '',
  isPasswordRecovery: false,
  hasAuthCallbackParams: false,
  realtimeChannel: null,
  refreshTimer: null,
  loadingWorkspace: null,
  loadedUserId: null,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(rawUrl) {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

function hydrateStaticIcons() {
  document.querySelectorAll('[data-svg-icon]').forEach((el) => {
    const name = el.getAttribute('data-svg-icon');
    const cls = el.getAttribute('data-icon-class') || 'w-4 h-4';
    el.innerHTML = iconSvg(name, cls);
  });
}

const THEME_STORAGE_KEY = 'wecheck_theme';

function applyTheme(mode) {
  const isDark = mode === 'dark';
  document.documentElement.classList.toggle('dark', isDark);

  try {
    localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
  } catch {
    // ignore storage failures in private browsing
  }

  document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to night mode');
    const iconEl = btn.querySelector('.theme-toggle-icon');
    const labelEl = btn.querySelector('.theme-toggle-label');
    if (iconEl) iconEl.innerHTML = iconSvg(isDark ? 'sun' : 'moon', 'w-3.5 h-3.5');
    if (labelEl) labelEl.textContent = isDark ? 'Day mode' : 'Night mode';
  });
}

function wireThemeToggle() {
  let savedTheme = 'light';
  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) === 'dark') {
      savedTheme = 'dark';
    }
  } catch {
    // ignore storage access errors
  }

  applyTheme(savedTheme);

  document.querySelectorAll('.theme-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextMode = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
      applyTheme(nextMode);
    });
  });
}

function avatarClassFor(variant = 0) {
  return AVATAR_CLASSES[Math.abs(Number(variant) || 0) % AVATAR_CLASSES.length];
}

function randomShortSuffix(length = 4) {
  const bytes = new Uint8Array(length);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

function formatAuthError(error) {
  const msg = String(error?.message || 'Unable to complete sign-in.');
  const code = String(error?.code || '');
  if (/rate limit/i.test(msg) || error?.status === 429 || code === 'over_email_send_rate_limit') {
    return 'Email rate limit reached. Wait a few minutes or configure Custom SMTP in Supabase Authentication settings.';
  }
  if (code === 'email_address_not_authorized' || /error sending confirmation email/i.test(msg)) {
    return 'Supabase built-in emailer only delivers to organization team members. Add Custom SMTP in Supabase Authentication settings (or turn off "Confirm email" under Providers → Email for instant testing).';
  }
  if (/invalid login credentials/i.test(msg)) {
    return 'Incorrect email or password. If you are new, switch to Create account.';
  }
  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    /already registered|user already exists/i.test(msg)
  ) {
    return 'User already exists with this email. Switch to Sign in.';
  }
  if (/email not confirmed/i.test(msg)) {
    return 'Please verify your email address using the confirmation link sent to your inbox.';
  }
  return msg;
}

function showScreen(screen) {
  document.getElementById('auth-view').hidden = screen !== 'auth';
  document.getElementById('hub-view').hidden = screen !== 'hub';
  document.getElementById('app-view').hidden = screen !== 'checklist';
}

function showAuthPanel(panel) {
  document.getElementById('login-form-state').hidden = panel !== 'form';
  document.getElementById('login-sent-state').hidden = panel !== 'sent';
  const forgotWrap = document.getElementById('forgot-password-state');
  const forgotRequestPanel = document.getElementById('forgot-request-panel');
  const forgotSentPanel = document.getElementById('forgot-sent-panel');
  forgotWrap.hidden = panel !== 'forgot' && panel !== 'forgot-sent';
  forgotRequestPanel.hidden = panel !== 'forgot';
  forgotSentPanel.hidden = panel !== 'forgot-sent';
  document.getElementById('reset-password-state').hidden = panel !== 'reset';
}

function showAppError(message) {
  const appHidden = document.getElementById('app-view').hidden;
  if (appHidden) {
    document.getElementById('hub-error-text').textContent = message;
    document.getElementById('hub-error-banner').hidden = false;
  } else {
    document.getElementById('app-error-text').textContent = message;
    document.getElementById('app-error-banner').hidden = false;
  }
}

function clearAppError() {
  document.getElementById('app-error-banner').hidden = true;
  document.getElementById('hub-error-banner').hidden = true;
}

function updateUrlListSlug(slug) {
  const url = new URL(window.location.href);
  if (slug) {
    url.searchParams.set('list', slug);
  } else {
    url.searchParams.delete('list');
  }
  url.searchParams.delete('invite');
  url.searchParams.delete('code');
  url.searchParams.delete('recovery');
  url.searchParams.delete('error');
  url.searchParams.delete('error_description');
  window.history.replaceState({}, '', url.toString());
}

function parseUrlContext() {
  const search = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const authError =
    search.get('error_description') ||
    hashParams.get('error_description') ||
    search.get('error') ||
    hashParams.get('error');

  state.requestedSlug = search.get('list') || '';
  state.pendingInviteCode = search.get('invite') || '';
  state.hasAuthCallbackParams =
    search.has('code') ||
    search.has('token_hash') ||
    hashParams.has('access_token') ||
    hashParams.get('type') === 'recovery';

  if (search.get('recovery') === '1' || hashParams.get('type') === 'recovery') {
    state.isPasswordRecovery = true;
  }

  if (authError) {
    const banner = document.getElementById('auth-expired-banner');
    banner.textContent = authError;
    banner.hidden = false;

    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('error');
    cleanUrl.searchParams.delete('error_code');
    cleanUrl.searchParams.delete('error_description');
    cleanUrl.hash = '';
    window.history.replaceState({}, '', cleanUrl.toString());
  }

  if (state.requestedSlug && state.pendingInviteCode) {
    document.getElementById('auth-invite-banner').hidden = false;
  }
}

function getDoneCount(item) {
  return state.members.filter((m) => m.user_id && Boolean(item.doneBy[m.user_id])).length;
}

function renderHub() {
  const profile = state.currentProfile;
  if (!profile) return;

  document.getElementById('hub-user-avatar').textContent = profile.initials;
  document.getElementById('hub-user-name').textContent = profile.display_name;
  document.getElementById('hub-user-email').textContent = profile.email;
  document.title = 'Your checklists — WeCheck';

  const container = document.getElementById('hub-lists-container');
  if (state.lists.length === 0) {
    container.innerHTML = `
      <div class="max-w-lg mx-auto my-gutter-xl bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-section text-center flex flex-col items-center gap-gutter-md">
        <span class="inline-flex items-center justify-center w-12 h-12 rounded-full bg-light-primary-tint text-light-on-primary-tint">
          ${iconSvg('checklist', 'w-6 h-6')}
        </span>
        <div class="flex flex-col gap-gutter-xs">
          <h2 class="font-headline text-headline-md text-light-on-surface">You’re not part of any checklists yet</h2>
          <p class="font-body text-body-md text-light-on-surface-variant text-pretty">
            Create your first shared checklist to start collecting links and seeing who marked what done, or open an invite link from someone in your group.
          </p>
        </div>
        <button
          id="hub-empty-new-list-btn"
          type="button"
          class="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded bg-light-primary text-light-on-primary font-label text-label-lg hover:bg-light-primary-container transition-colors duration-state-change ease-state-change focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary"
        >
          ${iconSvg('add', 'w-4 h-4')}
          <span>Create new checklist</span>
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-gutter-lg">
      ${state.lists
        .map((list) => {
          const memberLabel = `${list.memberCount} ${list.memberCount === 1 ? 'member' : 'members'}`;
          const itemLabel = `${list.itemCount} ${list.itemCount === 1 ? 'item' : 'items'}`;
          const isCreator = list.created_by === profile.id;
          const roleBadge = isCreator
            ? '<span class="inline-flex items-center self-start px-2 py-0.5 rounded-full bg-light-primary-tint text-light-on-primary-tint font-label text-label-sm">Creator</span>'
            : '<span class="inline-flex items-center self-start px-2 py-0.5 rounded-full bg-light-surface-container text-light-on-surface-variant font-label text-label-sm">Member</span>';

          return `
            <article class="bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-lg flex flex-col justify-between gap-gutter-lg">
              <div class="flex flex-col gap-gutter-xs">
                <div class="flex items-start justify-between gap-gutter-sm">
                  <div class="flex flex-col gap-1 min-w-0">
                    ${roleBadge}
                    <h2 class="font-headline text-title-lg text-light-on-surface text-balance">${escapeHtml(list.title)}</h2>
                  </div>
                  ${
                    isCreator
                      ? `
                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-rename-list-id="${escapeHtml(list.id)}"
                        aria-label="Edit name of ${escapeHtml(list.title)}"
                        title="Edit checklist name"
                        class="hub-rename-list-btn inline-flex items-center justify-center w-8 h-8 rounded text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
                      >
                        ${iconSvg('edit', 'w-4 h-4')}
                      </button>
                      <button
                        type="button"
                        data-delete-list-id="${escapeHtml(list.id)}"
                        aria-label="Delete ${escapeHtml(list.title)}"
                        title="Delete checklist (creator only)"
                        class="hub-delete-list-btn inline-flex items-center justify-center w-8 h-8 rounded text-light-on-surface-variant hover:text-light-error hover:bg-light-error-container/50 transition-colors duration-state-change ease-state-change"
                      >
                        ${iconSvg('delete', 'w-4 h-4')}
                      </button>
                    </div>
                  `
                      : `
                    <button
                      type="button"
                      data-opt-out-list-id="${escapeHtml(list.id)}"
                      aria-label="Opt out of ${escapeHtml(list.title)}"
                      title="Opt out of checklist"
                      class="hub-opt-out-list-btn inline-flex items-center gap-gutter-xs px-gutter-sm py-1 rounded border border-light-outline-variant text-light-on-surface-variant hover:text-light-error hover:border-light-error/40 hover:bg-light-error-container/40 font-label text-label-sm transition-colors duration-state-change ease-state-change shrink-0"
                    >
                      ${iconSvg('logout', 'w-3.5 h-3.5')}
                      <span>Opt out</span>
                    </button>
                  `
                  }
                </div>
                <p class="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                  ${escapeHtml(memberLabel)} · ${escapeHtml(itemLabel)} · Created ${escapeHtml(formatRelativeTime(list.created_at))}
                </p>
              </div>

              <div class="flex flex-wrap items-center gap-gutter-sm pt-gutter-sm border-t border-light-outline-variant">
                <button
                  type="button"
                  data-open-list-slug="${escapeHtml(list.slug)}"
                  class="hub-open-list-btn flex-1 inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-md hover:bg-light-primary-container transition-colors duration-state-change ease-state-change"
                >
                  <span>Open checklist</span>
                  ${iconSvg('arrow_forward', 'w-4 h-4')}
                </button>
                <button
                  type="button"
                  data-copy-list-slug="${escapeHtml(list.slug)}"
                  class="hub-copy-invite-btn inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-light-outline-variant bg-light-surface-container-low text-light-on-surface-variant hover:text-light-on-surface hover:bg-light-surface-container font-label text-label-md transition-colors duration-state-change ease-state-change"
                >
                  ${iconSvg('share', 'w-3.5 h-3.5')}
                  <span>Copy invite</span>
                </button>
              </div>
            </article>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderHeader() {
  const profile = state.currentProfile;
  const activeList = state.activeList;
  if (!profile) return;

  document.getElementById('header-user-avatar').textContent = profile.initials;
  document.getElementById('header-user-name').textContent = profile.display_name;
  document.getElementById('header-user-email').textContent = profile.email;

  const selector = document.getElementById('list-selector');
  selector.innerHTML = state.lists
    .map(
      (list) =>
        `<option value="${escapeHtml(list.slug)}" ${list.id === activeList?.id ? 'selected' : ''}>${escapeHtml(list.title)}</option>`,
    )
    .join('');

  const renameBtn = document.getElementById('rename-list-btn');
  if (renameBtn) {
    renameBtn.hidden = !(activeList && activeList.created_by === profile.id);
  }

  if (activeList) {
    document.title = `${activeList.title} — WeCheck`;
  }
}

function renderProgress() {
  const container = document.getElementById('member-progress-list');
  const countLabel = document.getElementById('member-count-label');
  if (!state.activeList) {
    container.innerHTML = '';
    countLabel.textContent = '0 members';
    return;
  }

  const total = state.items.length;
  countLabel.textContent = `${state.members.length} ${state.members.length === 1 ? 'member' : 'members'}`;

  container.innerHTML = state.members
    .map((member) => {
      const doneCount = member.user_id
        ? state.items.filter((item) => Boolean(item.doneBy[member.user_id])).length
        : 0;
      const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
      const isMe = member.user_id === state.currentProfile?.id;

      return `
      <div class="flex flex-col gap-gutter-xs">
        <div class="flex items-center justify-between gap-gutter-sm">
          <div class="flex items-center gap-gutter-sm min-w-0">
            <div role="img" aria-label="${escapeHtml(member.displayName)}" class="inline-flex items-center justify-center w-7 h-7 rounded-full font-label text-label-sm shrink-0 ${avatarClassFor(member.avatarVariant)}">
              <span>${escapeHtml(member.initials)}</span>
            </div>
            <div class="flex flex-col min-w-0">
              <span class="font-label text-label-md text-light-on-surface truncate">${escapeHtml(member.displayName)}${isMe ? ' (You)' : ''}${member.isPendingSignup ? ' · Invited' : ''}</span>
              <span class="font-mono text-mono-sm text-light-on-surface-variant truncate">${escapeHtml(member.email)}</span>
            </div>
          </div>
          <span class="font-label text-label-sm text-light-on-surface-variant tabular-nums shrink-0">${doneCount}/${total}</span>
        </div>
        <div class="w-full h-1.5 rounded-full bg-light-surface-container overflow-hidden">
          <div class="h-full rounded-full bg-light-primary transition-all duration-state-change ease-state-change" style="width: ${pct}%;"></div>
        </div>
      </div>
    `;
    })
    .join('');
}

function hasAnyActiveFilter() {
  return (
    state.currentFilter !== 'all' ||
    state.addedByFilter !== 'all' ||
    state.timeFilter !== 'all'
  );
}

function syncFilterControlInputs() {
  const addedBySelect = document.getElementById('filter-added-by');
  const timeSelect = document.getElementById('filter-time-range');
  const customWrap = document.getElementById('filter-custom-dates');
  const fromInput = document.getElementById('filter-date-from');
  const toInput = document.getElementById('filter-date-to');
  if (!addedBySelect || !timeSelect || !customWrap || !fromInput || !toInput) return;

  addedBySelect.value = state.addedByFilter;
  timeSelect.value = state.timeFilter;
  customWrap.hidden = state.timeFilter !== 'custom';
  fromInput.value = state.customDateFrom;
  toInput.value = state.customDateTo;
  fromInput.max = state.customDateTo || '';
  toInput.min = state.customDateFrom || '';
}

function resetChecklistFilters() {
  state.currentFilter = 'all';
  state.addedByFilter = 'all';
  state.timeFilter = 'all';
  state.customDateFrom = '';
  state.customDateTo = '';
  setFilterChipStyles();
  syncFilterControlInputs();
}

function renderFilterBarOptions() {
  const select = document.getElementById('filter-added-by');
  if (!select) return;

  const myId = state.currentProfile?.id;
  const authorsMap = new Map();

  for (const member of state.members) {
    if (!member.user_id) continue;
    authorsMap.set(member.user_id, {
      id: member.user_id,
      name: member.displayName,
      isMe: member.user_id === myId,
    });
  }

  for (const item of state.items) {
    if (item.added_by && !authorsMap.has(item.added_by)) {
      authorsMap.set(item.added_by, {
        id: item.added_by,
        name: item.addedByName || 'Former member',
        isMe: item.added_by === myId,
      });
    }
  }

  const authors = Array.from(authorsMap.values()).sort((a, b) => {
    if (a.isMe !== b.isMe) return a.isMe ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  if (state.addedByFilter !== 'all' && !authorsMap.has(state.addedByFilter)) {
    state.addedByFilter = 'all';
  }

  select.innerHTML = [
    '<option value="all">Anyone</option>',
    ...authors.map(
      (author) =>
        `<option value="${escapeHtml(author.id)}">${escapeHtml(author.name)}${author.isMe ? ' (You)' : ''}</option>`,
    ),
  ].join('');

  syncFilterControlInputs();
}

function getBaseFilteredItems() {
  return filterChecklistItems(state.items, {
    statusFilter: 'all',
    addedBy: state.addedByFilter,
    timeRange: state.timeFilter,
    dateFrom: state.customDateFrom,
    dateTo: state.customDateTo,
  });
}

function getFilteredItems() {
  return filterChecklistItems(state.items, {
    statusFilter: state.currentFilter,
    addedBy: state.addedByFilter,
    timeRange: state.timeFilter,
    dateFrom: state.customDateFrom,
    dateTo: state.customDateTo,
    myId: state.currentProfile?.id || '',
    getDoneCountForItem: getDoneCount,
    memberCount: state.members.length,
  });
}

function renderCounts() {
  const myId = state.currentProfile?.id;
  const activeCount = state.members.length;
  if (!state.activeList) {
    document.getElementById('count-all').textContent = '0';
    document.getElementById('count-pending-me').textContent = '0';
    document.getElementById('count-done-all').textContent = '0';
    return;
  }

  const scopedItems = getBaseFilteredItems();
  const allCount = scopedItems.length;
  const pendingMeCount = scopedItems.filter((item) => !item.doneBy[myId]).length;
  const doneAllCount =
    activeCount > 0 ? scopedItems.filter((item) => getDoneCount(item) === activeCount).length : 0;

  document.getElementById('count-all').textContent = String(allCount);
  document.getElementById('count-pending-me').textContent = String(pendingMeCount);
  document.getElementById('count-done-all').textContent = String(doneAllCount);
}

function renderFilterSummary(visibleCount) {
  const summaryEl = document.getElementById('filter-result-summary');
  const resetBtn = document.getElementById('reset-filters-btn');
  if (!summaryEl || !resetBtn) return;

  const filtering = hasAnyActiveFilter();
  resetBtn.hidden = !filtering;
  summaryEl.textContent = filtering
    ? `Showing ${visibleCount} of ${state.items.length}`
    : '';
}

function renderExpandAllControl(visibleItems = getFilteredItems()) {
  const btn = document.getElementById('toggle-expand-all-btn');
  const iconEl = document.getElementById('toggle-expand-all-icon');
  const labelEl = document.getElementById('toggle-expand-all-label');
  if (!btn || !iconEl || !labelEl) return;

  if (!state.activeList || visibleItems.length === 0) {
    btn.hidden = true;
    return;
  }

  const anyExpanded = visibleItems.some((item) => Boolean(state.expandedIds[item.id]));
  btn.hidden = false;
  btn.setAttribute('data-expand-action', anyExpanded ? 'collapse' : 'expand');
  btn.setAttribute(
    'aria-label',
    anyExpanded ? 'Collapse all checklist items' : 'Expand all checklist items',
  );
  iconEl.innerHTML = iconSvg(anyExpanded ? 'unfold_less' : 'unfold_more', 'w-3.5 h-3.5');
  labelEl.textContent = anyExpanded ? 'Collapse all' : 'Expand all';
}

function renderItems() {
  const container = document.getElementById('checklist-items');
  const myId = state.currentProfile?.id;

  const activeEl = document.activeElement;
  let focusedItemId = null;
  let selectionStart = null;
  let selectionEnd = null;
  if (
    activeEl &&
    container.contains(activeEl) &&
    activeEl.classList?.contains('my-progress-input')
  ) {
    focusedItemId = activeEl.getAttribute('data-progress-item-id');
    selectionStart = activeEl.selectionStart;
    selectionEnd = activeEl.selectionEnd;
  }

  if (!state.activeList) {
    renderExpandAllControl([]);
    renderFilterSummary(0);
    container.innerHTML = '';
    return;
  }

  const filtered = getFilteredItems();
  renderExpandAllControl(filtered);
  renderFilterSummary(filtered.length);

  if (filtered.length === 0) {
    const emptyTitle =
      state.items.length === 0
        ? 'No links added yet'
        : hasAnyActiveFilter()
          ? 'No matching items'
          : 'Nothing waiting here';
    const emptyCopy =
      state.items.length === 0
        ? 'Add a link or task on the left, then copy the invite link so your teammates can check it off.'
        : hasAnyActiveFilter()
          ? 'No items match your active filters.'
          : 'All matching items are accounted for.';

    container.innerHTML = `
      <div class="bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-section text-center flex flex-col items-center gap-gutter-sm">
        <span class="text-light-primary">${iconSvg('task_alt', 'w-7 h-7')}</span>
        <p class="font-body text-title-md text-light-on-surface">${emptyTitle}</p>
        <p class="font-body text-body-sm text-light-on-surface-variant">${emptyCopy}</p>
        ${
          state.items.length > 0 && hasAnyActiveFilter()
            ? `
          <button
            type="button"
            class="reset-filters-inline-btn mt-gutter-xs inline-flex items-center px-gutter-md py-gutter-xs rounded border border-light-outline-variant bg-light-surface-container-low font-label text-label-md text-light-on-surface hover:bg-light-surface-container transition-colors duration-state-change ease-state-change"
          >
            Clear filters
          </button>
        `
            : ''
        }
      </div>
    `;
    return;
  }

  container.innerHTML = filtered
    .map((item) => {
      const doneCount = getDoneCount(item);
      const allDone = state.members.length > 0 && doneCount === state.members.length;
      const isExpanded = Boolean(state.expandedIds[item.id]);
      const validUrl = safeHref(item.url);

      const badgeClass = allDone
        ? 'bg-light-primary-tint text-light-on-primary-tint border border-light-primary'
        : 'bg-light-surface-container text-light-on-surface-variant';

      const memberPillsHtml = state.members
        .map((member) => {
          const isDone = Boolean(member.user_id && item.doneBy[member.user_id]);
          const isMe = member.user_id === myId;
          const pillClass = isDone
            ? 'bg-light-primary-tint text-light-on-primary-tint border border-light-primary'
            : 'bg-light-surface-container-low text-light-on-surface-variant border border-light-outline-variant';
          const icon = isDone ? iconSvg('check_circle', 'w-4 h-4') : iconSvg('radio_button_unchecked', 'w-4 h-4');

          if (isMe) {
            return `
            <button
              type="button"
              data-toggle-item="${escapeHtml(item.id)}"
              aria-pressed="${isDone ? 'true' : 'false'}"
              class="my-member-pill inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full font-label text-label-md transition-colors duration-state-change ease-state-change cursor-pointer hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary ${pillClass}"
            >
              ${icon}
              <span>${escapeHtml(member.displayName)}</span>
            </button>
          `;
          }

          const titleText = member.isPendingSignup
            ? `${member.displayName} has been invited and can mark done after signing in`
            : `Only ${member.displayName} can mark their own check`;

          return `
          <span
            title="${escapeHtml(titleText)}"
            class="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full font-label text-label-md opacity-90 cursor-default ${pillClass}"
          >
            ${icon}
            <span>${escapeHtml(member.displayName)}</span>
          </span>
        `;
        })
        .join('');

      const progressPreviewEntries = state.members
        .filter((member) => member.user_id && item.progressBy[member.user_id]?.text)
        .map((member) => ({
          name: member.user_id === myId ? 'You' : member.displayName,
          text: item.progressBy[member.user_id].text,
        }));

      const myHasProgress = Boolean(myId && item.progressBy[myId]?.text);
      const collapsedProgressHtml = !isExpanded
        ? `
          <div class="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-light-outline-variant/60">
            <div class="flex flex-wrap items-center gap-gutter-sm min-w-0">
              ${
                progressPreviewEntries.length > 0
                  ? progressPreviewEntries
                      .map(
                        (entry) => `
                        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-light-surface-container-low border border-light-outline-variant font-body text-body-sm text-light-on-surface max-w-full">
                          <span class="font-label text-label-sm text-light-on-surface-variant">${escapeHtml(entry.name)}:</span>
                          <span class="truncate max-w-[240px]">${escapeHtml(entry.text)}</span>
                        </span>
                      `,
                      )
                      .join('')
                  : '<span class="font-body text-body-sm text-light-on-surface-variant">No progress notes yet</span>'
              }
            </div>
            <button
              type="button"
              data-focus-progress-item="${escapeHtml(item.id)}"
              class="focus-progress-btn inline-flex items-center gap-1 font-label text-label-sm text-light-primary hover:underline shrink-0"
            >
              ${iconSvg('edit', 'w-3.5 h-3.5')}
              <span>${myHasProgress ? 'Update progress' : 'Add progress'}</span>
            </button>
          </div>
        `
        : '';

      const detailsListHtml = state.members
        .map((member) => {
          const stamp = member.user_id ? item.doneBy[member.user_id] : null;
          const isMe = member.user_id === myId;
          const progressEntry = member.user_id ? item.progressBy[member.user_id] : null;
          const label = stamp
            ? formatRelativeTime(stamp, 'Done')
            : member.isPendingSignup
              ? 'Invited'
              : 'Pending';
          const titleAttr = stamp ? `title="${escapeHtml(formatFullTimestamp(stamp))}"` : '';
          const statusChipClass = stamp
            ? 'bg-light-primary-tint text-light-on-primary-tint'
            : 'bg-light-surface-container text-light-on-surface-variant';

          if (isMe) {
            const draft = state.progressDrafts[item.id];
            const savedText = progressEntry?.text || '';
            const currentText = draft?.dirty ? draft.value : savedText;
            const isDirty = Boolean(draft?.dirty && draft.value.trim() !== savedText.trim());
            const saveNotice = state.progressSaveNotices[item.id] || '';
            const helperText = saveNotice
              ? saveNotice
              : isDirty
                ? 'Unsaved changes · Cmd/Ctrl+Enter to save'
                : progressEntry?.text
                  ? formatRelativeTime(progressEntry.updated_at, 'Saved')
                  : 'Track what you are doing or how long you worked on this';

            return `
            <div class="bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-sm flex flex-col gap-gutter-xs">
              <div class="flex items-center justify-between gap-gutter-sm">
                <span class="font-label text-label-md text-light-on-surface">${escapeHtml(member.displayName)} (You)</span>
                <span ${titleAttr} class="px-2 py-0.5 rounded-full font-mono text-mono-sm tabular-nums ${statusChipClass}">${escapeHtml(label)}</span>
              </div>
              <form class="member-progress-form flex flex-col gap-gutter-xs" data-progress-form-item="${escapeHtml(item.id)}" novalidate>
                <div class="flex items-center justify-between gap-gutter-sm">
                  <label class="font-label text-label-sm text-light-on-surface-variant" for="progress-input-${escapeHtml(item.id)}">Your progress box</label>
                  <span class="progress-char-count font-mono text-mono-sm text-light-on-surface-variant tabular-nums">${currentText.length}/500</span>
                </div>
                <textarea
                  id="progress-input-${escapeHtml(item.id)}"
                  data-progress-item-id="${escapeHtml(item.id)}"
                  rows="2"
                  maxlength="500"
                  placeholder="e.g., Read 40% (25m), waiting on review..."
                  class="my-progress-input w-full px-gutter-sm py-1.5 bg-light-surface-container-lowest text-light-on-surface placeholder:text-light-on-surface-variant border border-light-outline-variant rounded font-body text-body-sm focus:border-light-primary focus:ring-1 focus:ring-light-primary focus:outline-none"
                >${escapeHtml(currentText)}</textarea>
                <div class="flex items-center justify-between gap-gutter-sm">
                  <span class="progress-status-text font-body text-body-sm ${saveNotice ? 'text-light-primary' : 'text-light-on-surface-variant'} truncate">${escapeHtml(helperText)}</span>
                  <button
                    type="submit"
                    class="save-progress-btn inline-flex items-center justify-center px-gutter-sm py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm hover:bg-light-primary-container transition-colors duration-state-change ease-state-change disabled:opacity-60 shrink-0"
                  >
                    Save
                  </button>
                </div>
              </form>
            </div>
          `;
          }

          return `
          <div class="bg-light-surface-container-lowest border border-light-outline-variant rounded-md p-gutter-sm flex flex-col gap-gutter-xs">
            <div class="flex items-center justify-between gap-gutter-sm">
              <span class="font-label text-label-md text-light-on-surface">${escapeHtml(member.displayName)}</span>
              <span ${titleAttr} class="px-2 py-0.5 rounded-full font-mono text-mono-sm tabular-nums ${statusChipClass}">${escapeHtml(label)}</span>
            </div>
            ${
              progressEntry?.text
                ? `
              <div class="bg-light-surface-container-low border border-light-outline-variant rounded px-gutter-sm py-1.5 flex flex-col gap-0.5">
                <p class="font-body text-body-sm text-light-on-surface whitespace-pre-wrap break-words">${escapeHtml(progressEntry.text)}</p>
                <span class="font-mono text-mono-sm text-light-on-surface-variant">${escapeHtml(formatRelativeTime(progressEntry.updated_at, 'Updated'))}</span>
              </div>
            `
                : `
              <div class="bg-light-surface-container-low/60 border border-dashed border-light-outline-variant rounded px-gutter-sm py-1.5 font-body text-body-sm text-light-on-surface-variant">
                ${member.isPendingSignup ? 'Invited — can add progress after signing in' : 'No progress note yet'}
              </div>
            `
            }
          </div>
        `;
        })
        .join('');

      const canDelete = item.added_by === myId;
      const expandedHtml = isExpanded
        ? `
        <div class="bg-light-surface-container-low border-t border-light-outline-variant px-gutter-lg py-gutter-md flex flex-col gap-gutter-md">
          ${item.note ? `<p class="font-body text-body-md text-light-on-surface">${escapeHtml(item.note)}</p>` : ''}
          ${
            validUrl
              ? `
            <div class="flex items-center justify-between gap-gutter-md bg-light-surface-container-lowest border border-light-outline-variant rounded px-gutter-md py-gutter-sm">
              <span class="font-mono text-mono-sm text-light-on-surface-variant break-all">${escapeHtml(validUrl)}</span>
              <a href="${escapeHtml(validUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-gutter-xs font-label text-label-md text-light-primary hover:underline shrink-0">
                <span>Open link</span>
                ${iconSvg('open_in_new', 'w-3.5 h-3.5')}
              </a>
            </div>
          `
              : ''
          }
          <div class="flex flex-col gap-gutter-xs pt-gutter-xs">
            <span class="font-label text-label-sm text-light-on-surface-variant">Member progress & notes</span>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-sm">
              ${detailsListHtml}
            </div>
          </div>
          ${
            canDelete
              ? `
            <div class="flex justify-end pt-gutter-xs border-t border-light-outline-variant/60">
              <button
                type="button"
                data-delete-item="${escapeHtml(item.id)}"
                class="delete-item-btn inline-flex items-center gap-gutter-xs font-label text-label-md text-light-error hover:underline"
              >
                ${iconSvg('delete', 'w-4 h-4')}
                <span>Delete item</span>
              </button>
            </div>
          `
              : ''
          }
        </div>
      `
        : '';

      return `
      <article class="bg-light-surface-container-lowest border border-light-outline-variant rounded-md overflow-hidden">
        <div class="px-gutter-lg py-gutter-md flex flex-col gap-gutter-sm">
          <div class="flex items-start justify-between gap-gutter-md">
            <div class="flex flex-col gap-gutter-xs min-w-0">
              <h3 class="font-body text-title-md text-light-on-surface">${escapeHtml(item.title)}</h3>
              <div class="flex flex-wrap items-center gap-gutter-sm">
                ${
                  validUrl && item.domain
                    ? `
                  <a href="${escapeHtml(validUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded bg-light-surface-container-low text-light-on-surface font-mono text-mono-sm hover:bg-light-surface-container">
                    ${iconSvg('link', 'w-3.5 h-3.5')}
                    <span>${escapeHtml(item.domain)}</span>
                  </a>
                `
                    : ''
                }
                <span class="font-body text-body-sm text-light-on-surface-variant tabular-nums">Added by ${escapeHtml(item.addedByName)} · ${escapeHtml(formatRelativeTime(item.created_at))}</span>
              </div>
            </div>

            <div class="flex items-center gap-gutter-sm shrink-0">
              <span class="px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm tabular-nums ${badgeClass}">${doneCount} of ${state.members.length} done</span>
              <button
                type="button"
                data-expand-id="${escapeHtml(item.id)}"
                aria-expanded="${isExpanded ? 'true' : 'false'}"
                aria-label="Toggle details for ${escapeHtml(item.title)}"
                class="expand-btn inline-flex items-center justify-center w-8 h-8 rounded bg-light-surface-container-low text-light-on-surface-variant hover:bg-light-surface-container-high hover:text-light-on-surface transition-colors duration-state-change ease-state-change"
              >
                ${iconSvg(isExpanded ? 'expand_less' : 'expand_more', 'w-4 h-4')}
              </button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-gutter-sm pt-gutter-xs">
            ${memberPillsHtml}
          </div>
          ${collapsedProgressHtml}
        </div>
        ${expandedHtml}
      </article>
    `;
    })
    .join('');

  if (focusedItemId) {
    const nextInput = container.querySelector(
      `.my-progress-input[data-progress-item-id="${CSS.escape(focusedItemId)}"]`,
    );
    if (nextInput) {
      nextInput.focus();
      if (selectionStart !== null && selectionEnd !== null) {
        try {
          nextInput.setSelectionRange(selectionStart, selectionEnd);
        } catch {
          // ignore selection restoration errors
        }
      }
    }
  }
}

function renderChecklistOwnershipAction() {
  const wrap = document.getElementById('checklist-ownership-actions');
  const roleLabel = document.getElementById('checklist-role-label');
  const actionBtn = document.getElementById('checklist-action-btn');
  const list = state.activeList;
  const profile = state.currentProfile;
  if (!wrap || !roleLabel || !actionBtn) return;

  if (!list || !profile) {
    wrap.hidden = true;
    roleLabel.textContent = '';
    actionBtn.innerHTML = '';
    actionBtn.removeAttribute('data-checklist-action');
    return;
  }

  wrap.hidden = false;
  const isCreator = list.created_by === profile.id;
  if (isCreator) {
    roleLabel.textContent = 'You created this checklist';
    actionBtn.setAttribute('data-checklist-action', 'delete-list');
    actionBtn.innerHTML = `${iconSvg('delete', 'w-4 h-4')}<span>Delete checklist</span>`;
  } else {
    roleLabel.textContent = 'Shared member';
    actionBtn.setAttribute('data-checklist-action', 'opt-out');
    actionBtn.innerHTML = `${iconSvg('logout', 'w-4 h-4')}<span>Opt out</span>`;
  }
}

function renderApp() {
  renderHeader();
  renderProgress();
  renderChecklistOwnershipAction();
  renderFilterBarOptions();
  renderCounts();
  renderItems();
}

function setFilterChipStyles() {
  document.querySelectorAll('.filter-chip').forEach((chip) => {
    const active = chip.getAttribute('data-filter') === state.currentFilter;
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    chip.className =
      'filter-chip inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full font-label text-label-md transition-colors duration-state-change ease-state-change ' +
      (active
        ? 'bg-light-primary text-light-on-primary'
        : 'bg-light-surface-container-lowest text-light-on-surface-variant border border-light-outline-variant hover:bg-light-surface-container-low hover:text-light-on-surface');
  });
}

async function ensureProfile(user) {
  const { data: existing, error: fetchError } = await state.supabase
    .from('profiles')
    .select('id, email, display_name, initials, avatar_variant')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchError) throw fetchError;

  const preferredName = String(state.pendingLoginName || '').trim();
  if (existing) {
    if (preferredName && preferredName !== existing.display_name) {
      const nextInitials = deriveInitials(preferredName);
      const { data: updated, error: updateError } = await state.supabase
        .from('profiles')
        .update({ display_name: preferredName, initials: nextInitials })
        .eq('id', user.id)
        .select('id, email, display_name, initials, avatar_variant')
        .single();
      if (!updateError && updated) {
        state.pendingLoginName = '';
        return updated;
      }
    }
    state.pendingLoginName = '';
    return existing;
  }

  const displayName = deriveDisplayName(user.email, preferredName || user.user_metadata?.display_name || '');
  const initials = deriveInitials(displayName);
  const { data: created, error: insertError } = await state.supabase
    .from('profiles')
    .insert({
      id: user.id,
      email: normalizeEmail(user.email),
      display_name: displayName,
      initials,
      avatar_variant: 0,
    })
    .select('id, email, display_name, initials, avatar_variant')
    .single();

  if (insertError) throw insertError;
  state.pendingLoginName = '';
  return created;
}

async function createListRecord(title, invitedEmails = []) {
  const cleanTitle = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const slug = `${slugify(cleanTitle)}-${randomShortSuffix(4)}`;

  const { data: list, error } = await state.supabase
    .from('lists')
    .insert({
      slug,
      title: cleanTitle,
      created_by: state.currentProfile.id,
    })
    .select('id, slug, title, invite_code, created_by, created_at')
    .single();

  if (error) throw error;

  const inviteRows = invitedEmails
    .map((email) => normalizeEmail(email))
    .filter((email) => email && email !== state.currentProfile.email)
    .map((email) => ({
      list_id: list.id,
      invited_email: email,
    }));

  if (inviteRows.length > 0) {
    const { error: memberError } = await state.supabase
      .from('list_members')
      .upsert(inviteRows, { onConflict: 'list_id,invited_email', ignoreDuplicates: true });
    if (memberError) throw memberError;
  }

  return list;
}

async function fetchActiveListData(listId) {
  const [membersRes, itemsRes] = await Promise.all([
    state.supabase
      .from('list_members')
      .select('id, list_id, user_id, invited_email, invited_name, joined_at, profile:profiles(id, email, display_name, initials, avatar_variant)')
      .eq('list_id', listId)
      .order('joined_at', { ascending: true }),
    state.supabase
      .from('items')
      .select('id, list_id, title, url, domain, note, added_by, created_at, author:profiles!items_added_by_fkey(display_name), completions:item_completions(user_id, completed_at), progress_entries:item_progress(user_id, progress_text, updated_at)')
      .eq('list_id', listId)
      .order('created_at', { ascending: false }),
  ]);

  if (membersRes.error) throw membersRes.error;
  if (itemsRes.error) throw itemsRes.error;

  state.members = (membersRes.data || []).map((row, idx) => {
    const displayName =
      row.profile?.display_name || row.invited_name || deriveDisplayName(row.invited_email);
    const initials = row.profile?.initials || deriveInitials(displayName);
    return {
      id: row.id,
      user_id: row.user_id,
      email: row.profile?.email || row.invited_email,
      displayName,
      initials,
      avatarVariant: row.profile?.avatar_variant ?? idx % 4,
      isPendingSignup: !row.user_id,
    };
  });

  state.items = (itemsRes.data || []).map((row) => {
    const doneBy = {};
    for (const completion of row.completions || []) {
      doneBy[completion.user_id] = completion.completed_at;
    }
    const progressBy = {};
    for (const entry of row.progress_entries || []) {
      progressBy[entry.user_id] = {
        text: entry.progress_text || '',
        updated_at: entry.updated_at,
      };
    }
    return {
      id: String(row.id),
      numericId: row.id,
      title: row.title,
      url: row.url,
      domain: row.domain,
      note: row.note,
      added_by: row.added_by,
      addedByName: row.author?.display_name || 'Member',
      created_at: row.created_at,
      doneBy,
      progressBy,
    };
  });

  if (state.expandedInitializedForListId !== listId) {
    state.expandedInitializedForListId = listId;
    if (state.items.length > 0) {
      state.expandedIds[state.items[0].id] = true;
    }
  }
}

async function subscribeRealtime(listId) {
  if (state.realtimeChannel) {
    await state.supabase.removeChannel(state.realtimeChannel);
    state.realtimeChannel = null;
  }

  const syncLabel = document.getElementById('live-sync-label');
  syncLabel.textContent = 'Connecting…';

  const scheduleRefresh = () => {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(async () => {
      if (!state.activeList || state.activeList.id !== listId) return;
      try {
        await fetchActiveListData(listId);
        if (state.members.length === 0) {
          await openHub();
          showAppError('That checklist is no longer available.');
          return;
        }
        renderApp();
      } catch {
        // ignore transient refresh failure
      }
    }, 120);
  };

  const channel = state.supabase
    .channel(`wecheck-list-${listId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'items', filter: `list_id=eq.${listId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'list_members', filter: `list_id=eq.${listId}` },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'item_completions' },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'item_progress' },
      scheduleRefresh,
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'lists', filter: `id=eq.${listId}` },
      async () => {
        if (!state.activeList || state.activeList.id !== listId) return;
        try {
          await fetchUserLists();
          const updated = state.lists.find((entry) => entry.id === listId);
          if (updated) {
            state.activeList = updated;
            renderHeader();
            renderChecklistOwnershipAction();
          }
        } catch {
          // ignore transient refresh failure
        }
      },
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        syncLabel.textContent = 'Live';
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        syncLabel.textContent = 'Reconnecting…';
      }
    });

  state.realtimeChannel = channel;
}

async function disconnectRealtime() {
  clearTimeout(state.refreshTimer);
  if (state.realtimeChannel && state.supabase) {
    await state.supabase.removeChannel(state.realtimeChannel);
    state.realtimeChannel = null;
  }
}

async function fetchUserLists() {
  const { data: lists, error } = await state.supabase
    .from('lists')
    .select('id, slug, title, invite_code, created_by, created_at, list_members(count), items(count)')
    .order('created_at', { ascending: false });

  if (error) throw error;
  state.lists = (lists || []).map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    invite_code: row.invite_code,
    created_by: row.created_by,
    created_at: row.created_at,
    memberCount: row.list_members?.[0]?.count ?? 0,
    itemCount: row.items?.[0]?.count ?? 0,
  }));
  return state.lists;
}

async function openHub() {
  await disconnectRealtime();
  state.activeList = null;
  state.requestedSlug = '';
  state.members = [];
  state.items = [];
  state.expandedIds = {};
  state.expandedInitializedForListId = null;
  state.progressDrafts = {};
  state.progressSaveNotices = {};
  resetChecklistFilters();
  updateUrlListSlug('');
  await fetchUserLists();
  renderHub();
  showScreen('hub');
}

async function openChecklist(slug) {
  await fetchUserLists();
  const active = state.lists.find((list) => list.slug === slug);
  if (!active) {
    await openHub();
    return;
  }

  if (state.activeList?.id !== active.id) {
    state.expandedIds = {};
    state.expandedInitializedForListId = null;
    resetChecklistFilters();
  }
  state.activeList = active;
  state.requestedSlug = active.slug;
  state.progressDrafts = {};
  state.progressSaveNotices = {};
  updateUrlListSlug(active.slug);
  await fetchActiveListData(active.id);
  renderApp();
  showScreen('checklist');
  await subscribeRealtime(active.id);
}

async function refreshLists(preferredSlug) {
  const targetSlug = preferredSlug || state.activeList?.slug || state.requestedSlug;
  if (targetSlug) {
    await openChecklist(targetSlug);
  } else {
    await openHub();
  }
}

async function loadWorkspace(session) {
  if (state.loadingWorkspace) return state.loadingWorkspace;
  if (state.loadedUserId === session.user.id && !state.pendingInviteCode) return;

  state.loadingWorkspace = (async () => {
    state.session = session;
    state.currentProfile = await ensureProfile(session.user);
    state.loadedUserId = session.user.id;

    if (state.requestedSlug && state.pendingInviteCode) {
      try {
        await state.supabase.rpc('join_list_by_invite', {
          p_slug: state.requestedSlug,
          p_invite_code: state.pendingInviteCode,
        });
      } catch (inviteErr) {
        showAppError(inviteErr.message || 'Could not join the invited checklist.');
      } finally {
        state.pendingInviteCode = '';
      }
    }

    await refreshLists(state.requestedSlug);
  })();

  try {
    await state.loadingWorkspace;
  } finally {
    state.loadingWorkspace = null;
  }
}

function resetConfirmDialogState() {
  const passwordSection = document.getElementById('confirm-password-section');
  const passwordInput = document.getElementById('confirm-password-input');
  const passwordHint = document.getElementById('confirm-password-hint');
  const passwordError = document.getElementById('confirm-password-error');
  const cancelBtn = document.getElementById('confirm-cancel-btn');
  const acceptBtn = document.getElementById('confirm-accept-btn');

  passwordSection.hidden = true;
  passwordInput.value = '';
  passwordInput.required = false;
  passwordInput.removeAttribute('aria-invalid');
  passwordHint.textContent = '';
  passwordError.textContent = '';
  passwordError.hidden = true;
  cancelBtn.disabled = false;
  acceptBtn.disabled = false;
}

async function verifyCreatorPassword(password) {
  const loginEmail = state.session?.user?.email || state.currentProfile?.email || '';
  if (!loginEmail || !password) {
    throw new Error('Please enter your login password to delete this checklist.');
  }

  const { data, error } = await state.supabase.auth.signInWithPassword({
    email: loginEmail,
    password,
  });
  if (error) {
    if (/invalid login credentials/i.test(error.message || '')) {
      throw new Error('Incorrect password. Please try again.');
    }
    throw new Error(formatAuthError(error));
  }
  if (data?.session) {
    state.session = data.session;
  }
}

function openConfirmDialog({ mode, item = null, list = null }) {
  const dialog = document.getElementById('confirm-dialog');
  const iconWrap = document.getElementById('confirm-dialog-icon-wrap');
  const titleEl = document.getElementById('confirm-dialog-title');
  const subtitleEl = document.getElementById('confirm-dialog-subtitle');
  const itemTitleEl = document.getElementById('confirm-dialog-item-title');
  const passwordSection = document.getElementById('confirm-password-section');
  const passwordInput = document.getElementById('confirm-password-input');
  const passwordHint = document.getElementById('confirm-password-hint');
  const acceptBtn = document.getElementById('confirm-accept-btn');

  const errorBtnClass =
    'inline-flex items-center justify-center px-gutter-lg py-gutter-sm bg-light-error text-light-on-error rounded font-label text-label-lg transition-colors duration-state-change ease-state-change hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-error disabled:opacity-60';
  const primaryBtnClass =
    'inline-flex items-center justify-center px-gutter-lg py-gutter-sm bg-light-primary text-light-on-primary rounded font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-light-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary disabled:opacity-60';

  const myId = state.currentProfile?.id;
  if (mode === 'delete-list' && (!list || list.created_by !== myId)) return;
  if (mode === 'opt-out' && (!list || list.created_by === myId)) return;

  resetConfirmDialogState();
  state.pendingAction = { mode, item, list };

  if (mode === 'delete-list') {
    const loginEmail = state.session?.user?.email || state.currentProfile?.email || '';
    itemTitleEl.textContent = list.title;
    iconWrap.className = 'inline-flex items-center justify-center w-10 h-10 rounded-full bg-light-error-container text-light-on-error-container shrink-0';
    iconWrap.innerHTML = iconSvg('delete', 'w-5 h-5');
    titleEl.textContent = 'Delete this checklist?';
    subtitleEl.textContent = 'Only the creator can delete this checklist. All shared links and progress will be removed permanently.';
    passwordSection.hidden = false;
    passwordInput.required = true;
    passwordHint.textContent = `Enter the login password for ${loginEmail} to confirm.`;
    acceptBtn.className = errorBtnClass;
    acceptBtn.textContent = 'Delete checklist';
  } else if (mode === 'opt-out') {
    itemTitleEl.textContent = list.title;
    iconWrap.className = 'inline-flex items-center justify-center w-10 h-10 rounded-full bg-light-error-container text-light-on-error-container shrink-0';
    iconWrap.innerHTML = iconSvg('logout', 'w-5 h-5');
    titleEl.textContent = 'Opt out of this checklist?';
    subtitleEl.textContent = 'You will leave this shared checklist and your completions on it will be removed.';
    acceptBtn.className = errorBtnClass;
    acceptBtn.textContent = 'Yes, opt out';
  } else if (mode === 'delete') {
    itemTitleEl.textContent = item.title;
    iconWrap.className = 'inline-flex items-center justify-center w-10 h-10 rounded-full bg-light-error-container text-light-on-error-container shrink-0';
    iconWrap.innerHTML = iconSvg('delete', 'w-5 h-5');
    titleEl.textContent = 'Delete this item?';
    subtitleEl.textContent = 'This removes the item and everyone’s completion records from the shared list.';
    acceptBtn.className = errorBtnClass;
    acceptBtn.textContent = 'Yes, delete item';
  } else {
    itemTitleEl.textContent = item.title;
    const currentlyDone = Boolean(item.doneBy[myId]);
    const memberName = state.currentProfile.display_name;
    iconWrap.className = 'inline-flex items-center justify-center w-10 h-10 rounded-full bg-light-primary-tint text-light-on-primary-tint shrink-0';
    iconWrap.innerHTML = iconSvg(currentlyDone ? 'undo' : 'check_circle', 'w-5 h-5');
    titleEl.textContent = currentlyDone
      ? `Mark as pending for ${memberName}?`
      : `Mark as done for ${memberName}?`;
    subtitleEl.textContent = currentlyDone
      ? 'This will remove your completion timestamp from the shared list.'
      : 'Everyone in the group will see that you completed this item.';
    acceptBtn.className = primaryBtnClass;
    acceptBtn.textContent = currentlyDone ? 'Yes, mark pending' : 'Yes, mark done';
  }

  dialog.showModal();
  if (mode === 'delete-list') {
    passwordInput.focus();
  } else {
    acceptBtn.focus();
  }
}

function showResetPasswordForm() {
  const errorEl = document.getElementById('reset-password-error');
  const newPassInput = document.getElementById('reset-new-password-input');
  const confirmPassInput = document.getElementById('reset-confirm-password-input');
  const submitBtn = document.getElementById('reset-password-submit-btn');
  const cancelBtn = document.getElementById('reset-password-cancel-btn');

  errorEl.hidden = true;
  errorEl.textContent = '';
  newPassInput.value = '';
  confirmPassInput.value = '';
  newPassInput.removeAttribute('aria-invalid');
  confirmPassInput.removeAttribute('aria-invalid');
  submitBtn.disabled = false;
  submitBtn.textContent = 'Update password';
  cancelBtn.disabled = false;

  showAuthPanel('reset');
  showScreen('auth');
  newPassInput.focus();
}

function wireAuthListeners() {
  const form = document.getElementById('email-login-form');
  const headingEl = document.getElementById('auth-heading');
  const subtitleEl = document.getElementById('auth-subtitle');
  const emailInput = document.getElementById('login-email-input');
  const emailHint = document.getElementById('login-email-hint');
  const nameField = document.getElementById('login-name-field');
  const nameInput = document.getElementById('login-name-input');
  const passwordInput = document.getElementById('login-password-input');
  const forgotLinkBtn = document.getElementById('forgot-password-link-btn');
  const errorElWrap = document.getElementById('login-email-error-wrap');
  const errorEl = document.getElementById('login-email-error');
  const switchSignInBtn = document.getElementById('login-switch-signin-btn');
  const submitBtn = document.getElementById('login-submit-btn');
  const submitLabel = document.getElementById('login-submit-label');
  const sentEmailDisplay = document.getElementById('sent-email-display');
  const resendBtn = document.getElementById('resend-confirmation-btn');
  const resendStatus = document.getElementById('resend-status');
  const backBtn = document.getElementById('back-to-email-btn');

  const forgotForm = document.getElementById('forgot-password-form');
  const forgotEmailInput = document.getElementById('forgot-email-input');
  const forgotEmailError = document.getElementById('forgot-email-error');
  const forgotSubmitBtn = document.getElementById('forgot-submit-btn');
  const forgotBackBtn = document.getElementById('forgot-back-btn');
  const forgotSentEmail = document.getElementById('forgot-sent-email');
  const forgotResendBtn = document.getElementById('forgot-resend-btn');
  const forgotResendStatus = document.getElementById('forgot-resend-status');
  const forgotSentBackBtn = document.getElementById('forgot-sent-back-btn');

  const resetForm = document.getElementById('reset-password-form');
  const resetNewPassInput = document.getElementById('reset-new-password-input');
  const resetConfirmPassInput = document.getElementById('reset-confirm-password-input');
  const resetPassError = document.getElementById('reset-password-error');
  const resetSubmitBtn = document.getElementById('reset-password-submit-btn');
  const resetCancelBtn = document.getElementById('reset-password-cancel-btn');

  function buildRedirectUrl({ recovery = false } = {}) {
    const redirectUrl = new URL(window.location.href);
    redirectUrl.searchParams.delete('error');
    redirectUrl.searchParams.delete('error_code');
    redirectUrl.searchParams.delete('error_description');
    redirectUrl.searchParams.delete('code');
    if (recovery) {
      redirectUrl.searchParams.set('recovery', '1');
    } else {
      redirectUrl.searchParams.delete('recovery');
    }
    redirectUrl.hash = '';
    return redirectUrl.toString();
  }

  function clearAuthError() {
    errorElWrap.hidden = true;
    errorEl.textContent = '';
    switchSignInBtn.hidden = true;
  }

  function showAuthError(message, { showSwitchToSignIn = false } = {}) {
    errorEl.textContent = message;
    switchSignInBtn.hidden = !showSwitchToSignIn;
    errorElWrap.hidden = false;
  }

  function applyAuthMode(mode) {
    state.authMode = mode === 'signup' ? 'signup' : 'signin';
    clearAuthError();
    emailInput.removeAttribute('aria-invalid');
    passwordInput.removeAttribute('aria-invalid');

    document.querySelectorAll('.auth-mode-tab').forEach((tab) => {
      const active = tab.getAttribute('data-auth-mode') === state.authMode;
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.className =
        'auth-mode-tab px-gutter-sm py-1.5 rounded-sm font-label text-label-md transition-colors duration-state-change ease-state-change ' +
        (active
          ? 'bg-light-primary text-light-on-primary'
          : 'text-light-on-surface-variant hover:text-light-on-surface');
    });

    if (state.authMode === 'signin') {
      headingEl.textContent = 'Sign in to WeCheck';
      subtitleEl.textContent = 'Enter your email and password to open your shared checklists.';
      emailHint.textContent = 'Use the email your team shares checklists with.';
      nameField.hidden = true;
      forgotLinkBtn.hidden = false;
      passwordInput.autocomplete = 'current-password';
      submitLabel.textContent = 'Sign in';
    } else {
      headingEl.textContent = 'Create your account';
      subtitleEl.textContent = 'Sign up with your email to join shared lists, add links, and mark items done.';
      emailHint.textContent = 'We’ll send a verification link to confirm your email address.';
      nameField.hidden = false;
      forgotLinkBtn.hidden = true;
      passwordInput.autocomplete = 'new-password';
      submitLabel.textContent = 'Create account';
    }
  }

  document.querySelectorAll('.auth-mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      applyAuthMode(tab.getAttribute('data-auth-mode') || 'signin');
    });
  });

  switchSignInBtn.addEventListener('click', () => {
    applyAuthMode('signin');
    passwordInput.focus();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = normalizeEmail(emailInput.value);
    const name = String(nameInput.value || '').trim().slice(0, 60);
    const password = String(passwordInput.value || '');

    if (!isValidEmail(email)) {
      showAuthError('Please enter a valid email address.');
      emailInput.setAttribute('aria-invalid', 'true');
      emailInput.focus();
      return;
    }

    if (password.length < 6) {
      showAuthError('Password must be at least 6 characters.');
      passwordInput.setAttribute('aria-invalid', 'true');
      passwordInput.focus();
      return;
    }

    clearAuthError();
    emailInput.removeAttribute('aria-invalid');
    passwordInput.removeAttribute('aria-invalid');
    submitBtn.disabled = true;

    try {
      state.pendingLoginEmail = email;
      state.pendingLoginName = name;

      if (state.authMode === 'signin') {
        const { error } = await state.supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        const { data, error } = await state.supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: buildRedirectUrl(),
            data: name ? { display_name: name } : undefined,
          },
        });
        if (error) throw error;
        if (
          data?.user &&
          (!Array.isArray(data.user.identities) || data.user.identities.length === 0)
        ) {
          const dupErr = new Error('User already exists with this email. Switch to Sign in.');
          dupErr.code = 'user_already_exists';
          throw dupErr;
        }
        const createdMs = Date.parse(data?.user?.created_at || '');
        const sentMs = Date.parse(data?.user?.confirmation_sent_at || '');
        if (
          data?.user &&
          !data.session &&
          Number.isFinite(createdMs) &&
          Number.isFinite(sentMs) &&
          sentMs - createdMs > 5000
        ) {
          const unconfirmedDupErr = new Error(
            'User already exists (awaiting email verification). Check your inbox for the verification link or sign in after confirming.',
          );
          unconfirmedDupErr.code = 'user_already_exists_unconfirmed';
          throw unconfirmedDupErr;
        }
        if (!data?.session) {
          sentEmailDisplay.textContent = email;
          resendStatus.hidden = true;
          showAuthPanel('sent');
        }
      }
    } catch (error) {
      const formatted = formatAuthError(error);
      const isDuplicate =
        error?.code === 'user_already_exists' ||
        error?.code === 'user_already_exists_unconfirmed' ||
        error?.code === 'email_exists' ||
        /user already exists|already registered/i.test(formatted);
      showAuthError(formatted, { showSwitchToSignIn: isDuplicate });
    } finally {
      submitBtn.disabled = false;
    }
  });

  resendBtn.addEventListener('click', async () => {
    if (!state.pendingLoginEmail) return;
    resendBtn.disabled = true;
    resendStatus.hidden = true;
    try {
      const { error } = await state.supabase.auth.resend({
        type: 'signup',
        email: state.pendingLoginEmail,
        options: { emailRedirectTo: buildRedirectUrl() },
      });
      if (error) throw error;
      resendStatus.className = 'font-body text-body-sm text-light-primary';
      resendStatus.textContent = 'Sent a fresh confirmation email.';
      resendStatus.hidden = false;
    } catch (error) {
      resendStatus.className = 'font-body text-body-sm text-light-error';
      resendStatus.textContent = formatAuthError(error);
      resendStatus.hidden = false;
    } finally {
      resendBtn.disabled = false;
    }
  });

  backBtn.addEventListener('click', () => {
    resendStatus.hidden = true;
    showAuthPanel('form');
    applyAuthMode('signin');
    emailInput.focus();
  });

  forgotLinkBtn.addEventListener('click', () => {
    const prefilled = normalizeEmail(emailInput.value);
    forgotEmailInput.value = isValidEmail(prefilled) ? prefilled : emailInput.value.trim();
    forgotEmailError.hidden = true;
    forgotEmailInput.removeAttribute('aria-invalid');
    forgotResendStatus.hidden = true;
    showAuthPanel('forgot');
    forgotEmailInput.focus();
  });

  function returnToSignIn() {
    forgotEmailError.hidden = true;
    forgotResendStatus.hidden = true;
    showAuthPanel('form');
    applyAuthMode('signin');
    emailInput.focus();
  }

  forgotBackBtn.addEventListener('click', returnToSignIn);
  forgotSentBackBtn.addEventListener('click', returnToSignIn);

  async function requestPasswordReset(email) {
    const { error } = await state.supabase.auth.resetPasswordForEmail(email, {
      redirectTo: buildRedirectUrl({ recovery: true }),
    });
    if (error) throw error;
  }

  forgotForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = normalizeEmail(forgotEmailInput.value);
    if (!isValidEmail(email)) {
      forgotEmailError.textContent = 'Please enter a valid email address.';
      forgotEmailError.hidden = false;
      forgotEmailInput.setAttribute('aria-invalid', 'true');
      forgotEmailInput.focus();
      return;
    }

    forgotEmailError.hidden = true;
    forgotEmailInput.removeAttribute('aria-invalid');
    forgotSubmitBtn.disabled = true;

    try {
      await requestPasswordReset(email);
      state.pendingResetEmail = email;
      forgotSentEmail.textContent = email;
      forgotResendStatus.hidden = true;
      showAuthPanel('forgot-sent');
    } catch (error) {
      forgotEmailError.textContent = formatAuthError(error);
      forgotEmailError.hidden = false;
    } finally {
      forgotSubmitBtn.disabled = false;
    }
  });

  forgotResendBtn.addEventListener('click', async () => {
    if (!state.pendingResetEmail) return;
    forgotResendBtn.disabled = true;
    forgotResendStatus.hidden = true;
    try {
      await requestPasswordReset(state.pendingResetEmail);
      forgotResendStatus.className = 'font-body text-body-sm text-light-primary';
      forgotResendStatus.textContent = 'Sent a fresh password reset link.';
      forgotResendStatus.hidden = false;
    } catch (error) {
      forgotResendStatus.className = 'font-body text-body-sm text-light-error';
      forgotResendStatus.textContent = formatAuthError(error);
      forgotResendStatus.hidden = false;
    } finally {
      forgotResendBtn.disabled = false;
    }
  });

  resetForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const nextPassword = String(resetNewPassInput.value || '');
    const confirmPassword = String(resetConfirmPassInput.value || '');

    if (nextPassword.length < 6) {
      resetPassError.textContent = 'New password must be at least 6 characters.';
      resetPassError.hidden = false;
      resetNewPassInput.setAttribute('aria-invalid', 'true');
      resetNewPassInput.focus();
      return;
    }

    if (nextPassword !== confirmPassword) {
      resetPassError.textContent = 'Passwords do not match. Please enter the same password twice.';
      resetPassError.hidden = false;
      resetConfirmPassInput.setAttribute('aria-invalid', 'true');
      resetConfirmPassInput.focus();
      return;
    }

    resetPassError.hidden = true;
    resetNewPassInput.removeAttribute('aria-invalid');
    resetConfirmPassInput.removeAttribute('aria-invalid');
    resetSubmitBtn.disabled = true;
    resetSubmitBtn.textContent = 'Updating…';
    resetCancelBtn.disabled = true;

    try {
      const { error } = await state.supabase.auth.updateUser({ password: nextPassword });
      if (error) throw error;

      const { data: sessionData } = await state.supabase.auth.getSession();
      state.isPasswordRecovery = false;
      state.loadedUserId = null;
      resetNewPassInput.value = '';
      resetConfirmPassInput.value = '';
      showAuthPanel('form');
      updateUrlListSlug(state.requestedSlug);

      if (sessionData?.session) {
        await loadWorkspace(sessionData.session);
      } else {
        applyAuthMode('signin');
        showScreen('auth');
      }
    } catch (error) {
      resetPassError.textContent = formatAuthError(error);
      resetPassError.hidden = false;
      resetSubmitBtn.disabled = false;
      resetSubmitBtn.textContent = 'Update password';
      resetCancelBtn.disabled = false;
    }
  });

  resetCancelBtn.addEventListener('click', async () => {
    state.isPasswordRecovery = false;
    await state.supabase.auth.signOut().catch(() => {});
    updateUrlListSlug('');
    showAuthPanel('form');
    applyAuthMode('signin');
    showScreen('auth');
  });

  showAuthPanel('form');
  applyAuthMode('signin');
}

function wireAppListeners() {
  async function handleSignOut() {
    await disconnectRealtime();
    await state.supabase.auth.signOut();
    state.session = null;
    state.currentProfile = null;
    state.loadedUserId = null;
    state.lists = [];
    state.activeList = null;
    state.members = [];
    state.items = [];
    state.expandedIds = {};
    state.expandedInitializedForListId = null;
    state.progressDrafts = {};
    state.progressSaveNotices = {};
    state.isPasswordRecovery = false;
    resetChecklistFilters();
    updateUrlListSlug('');
    showAuthPanel('form');
    showScreen('auth');
  }

  async function copyInviteUrl(list, labelEl, defaultLabel) {
    if (!list) return;
    const shareUrl = new URL(window.location.origin);
    shareUrl.searchParams.set('list', list.slug);
    shareUrl.searchParams.set('invite', list.invite_code);

    try {
      await navigator.clipboard.writeText(shareUrl.toString());
      labelEl.textContent = 'Invite copied!';
    } catch {
      labelEl.textContent = 'Copy failed';
    }
    setTimeout(() => {
      labelEl.textContent = defaultLabel;
    }, 2000);
  }

  function openNewListDialog() {
    newListError.hidden = true;
    newListTitleInput.value = '';
    newListMembersInput.value = '';
    newListDialog.showModal();
    newListTitleInput.focus();
  }

  function openRenameListDialog(list) {
    if (!list || list.created_by !== state.currentProfile?.id) return;
    state.renameListTarget = list;
    renameListError.hidden = true;
    renameListError.textContent = '';
    renameListTitleInput.value = list.title;
    renameListCancelBtn.disabled = false;
    renameListSubmitBtn.disabled = false;
    renameListSubmitBtn.textContent = 'Save name';
    renameListDialog.showModal();
    renameListTitleInput.focus();
    renameListTitleInput.select();
  }

  document.getElementById('app-error-dismiss').addEventListener('click', clearAppError);
  document.getElementById('hub-error-dismiss').addEventListener('click', clearAppError);

  document.getElementById('back-to-hub-btn').addEventListener('click', () => {
    clearAppError();
    openHub().catch((err) => showAppError(err.message || 'Unable to load checklists.'));
  });
  document.getElementById('all-lists-btn').addEventListener('click', () => {
    clearAppError();
    openHub().catch((err) => showAppError(err.message || 'Unable to load checklists.'));
  });

  document.getElementById('hub-logout-btn').addEventListener('click', handleSignOut);
  document.getElementById('logout-btn').addEventListener('click', handleSignOut);

  document.getElementById('hub-new-list-btn').addEventListener('click', openNewListDialog);
  document.getElementById('new-list-btn').addEventListener('click', openNewListDialog);

  document.getElementById('hub-lists-container').addEventListener('click', async (event) => {
    if (event.target.closest('#hub-empty-new-list-btn')) {
      openNewListDialog();
      return;
    }

    const openBtn = event.target.closest('.hub-open-list-btn');
    if (openBtn) {
      const slug = openBtn.getAttribute('data-open-list-slug');
      if (slug) {
        clearAppError();
        try {
          await openChecklist(slug);
        } catch (error) {
          showAppError(error.message || 'Unable to open checklist.');
        }
      }
      return;
    }

    const copyBtn = event.target.closest('.hub-copy-invite-btn');
    if (copyBtn) {
      const slug = copyBtn.getAttribute('data-copy-list-slug');
      const list = state.lists.find((entry) => entry.slug === slug);
      const labelSpan = copyBtn.querySelector('span:last-child');
      if (list && labelSpan) {
        await copyInviteUrl(list, labelSpan, 'Copy invite');
      }
      return;
    }

    const renameBtn = event.target.closest('.hub-rename-list-btn');
    if (renameBtn) {
      const listId = Number(renameBtn.getAttribute('data-rename-list-id'));
      const list = state.lists.find((entry) => entry.id === listId);
      if (list) openRenameListDialog(list);
      return;
    }

    const deleteBtn = event.target.closest('.hub-delete-list-btn');
    if (deleteBtn) {
      const listId = Number(deleteBtn.getAttribute('data-delete-list-id'));
      const list = state.lists.find((entry) => entry.id === listId);
      if (list) openConfirmDialog({ mode: 'delete-list', list });
      return;
    }

    const optOutBtn = event.target.closest('.hub-opt-out-list-btn');
    if (optOutBtn) {
      const listId = Number(optOutBtn.getAttribute('data-opt-out-list-id'));
      const list = state.lists.find((entry) => entry.id === listId);
      if (list) openConfirmDialog({ mode: 'opt-out', list });
    }
  });

  document.getElementById('rename-list-btn').addEventListener('click', () => {
    if (state.activeList) {
      openRenameListDialog(state.activeList);
    }
  });

  document.getElementById('checklist-action-btn').addEventListener('click', () => {
    if (!state.activeList) return;
    const isCreator = state.activeList.created_by === state.currentProfile?.id;
    openConfirmDialog({
      mode: isCreator ? 'delete-list' : 'opt-out',
      list: state.activeList,
    });
  });

  document.getElementById('list-selector').addEventListener('change', async (event) => {
    const nextSlug = event.target.value;
    clearAppError();
    try {
      await openChecklist(nextSlug);
    } catch (error) {
      showAppError(error.message || 'Unable to switch checklists.');
    }
  });

  document.getElementById('copy-share-btn').addEventListener('click', async () => {
    const label = document.getElementById('copy-share-label');
    await copyInviteUrl(state.activeList, label, 'Copy invite link');
  });

  document.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.currentFilter = chip.getAttribute('data-filter') || 'all';
      setFilterChipStyles();
      renderItems();
    });
  });

  document.getElementById('filter-added-by').addEventListener('change', (event) => {
    state.addedByFilter = event.target.value || 'all';
    renderCounts();
    renderItems();
  });

  document.getElementById('filter-time-range').addEventListener('change', (event) => {
    state.timeFilter = event.target.value || 'all';
    syncFilterControlInputs();
    renderCounts();
    renderItems();
  });

  document.getElementById('filter-date-from').addEventListener('change', (event) => {
    state.customDateFrom = event.target.value || '';
    syncFilterControlInputs();
    renderCounts();
    renderItems();
  });

  document.getElementById('filter-date-to').addEventListener('change', (event) => {
    state.customDateTo = event.target.value || '';
    syncFilterControlInputs();
    renderCounts();
    renderItems();
  });

  document.getElementById('reset-filters-btn').addEventListener('click', () => {
    resetChecklistFilters();
    renderCounts();
    renderItems();
  });

  document.getElementById('toggle-expand-all-btn').addEventListener('click', () => {
    const visibleItems = getFilteredItems();
    if (visibleItems.length === 0) return;

    const shouldCollapse = visibleItems.some((item) => Boolean(state.expandedIds[item.id]));
    visibleItems.forEach((item) => {
      if (shouldCollapse) {
        delete state.expandedIds[item.id];
      } else {
        state.expandedIds[item.id] = true;
      }
    });
    renderItems();
  });

  document.getElementById('quick-add-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const titleInput = document.getElementById('new-item-title');
    const urlInput = document.getElementById('new-item-url');
    const noteInput = document.getElementById('new-item-note');
    const errorEl = document.getElementById('quick-add-error');
    const submitBtn = document.getElementById('quick-add-submit');

    const title = String(titleInput.value || '').trim().replace(/\s+/g, ' ');
    if (!title || title.length > 200) {
      errorEl.textContent = 'Please enter a title between 1 and 200 characters.';
      errorEl.hidden = false;
      titleInput.focus();
      return;
    }

    const sanitized = sanitizeUrl(urlInput.value);
    if (!sanitized.ok) {
      errorEl.textContent = sanitized.error;
      errorEl.hidden = false;
      urlInput.focus();
      return;
    }

    const note = String(noteInput.value || '').trim().slice(0, 500);
    errorEl.hidden = true;
    submitBtn.disabled = true;

    try {
      const { data: inserted, error } = await state.supabase
        .from('items')
        .insert({
          list_id: state.activeList.id,
          title,
          url: sanitized.url,
          domain: sanitized.domain,
          note,
          added_by: state.currentProfile.id,
        })
        .select('id')
        .single();

      if (error) throw error;
      state.expandedIds[String(inserted.id)] = true;
      titleInput.value = '';
      urlInput.value = '';
      noteInput.value = '';
      await fetchActiveListData(state.activeList.id);
      renderApp();
    } catch (error) {
      errorEl.textContent = error.message || 'Could not add item.';
      errorEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  const toggleInviteBtn = document.getElementById('toggle-invite-btn');
  const inviteForm = document.getElementById('invite-member-form');
  const inviteEmailInput = document.getElementById('invite-email-input');
  const inviteError = document.getElementById('invite-error');

  toggleInviteBtn.addEventListener('click', () => {
    const opening = inviteForm.hidden;
    inviteForm.hidden = !opening;
    toggleInviteBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    if (opening) inviteEmailInput.focus();
  });

  document.getElementById('cancel-invite-btn').addEventListener('click', () => {
    inviteForm.hidden = true;
    toggleInviteBtn.setAttribute('aria-expanded', 'false');
    inviteError.hidden = true;
  });

  inviteForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = normalizeEmail(inviteEmailInput.value);
    if (!isValidEmail(email)) {
      inviteError.textContent = 'Please enter a valid email address.';
      inviteError.hidden = false;
      return;
    }

    inviteError.hidden = true;
    try {
      const { error } = await state.supabase
        .from('list_members')
        .insert({
          list_id: state.activeList.id,
          invited_email: email,
        });

      if (error) {
        if (error.code === '23505') {
          throw new Error('That email is already on this checklist.');
        }
        throw error;
      }

      inviteEmailInput.value = '';
      inviteForm.hidden = true;
      toggleInviteBtn.setAttribute('aria-expanded', 'false');
      await fetchActiveListData(state.activeList.id);
      renderApp();
    } catch (error) {
      inviteError.textContent = error.message || 'Could not add member.';
      inviteError.hidden = false;
    }
  });

  const checklistItemsEl = document.getElementById('checklist-items');

  checklistItemsEl.addEventListener('click', (event) => {
    if (event.target.closest('.reset-filters-inline-btn')) {
      resetChecklistFilters();
      renderCounts();
      renderItems();
      return;
    }

    const myPill = event.target.closest('.my-member-pill');
    if (myPill) {
      const itemId = myPill.getAttribute('data-toggle-item');
      const item = state.items.find((entry) => entry.id === itemId);
      if (item) openConfirmDialog({ mode: 'toggle', item });
      return;
    }

    const focusProgressBtn = event.target.closest('.focus-progress-btn');
    if (focusProgressBtn) {
      const itemId = focusProgressBtn.getAttribute('data-focus-progress-item');
      if (itemId) {
        state.expandedIds[itemId] = true;
        renderItems();
        const inputEl = document.getElementById(`progress-input-${itemId}`);
        if (inputEl) inputEl.focus();
      }
      return;
    }

    const delBtn = event.target.closest('.delete-item-btn');
    if (delBtn) {
      const itemId = delBtn.getAttribute('data-delete-item');
      const item = state.items.find((entry) => entry.id === itemId);
      if (item) openConfirmDialog({ mode: 'delete', item });
      return;
    }

    const expBtn = event.target.closest('.expand-btn');
    if (expBtn) {
      const expId = expBtn.getAttribute('data-expand-id');
      state.expandedIds[expId] = !state.expandedIds[expId];
      renderItems();
    }
  });

  checklistItemsEl.addEventListener('input', (event) => {
    const inputEl = event.target.closest('.my-progress-input');
    if (!inputEl) return;
    const itemId = inputEl.getAttribute('data-progress-item-id');
    if (!itemId) return;
    state.progressDrafts[itemId] = { value: inputEl.value, dirty: true };
    delete state.progressSaveNotices[itemId];

    const form = inputEl.closest('.member-progress-form');
    const countEl = form?.querySelector('.progress-char-count');
    if (countEl) {
      countEl.textContent = `${inputEl.value.length}/500`;
    }
    const statusEl = form?.querySelector('.progress-status-text');
    const item = state.items.find((entry) => entry.id === itemId);
    const savedText = item?.progressBy?.[state.currentProfile?.id]?.text || '';
    const isDirty = inputEl.value.trim() !== savedText.trim();
    if (statusEl) {
      statusEl.className = 'progress-status-text font-body text-body-sm text-light-on-surface-variant truncate';
      statusEl.textContent = isDirty
        ? 'Unsaved changes · Cmd/Ctrl+Enter to save'
        : savedText
          ? 'Saved'
          : 'Track what you are doing or how long you worked on this';
    }
  });

  checklistItemsEl.addEventListener('keydown', (event) => {
    const inputEl = event.target.closest('.my-progress-input');
    if (!inputEl) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      inputEl.closest('.member-progress-form')?.requestSubmit();
    }
  });

  checklistItemsEl.addEventListener('submit', async (event) => {
    const form = event.target.closest('.member-progress-form');
    if (!form) return;
    event.preventDefault();
    if (!state.activeList || !state.currentProfile) return;

    const itemId = form.getAttribute('data-progress-form-item');
    const item = state.items.find((entry) => entry.id === itemId);
    const inputEl = form.querySelector('.my-progress-input');
    const saveBtn = form.querySelector('.save-progress-btn');
    const statusEl = form.querySelector('.progress-status-text');
    if (!item || !inputEl || !saveBtn || saveBtn.disabled) return;

    const cleanText = String(inputEl.value || '').trim().slice(0, 500);
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    clearAppError();

    try {
      if (cleanText) {
        const { error } = await state.supabase
          .from('item_progress')
          .upsert(
            {
              item_id: item.numericId,
              user_id: state.currentProfile.id,
              progress_text: cleanText,
            },
            { onConflict: 'item_id,user_id' },
          );
        if (error) throw error;
      } else {
        const { error } = await state.supabase
          .from('item_progress')
          .delete()
          .eq('item_id', item.numericId)
          .eq('user_id', state.currentProfile.id);
        if (error) throw error;
      }

      delete state.progressDrafts[item.id];
      state.progressSaveNotices[item.id] = cleanText ? 'Saved ✓' : 'Cleared';
      await fetchActiveListData(state.activeList.id);
      renderApp();
      setTimeout(() => {
        if (state.progressSaveNotices[item.id]) {
          delete state.progressSaveNotices[item.id];
          if (state.activeList && !document.getElementById('checklist-items')?.contains(document.activeElement)) {
            renderItems();
          }
        }
      }, 2500);
    } catch (error) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
      if (statusEl) {
        statusEl.className = 'progress-status-text font-body text-body-sm text-light-error truncate';
        statusEl.textContent = error.message || 'Could not save progress note.';
      } else {
        showAppError(error.message || 'Could not save progress note.');
      }
    }
  });

  const confirmDialog = document.getElementById('confirm-dialog');
  const confirmForm = document.getElementById('confirm-dialog-form');
  const confirmCancelBtn = document.getElementById('confirm-cancel-btn');
  const confirmAcceptBtn = document.getElementById('confirm-accept-btn');
  const confirmPasswordInput = document.getElementById('confirm-password-input');
  const confirmPasswordError = document.getElementById('confirm-password-error');

  function closeConfirmDialog() {
    state.pendingAction = null;
    resetConfirmDialogState();
    confirmDialog.close();
  }

  confirmCancelBtn.addEventListener('click', () => {
    if (confirmAcceptBtn.disabled) return;
    closeConfirmDialog();
  });

  confirmDialog.addEventListener('cancel', (event) => {
    if (confirmAcceptBtn.disabled) {
      event.preventDefault();
      return;
    }
    state.pendingAction = null;
    resetConfirmDialogState();
  });

  confirmDialog.addEventListener('click', (event) => {
    if (event.target === confirmDialog && !confirmAcceptBtn.disabled) {
      closeConfirmDialog();
    }
  });

  confirmForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state.pendingAction || confirmAcceptBtn.disabled) return;
    const { mode, item, list } = state.pendingAction;
    const originalLabel = confirmAcceptBtn.textContent;
    clearAppError();

    if (mode === 'delete-list') {
      const password = String(confirmPasswordInput.value || '');
      if (!password) {
        confirmPasswordError.textContent = 'Please enter your login password to delete this checklist.';
        confirmPasswordError.hidden = false;
        confirmPasswordInput.setAttribute('aria-invalid', 'true');
        confirmPasswordInput.focus();
        return;
      }

      confirmPasswordError.hidden = true;
      confirmPasswordInput.removeAttribute('aria-invalid');
      confirmCancelBtn.disabled = true;
      confirmAcceptBtn.disabled = true;
      confirmAcceptBtn.textContent = 'Verifying…';

      try {
        await verifyCreatorPassword(password);
        confirmAcceptBtn.textContent = 'Deleting…';
        const { data: deletedLists, error } = await state.supabase
          .from('lists')
          .delete()
          .eq('id', list.id)
          .eq('created_by', state.currentProfile.id)
          .select('id');
        if (error) throw error;
        if (!deletedLists || deletedLists.length === 0) {
          throw new Error('Only the checklist creator can delete this checklist.');
        }
        closeConfirmDialog();
        await openHub();
      } catch (error) {
        confirmCancelBtn.disabled = false;
        confirmAcceptBtn.disabled = false;
        confirmAcceptBtn.textContent = originalLabel;
        confirmPasswordError.textContent = error.message || 'Could not verify password.';
        confirmPasswordError.hidden = false;
        confirmPasswordInput.setAttribute('aria-invalid', 'true');
        confirmPasswordInput.focus();
      }
      return;
    }

    confirmCancelBtn.disabled = true;
    confirmAcceptBtn.disabled = true;

    try {
      if (mode === 'opt-out') {
        confirmAcceptBtn.textContent = 'Leaving…';
        const { data: removedMembers, error } = await state.supabase
          .from('list_members')
          .delete()
          .eq('list_id', list.id)
          .eq('user_id', state.currentProfile.id)
          .select('id');
        if (error) throw error;
        if (!removedMembers || removedMembers.length === 0) {
          throw new Error('Only shared members can opt out of a checklist.');
        }
        closeConfirmDialog();
        await openHub();
        return;
      }

      if (!state.activeList) {
        closeConfirmDialog();
        return;
      }

      if (mode === 'delete') {
        const { error } = await state.supabase
          .from('items')
          .delete()
          .eq('id', item.numericId)
          .eq('added_by', state.currentProfile.id);
        if (error) throw error;
      } else {
        const myId = state.currentProfile.id;
        const alreadyDone = Boolean(item.doneBy[myId]);
        if (alreadyDone) {
          const { error } = await state.supabase
            .from('item_completions')
            .delete()
            .eq('item_id', item.numericId)
            .eq('user_id', myId);
          if (error) throw error;
        } else {
          const { error } = await state.supabase
            .from('item_completions')
            .insert({ item_id: item.numericId, user_id: myId });
          if (error) throw error;
        }
      }
      closeConfirmDialog();
      await fetchActiveListData(state.activeList.id);
      renderApp();
    } catch (error) {
      closeConfirmDialog();
      showAppError(error.message || 'Could not update checklist.');
    }
  });

  const newListDialog = document.getElementById('new-list-dialog');
  const newListTitleInput = document.getElementById('new-list-title-input');
  const newListMembersInput = document.getElementById('new-list-members-input');
  const newListError = document.getElementById('new-list-error');

  document.getElementById('new-list-cancel-btn').addEventListener('click', () => {
    newListDialog.close();
  });

  newListDialog.addEventListener('click', (event) => {
    if (event.target === newListDialog) newListDialog.close();
  });

  document.getElementById('new-list-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = String(newListTitleInput.value || '').trim();
    if (!title) {
      newListError.textContent = 'Please enter a list name.';
      newListError.hidden = false;
      return;
    }

    const parsedEmails = parseMemberEmails(newListMembersInput.value);
    if (!parsedEmails.ok) {
      newListError.textContent = parsedEmails.error;
      newListError.hidden = false;
      return;
    }

    newListError.hidden = true;
    try {
      const created = await createListRecord(title, parsedEmails.emails);
      newListDialog.close();
      await openChecklist(created.slug);
    } catch (error) {
      newListError.textContent = error.message || 'Could not create checklist.';
      newListError.hidden = false;
    }
  });

  const renameListDialog = document.getElementById('rename-list-dialog');
  const renameListTitleInput = document.getElementById('rename-list-title-input');
  const renameListError = document.getElementById('rename-list-error');
  const renameListCancelBtn = document.getElementById('rename-list-cancel-btn');
  const renameListSubmitBtn = document.getElementById('rename-list-submit-btn');

  function closeRenameListDialog() {
    state.renameListTarget = null;
    renameListError.hidden = true;
    renameListCancelBtn.disabled = false;
    renameListSubmitBtn.disabled = false;
    renameListSubmitBtn.textContent = 'Save name';
    renameListDialog.close();
  }

  renameListCancelBtn.addEventListener('click', () => {
    if (!renameListSubmitBtn.disabled) closeRenameListDialog();
  });

  renameListDialog.addEventListener('cancel', (event) => {
    if (renameListSubmitBtn.disabled) {
      event.preventDefault();
      return;
    }
    state.renameListTarget = null;
  });

  renameListDialog.addEventListener('click', (event) => {
    if (event.target === renameListDialog && !renameListSubmitBtn.disabled) {
      closeRenameListDialog();
    }
  });

  document.getElementById('rename-list-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const targetList = state.renameListTarget;
    if (!targetList || !state.currentProfile || renameListSubmitBtn.disabled) return;

    const nextTitle = String(renameListTitleInput.value || '').trim().replace(/\s+/g, ' ');
    if (!nextTitle || nextTitle.length > 80) {
      renameListError.textContent = 'Please enter a checklist name between 1 and 80 characters.';
      renameListError.hidden = false;
      renameListTitleInput.focus();
      return;
    }

    if (nextTitle === targetList.title) {
      closeRenameListDialog();
      return;
    }

    renameListError.hidden = true;
    renameListCancelBtn.disabled = true;
    renameListSubmitBtn.disabled = true;
    renameListSubmitBtn.textContent = 'Saving…';

    try {
      const { data: updated, error } = await state.supabase
        .from('lists')
        .update({ title: nextTitle })
        .eq('id', targetList.id)
        .eq('created_by', state.currentProfile.id)
        .select('id, title')
        .maybeSingle();

      if (error) throw error;
      if (!updated) {
        throw new Error('Only the checklist creator can edit the checklist name.');
      }

      closeRenameListDialog();
      await fetchUserLists();
      if (!document.getElementById('hub-view').hidden) {
        renderHub();
      } else if (state.activeList) {
        const refreshed = state.lists.find((entry) => entry.id === state.activeList.id);
        if (refreshed) state.activeList = refreshed;
        renderHeader();
        renderChecklistOwnershipAction();
      }
    } catch (error) {
      renameListCancelBtn.disabled = false;
      renameListSubmitBtn.disabled = false;
      renameListSubmitBtn.textContent = 'Save name';
      renameListError.textContent = error.message || 'Could not update checklist name.';
      renameListError.hidden = false;
      renameListTitleInput.focus();
    }
  });

  setInterval(() => {
    if (!state.session || !state.activeList) return;
    const itemsContainer = document.getElementById('checklist-items');
    if (itemsContainer && itemsContainer.contains(document.activeElement)) return;
    renderItems();
  }, 60000);
}

async function init() {
  hydrateStaticIcons();
  wireThemeToggle();
  parseUrlContext();
  wireAuthListeners();
  wireAppListeners();

  state.supabase = await getSupabaseClient();

  state.supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      state.isPasswordRecovery = true;
      state.session = session;
      showResetPasswordForm();
      return;
    }
    if (event === 'SIGNED_OUT' || !session) {
      disconnectRealtime();
      state.session = null;
      state.currentProfile = null;
      state.loadedUserId = null;
      state.expandedIds = {};
      state.expandedInitializedForListId = null;
      state.isPasswordRecovery = false;
      resetChecklistFilters();
      showScreen('auth');
      return;
    }
    state.session = session;
    if (
      event === 'SIGNED_IN' &&
      !state.isPasswordRecovery &&
      session.user.id !== state.loadedUserId
    ) {
      loadWorkspace(session).catch((err) => {
        showAppError(err.message || 'Failed to load your checklists.');
      });
    }
  });

  const { data, error } = await state.supabase.auth.getSession();
  if (state.hasAuthCallbackParams) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  if (error) {
    const banner = document.getElementById('auth-expired-banner');
    banner.textContent = formatAuthError(error);
    banner.hidden = false;
    showAuthPanel('form');
    showScreen('auth');
  } else if (data.session && state.isPasswordRecovery) {
    state.session = data.session;
    showResetPasswordForm();
  } else if (data.session) {
    await loadWorkspace(data.session);
  } else {
    showScreen('auth');
  }
}

init().catch((error) => {
  console.error('Failed to initialize WeCheck:', error);
  const banner = document.getElementById('auth-expired-banner');
  if (banner) {
    banner.textContent = error.message || 'Unable to initialize Supabase client.';
    banner.hidden = false;
  }
  showScreen('auth');
});
