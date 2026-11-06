package dev.mdf.uidump;

import android.graphics.Rect;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.List;

/**
 * UI-tree dump daemon for the session action log (phase 2b).
 *
 * Launched by app_process as the `shell` user — just like scrcpy-server, and
 * likewise without installing an app. It holds a SINGLE UiAutomation connection
 * and on request returns the current tree as XML in uiautomator format (parsed
 * by `parseTree` in the provider).
 *
 * Why a separate process instead of `uiautomator dump` per tap: that one spawns
 * app_process and waits on `waitForIdle` (seconds). Here the connection stays
 * open and `getRootInActiveWindow` is taken directly — measured on Android 16:
 * tens of ms.
 *
 * Reaching for hidden API via reflection is deliberate and Android-version
 * dependent. The `UiAutomation(Looper, IUiAutomationConnection)` constructor and
 * `connect()` are confirmed on SDK 36 (Android 16). If a vendor changed this the
 * daemon won't start — the provider then falls back to the lazy dump or to no
 * names, so the session still works.
 *
 * Protocol (one line = one command/response):
 *   → send `DUMP\n`         ← XML on one line, then `---MDF-END---`
 *   → send `QUIT\n`         the daemon exits
 * After connecting the daemon prints `---MDF-READY---`. Everything goes to
 * stdout; the provider runs it with `2>/dev/null`, because adb merges stdout and
 * stderr into one stream and a log on stderr would corrupt the frame.
 */
public class Main {
  static final String READY = "---MDF-READY---";
  static final String END = "---MDF-END---";

  static Object ua;
  static Method getRoot;
  static Method getWindows;
  static Method waitForIdle;   // may stay null on an unusual version
  static Method clearCache;    // same — available from newer Androids

  public static void main(String[] args) throws Exception {
    HandlerThread ht = new HandlerThread("mdf-uidump");
    ht.start();

    Object conn = Class.forName("android.app.UiAutomationConnection")
        .getDeclaredConstructor().newInstance();
    Class<?> iconn = Class.forName("android.app.IUiAutomationConnection");
    Class<?> uaCls = Class.forName("android.app.UiAutomation");
    ua = uaCls.getConstructor(Looper.class, iconn).newInstance(ht.getLooper(), conn);
    // FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES (0x1): don't disable other
    // accessibility services (TalkBack) while we're connected — the farm tests
    // with them by hand. If this connect variant doesn't exist, fall back to the
    // no-arg one.
    try {
      uaCls.getMethod("connect", int.class).invoke(ua, 0x1);
      System.err.println("connect(int) ok");
    } catch (NoSuchMethodException e) {
      uaCls.getMethod("connect").invoke(ua);
      System.err.println("connect() ok");
    }

    // Flags: report resource-id (without it getViewIdResourceName returns null)
    // and views not important for a11y — otherwise some nodes drop out of the tree.
    try {
      Object info = uaCls.getMethod("getServiceInfo").invoke(ua);
      if (info != null) {
        Class<?> si = Class.forName("android.accessibilityservice.AccessibilityServiceInfo");
        Field flags = si.getField("flags");
        // REPORT_VIEW_IDS | INCLUDE_NOT_IMPORTANT_VIEWS | RETRIEVE_INTERACTIVE_WINDOWS.
        // The last (0x40) is required for `getWindows()` to return anything at
        // all — without it targeting a package's window won't work.
        flags.setInt(info, flags.getInt(info) | 0x10 | 0x02 | 0x40);
        uaCls.getMethod("setServiceInfo", si).invoke(ua, info);
      }
    } catch (Throwable ignored) {
      // Missing flags only impoverish the tree (fewer resource-ids) — not an error.
    }

    // Once at startup: windows arrive a moment after connect, so waiting here is
    // worth it. On later dumps we do NOT wait — that would be the very cost the
    // daemon is meant to avoid.
    try {
      uaCls.getMethod("waitForIdle", long.class, long.class).invoke(ua, 500L, 3000L);
    } catch (Throwable ignored) {}

    getRoot = uaCls.getMethod("getRootInActiveWindow");
    getWindows = uaCls.getMethod("getWindows");
    // For forcing a fresh tree during an audit — the daemon holds one connection,
    // so without this later dumps would return a cached tree (the previous screen).
    try { waitForIdle = uaCls.getMethod("waitForIdle", long.class, long.class); } catch (Throwable ignored) {}
    try { clearCache = uaCls.getMethod("clearCache"); } catch (Throwable ignored) {}

    System.out.println(READY);
    System.out.flush();

    BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
    String line;
    while ((line = in.readLine()) != null) {
      if (line.startsWith("DUMP")) {
        // "DUMP" = the active window (action log). "DUMP <package>" = the window
        // of that foreground app (an audit targets what's visible on top, not the
        // window that happens to hold input focus).
        String cel = line.length() > 4 ? line.substring(4).trim() : "";
        StringBuilder sb = new StringBuilder(8192);
        sb.append("<?xml version='1.0' encoding='UTF-8'?><hierarchy rotation=\"0\">");
        AccessibilityNodeInfo root = rootForTarget(cel);
        if (root != null) {
          try { emit(root, sb); } catch (Throwable ignored) {}
        }
        sb.append("</hierarchy>");
        // The whole XML on ONE line (newlines in content are encoded as &#10;),
        // so the `\n` frame is immune to node content.
        System.out.println(sb.toString());
        System.out.println(END);
        System.out.flush();
      } else if (line.equals("QUIT")) {
        break;
      }
    }
    System.exit(0);
  }

  /**
   * Root of the tree to dump.
   *
   * Empty target → the active window (`getRootInActiveWindow`), as before — used
   * by the action log. A given package → we pick that app's window from
   * `getWindows()` (topmost layer, with a bonus for an application-type window),
   * so an audit takes what's visible on top, not a background window holding
   * focus. When there's no window (e.g. a FLAG_SECURE screen is excluded from
   * accessibility) we return null — deliberately WITHOUT falling back to the
   * active window, because that one may well be the background app. An empty tree
   * means "couldn't be read", not "clean".
   */
  /**
   * Forces a fresh read of the tree: waits until the screen stops changing, then
   * clears the accessibility cache — otherwise `getWindows()`/`getRoot()` on a
   * persistent connection return nodes from before the last navigation.
   * Best-effort: if a method is missing on a given version, we simply don't call it.
   */
  static void refresh() {
    if (waitForIdle != null) {
      try { waitForIdle.invoke(ua, 250L, 1500L); } catch (Throwable ignored) {}
    }
    if (clearCache != null) {
      try { clearCache.invoke(ua); } catch (Throwable ignored) {}
    }
  }

  static AccessibilityNodeInfo rootForTarget(String pkg) {
    if (pkg == null || pkg.isEmpty()) {
      AccessibilityNodeInfo root = null;
      for (int i = 0; i < 5 && root == null; i++) {
        try { root = (AccessibilityNodeInfo) getRoot.invoke(ua); } catch (Throwable ignored) {}
        if (root == null) try { Thread.sleep(30); } catch (InterruptedException ignored) {}
      }
      return root;
    }
    // An audit must see WHAT'S on screen right now. The daemon lives between
    // dumps, so without a refresh it would return a cached tree (the pre-
    // navigation screen — hence "picks up the previous screen"). We wait for the
    // screen to settle and clear the accessibility cache so later reads come
    // fresh from the app.
    refresh();
    AccessibilityNodeInfo best = null;
    int bestScore = Integer.MIN_VALUE;
    for (int attempt = 0; attempt < 5 && best == null; attempt++) {
      Object windowList = null;
      try { windowList = getWindows.invoke(ua); } catch (Throwable ignored) {}
      if (windowList instanceof List) {
        for (Object o : (List<?>) windowList) {
          if (!(o instanceof AccessibilityWindowInfo)) continue;
          AccessibilityWindowInfo w = (AccessibilityWindowInfo) o;
          AccessibilityNodeInfo r = null;
          try { r = w.getRoot(); } catch (Throwable ignored) {}
          if (r == null) continue;
          CharSequence p = r.getPackageName();
          if (p == null || !pkg.contentEquals(p)) continue;
          int score = w.getLayer();
          if (w.getType() == AccessibilityWindowInfo.TYPE_APPLICATION) score += 1_000_000;
          if (best == null || score > bestScore) { best = r; bestScore = score; }
        }
      }
      if (best == null) try { Thread.sleep(30); } catch (InterruptedException ignored) {}
    }
    return best;
  }

  static void emit(AccessibilityNodeInfo n, StringBuilder sb) {
    Rect r = new Rect();
    n.getBoundsInScreen(r);
    sb.append("<node");
    attr(sb, "class", cs(n.getClassName()));
    attr(sb, "package", cs(n.getPackageName()));
    attr(sb, "text", cs(n.getText()));
    attr(sb, "content-desc", cs(n.getContentDescription()));
    String hint = null;
    try { hint = cs(n.getHintText()); } catch (Throwable ignored) {}
    attr(sb, "hint", hint);
    String rid = null;
    try { rid = n.getViewIdResourceName(); } catch (Throwable ignored) {}
    attr(sb, "resource-id", rid);
    bl(sb, "clickable", n.isClickable());
    bl(sb, "long-clickable", n.isLongClickable());
    bl(sb, "focusable", n.isFocusable());
    bl(sb, "password", n.isPassword());
    bl(sb, "enabled", n.isEnabled());
    bl(sb, "focused", n.isFocused());
    sb.append(" bounds=\"[").append(r.left).append(',').append(r.top)
      .append("][").append(r.right).append(',').append(r.bottom).append("]\"");
    int cc = n.getChildCount();
    if (cc == 0) { sb.append("/>"); return; }
    sb.append('>');
    for (int i = 0; i < cc; i++) {
      AccessibilityNodeInfo c = n.getChild(i);
      if (c != null) emit(c, sb);
    }
    sb.append("</node>");
  }

  static String cs(CharSequence c) { return c == null ? null : c.toString(); }

  static void attr(StringBuilder sb, String k, String v) {
    sb.append(' ').append(k).append("=\"").append(esc(v == null ? "" : v)).append('"');
  }

  static void bl(StringBuilder sb, String k, boolean v) {
    sb.append(' ').append(k).append("=\"").append(v).append('"');
  }

  /** Newlines are encoded as &#10; — otherwise they'd break the `\n` frame. */
  static String esc(String s) {
    return s.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("\r", "")
            .replace("\n", "&#10;");
  }
}
