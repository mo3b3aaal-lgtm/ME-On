package com.teachermanager.app;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalDb")
public class LocalDbPlugin extends Plugin {
    private static final String TAG = "ClassyLocalDbPlugin";
    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void initDb(PluginCall call) {
        dbExecutor.execute(() -> {
            try {
                ClassyLocalDbHelper helper = ClassyLocalDbHelper.getInstance(getContext());
                helper.getWritableDatabase();
                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("engine", "android-sqlite-wal");
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "initDb error", e);
                call.reject("SQLite init failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void commitBatch(PluginCall call) {
        JSArray commandsJs = call.getArray("commands");
        if (commandsJs == null) {
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
            return;
        }
        dbExecutor.execute(() -> {
            try {
                JSONArray commands = new JSONArray(commandsJs.toString());
                ClassyLocalDbHelper helper = ClassyLocalDbHelper.getInstance(getContext());
                helper.executeBatchTransaction(commands);
                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "commitBatch error", e);
                call.reject("SQLite transaction commit failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void loadFullSnapshot(PluginCall call) {
        dbExecutor.execute(() -> {
            try {
                ClassyLocalDbHelper helper = ClassyLocalDbHelper.getInstance(getContext());
                JSONObject snapshot = helper.loadFullSnapshot();
                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("snapshot", new JSObject(snapshot.toString()));
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "loadFullSnapshot error", e);
                call.reject("SQLite snapshot load failed: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getOutboxOps(PluginCall call) {
        String userId = call.getString("userId", null);
        dbExecutor.execute(() -> {
            try {
                ClassyLocalDbHelper helper = ClassyLocalDbHelper.getInstance(getContext());
                JSONArray ops;
                synchronized (ClassyLocalDbHelper.DB_LOCK) {
                    SQLiteDatabase db = helper.getReadableDatabase();
                    ops = helper.readOutboxArray(db, userId);
                }
                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("ops", new JSArray(ops.toString()));
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "getOutboxOps error", e);
                call.reject("Failed to read outbox: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void saveAuthCredentials(PluginCall call) {
        String userId = call.getString("userId", "");
        String authToken = call.getString("authToken", "");
        String refreshToken = call.getString("refreshToken", "");
        String serverUrl = call.getString("serverUrl", "");
        boolean authExpired = Boolean.TRUE.equals(call.getBoolean("authExpired", false));
        try {
            ClassyLocalDbHelper.saveAuthPrefs(getContext(), userId, authToken, refreshToken, serverUrl, authExpired);
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed saving native auth credentials: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void clearAuthCredentials(PluginCall call) {
        String userId = call.getString("userId", "");
        try {
            ClassyLocalDbHelper.clearAuthPrefs(getContext(), userId);
            JSObject ret = new JSObject();
            ret.put("success", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed clearing native auth credentials: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void getIntegrityStats(PluginCall call) {
        dbExecutor.execute(() -> {
            try {
                ClassyLocalDbHelper helper = ClassyLocalDbHelper.getInstance(getContext());
                JSObject stats = new JSObject();
                synchronized (ClassyLocalDbHelper.DB_LOCK) {
                    SQLiteDatabase db = helper.getReadableDatabase();
                    String[] tables = {
                            "students", "groups", "enrollments", "sessions", "attendance",
                            "payments", "credit_logs", "behavior_logs", "homework_tests",
                            "homework_assignments", "homework_question_results", "outbox_ops"
                    };
                    for (String t : tables) {
                        try (Cursor c = db.rawQuery("SELECT COUNT(*) FROM " + t, null)) {
                            if (c.moveToFirst()) stats.put(t, c.getInt(0));
                        }
                    }
                }
                JSObject ret = new JSObject();
                ret.put("success", true);
                ret.put("stats", stats);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Integrity check failed: " + e.getMessage(), e);
            }
        });
    }
}
