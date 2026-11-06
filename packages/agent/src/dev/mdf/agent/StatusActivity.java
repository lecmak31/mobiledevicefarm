package dev.mdf.agent;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Status screen.
 *
 * The agent has no one to talk to when adb is down — which is exactly the moment
 * someone walks up to the cabinet asking "what's going on with this phone". The
 * screen answers without any channel: when the farm last checked in, whether the
 * agent can repair, and what it did last.
 */
public class StatusActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        startForegroundService(new Intent(this, WatchdogService.class));

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(48, 96, 48, 48);
        layout.setGravity(Gravity.START);

        layout.addView(line("MDF Agent", 24, Color.BLACK));
        layout.addView(line(describeHeartbeat(), 16, Color.DKGRAY));
        layout.addView(line(describePermission(), 16, Color.DKGRAY));
        layout.addView(line(
                getSharedPreferences("mdf-agent", MODE_PRIVATE).getString("status", "—"),
                16, Color.DKGRAY));

        setContentView(layout);
    }

    private String describeHeartbeat() {
        File file = WatchdogService.heartbeatFile(this);
        if (!file.exists()) return "Farma jeszcze się nie odezwała.";

        long age = System.currentTimeMillis() - file.lastModified();
        String at = new SimpleDateFormat("HH:mm:ss", Locale.getDefault())
                .format(new Date(file.lastModified()));
        return "Ostatni sygnał farmy: " + at + " (" + (age / 1000) + " s temu)";
    }

    private String describePermission() {
        boolean granted = checkSelfPermission(
                android.Manifest.permission.WRITE_SECURE_SETTINGS) == 0;
        return granted
                ? "Może naprawiać połączenie: tak"
                : "Może naprawiać połączenie: NIE (brak uprawnienia)";
    }

    private TextView line(String text, int size, int color) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setPadding(0, 0, 0, 32);
        return view;
    }
}
