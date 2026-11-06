package dev.mdf.agent;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Start after a phone reboot.
 *
 * A farm phone gets rebooted now and then — by a test, a system update, a power
 * loss. A watchdog that required a manual start after each such event would
 * guard nothing at exactly the moment it's needed most.
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        context.startForegroundService(new Intent(context, WatchdogService.class));
    }
}
