package dev.mdf.agent;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.util.Log;

/**
 * Safety net: enables debugging, whatever happened.
 *
 * The alarm is set BEFORE debugging is turned off. If the agent process died in
 * those three seconds between off and on, the phone would be left without
 * debugging and with no way to enable it remotely — you'd have to walk to the
 * cabinet and tap through Settings. This is exactly what hit the script version,
 * verified live on this farm.
 *
 * The action is idempotent: enabling already-enabled debugging breaks nothing,
 * so the alarm may fire even when everything went fine.
 */
public class RestoreAdbReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            Settings.Global.putInt(context.getContentResolver(), Settings.Global.ADB_ENABLED, 1);
            Log.i("MdfAgent", "Safety net: debugging enabled");
        } catch (Throwable t) {
            Log.e("MdfAgent", "Safety net failed", t);
        }
    }
}
