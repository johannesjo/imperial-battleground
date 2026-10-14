package io.github.johannesjo.imperialbattleground;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * Turn alerts for online battles through Firebase Cloud Messaging. The ib-notify Edge Function sends
 * notification messages, which Android shows by itself while the game is in the background or
 * closed; an open game updates live and shows nothing. Tapping an alert opens its battle.
 * A build without google-services.json has no Firebase app: isAvailable() is false and the game
 * never offers alerts. See docs/turn-alerts.md.
 */
@CapacitorPlugin(
    name = "TurnAlerts",
    permissions = @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = TurnAlertsPlugin.NOTIFICATIONS)
)
public class TurnAlertsPlugin extends Plugin {
    static final String NOTIFICATIONS = "notifications";
    /** channel_id in supabase/functions/ib-notify/messages.ts, and the manifest's default channel. */
    static final String CHANNEL_ID = "turns";
    /** The FCM data keys; Android passes them to the activity as extras when an alert is tapped. */
    private static final String EXTRA_MATCH = "ib_match";
    private static final String EXTRA_RANKED = "ib_ranked";

    @Override
    public void load() {
        if (configured() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                getContext().getString(R.string.turn_alerts_channel),
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription(getContext().getString(R.string.turn_alerts_channel_description));
            getContext().getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
    }

    private boolean configured() {
        return !FirebaseApp.getApps(getContext()).isEmpty();
    }

    /** BridgeActivity passes its launch intent here too, so a tap that starts the app is seen. */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        String match = intent.getStringExtra(EXTRA_MATCH);
        if (match == null || !match.matches("[a-z2-9]{6}")) return;
        boolean ranked = "1".equals(intent.getStringExtra(EXTRA_RANKED));
        // Once only: an activity recreated from this intent must not open the battle again.
        intent.removeExtra(EXTRA_MATCH);
        // Kept until the page listens: on a cold start it is still loading.
        notifyListeners("alertOpened", new JSObject().put("match", match).put("ranked", ranked), true);
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        call.resolve(new JSObject().put("available", configured()));
    }

    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        call.resolve(new JSObject().put(NOTIFICATIONS, notificationState()));
    }

    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        // Before Android 13 there is nothing to ask: notifications are on unless turned off in settings.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || getPermissionState(NOTIFICATIONS) == PermissionState.GRANTED) {
            checkPermissions(call);
        } else {
            requestPermissionForAlias(NOTIFICATIONS, call, "permissionAnswered");
        }
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        checkPermissions(call);
    }

    /** granted or denied, or on Android 13+ also prompt / prompt-with-rationale. Notifications
     *  turned off in Android settings, or just the "Your turn" channel, count as denied. */
    private String notificationState() {
        NotificationManagerCompat manager = NotificationManagerCompat.from(getContext());
        if (manager.areNotificationsEnabled()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel channel = manager.getNotificationChannel(CHANNEL_ID);
                if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return "denied";
            }
            return "granted";
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return "denied";
        PermissionState state = getPermissionState(NOTIFICATIONS);
        return state == null || state == PermissionState.GRANTED ? "denied" : state.toString();
    }

    /** This device's FCM token. Token generation stays off (see the manifest) until the player opts in. */
    @PluginMethod
    public void register(PluginCall call) {
        if (!configured()) {
            call.reject("Turn alerts are not set up in this build");
            return;
        }
        FirebaseMessaging messaging = FirebaseMessaging.getInstance();
        messaging.setAutoInitEnabled(true);
        messaging
            .getToken()
            .addOnCompleteListener(task -> {
                if (task.isSuccessful() && task.getResult() != null) {
                    call.resolve(new JSObject().put("token", task.getResult()));
                } else {
                    call.reject("Could not register for turn alerts", task.getException());
                }
            });
    }

    /** Deletes this device's token, so nothing more can reach it even if the server still has it. */
    @PluginMethod
    public void unregister(PluginCall call) {
        if (!configured()) {
            call.resolve();
            return;
        }
        FirebaseMessaging messaging = FirebaseMessaging.getInstance();
        messaging.setAutoInitEnabled(false);
        messaging.deleteToken().addOnCompleteListener(task -> call.resolve());
    }

    /** Android's notification settings for this app: the only way back after a permanent "Don't allow". */
    @PluginMethod
    public void openSettings(PluginCall call) {
        String app = getContext().getPackageName();
        Intent intent = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, app)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + app));
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Could not open the notification settings", error);
        }
    }
}
