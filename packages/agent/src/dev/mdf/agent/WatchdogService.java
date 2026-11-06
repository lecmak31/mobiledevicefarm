package dev.mdf.agent;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;

import java.io.File;

/**
 * adb connection watchdog, on the phone side.
 *
 * The farm touches a file on the phone every minute — over the very channel in
 * question. The agent looks only at that file's modification time: no change
 * past the threshold means "adb is down", whatever the cause.
 *
 * Why we don't check USB state: from inside Android you can see at most that USB
 * is configured with the adb function, and a hung transport then looks identical
 * to a healthy one. A file touched from outside is the only proof the channel
 * really works.
 *
 * Repair is a restart of `adbd` by toggling ADB_ENABLED — a stronger lever than
 * `adb reconnect` on the computer side: that one asks the host to reconnect,
 * this one restarts the daemon on the phone and forces USB re-enumeration.
 */
public class WatchdogService extends Service {

    private static final String TAG = "MdfAgent";
    private static final String CHANNEL_ID = "mdf-agent";
    private static final int NOTIFICATION_ID = 1;

    /** How often we check the file. */
    private static final long CHECK_INTERVAL_MS = 60_000L;

    /** After how much silence we consider adb dead. */
    static final long SILENCE_THRESHOLD_MS = 5 * 60_000L;

    /**
     * How long we wait before acting again.
     *
     * Without this the agent would toggle debugging over and over while the farm
     * is off for a while — and then the phone has no one to talk to anyway.
     */
    private static final long COOLDOWN_MS = 15 * 60_000L;

    /** How long the off state lasts before we turn it back on. */
    private static final long RESTART_GAP_MS = 3_000L;

    /** Margin for the safety net — longer than the gap itself. */
    private static final long SAFETY_ALARM_MS = 20_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private SharedPreferences state;

    @Override
    public void onCreate() {
        super.onCreate();
        state = getSharedPreferences("mdf-agent", MODE_PRIVATE);
        startForeground(NOTIFICATION_ID, buildNotification("czuwa"));
        handler.post(loop);
    }

    private final Runnable loop = new Runnable() {
        @Override
        public void run() {
            try {
                check();
            } catch (Throwable t) {
                // A watchdog that crashes itself is worse than none at all.
                Log.e(TAG, "Check failed", t);
            }
            handler.postDelayed(this, CHECK_INTERVAL_MS);
        }
    };

    static File heartbeatFile(Context ctx) {
        return new File(ctx.getExternalFilesDir(null), "heartbeat");
    }

    private void check() {
        File file = heartbeatFile(this);
        long now = System.currentTimeMillis();

        if (!file.exists()) {
            // The farm has never checked in — the agent was just installed or
            // nobody configured it. No grounds to repair anything.
            updateNotification("czeka na pierwszy sygnał farmy");
            return;
        }

        long age = now - file.lastModified();
        long sinceLastAction = now - state.getLong("lastAction", 0L);

        if (age < SILENCE_THRESHOLD_MS) {
            updateNotification("połączenie żyje (" + (age / 1000) + " s)");
            return;
        }

        if (sinceLastAction < COOLDOWN_MS) {
            updateNotification("cisza, ale po niedawnej próbie — czekam");
            return;
        }

        Log.w(TAG, "Silence " + (age / 1000) + " s — restarting adbd");
        updateNotification("cisza " + (age / 60000) + " min — restart adbd");
        state.edit().putLong("lastAction", now).apply();
        restartAdb();
    }

    /**
     * Turns debugging off and back on, with a safety net.
     *
     * The alarm set BEFORE turning off is the key part here: if the process died
     * between off and on, the phone would be left without debugging and with no
     * way to enable it remotely. This is exactly what hit the script version —
     * verified live, the phone needed manual tapping in Settings.
     */
    private void restartAdb() {
        try {
            scheduleRestore();

            Settings.Global.putInt(getContentResolver(), Settings.Global.ADB_ENABLED, 0);
            handler.postDelayed(() -> {
                try {
                    Settings.Global.putInt(getContentResolver(), Settings.Global.ADB_ENABLED, 1);
                    Log.i(TAG, "Debugging re-enabled");
                } catch (Throwable t) {
                    Log.e(TAG, "Failed to re-enable debugging — the alarm remains", t);
                }
            }, RESTART_GAP_MS);
        } catch (SecurityException e) {
            // No WRITE_SECURE_SETTINGS: the agent runs but has nothing to repair
            // with. Better to say so outright than pretend it's on guard.
            Log.e(TAG, "Missing WRITE_SECURE_SETTINGS permission", e);
            updateNotification("brak uprawnienia do naprawy");
        }
    }

    private void scheduleRestore() {
        AlarmManager alarm = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        Intent intent = new Intent(this, RestoreAdbReceiver.class);
        PendingIntent pending = PendingIntent.getBroadcast(
                this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        long when = System.currentTimeMillis() + SAFETY_ALARM_MS;
        alarm.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pending);
    }

    private Notification buildNotification(String text) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "MDF Agent", NotificationManager.IMPORTANCE_MIN);
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);

        return new Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("MDF Agent")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setOngoing(true)
                .build();
    }

    private void updateNotification(String text) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.notify(NOTIFICATION_ID, buildNotification(text));
        state.edit().putString("status", text).apply();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // START_STICKY: if the system kills us anyway, it should bring us back.
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
