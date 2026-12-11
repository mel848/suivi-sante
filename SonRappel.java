package fr.suivisante.carnet;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetFileDescriptor;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.service.notification.StatusBarNotification;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/*
 * Son des rappels selon le mode du téléphone (Suivi Santé).
 * Quand l'option est utilisée, les rappels « avec son » passent par un canal muet,
 * et c'est ce récepteur qui, à l'heure du rappel, regarde le mode du téléphone :
 *  - mode son normal  : joue le son choisi + vibre (comme avant) ;
 *  - mode vibreur     : selon le réglage « vibreur » (son / vibreur seul / rien) ;
 *  - mode muet        : selon le réglage « muet »   (son / vibreur seul / rien).
 * Le son n'est joué que si la notification correspondante est bien affichée
 * (si la prise a été validée avant, rien ne sonne).
 */
public class SonRappel extends BroadcastReceiver {
    static final String ACTION = "fr.suivisante.carnet.SON_RAPPEL";

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("son_rappel", Context.MODE_PRIVATE);
    }

    static PendingIntent pending(Context c, int id, String sound) {
        Intent i = new Intent(c, SonRappel.class);
        i.setAction(ACTION);
        i.setData(Uri.parse("sonrappel://rappel/" + id));
        i.putExtra("id", id);
        i.putExtra("sound", sound == null ? "carillon" : sound);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, id, i, flags);
    }

    static JSONObject items(Context c) {
        try { return new JSONObject(prefs(c).getString("items", "{}")); } catch (Exception e) { return new JSONObject(); }
    }

    static void saveItems(Context c, JSONObject o) {
        prefs(c).edit().putString("items", o.toString()).apply();
    }

    static void setAlarm(Context c, int id, long at, String sound) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pending(c, id, sound);
        try {
            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else if (Build.VERSION.SDK_INT >= 23) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Exception e) {
            try { am.set(AlarmManager.RTC_WAKEUP, at, pi); } catch (Exception ignored) { }
        }
    }

    static void cancelAlarm(Context c, int id, String sound) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pending(c, id, sound));
    }

    /* replace = true : on remplace toute la programmation, sauf les rappels « reportés » (keep) */
    static synchronized void schedule(Context c, List<JSONObject> list, boolean replace) {
        JSONObject all = items(c);
        if (replace) {
            List<String> drop = new ArrayList<>();
            Iterator<String> it = all.keys();
            while (it.hasNext()) {
                String k = it.next();
                JSONObject o = all.optJSONObject(k);
                if (o == null || !o.optBoolean("keep", false)) drop.add(k);
            }
            for (String k : drop) {
                JSONObject o = all.optJSONObject(k);
                try { cancelAlarm(c, Integer.parseInt(k), o == null ? null : o.optString("sound", "carillon")); } catch (Exception ignored) { }
                all.remove(k);
            }
        }
        long now = System.currentTimeMillis();
        for (JSONObject o : list) {
            int id = o.optInt("id", -1);
            long at = o.optLong("at", 0);
            if (id < 0 || at <= now) continue;
            String sound = o.optString("sound", "carillon");
            try {
                JSONObject v = new JSONObject();
                v.put("at", at);
                v.put("sound", sound);
                v.put("keep", o.optBoolean("keep", false));
                all.put(String.valueOf(id), v);
            } catch (Exception ignored) { }
            setAlarm(c, id, at, sound);
        }
        saveItems(c, all);
    }

    static synchronized void cancel(Context c, List<Integer> ids) {
        JSONObject all = items(c);
        for (Integer id : ids) {
            JSONObject o = all.optJSONObject(String.valueOf(id));
            cancelAlarm(c, id, o == null ? "carillon" : o.optString("sound", "carillon"));
            all.remove(String.valueOf(id));
        }
        saveItems(c, all);
    }

    static synchronized void forget(Context c, int id) {
        JSONObject all = items(c);
        all.remove(String.valueOf(id));
        saveItems(c, all);
    }

    /* Après un redémarrage du téléphone ou une mise à jour : on reprogramme ce qui reste à venir */
    static synchronized void restore(Context c) {
        JSONObject all = items(c);
        long now = System.currentTimeMillis();
        List<String> drop = new ArrayList<>();
        Iterator<String> it = all.keys();
        while (it.hasNext()) {
            String k = it.next();
            JSONObject o = all.optJSONObject(k);
            if (o == null || o.optLong("at", 0) <= now) { drop.add(k); continue; }
            try { setAlarm(c, Integer.parseInt(k), o.optLong("at", 0), o.optString("sound", "carillon")); } catch (Exception ignored) { }
        }
        for (String k : drop) all.remove(k);
        saveItems(c, all);
    }

    static String ringerName(Context c) {
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        int m = am == null ? AudioManager.RINGER_MODE_NORMAL : am.getRingerMode();
        if (m == AudioManager.RINGER_MODE_VIBRATE) return "vibreur";
        if (m == AudioManager.RINGER_MODE_SILENT) return "muet";
        return "son";
    }

    static boolean doNotDisturb(Context c) {
        if (Build.VERSION.SDK_INT < 23) return false;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.getCurrentInterruptionFilter() > NotificationManager.INTERRUPTION_FILTER_ALL;
    }

    /* Ce qu'il faut faire maintenant : "sound" (son + vibration), "vibrate" ou "none". Renvoie aussi si on passe par le volume d'alarme. */
    static String decide(Context c, String mode) {
        if ("son".equals(mode)) return "normal";
        SharedPreferences p = prefs(c);
        if ("vibreur".equals(mode)) return p.getString("vibreur", "vibrate");
        return p.getString("muet", "none");
    }

    /* Joue le rappel. mode = "son", "vibreur" ou "muet" (null : mode actuel du téléphone). Renvoie la durée en ms. */
    static long ring(Context c, String sound, String mode) {
        boolean test = mode != null;
        if (!test && doNotDisturb(c)) return 0; /* « Ne pas déranger » : on ne force rien */
        String m = test ? mode : ringerName(c);
        String what = decide(c, m);
        boolean alarm = !"son".equals(m);
        long len = 0;
        if ("normal".equals(what) || "sound".equals(what)) {
            len = play(c, sound, alarm);
            vibrate(c, alarm);
        } else if ("vibrate".equals(what)) {
            vibrate(c, true);
            len = 1500;
        }
        return len;
    }

    static long play(Context c, String sound, boolean alarm) {
        try {
            int res = c.getResources().getIdentifier(sound == null ? "carillon" : sound, "raw", c.getPackageName());
            if (res == 0) res = c.getResources().getIdentifier("carillon", "raw", c.getPackageName());
            if (res == 0) return 0;
            final MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(alarm ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            AssetFileDescriptor afd = c.getResources().openRawResourceFd(res);
            mp.setDataSource(afd.getFileDescriptor(), afd.getStartOffset(), afd.getLength());
            afd.close();
            mp.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override public void onCompletion(MediaPlayer p) { p.release(); }
            });
            mp.prepare();
            mp.start();
            long d = mp.getDuration();
            return d > 0 ? Math.min(d, 8000) : 3000;
        } catch (Exception e) {
            return 0;
        }
    }

    static void vibrate(Context c, boolean alarm) {
        try {
            Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long[] pattern = new long[] { 0, 450, 250, 450 };
            AudioAttributes aa = new AudioAttributes.Builder()
                    .setUsage(alarm ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(pattern, -1), aa);
            else v.vibrate(pattern, -1, aa);
        } catch (Exception ignored) { }
    }

    static boolean shown(Context c, int id) {
        if (Build.VERSION.SDK_INT < 23) return true;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return true;
        try {
            for (StatusBarNotification s : nm.getActiveNotifications()) if (s.getId() == id) return true;
        } catch (Exception e) { return true; }
        return false;
    }

    @Override
    public void onReceive(final Context context, Intent intent) {
        String a = intent == null ? null : intent.getAction();
        if (a == null) return;
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) {
            restore(context);
            return;
        }
        if (!ACTION.equals(a)) return;
        final int id = intent.getIntExtra("id", -1);
        final String sound = intent.getStringExtra("sound");
        final Context c = context.getApplicationContext();
        forget(c, id);
        final PendingResult pr = goAsync();
        new Thread(new Runnable() {
            @Override public void run() {
                try {
                    /* on attend que la notification soit bien affichée (elle est programmée à la même heure) */
                    boolean ok = false;
                    for (int i = 0; i < 10 && !ok; i++) {
                        ok = shown(c, id);
                        if (!ok) Thread.sleep(800);
                    }
                    if (ok) {
                        long len = ring(c, sound, null);
                        if (len > 0) Thread.sleep(len + 300);
                    }
                } catch (Exception ignored) {
                } finally {
                    pr.finish();
                }
            }
        }).start();
    }
}
