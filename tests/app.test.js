import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { loadDotEnv } from '../server/env.js';
import {
  deriveDisplayName,
  deriveInitials,
  filterChecklistItems,
  isValidEmail,
  matchesTimeFilter,
  normalizeEmail,
  parseMemberEmails,
  sanitizeUrl,
  slugify,
} from '../src/shared/validation.js';

loadDotEnv();

let server;
let baseUrl;

before(async () => {
  const app = createApp({
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test_key',
  });
  server = app.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('validation helpers normalize emails, derive names/initials, parse invite lists, and sanitize URLs', () => {
  assert.equal(normalizeEmail('  Alice@Team.COM '), 'alice@team.com');
  assert.equal(isValidEmail('alice@team.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);

  assert.equal(deriveDisplayName('alice.chen@team.com'), 'Alice Chen');
  assert.equal(deriveDisplayName('bob@team.com', '  Bob   Builder  '), 'Bob Builder');
  assert.equal(deriveInitials('Alice Chen'), 'AC');
  assert.equal(deriveInitials('A'), 'A');
  assert.equal(slugify('Design Review Links!'), 'design-review-links');

  assert.deepEqual(sanitizeUrl('https://www.booking.com/hotel/jp/test'), {
    ok: true,
    url: 'https://www.booking.com/hotel/jp/test',
    domain: 'booking.com',
  });
  assert.deepEqual(sanitizeUrl('example.com/docs'), {
    ok: true,
    url: 'https://example.com/docs',
    domain: 'example.com',
  });
  assert.equal(sanitizeUrl('javascript:alert(1)').ok, false);
  assert.equal(sanitizeUrl('data:text/html,<script>').ok, false);

  assert.deepEqual(parseMemberEmails('Alice@Team.com, bob@team.com, alice@team.com'), {
    ok: true,
    emails: ['alice@team.com', 'bob@team.com'],
  });
  assert.equal(parseMemberEmails('alice@team.com, invalid').ok, false);
});

test('added-by and time-range helpers filter checklist items accurately', () => {
  const nowMs = new Date(2026, 11, 19, 17, 0, 0, 0).getTime();
  const hoursAgo = (h) => new Date(nowMs - h * 60 * 60 * 1000).toISOString();
  const daysAgo = (d) => new Date(nowMs - d * 24 * 60 * 60 * 1000).toISOString();

  assert.equal(matchesTimeFilter(hoursAgo(2), { timeRange: '24h' }, nowMs), true);
  assert.equal(matchesTimeFilter(hoursAgo(30), { timeRange: '24h' }, nowMs), false);
  assert.equal(matchesTimeFilter(daysAgo(6), { timeRange: '7d' }, nowMs), true);
  assert.equal(matchesTimeFilter(daysAgo(8), { timeRange: '7d' }, nowMs), false);
  assert.equal(matchesTimeFilter(daysAgo(20), { timeRange: '30d' }, nowMs), true);
  assert.equal(matchesTimeFilter(daysAgo(35), { timeRange: '30d' }, nowMs), false);
  assert.equal(matchesTimeFilter('not-a-date', { timeRange: '7d' }, nowMs), false);

  const localMorning = new Date(2026, 11, 15, 0, 5, 0, 0).toISOString();
  const localLateNight = new Date(2026, 11, 17, 23, 55, 0, 0).toISOString();
  const localNextDay = new Date(2026, 11, 18, 0, 1, 0, 0).toISOString();
  assert.equal(
    matchesTimeFilter(localMorning, { timeRange: 'custom', dateFrom: '2026-12-15', dateTo: '2026-12-17' }, nowMs),
    true,
  );
  assert.equal(
    matchesTimeFilter(localLateNight, { timeRange: 'custom', dateFrom: '2026-12-15', dateTo: '2026-12-17' }, nowMs),
    true,
  );
  assert.equal(
    matchesTimeFilter(localNextDay, { timeRange: 'custom', dateFrom: '2026-12-15', dateTo: '2026-12-17' }, nowMs),
    false,
  );

  const items = [
    { id: '1', added_by: 'u-alice', created_at: hoursAgo(3), doneBy: { 'u-alice': hoursAgo(1), 'u-bob': hoursAgo(1) } },
    { id: '2', added_by: 'u-bob', created_at: daysAgo(4), doneBy: { 'u-bob': hoursAgo(2) } },
    { id: '3', added_by: 'u-alice', created_at: daysAgo(15), doneBy: {} },
  ];

  assert.deepEqual(
    filterChecklistItems(items, { addedBy: 'u-alice' }, { nowMs }).map((i) => i.id),
    ['1', '3'],
  );
  assert.deepEqual(
    filterChecklistItems(items, { addedBy: 'u-alice', timeRange: '24h' }, { nowMs }).map((i) => i.id),
    ['1'],
  );
  assert.deepEqual(
    filterChecklistItems(
      items,
      { statusFilter: 'pending-me', addedBy: 'u-bob', timeRange: '7d', myId: 'u-alice' },
      { nowMs },
    ).map((i) => i.id),
    ['2'],
  );
  assert.deepEqual(
    filterChecklistItems(
      items,
      {
        statusFilter: 'done-all',
        myId: 'u-alice',
        memberCount: 2,
        getDoneCountForItem: (item) => Object.keys(item.doneBy).length,
      },
      { nowMs },
    ).map((i) => i.id),
    ['1'],
  );
});

test('static server serves config.json safely, handles favicon, and sets security headers', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { ok: true });

  const configRes = await fetch(`${baseUrl}/config.json`);
  assert.equal(configRes.status, 200);
  const config = await configRes.json();
  assert.deepEqual(config, {
    supabaseUrl: 'https://example.supabase.co',
    supabasePublishableKey: 'sb_publishable_test_key',
  });
  assert.equal(configRes.headers.get('x-content-options') ?? configRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(configRes.headers.get('x-frame-options'), 'SAMEORIGIN');

  const faviconRes = await fetch(`${baseUrl}/favicon.ico`);
  assert.equal(faviconRes.status, 204);

  const indexRes = await fetch(`${baseUrl}/`);
  assert.equal(indexRes.status, 200);
  const html = await indexRes.text();
  assert.match(html, /Sign in to WeCheck/);
  assert.match(html, /Create account/);
  assert.match(html, /Your checklists/);
  assert.match(html, /id="confirm-password-input"/);
  assert.match(html, /id="checklist-action-btn"/);
  assert.match(html, /id="rename-list-btn"/);
  assert.match(html, /id="rename-list-dialog"/);
  assert.match(html, /id="forgot-password-link-btn"/);
  assert.match(html, /id="forgot-password-state"/);
  assert.match(html, /id="reset-password-state"/);
  assert.match(html, /id="login-switch-signin-btn"/);
  assert.match(html, /class="theme-toggle-btn/);
  assert.match(html, /wecheck_theme/);
  assert.match(html, /id="toggle-expand-all-btn"/);
  assert.match(html, /id="filter-added-by"/);
  assert.match(html, /id="filter-time-range"/);
  assert.match(html, /id="filter-custom-dates"/);
  assert.match(html, /id="filter-date-from"/);
  assert.match(html, /id="filter-date-to"/);
  assert.match(html, /id="reset-filters-btn"/);
  assert.match(html, /\/app\.bundle\.js/);

  const traversalRes = await fetch(`${baseUrl}/../package.json`);
  assert.ok(traversalRes.status === 403 || traversalRes.status === 404);
});

test('unconfigured server returns 500 on /config.json without crashing', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wecheck-static-'));
  const unconfigured = createApp({
    publicDir: tempDir,
    supabaseUrl: '',
    supabasePublishableKey: '',
  });
  await new Promise((resolve) => unconfigured.server.listen(0, '127.0.0.1', resolve));
  const addr = unconfigured.server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/config.json`);
    assert.equal(res.status, 500);
  } finally {
    await new Promise((resolve) => unconfigured.server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('live Supabase project blocks anonymous access to all checklist tables and RPCs', async () => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  assert.ok(url && key, 'SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set in .env');

  for (const table of ['profiles', 'lists', 'list_members', 'items', 'item_completions', 'item_progress']) {
    const res = await fetch(`${url}/rest/v1/${table}?select=*&limit=1`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
      },
    });
    assert.ok(res.status === 401 || res.status === 403, `Expected 401/403 on ${table}, got ${res.status}`);
  }

  const rpcRes = await fetch(`${url}/rest/v1/rpc/join_list_by_invite`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      p_slug: 'nonexistent',
      p_invite_code: '0000000000000000',
    }),
  });
  assert.ok(rpcRes.status === 401 || rpcRes.status === 403, `Expected 401/403 on RPC, got ${rpcRes.status}`);
});
