package fr.suivisante.carnet;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/* Pont entre l'application et SonRappel (son des rappels en mode vibreur / muet) */
@CapacitorPlugin(name = "SonRappel")
public class SonRappelPlugin extends Plugin {

    @PluginMethod
    public void setPrefs(PluginCall call) {
        SonRappel.prefs(getContext()).edit()
                .putString("vibreur", call.getString("vibreur", "vibrate"))
                .putString("muet", call.getString("muet", "none"))
                .apply();
        call.resolve();
    }

    @PluginMethod
    public void schedule(PluginCall call) {
        try {
            JSArray arr = call.getArray("items");
            List<JSONObject> list = new ArrayList<>();
            if (arr != null) for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null) list.add(o);
            }
            Boolean replace = call.getBoolean("replace", false);
            SonRappel.schedule(getContext(), list, replace != null && replace);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        try {
            JSArray arr = call.getArray("ids");
            List<Integer> ids = new ArrayList<>();
            if (arr != null) for (int i = 0; i < arr.length(); i++) ids.add(arr.optInt(i, -1));
            SonRappel.cancel(getContext(), ids);
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void ringerMode(PluginCall call) {
        JSObject r = new JSObject();
        r.put("mode", SonRappel.ringerName(getContext()));
        r.put("dnd", SonRappel.doNotDisturb(getContext()));
        call.resolve(r);
    }
}
