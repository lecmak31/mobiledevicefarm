import { translateServerError } from './i18n/index.js';
import type { Vars } from './i18n/index.js';

const API_BASE = '/api/v1';

/** One violation from the automatic screen audit — see `android/a11y-audit.ts`. */
export interface Violation {
  rule: string;
  severity: 'error' | 'warning' | 'suspected';
  criterion: string;
  /** Polish sentence from the engine; the UI translates `rule` + `params` instead. */
  description: string;
  /** Absent from providers older than the translated audit. */
  params?: Record<string, string | number>;
  element: string;
  rect: { x1: number; y1: number; x2: number; y2: number };
}

let accessToken: string | null = null;

export function setToken(token: string | null) {
  accessToken = token;
}

export function getToken(): string | null {
  return accessToken;
}

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  if (
    options.body &&
    typeof options.body === 'string'
  ) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401) {
    // Don't retry auth endpoints — prevents infinite loops
    const isAuthEndpoint = path.startsWith('/auth/');
    if (!isAuthEndpoint && accessToken) {
      const refreshed = await refreshToken();
      if (refreshed) {
        headers['Authorization'] = `Bearer ${accessToken}`;
        const retry = await fetch(`${API_BASE}${path}`, {
          ...options,
          headers,
          credentials: 'include',
        });
        if (!retry.ok) {
          const description = describeError(await retry.text());
          throw new ApiError(retry.status, description.message, description.body);
        }
        return retry.json() as Promise<T>;
      }
    }
    // Login and change-password forms need the reason for the refusal (e.g. a
    // wrong current password), not a generic authentication message.
    const description = describeError(await res.text());
    throw new ApiError(401, description.message || 'Authentication required', description.body);
  }

  if (!res.ok) {
    const description = describeError(await res.text());
    throw new ApiError(res.status, description.message, description.body);
  }

  // Handle non-JSON responses (e.g., screenshots)
  const contentType = res.headers.get('Content-Type');
  if (contentType?.includes('image/') || contentType?.includes('video/')) {
    return res.blob() as unknown as T;
  }

  return res.json() as Promise<T>;
}

async function refreshToken(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    if (!res.ok) return false;
    const data = await res.json();
    accessToken = data.accessToken;
    return true;
  } catch {
    return false;
  }
}

/**
 * Server response error.
 *
 * `message` is ready to show a human — the server replies `{"error":"..."}` and
 * screens print `err.message` directly; without unpacking, the user saw raw JSON
 * on screen. `body` is kept separately because some places need the `code` field
 * (e.g. `booked`, `password_change_required`) to react beyond the message alone.
 */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: Record<string, unknown>
  ) {
    super(message);
  }
}

/** Only string/number values may be interpolated into a translated sentence. */
function errorParams(raw: unknown): Vars | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const params: Vars = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' || typeof value === 'number') params[key] = value;
  }
  return params;
}

/**
 * Extracts a readable message from the server response. A known `code` is
 * translated to the UI language — the server's `error` is a sentence in one
 * fixed language.
 */
function describeError(text: string): { message: string; body?: Record<string, unknown> } {
  try {
    const body = JSON.parse(text) as Record<string, unknown>;
    const fallback =
      (typeof body.error === 'string' && body.error) ||
      (typeof body.message === 'string' && body.message) ||
      text;
    const message =
      typeof body.code === 'string'
        ? translateServerError(body.code, errorParams(body.params), fallback)
        : fallback;
    return { message, body };
  } catch {
    // The response isn't JSON — e.g. a proxy server error.
    return { message: text };
  }
}

// Auth
export const auth = {
  /** `login` is a name or an email address — the server checks both. */
  login: (login: string, password: string) =>
    request<{ accessToken: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login, password }),
    }),
  /**
   * Self-service account signup. Separate from `register`, where an admin creates
   * the account (picks the role, with a temporary password). Here the person
   * signing up sets their own password, so there's nothing to force on first login.
   */
  signup: (data: { email: string; name: string; password: string }) =>
    request<{ user: any }>('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  /**
   * Creates an account. The route is admin-only — the password is temporary, since
   * the account is created with a forced change on first login.
   */
  register: (data: {
    email: string;
    name: string;
    password: string;
    role?: string;
    teamId?: string | null;
  }) =>
    request<{ user: any }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  me: () => request<{ user: any }>('/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ accessToken: string; user: any }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  /** Password reset via a one-time code at login (code from email or an admin). */
  resetPassword: (login: string, code: string, newPassword: string) =>
    request<{ message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ login, code, newPassword }),
    }),
  /** Requests a reset code be emailed (self-service). Always returns 200. */
  forgotPassword: (email: string) =>
    request<{ message: string }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  logout: () =>
    request<void>('/auth/logout', { method: 'POST' }),
};

// Devices
/**
 * What the captured image doesn't contain: the physical screen shape and the
 * color transforms the display applies.
 */
export interface Presentation {
  shape: {
    width: number;
    height: number;
    corners: {
      topLeft: number;
      topRight: number;
      bottomRight: number;
      bottomLeft: number;
    };
    cutout: {
      path: string;
      scale: number;
      offsetX: number;
      offsetY: number;
    } | null;
  } | null;
  /** Color-correction mode and level, when the phone applies it. */
  colorBlindness: { mode: number; level: number } | null;
  transforms: (
    | 'inversion'
    | 'grayscale'
    | 'colorBlindness'
    | 'dimming'
    | 'blueLight'
  )[];
}

/**
 * How the WebView's on-screen rectangle was located — drives the accuracy hint.
 * 'uiautomator' = exact node bounds; 'cdp' = estimated from viewport + insets;
 * 'fullscreen' = whole display assumed (least accurate).
 */
export type InspectBoundsSource = 'uiautomator' | 'cdp' | 'fullscreen';

/** A rectangle expressed as fractions (0..1) of the screen — ready to draw over the preview. */
export interface InspectFraction {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Computed accessibility of a node (Chrome DevTools "Accessibility" pane). */
export interface InspectA11y {
  role: string | null;
  /** The accessible name a screen reader would announce. */
  name: string | null;
  value: string | null;
  /** True when the node is hidden from the accessibility tree. */
  ignored: boolean;
  /** AX properties (focusable, disabled, checked, level, …). */
  properties: Record<string, unknown>;
}

/** One DOM node as read from the WebView via CDP. */
export interface InspectNode {
  tag: string;
  id: string | null;
  classes: string[];
  attrs: Record<string, string>;
  computed: Record<string, string>;
  /** Ancestor selectors, root → element. */
  crumb: string[];
  outer: string;
  /** Trimmed text content (and `value` for form controls). */
  text: string | null;
  value: string | null;
  a11y: InspectA11y | null;
}

export interface InspectResult {
  found: boolean;
  node?: InspectNode;
  /** CSS-pixel paddings/margins/borders of the element (mt/mr/…, pt/…, bt/…). */
  box?: Record<string, number>;
  /** Element size in CSS px. */
  rect?: { cssW: number; cssH: number };
  highlight?: InspectFraction;
  /** Child-index path from the document root — lets the DOM tree select this node. */
  path?: number[];
}

/** One node in the serialized DOM tree. */
export interface InspectTreeNode {
  tag: string;
  id: string | null;
  cls: string[];
  text?: string;
  /** Child-index path from the document root. */
  path: number[];
  children?: InspectTreeNode[];
  /** Set when the subtree was cut by the node cap: the real child count. */
  more?: number;
}

export interface InspectTree {
  tree: InspectTreeNode | null;
  /** The node cap was hit — the tree is partial. */
  truncated: boolean;
  count: number;
}

/** One line in the Console panel. */
export interface InspectConsoleEntry {
  level: string;
  text: string;
  time: number;
  url?: string;
}

export interface InspectCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
}

export interface InspectStorage {
  local: Record<string, string>;
  session: Record<string, string>;
  cookies: InspectCookie[];
}

export const deviceApi = {
  list: (params?: Record<string, string>) => {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    return request<{ devices: any[]; total: number }>(`/devices${qs}`);
  },
  get: (serial: string) =>
    request<{ device: any; activeSession: any; sessionTimeoutMins?: number }>(`/devices/${serial}`),
  keepalive: (serial: string) =>
    request<{ ok: boolean }>(`/devices/${serial}/keepalive`, { method: 'POST' }),
  update: (serial: string, data: { tags?: string[]; customName?: string }) =>
    request<{ device: any }>(`/devices/${serial}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  acquire: (serial: string) =>
    request<{
      session: any;
      streamUrl: string;
      /** Someone else's booking that will take this device. */
      nextBooking: { startsAt: string; by: string } | null;
    }>(`/devices/${serial}/control`, {
      method: 'POST',
    }),
  release: (serial: string) =>
    request<{ message: string; durationSecs: number }>(
      `/devices/${serial}/control`,
      { method: 'DELETE' }
    ),
  /** Retire a permanently detached phone (soft — see retiredAt). */
  retire: (serial: string) =>
    request<{ device: any }>(`/devices/${serial}`, { method: 'DELETE' }),
  restore: (serial: string) =>
    request<{ device: any }>(`/devices/${serial}/restore`, { method: 'POST' }),
  shell: (serial: string, command: string) =>
    request<{ output: string }>(`/devices/${serial}/shell`, {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),
  logcat: (serial: string, lines = 100) =>
    request<{ lines: string[] }>(`/devices/${serial}/logcat?lines=${lines}`),
  screenshot: (serial: string) =>
    request<Blob>(`/devices/${serial}/screenshot`),
  reboot: (serial: string, mode?: 'recovery' | 'bootloader') =>
    request<{ message: string }>(`/devices/${serial}/reboot`, {
      method: 'POST',
      body: JSON.stringify(mode ? { mode } : {}),
    }),
  inputText: (serial: string, text: string) =>
    request<{ message: string }>(`/devices/${serial}/input`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  keyevent: (serial: string, keycode: number) =>
    request<{ message: string }>(`/devices/${serial}/keyevent`, {
      method: 'POST',
      body: JSON.stringify({ keycode }),
    }),
  openUrl: (serial: string, url: string) =>
    request<{ message: string }>(`/devices/${serial}/open-url`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  /** Opens the camera via intent (KEYCODE_CAMERA doesn't work on stock Android). */
  openCamera: (serial: string) =>
    request<{ message: string }>(`/devices/${serial}/camera`, { method: 'POST' }),
  listApps: (serial: string) =>
    request<{ apps: string[]; appVersions?: Record<string, number> }>(`/devices/${serial}/apps`),
  launchApp: (serial: string, packageName: string) =>
    request<{ message: string }>(`/devices/${serial}/launch`, {
      method: 'POST',
      body: JSON.stringify({ packageName }),
    }),
  uninstallApp: (serial: string, packageName: string) =>
    request<{ message: string }>(`/devices/${serial}/uninstall`, {
      method: 'POST',
      body: JSON.stringify({ packageName }),
    }),
  /**
   * The recording length is set by a farm setting, so the browser doesn't send it.
   * The response returns the limit actually in effect on this phone.
   */
  startRecording: (serial: string) =>
    request<{ message: string; maxDuration: number; deviceMax: number; resolution: string }>(
      `/devices/${serial}/record/start`,
      { method: 'POST', body: JSON.stringify({}) }
    ),
  stopRecording: (serial: string) =>
    request<Blob>(`/devices/${serial}/record/stop`, { method: 'POST' }),
  getAccessibility: (serial: string) =>
    request<any>(`/devices/${serial}/accessibility`),
  /** Screen shape and color transforms — see `components/device/ScreenPresentation.tsx`. */
  presentation: (serial: string) =>
    request<Presentation>(`/devices/${serial}/presentation`),
  setAccessibility: (serial: string, settings: any) =>
    request<any>(`/devices/${serial}/accessibility`, {
      method: 'POST',
      body: JSON.stringify(settings),
    }),
  a11yAudit: (serial: string) =>
    request<{
      violations: Violation[];
      elementsChecked: number;
      withContrast: boolean;
      /** Package of the foreground app whose window the audit targeted. */
      pkg: string | null;
      screenshot: string | null;
      imageWidth: number | null;
      imageHeight: number | null;
    }>(`/devices/${serial}/a11y-audit`),
  a11yAuditScale: (serial: string) =>
    request<{
      scaleBefore: number;
      scaleAfter: number;
      pkg: string | null;
      before: { violations: Violation[]; elementsChecked: number; withContrast: boolean };
      after: { violations: Violation[]; elementsChecked: number; withContrast: boolean };
      new: Violation[];
      screenshot: string | null;
      imageWidth: number | null;
      imageHeight: number | null;
    }>(`/devices/${serial}/a11y-audit/scale`, { method: 'POST' }),
  dumpAccessibilityTree: (serial: string) =>
    request<{ xml: string }>(`/devices/${serial}/accessibility/dump`),
  /**
   * WebView inspector (Chrome DevTools Protocol). `enable` opens a CDP session to
   * a debuggable WebView (409 code:'no_webview' when none is debuggable); `at`
   * reads the element under a screen fraction; `disable` tears it down.
   */
  webviewInspectEnable: (serial: string) =>
    request<{ enabled: boolean; target: { title: string; url: string }; boundsSource: InspectBoundsSource; package: string }>(
      `/devices/${serial}/inspect/enable`,
      { method: 'POST' }
    ),
  webviewInspectAt: (serial: string, x: number, y: number) =>
    request<InspectResult>(`/devices/${serial}/inspect/at`, {
      method: 'POST',
      body: JSON.stringify({ x, y }),
    }),
  webviewInspectTree: (serial: string) =>
    request<InspectTree>(`/devices/${serial}/inspect/tree`, { method: 'POST' }),
  webviewInspectNode: (serial: string, path: number[]) =>
    request<InspectResult>(`/devices/${serial}/inspect/node`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  webviewInspectDisable: (serial: string) =>
    request<{ enabled: boolean }>(`/devices/${serial}/inspect/disable`, { method: 'POST' }),
  /**
   * Full Chrome DevTools: readies the page (taking over from the inspector) and
   * returns a one-time ticket for `/devtools/<ticket>` on the stream port, plus
   * the Chromium revision for a matching frontend (see lib/devtools-url).
   */
  webviewDevtools: (serial: string) =>
    request<{
      ticket: string;
      streamUrl: string;
      revision: string | null;
      target?: { title: string; url: string };
      package: string | null;
    }>(`/devices/${serial}/inspect/devtools`, { method: 'POST' }),
  webviewDevtoolsClose: (serial: string) =>
    request<{ open: boolean }>(`/devices/${serial}/inspect/devtools/close`, { method: 'POST' }),
  webviewConsole: (serial: string) =>
    request<{ entries: InspectConsoleEntry[] }>(`/devices/${serial}/inspect/console`, { method: 'POST' }),
  webviewConsoleEval: (serial: string, expression: string) =>
    request<{ isError: boolean; result: string }>(`/devices/${serial}/inspect/console/eval`, {
      method: 'POST',
      body: JSON.stringify({ expression }),
    }),
  webviewConsoleClear: (serial: string) =>
    request<{ ok: boolean }>(`/devices/${serial}/inspect/console/clear`, { method: 'POST' }),
  webviewStorage: (serial: string) =>
    request<InspectStorage>(`/devices/${serial}/inspect/storage`, { method: 'POST' }),
  webviewStorageClear: (serial: string) =>
    request<{ ok: boolean }>(`/devices/${serial}/inspect/storage/clear`, { method: 'POST' }),
  getClipboard: (serial: string) =>
    request<{ text: string }>(`/devices/${serial}/clipboard`),
  /** Recent SMS messages (OTP reading). 403 code:'feature_disabled' when disabled in settings. */
  getSms: (serial: string, limit = 20) =>
    request<{ messages: { address: string; body: string; date: number }[] }>(
      `/devices/${serial}/sms?limit=${limit}`
    ),
  setClipboard: (serial: string, text: string) =>
    request<{ message: string }>(`/devices/${serial}/clipboard`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  /**
   * One-time ticket for the screen stream; valid for a minute. `audioStreamUrl` is
   * the phone's audio WS (iOS) — the same ticket authorizes it; null = no audio.
   */
  streamTicket: (serial: string) =>
    request<{ ticket: string; streamUrl: string; audioStreamUrl: string | null; videoStreamUrl?: string | null }>(
      `/devices/${serial}/stream-ticket`,
      { method: 'POST' }
    ),
  getInfo: (serial: string) =>
    request<any>(`/devices/${serial}/info`),
  setWifi: (serial: string, enabled: boolean) =>
    request<{ message: string }>(`/devices/${serial}/wifi`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  setBluetooth: (serial: string, enabled: boolean) =>
    request<{ message: string }>(`/devices/${serial}/bluetooth`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  listFiles: (serial: string, path?: string) => {
    const qs = path ? `?path=${encodeURIComponent(path)}` : '';
    return request<{ path: string; files: any[] }>(`/devices/${serial}/files${qs}`);
  },
  pullFile: (serial: string, path: string) =>
    `/api/v1/devices/${serial}/files/pull?path=${encodeURIComponent(path)}`,
  deleteFile: (serial: string, path: string) =>
    request<{ message: string }>(`/devices/${serial}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ path }),
    }),
  /** `rotated: false` means the foreground app refused landscape. */
  rotate: (serial: string) =>
    request<{ message: string; rotated?: boolean }>(`/devices/${serial}/rotate`, { method: 'POST' }),
  screenPower: (serial: string, mode: number) =>
    request<{ message: string }>(`/devices/${serial}/screen-power`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  panels: (serial: string, action: 'notifications' | 'settings' | 'collapse') =>
    request<{ message: string }>(`/devices/${serial}/panels`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  scrcpyClipboard: (serial: string, text: string, paste = true) =>
    request<{ message: string }>(`/devices/${serial}/scrcpy-clipboard`, {
      method: 'POST',
      body: JSON.stringify({ text, paste }),
    }),
  scrcpyText: (serial: string, text: string) =>
    request<{ message: string }>(`/devices/${serial}/scrcpy-text`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  listForwards: (serial: string) =>
    request<{ forwards: Array<{ serial: string; local: string; remote: string }> }>(`/devices/${serial}/forward`),
  createForward: (serial: string, local: string, remote: string) =>
    request<{ message: string }>(`/devices/${serial}/forward`, {
      method: 'POST',
      body: JSON.stringify({ local, remote }),
    }),
  removeForward: (serial: string, local: string) =>
    request<{ message: string }>(`/devices/${serial}/forward`, {
      method: 'DELETE',
      body: JSON.stringify({ local }),
    }),
  listReverses: (serial: string) =>
    request<{ reverses: Array<{ remote: string; local: string }> }>(`/devices/${serial}/reverse`),
  createReverse: (serial: string, remote: string, local: string) =>
    request<{ message: string }>(`/devices/${serial}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ remote, local }),
    }),
  removeReverse: (serial: string, remote: string) =>
    request<{ message: string }>(`/devices/${serial}/reverse`, {
      method: 'DELETE',
      body: JSON.stringify({ remote }),
    }),
  enableRemoteDebug: (serial: string) =>
    request<{ enabled: boolean; host: string; port: number; connectCommand: string }>(
      `/devices/${serial}/remote-debug/enable`,
      { method: 'POST' }
    ),
  disableRemoteDebug: (serial: string) =>
    request<{ enabled: boolean }>(`/devices/${serial}/remote-debug/disable`, {
      method: 'POST',
    }),
  getRemoteDebugStatus: (serial: string) =>
    request<{ enabled: boolean; host?: string; port?: number; connectCommand?: string }>(
      `/devices/${serial}/remote-debug/status`
    ),
};

/**
 * iOS control — a separate server module (`/api/v1/ios/…`) forwarded to the iOS
 * provider (thin input channel). Deliberately kept apart from the Android
 * `deviceApi`: iOS has a different protocol, and the Android routes stay untouched.
 * Coordinates are in screen POINTS (the caller maps them from the preview).
 */
export const iosApi = {
  accessibility: (serial: string, signal?: AbortSignal) =>
    request<{ voiceOver: boolean }>(`/ios/${serial}/accessibility`, {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    }),
  setAccessibility: (serial: string, voiceOver: boolean, signal?: AbortSignal) =>
    request<{ voiceOver: boolean }>(`/ios/${serial}/accessibility`, {
      method: 'POST', body: JSON.stringify({ voiceOver }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000),
    }),
  /** Acquire the phone (own session). 409 = taken by someone else.
      Returns the session id (to detect a takeover) and someone else's upcoming booking. */
  acquire: (serial: string) =>
    request<{ ok: boolean; sessionId?: string; nextBooking?: { startsAt: string; by: string } | null }>(
      `/ios/${serial}/acquire`,
      { method: 'POST' },
    ),
  release: (serial: string, sessionId: string) =>
    request<{ ok: boolean }>(`/ios/${serial}/release`, {
      method: 'POST', body: JSON.stringify({ sessionId }),
    }),
  tap: (serial: string, x: number, y: number) =>
    request<{ ok: boolean }>(`/ios/${serial}/tap`, {
      method: 'POST',
      body: JSON.stringify({ x, y }),
    }),
  swipe: (serial: string, x1: number, y1: number, x2: number, y2: number, ms = 200) =>
    request<{ ok: boolean }>(`/ios/${serial}/swipe`, {
      method: 'POST',
      body: JSON.stringify({ x1, y1, x2, y2, ms }),
    }),
  /** Long press at a point (context menu) — 600 ms by default. */
  press: (serial: string, x: number, y: number, ms = 600) =>
    request<{ ok: boolean }>(`/ios/${serial}/press`, {
      method: 'POST',
      body: JSON.stringify({ x, y, ms }),
    }),
  input: (serial: string, text: string) =>
    request<{ ok: boolean }>(`/ios/${serial}/input`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  /** Special key (backspace/enter/tab/arrows/…) — via WDA keys. */
  /** Accessibility navigation (Inspector): the description of the element now in focus. */
  axNav: (serial: string, action: 'next' | 'prev' | 'first' | 'last' | 'activate' | 'off') =>
    request<{ description?: string; ok?: boolean }>(`/ios/${serial}/ax-nav`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  key: (serial: string, key: string, modifiers: ('ctrl' | 'alt' | 'shift')[] = []) =>
    request<{ ok: boolean }>(`/ios/${serial}/key`, {
      method: 'POST',
      body: JSON.stringify(modifiers.length ? { key, modifiers } : { key }),
    }),
  /** Hardware button: 'home' | 'volumeUp' | 'volumeDown' | 'lock'. */
  button: (serial: string, button: 'home' | 'volumeUp' | 'volumeDown' | 'lock' = 'home') =>
    request<{ ok: boolean }>(`/ios/${serial}/button`, {
      method: 'POST',
      body: JSON.stringify({ button }),
    }),
  /** Screen rotation (WDA): 'PORTRAIT' | 'LANDSCAPE'. */
  orientation: (serial: string, orientation: 'PORTRAIT' | 'LANDSCAPE') =>
    request<{ ok: boolean }>(`/ios/${serial}/orientation`, {
      method: 'POST',
      body: JSON.stringify({ orientation }),
    }),
  /** Open a URL in Safari on the phone (WDA). */
  openUrl: (serial: string, url: string) =>
    request<{ ok: boolean }>(`/ios/${serial}/openurl`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  /** Screen recording (ffmpeg from MJPEG → MP4). */
  startRecording: (serial: string) =>
    request<{ ok: boolean; maxDuration?: number }>(`/ios/${serial}/record/start`, { method: 'POST' }),
  /** Stops the recording and returns the MP4 file (Blob) to download. */
  stopRecording: (serial: string) =>
    request<Blob>(`/ios/${serial}/record/stop`, { method: 'POST' }),
  /** Screenshot as PNG (Blob) — for saving, alongside the live preview. */
  screenshot: (serial: string) => request<Blob>(`/ios/${serial}/screenshot`),
  /** UI tree (inspector) — XCUITest source from WDA. */
  source: (serial: string) => request<any>(`/ios/${serial}/source`),
  /** Accessibility audit of the current screen (shared WCAG engine). No 200% variant (iOS). */
  a11yAudit: (serial: string) =>
    request<{
      violations: Violation[];
      elementsChecked: number;
      withContrast: boolean;
      pkg: string | null;
      screenshot: string | null;
      imageWidth: number | null;
      imageHeight: number | null;
    }>(`/ios/${serial}/a11y-audit`),
  /** Live syslog tail — new lines after sequence `after` (iOS has no history buffer). */
  syslogTail: (serial: string, after = 0) =>
    request<{ lines: string[]; seq: number }>(`/ios/${serial}/syslog/tail?after=${after}`),
  /** Device, battery and storage info with a bounded timeout. */
  info: (serial: string, signal?: AbortSignal) => request<any>(`/ios/${serial}/info`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  }),
  /** User apps (go-ios apps, without the WDA runner). */
  apps: (serial: string) =>
    request<{ apps: { bundle: string; name: string; version: string | null }[] }>(`/ios/${serial}/apps`),
  launchApp: (serial: string, bundle: string) =>
    request<{ ok: boolean }>(`/ios/${serial}/launch`, { method: 'POST', body: JSON.stringify({ bundle }) }),
  uninstallApp: (serial: string, bundle: string) =>
    request<{ ok: boolean }>(`/ios/${serial}/uninstall`, { method: 'POST', body: JSON.stringify({ bundle }) }),
  /** .ipa install — raw binary stream. */
  installIpa: (serial: string, file: File) =>
    request<{ ok: boolean }>(`/ios/${serial}/install?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }),
};

// Analytics
export const analyticsApi = {
  live: () => request<any>('/analytics/live'),
  sessions: (from?: string, to?: string) => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return request<any>(`/analytics/sessions?${params}`);
  },
  topDevices: (limit = 10, from?: string, to?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return request<any>(`/analytics/top-devices?${params}`);
  },
  topUsers: (limit = 10, from?: string, to?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return request<any>(`/analytics/top-users?${params}`);
  },
  utilization: () => request<any>('/analytics/utilization'),
  fleetHealth: () => request<any>('/analytics/fleet-health'),
  fleetComposition: () => request<any>('/analytics/fleet-composition'),
  providers: () => request<any>('/analytics/providers'),
};

// Teams
export const teamApi = {
  list: () => request<{ teams: any[] }>('/teams'),
  create: (name: string, description?: string) =>
    request<{ team: any }>('/teams', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),
  update: (id: string, data: { name?: string; description?: string }) =>
    request<{ team: any }>(`/teams/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<{ message: string }>(`/teams/${id}`, { method: 'DELETE' }),
};

// Pools
export const poolApi = {
  list: () => request<{ pools: any[] }>('/pools'),
  create: (name: string, description?: string, teamId?: string | null) =>
    request<{ pool: any }>('/pools', {
      method: 'POST',
      body: JSON.stringify({ name, description, teamId }),
    }),
  update: (id: string, data: { name?: string; description?: string; teamId?: string | null }) =>
    request<{ pool: any }>(`/pools/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  delete: (id: string) =>
    request<{ message: string }>(`/pools/${id}`, { method: 'DELETE' }),
  addDevice: (poolId: string, serial: string) =>
    request<{ device: any }>(`/pools/${poolId}/devices`, {
      method: 'POST',
      body: JSON.stringify({ serial }),
    }),
  removeDevice: (poolId: string, serial: string) =>
    request<{ message: string }>(`/pools/${poolId}/devices/${serial}`, {
      method: 'DELETE',
    }),
};

// Users
export const userApi = {
  /** Without params: every account. `q` searches name and email on the server. */
  list: (params: { q?: string; page?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    const s = qs.toString();
    return request<{ users: any[]; total: number; totalAll: number; page: number; limit: number | null }>(`/users${s ? `?${s}` : ''}`);
  },
  update: (id: string, data: any) =>
    request<{ user: any }>(`/users/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  /**
   * Deletes an account. Unlike deactivation, it frees the address and name, so the
   * same person can sign up again.
   */
  remove: (id: string) =>
    request<{ message: string }>(`/users/${id}`, { method: 'DELETE' }),
  /**
   * Sets a new password for someone. The account gets a forced change on next
   * login, since a password set by someone else is known by at least that person.
   */
  setPassword: (id: string, password: string) =>
    request<{ message: string }>(`/users/${id}/password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  /** One-time reset code to hand to the user (no email). Returns the code once. */
  generateResetCode: (id: string) =>
    request<{ code: string }>(`/users/${id}/reset-code`, { method: 'POST' }),
};

export interface AuditEntry {
  id: number;
  timestamp: string;
  userEmail: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  /** The person's login name (the "Name" field); email stays as a fallback. */
  userName?: string | null;
  /** The device's custom name (or model) when the entry concerns a phone. */
  deviceName?: string | null;
}

/** Usage log — who did what on which device. Admin-only. */
export const auditApi = {
  list: (params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request<{ entries: AuditEntry[]; nextBefore: number | null }>(
      `/audit${qs ? `?${qs}` : ''}`
    );
  },
  actions: () => request<{ actions: string[] }>('/audit/actions'),
};

/** Session feedback — rating and comment left on release. */
export interface FeedbackEntry {
  id: number;
  createdAt: string;
  userEmail: string | null;
  userName: string | null;
  deviceSerial: string | null;
  deviceName: string | null;
  rating: number | null;
  comment: string | null;
  status: string;
  reviewedAt: string | null;
}

export const feedbackApi = {
  /** Leave a rating/comment for a session on this device (optional fields). */
  submit: (serial: string, data: { rating?: number | null; comment?: string }) =>
    request<{ ok: boolean }>('/feedback', {
      method: 'POST',
      body: JSON.stringify({ serial, ...data }),
    }),
  list: (params: Record<string, string> = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request<{ entries: FeedbackEntry[]; nextBefore: number | null }>(
      `/feedback${qs ? `?${qs}` : ''}`
    );
  },
  summary: () =>
    request<{ total: number; avgRating: number | null; low: number; new: number }>('/feedback/summary'),
  setStatus: (id: number, status: 'new' | 'reviewed') =>
    request<{ id: number; status: string }>(`/feedback/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
};

// User ADB keys
export const adbKeyApi = {
  list: () =>
    request<{ keys: { id: string; title: string | null; fingerprint: string; createdAt: string }[] }>(
      '/user/adb-keys'
    ),
  add: (publicKey: string, title?: string) =>
    request<{ key: { id: string; fingerprint: string } }>('/user/adb-keys', {
      method: 'POST',
      body: JSON.stringify({ publicKey, title }),
    }),
  remove: (id: string) =>
    request<{ message: string }>(`/user/adb-keys/${id}`, { method: 'DELETE' }),
};

// Device bookings
export interface Booking {
  id: string;
  /** Set for occurrences of a recurring series. */
  seriesId?: string | null;
  startsAt: string;
  endsAt: string;
  status: string;
  note: string | null;
  serial: string;
  model: string | null;
  userId: string;
  userEmail: string;
  userName: string;
}

export const bookingApi = {
  list: (params?: { serial?: string; mine?: boolean; from?: string; to?: string }) => {
    const q = new URLSearchParams();
    if (params?.serial) q.set('serial', params.serial);
    if (params?.mine) q.set('mine', 'true');
    if (params?.from) q.set('from', params.from);
    if (params?.to) q.set('to', params.to);
    const qs = q.toString();
    return request<{ bookings: Booking[] }>(`/bookings${qs ? `?${qs}` : ''}`);
  },
  create: (serial: string, startsAt: string, endsAt: string, note?: string) =>
    request<{ booking: Booking }>('/bookings', {
      method: 'POST',
      body: JSON.stringify({ serial, startsAt, endsAt, note }),
    }),
  cancel: (id: string) =>
    request<{ message: string }>(`/bookings/${id}`, { method: 'DELETE' }),
  createSeries: (
    serial: string,
    startsAt: string,
    endsAt: string,
    until: string,
    pattern: string,
    note?: string
  ) =>
    request<{
      seriesId: string;
      created: number;
      skipped: { startsAt: string; endsAt: string; conflictsWithMine: boolean }[];
      maxOccurrences: number;
    }>('/bookings/series', {
      method: 'POST',
      body: JSON.stringify({ serial, startsAt, endsAt, until, pattern, note }),
    }),
  cancelSeries: (id: string) =>
    request<{ cancelled: number }>(`/bookings/series/${id}`, { method: 'DELETE' }),
};

// API tokens
export interface ApiToken {
  id: string;
  title: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export const tokenApi = {
  list: () => request<{ tokens: ApiToken[] }>('/user/tokens'),
  /** The secret in the response is visible only here — the DB stores a hash. */
  create: (title: string, expiresInDays: number) =>
    request<ApiToken & { token: string }>('/user/tokens', {
      method: 'POST',
      body: JSON.stringify({ title, expiresInDays }),
    }),
  revoke: (id: string) =>
    request<{ message: string }>(`/user/tokens/${id}`, { method: 'DELETE' }),
};

// Global settings
/** A setting value; lists serve multi-selects, like hidden tabs. */
export type SettingValue = boolean | number | string | string[];

export interface SettingDefinition {
  default: SettingValue;
  type: 'boolean' | 'number' | 'text' | 'enum' | 'enumList' | 'packageList';
  maxLength?: number;
  min?: number;
  max?: number;
  values?: string[];
}

/**
 * What the farm says about itself without login: version and announcement.
 *
 * Kept apart from the rest because it's the only call in this file that also works
 * when nobody is logged in — the login screen asks for it before any token exists.
 */
export interface PublicInfo {
  version: string;
  commit: string;
  builtAt: string | null;
  announcement: { text: string; level: 'info' | 'warning' | 'critical' } | null;
  /** Whether the login screen should offer account signup. */
  signupOpen: boolean;
  /** Custom label for the identifier field; empty = built-in "Name". */
  identifierLabel: string;
  /** Whether the login screen should offer emailing a reset code. */
  emailResetEnabled: boolean;
}

export const publicApi = {
  info: () => request<PublicInfo>('/public/info'),
};

export const settingsApi = {
  get: () =>
    request<{
      settings: Record<string, SettingValue>;
      definitions: Record<string, SettingDefinition>;
    }>('/settings'),
  update: (changes: Record<string, SettingValue>) =>
    request<{ settings: Record<string, SettingValue> }>('/settings', {
      method: 'PATCH',
      body: JSON.stringify(changes),
    }),
};

// Session artifacts
export interface SessionArtifact {
  id: string;
  kind: string;
  sizeBytes: number;
  lineCount: number | null;
  createdAt: string;
  sessionId: string;
  serial: string;
  /** The device's custom name (or model/serial if none) — next to the serial. */
  deviceName?: string;
  providerId: string;
  userEmail?: string;
  userName?: string;
  sessionStartedAt?: string;
}

export interface FarmAlert {
  id: string;
  kind:
    | 'offline'
    | 'provider_down'
    | 'version_mismatch'
    | 'needs_authorization'
    | 'battery_low'
    | 'overheating'
    | 'session_stuck';
  severity: 'warning' | 'critical';
  message: string;
  details: Record<string, unknown> | null;
  openedAt: string;
  serial: string;
  model: string | null;
}

export const alertApi = {
  list: () => request<{ alerts: FarmAlert[] }>('/alerts'),
};

export const artifactApi = {
  list: () => request<{ artifacts: SessionArtifact[] }>('/artifacts'),
  /** Download goes through a plain fetch, since the response is a file, not JSON. */
  downloadUrl: (id: string) => `/api/v1/artifacts/${id}/download`,
};
