// Minimal Google API client for the suite: refreshes an authorized-user token and calls REST.
// Also the suite's timing helpers: every Google call, backend call (backend.ts), poll and fixed wait
// is a boxed step of the running test, so the JSON report shows where the time goes
// (scripts/e2e-timings.mjs).
import fs from 'node:fs';
import { test, type TestInfo } from '@playwright/test';
import { recordTiming } from './runfiles';

/** The running test or hook, or null outside one (a script such as the flusher). */
export function currentTest(): TestInfo | null {
  try {
    return test.info();
  } catch {
    return null;
  }
}

/**
 * Runs `fn` as a boxed step of the running test or hook, so the report times it. Outside a test it
 * just runs, and its time goes to the run's records instead.
 */
export async function timed<T>(title: string, fn: () => Promise<T>): Promise<T> {
  if (currentTest()) return test.step(title, fn, { box: true });
  const started = Date.now();
  try {
    return await fn();
  } finally {
    recordTiming({ kind: 'step', title, ms: Date.now() - started, outside: true });
  }
}

/**
 * The one way to wait a fixed time: named in the report as "settle: …". The spec lint
 * (tests/lint/e2e-specs.test.mjs) refuses any other fixed wait in the specs.
 */
export function settle(ms: number, why: string): Promise<void> {
  return timed(`settle: ${why} (${ms / 1000}s)`, () => new Promise<void>((r) => setTimeout(r, ms)));
}

/** Admin-sheet reads through the Sheets API poll at least every 5 s, with jitter, for the read quota. */
export const SHEETS_POLL = () => 5_000 + Math.floor(Math.random() * 1_000);
/** The published CSVs through gviz (the snapshot, the price list) are cheap to read. */
export const GVIZ_POLL = 2_000;

interface TokenFile {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  token_uri?: string;
}

export class GoogleAccount {
  private access = '';
  private expires = 0;
  private email = '';

  /** Called with the ids of every event this account creates (backend.ts records them as the run's keys). */
  onCreated: ((ids: string[]) => void) | null = null;

  constructor(
    readonly label: string,
    private readonly tokenFile: string
  ) {}

  private async token(): Promise<string> {
    if (this.access && Date.now() < this.expires - 60_000) return this.access;
    const t = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8')) as TokenFile;
    const res = await fetch(t.token_uri ?? 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: t.client_id,
        client_secret: t.client_secret,
        refresh_token: t.refresh_token,
        grant_type: 'refresh_token',
      }),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!body.access_token) throw new Error(`${this.label}: token refresh failed (${body.error ?? res.status})`);
    this.access = body.access_token;
    this.expires = Date.now() + (body.expires_in ?? 3600) * 1000;
    return this.access;
  }

  async api<T = any>(method: string, url: string, opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {}): Promise<T> {
    const u = new URL(url);
    // calendar, sheets, gmail, openidconnect: the service, never the ids in the path.
    const service = u.hostname.startsWith('www.') ? u.pathname.split('/')[1] : u.hostname.split('.')[0];
    return timed(`google ${method} ${service}`, () => this.request<T>(method, u, opts));
  }

  private async request<T>(method: string, u: URL, opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown }): Promise<T> {
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(u, {
        method,
        headers: {
          Authorization: `Bearer ${await this.token()}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      if (res.status === 204) return {} as T;
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await settle(1500 * attempt, `Google ${res.status}, retry`);
        continue;
      }
      // Calendar answers a burst of writes (cleanup's parallel deletes) with 403 rate limits: back off.
      if (res.status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(text) && attempt < 6) {
        await settle(1000 * 2 ** attempt + Math.floor(Math.random() * 500), 'Google rate limit, retry');
        continue;
      }
      if (!res.ok) throw new Error(`${this.label}: ${method} ${u.pathname} -> ${res.status} ${text.slice(0, 300)}`);
      return (text ? JSON.parse(text) : {}) as T;
    }
  }

  async whoami(): Promise<string> {
    if (!this.email) {
      const info = await this.api<{ email: string }>('GET', 'https://openidconnect.googleapis.com/v1/userinfo').catch(async () =>
        ({ email: (await this.api<{ emailAddress: string }>('GET', `${GMAIL}/profile`)).emailAddress })
      );
      this.email = info.email;
    }
    return this.email;
  }

  // ---- Calendar

  async events(calendarId: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<CalendarEvent[]> {
    const out: CalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.api<{ items?: CalendarEvent[]; nextPageToken?: string }>('GET', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events`, {
        query: { singleEvents: true, maxResults: 2500, ...query, pageToken },
      });
      out.push(...(page.items ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  async insertEvent(calendarId: string, event: Partial<CalendarEvent>, sendUpdates = 'none'): Promise<CalendarEvent> {
    const created = await this.api<CalendarEvent>('POST', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events`, { query: { sendUpdates }, body: event });
    this.onCreated?.([created.id, created.iCalUID]);
    return created;
  }

  deleteEvent(calendarId: string, eventId: string, sendUpdates = 'none'): Promise<unknown> {
    return this.api('DELETE', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { query: { sendUpdates } }).catch(
      (err: Error) => {
        if (!/-> (404|410)/.test(err.message)) throw err;
      }
    );
  }

  // ---- Gmail

  /** Messages matching `q`, up to 50; with `spam`, the spam folder is searched too (never the trash). */
  async messages(q: string, { spam = false } = {}): Promise<GmailMessage[]> {
    const query = spam ? { q: `${q} -in:trash`, maxResults: 50, includeSpamTrash: true } : { q, maxResults: 50, includeSpamTrash: false };
    const list = await this.api<{ messages?: { id: string }[] }>('GET', `${GMAIL}/messages`, { query });
    return Promise.all((list.messages ?? []).map((m) => this.message(m.id)));
  }

  async message(id: string): Promise<GmailMessage> {
    const raw = await this.api<any>('GET', `${GMAIL}/messages/${id}`, { query: { format: 'full' } });
    const headers: Record<string, string> = {};
    for (const h of raw.payload?.headers ?? []) headers[h.name.toLowerCase()] = h.value;
    const parts: Record<string, string> = {};
    const types: string[] = [];
    const walk = (p: any) => {
      if (p.mimeType) types.push(p.mimeType);
      if (p.body?.data && p.mimeType && !(p.mimeType in parts)) parts[p.mimeType] = Buffer.from(p.body.data, 'base64url').toString('utf8');
      (p.parts ?? []).forEach(walk);
    };
    walk(raw.payload ?? {});
    return { id, subject: headers.subject ?? '', from: headers.from ?? '', to: headers.to ?? '', text: parts['text/plain'] ?? '', html: parts['text/html'] ?? '', types };
  }

  trash(id: string): Promise<unknown> {
    return this.api('POST', `${GMAIL}/messages/${id}/trash`);
  }

  // ---- Sheets

  async values(sheetId: string, range: string): Promise<string[][]> {
    const r = await this.api<{ values?: string[][] }>('GET', `${SHEETS}/${sheetId}/values/${encodeURIComponent(range)}`, { query: { valueRenderOption: 'UNFORMATTED_VALUE' } });
    return r.values ?? [];
  }

  /** Deletes the tab with this gid (the published price tab, in G15). */
  deleteTab(sheetId: string, gid: number): Promise<unknown> {
    return this.api('POST', `${SHEETS}/${sheetId}:batchUpdate`, { body: { requests: [{ deleteSheet: { sheetId: gid } }] } });
  }

  /** The spreadsheet's tabs: title, gid and whether they are hidden. */
  async tabs(sheetId: string): Promise<{ title: string; sheetId: number; hidden?: boolean }[]> {
    const r = await this.api<{ sheets: { properties: { title: string; sheetId: number; hidden?: boolean } }[] }>('GET', `${SHEETS}/${sheetId}`, { query: { fields: 'sheets.properties(title,sheetId,hidden)' } });
    return r.sheets.map((s) => s.properties);
  }

  setValues(sheetId: string, range: string, values: unknown[][]): Promise<unknown> {
    return this.api('PUT', `${SHEETS}/${sheetId}/values/${encodeURIComponent(range)}`, { query: { valueInputOption: 'USER_ENTERED' }, body: { values } });
  }

  // ---- Drive (the ground-truth check's fixture folder, gtcheck.spec.ts)

  /** A folder's Google Docs, not trashed: id and name. */
  async folderDocs(folderId: string): Promise<{ id: string; name: string }[]> {
    const r = await this.api<{ files?: { id: string; name: string }[] }>('GET', `${DRIVE}/files`, {
      query: { q: `'${folderId}' in parents and trashed = false and mimeType = '${GOOGLE_DOC}'`, fields: 'files(id,name)', pageSize: 100 },
    });
    return r.files ?? [];
  }

  /**
   * Writes Markdown into a Google Doc, which Drive converts as it does an upload: over the Doc `fileId`
   * when given, else into a new Doc named `name` in the folder. Answers the Doc's id.
   */
  async writeDocMarkdown(folderId: string, name: string, markdown: string, fileId?: string): Promise<string> {
    if (fileId) {
      await this.upload('PATCH', `${DRIVE_UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=media`, 'text/markdown; charset=UTF-8', markdown);
      return fileId;
    }
    const boundary = `gt${Date.now().toString(36)}`;
    const metadata = JSON.stringify({ name, parents: [folderId], mimeType: GOOGLE_DOC });
    const body = [`--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', metadata, `--${boundary}`, 'Content-Type: text/markdown; charset=UTF-8', '', markdown, `--${boundary}--`, ''].join('\r\n');
    const created = await this.upload('POST', `${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id`, `multipart/related; boundary=${boundary}`, body);
    return (created as { id: string }).id;
  }

  /** A raw upload (Drive's media and multipart uploads), with the same retries as api(). */
  private upload(method: string, url: string, contentType: string, body: string): Promise<unknown> {
    return timed(`google ${method} drive upload`, async () => {
      for (let attempt = 1; ; attempt++) {
        const res = await fetch(url, { method, headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': contentType }, body });
        const text = await res.text();
        if ((res.status === 429 || res.status >= 500) && attempt < 4) {
          await settle(1500 * attempt, `Google ${res.status}, retry`);
          continue;
        }
        if (!res.ok) throw new Error(`${this.label}: ${method} drive upload -> ${res.status} ${text.slice(0, 300)}`);
        return text ? JSON.parse(text) : {};
      }
    });
  }
}

export interface CalendarEvent {
  id: string;
  iCalUID: string;
  status?: string;
  summary?: string;
  description?: string;
  start: { date?: string; dateTime?: string };
  end: { date?: string; dateTime?: string };
  attendees?: { email: string; responseStatus?: string }[];
  extendedProperties?: { shared?: Record<string, string>; private?: Record<string, string> };
}

export interface GmailMessage {
  id: string;
  subject: string;
  from: string;
  to: string;
  text: string;
  html: string;
  /** MIME types of every part, including attachments (a calendar invite carries text/calendar). */
  types: string[];
}

const CAL = 'https://www.googleapis.com/calendar/v3';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const GOOGLE_DOC = 'application/vnd.google-apps.document';

/**
 * Polls `fn` until it returns a truthy value, or fails with `what` after `timeoutMs`. Every 1.5 s
 * unless told otherwise: SHEETS_POLL for the admin sheet, GVIZ_POLL for the published CSVs. Each wait
 * is a step of the test, and its number of polls and time to success go to the run's records.
 */
export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 120_000,
  everyMs: number | (() => number) = 1_500
): Promise<T> {
  return timed(`waitFor: ${what}`, async () => {
    const started = Date.now();
    const deadline = started + timeoutMs;
    let lastError: unknown;
    for (let polls = 1; ; polls++) {
      try {
        const value = await fn();
        if (value) {
          const ms = Date.now() - started;
          recordTiming({ kind: 'poll', what, polls, ms, ok: true, test: currentTest()?.title });
          if (polls > 1) currentTest()?.annotations.push({ type: 'waitFor', description: `${what}: ${polls} polls, ${ms} ms` });
          return value;
        }
      } catch (err) {
        lastError = err;
      }
      if (Date.now() > deadline) {
        recordTiming({ kind: 'poll', what, polls, ms: Date.now() - started, ok: false, test: currentTest()?.title });
        throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for: ${what}${lastError ? ` (last error: ${lastError})` : ''}`);
      }
      await new Promise((r) => setTimeout(r, typeof everyMs === 'function' ? everyMs() : everyMs));
    }
  });
}
