package com.teachermanager.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;

public class SyncWorker extends Worker {
    private static final String TAG = "TeacherManagerSync";
    private static final String PREFS_NAME = "TeacherManagerSyncPrefs";
    private static final String DEFAULT_SERVER_URL = "https://teacher-manager-623166426191.europe-west2.run.app";

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
    }

    private static class HttpResult {
        int status;
        String body;
    }

    private HttpResult doHttpJson(String targetUrl, String method, String authToken, String jsonBody) throws Exception {
        URL url = new URL(targetUrl);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(25000);
        conn.setRequestProperty("Accept", "application/json");
        if (authToken != null && !authToken.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + authToken);
            conn.setRequestProperty("x-auth-token", authToken);
        }
        if (jsonBody != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
        }
        int status = conn.getResponseCode();
        InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        StringBuilder sb = new StringBuilder();
        if (stream != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
        }
        conn.disconnect();
        HttpResult res = new HttpResult();
        res.status = status;
        res.body = sb.toString();
        return res;
    }

    private String tryRefreshAuthToken(Context context, String baseUrl, String userId) {
        try {
            SharedPreferences authPrefs = context.getSharedPreferences(ClassyLocalDbHelper.AUTH_PREFS, Context.MODE_PRIVATE);
            String refreshToken = authPrefs.getString("refreshToken_" + userId, "");
            if (refreshToken == null || refreshToken.trim().isEmpty()) return null;

            JSONObject body = new JSONObject();
            body.put("refreshToken", refreshToken.trim());
            HttpResult res = doHttpJson(baseUrl + "/api/auth/refresh", "POST", null, body.toString());
            if (res.status >= 200 && res.status < 300 && res.body != null && !res.body.isEmpty()) {
                JSONObject json = new JSONObject(res.body);
                if (json.optBoolean("success", false)) {
                    String nextTok = json.optString("token", "");
                    String nextRt = json.optString("refreshToken", refreshToken);
                    if (!nextTok.isEmpty()) {
                        ClassyLocalDbHelper.saveAuthPrefs(context, userId, nextTok, nextRt, baseUrl, false);
                        return nextTok;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Background token refresh failed: " + e.getMessage());
        }
        return null;
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SharedPreferences syncPrefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences authPrefs = context.getSharedPreferences(ClassyLocalDbHelper.AUTH_PREFS, Context.MODE_PRIVATE);

        String userId = getInputData().getString("userId");
        if (userId == null || userId.isEmpty()) {
            userId = authPrefs.getString("activeUserId", syncPrefs.getString("activeUserId", ""));
        }
        String frequency = getInputData().getString("frequency");
        boolean isImmediate = "immediate_outbox".equals(frequency) || "manual".equals(frequency);

        String serverUrl = getInputData().getString("serverUrl");
        if (serverUrl == null || serverUrl.isEmpty()) {
            serverUrl = authPrefs.getString("serverUrl", syncPrefs.getString("serverUrl", DEFAULT_SERVER_URL));
        }
        if (serverUrl.endsWith("/")) {
            serverUrl = serverUrl.substring(0, serverUrl.length() - 1);
        }

        String nowIso = ClassyLocalDbHelper.nowIso();

        if (userId == null || userId.isEmpty() || "default_user".equals(userId)) {
            Log.d(TAG, "No authenticated active userId configured for background sync.");
            return Result.success();
        }

        if (authPrefs.getBoolean("authExpired_" + userId, false)) {
            Log.w(TAG, "Auth session expired for user " + userId + ", waiting for user sign-in.");
            return Result.failure();
        }

        String authToken = authPrefs.getString("authToken_" + userId, "");
        if ((authToken == null || authToken.isEmpty()) && !authPrefs.getString("refreshToken_" + userId, "").isEmpty()) {
            authToken = tryRefreshAuthToken(context, serverUrl, userId);
        }
        if (authToken == null || authToken.isEmpty()) {
            Log.d(TAG, "No auth token persisted yet for user " + userId + ", keeping outbox safely in SQLite.");
            return Result.success();
        }

        ClassyLocalDbHelper dbHelper = ClassyLocalDbHelper.getInstance(context);
        List<String> currentBatchIds = new ArrayList<>();

        try {
            int batchesProcessed = 0;
            while (batchesProcessed < 20) {
                List<JSONObject> pendingOps = dbHelper.getPendingOutboxForWorker(userId, 50, isImmediate);
                if (pendingOps.isEmpty()) break;
                batchesProcessed++;

                currentBatchIds.clear();
                JSONArray opsArr = new JSONArray();
                for (JSONObject op : pendingOps) {
                    currentBatchIds.add(op.getString("opId"));
                    opsArr.put(op);
                }

                String cursorStr = dbHelper.getSyncCursor(userId);
                long cursor = 0;
                try { cursor = Long.parseLong(cursorStr); } catch (Exception ignored) {}

                JSONObject payload = new JSONObject();
                payload.put("ops", opsArr);
                payload.put("sinceSeq", cursor);

                HttpResult res = doHttpJson(serverUrl + "/api/sync/ops", "POST", authToken, payload.toString());
                if (res.status == 401) {
                    String refreshed = tryRefreshAuthToken(context, serverUrl, userId);
                    if (refreshed != null && !refreshed.isEmpty()) {
                        authToken = refreshed;
                        res = doHttpJson(serverUrl + "/api/sync/ops", "POST", authToken, payload.toString());
                    }
                }

                if (res.status == 401) {
                    ClassyLocalDbHelper.saveAuthPrefs(context, userId, "", "", serverUrl, true);
                    syncPrefs.edit()
                            .putString("lastSyncTime_" + userId, nowIso)
                            .putString("lastSyncStatus_" + userId, "auth_expired")
                            .putString("lastSyncMessage_" + userId, "HTTP 401: Re-authentication required")
                            .apply();
                    return Result.failure();
                }

                if (res.status < 200 || res.status >= 300) {
                    String nextRetry = computeBackoffIso(15 * 60 * 1000L);
                    dbHelper.markWorkerBatchFailed(currentBatchIds, res.status, "HTTP " + res.status, nextRetry);
                    throw new IllegalStateException("Sync ops returned HTTP " + res.status);
                }

                JSONObject resJson = new JSONObject(res.body);
                if (!resJson.optBoolean("success", false)) {
                    String errMsg = resJson.optString("error", "Sync rejected by server");
                    dbHelper.markWorkerBatchFailed(currentBatchIds, res.status, errMsg, computeBackoffIso(15 * 60 * 1000L));
                    return Result.retry();
                }

                List<String> acked = new ArrayList<>();
                JSONArray ackArr = resJson.optJSONArray("ackedOpIds");
                if (ackArr != null) {
                    for (int i = 0; i < ackArr.length(); i++) {
                        acked.add(ackArr.getString(i));
                    }
                } else {
                    acked.addAll(currentBatchIds);
                }
                JSONArray deltaRecords = resJson.optJSONArray("deltaRecords");
                long nextSeq = resJson.optLong("serverSeq", cursor);

                dbHelper.applyWorkerSyncResult(userId, acked, deltaRecords, nextSeq);
            }

            // If no local ops ran, still pull remote updates incrementally
            if (batchesProcessed == 0) {
                String cursorStr = dbHelper.getSyncCursor(userId);
                long cursor = 0;
                try { cursor = Long.parseLong(cursorStr); } catch (Exception ignored) {}
                HttpResult deltaRes = doHttpJson(serverUrl + "/api/sync/delta?sinceSeq=" + cursor, "GET", authToken, null);
                if (deltaRes.status == 401) {
                    String refreshed = tryRefreshAuthToken(context, serverUrl, userId);
                    if (refreshed != null) {
                        authToken = refreshed;
                        deltaRes = doHttpJson(serverUrl + "/api/sync/delta?sinceSeq=" + cursor, "GET", authToken, null);
                    }
                }
                if (deltaRes.status >= 200 && deltaRes.status < 300 && deltaRes.body != null && !deltaRes.body.isEmpty()) {
                    JSONObject deltaJson = new JSONObject(deltaRes.body);
                    if (deltaJson.optBoolean("success", false)) {
                        JSONArray recs = deltaJson.optJSONArray("records");
                        long nextSeq = deltaJson.optLong("serverSeq", cursor);
                        if ((recs != null && recs.length() > 0) || nextSeq > cursor) {
                            dbHelper.applyWorkerSyncResult(userId, new ArrayList<>(), recs, nextSeq);
                        }
                    }
                }
            }

            syncPrefs.edit()
                    .putString("lastSyncTime_" + userId, nowIso)
                    .putString("lastSyncStatus_" + userId, "success")
                    .putString("lastSyncMessage_" + userId, "Background SQLite outbox synced cleanly")
                    .apply();

            Log.d(TAG, "Android WorkManager real SQLite outbox sync finished at " + nowIso);
            return Result.success();
        } catch (Exception e) {
            Log.w(TAG, "SyncWorker background upload deferred/retry: " + e.getMessage());
            if (!currentBatchIds.isEmpty()) {
                dbHelper.markWorkerBatchFailed(currentBatchIds, 0, String.valueOf(e.getMessage()), computeBackoffIso(5 * 60 * 1000L));
            }
            syncPrefs.edit()
                    .putString("lastSyncTime_" + userId, nowIso)
                    .putString("lastSyncStatus_" + userId, "offline_deferred")
                    .putString("lastSyncMessage_" + userId, String.valueOf(e.getMessage()))
                    .apply();
            return Result.retry();
        }
    }

    private String computeBackoffIso(long delayMs) {
        SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date(System.currentTimeMillis() + delayMs));
    }
}
